import {
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
} from 'obscenity';

const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

const MAX_NAME_LEN = 24;
const MAX_TEXT_LEN = 240;
const MAX_DEV_TEXT_LEN = 400;
const MIN_INTERVAL_MS = 3_000;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 12;
const STRIKE_WINDOW_MS = 15 * 60_000;
const MAX_STRIKES = 3;
const MUTE_DURATION_MS = 10 * 60_000;
const OPENAI_TIMEOUT_MS = 3_500;

const URL_PATTERN =
  /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|gg|tv|me|xyz|dev|co|ly|ru|cn|tk|app|site)\b)/i;

// Per-key rate limit & strike tracking (keyed by IP and clientId)
const rateState = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateState.entries()) {
    const idleMs = now - entry.lastSeen;
    if (idleMs > STRIKE_WINDOW_MS && now >= entry.mutedUntil) {
      rateState.delete(key);
    }
  }
}, 5 * 60_000).unref();

function getEntry(key) {
  let entry = rateState.get(key);
  if (!entry) {
    entry = {
      lastSent: 0,
      lastSeen: 0,
      inFlight: false,
      recent: [],
      strikes: [],
      mutedUntil: 0,
    };
    rateState.set(key, entry);
  }
  return entry;
}

function recordStrike(keys, now) {
  for (const key of keys) {
    const entry = getEntry(key);
    entry.lastSeen = now;
    entry.strikes = entry.strikes.filter((t) => now - t < STRIKE_WINDOW_MS);
    entry.strikes.push(now);
    if (entry.strikes.length >= MAX_STRIKES) {
      entry.mutedUntil = now + MUTE_DURATION_MS;
      entry.strikes = [];
    }
  }
}

export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function checkOpenAIModeration(input) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { configured: false, flagged: false };
  }

  let res;
  try {
    res = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'omni-moderation-latest',
        input,
      }),
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[chat-mod] OpenAI moderation request failed:', err?.message || err);
    return { configured: true, error: true, flagged: true };
  }

  if (!res.ok) {
    console.error(`[chat-mod] OpenAI moderation returned HTTP ${res.status}`);
    return { configured: true, error: true, flagged: true };
  }

  try {
    const data = await res.json();
    const result = data?.results?.[0];
    if (!result || typeof result.flagged !== 'boolean') {
      return { configured: true, error: true, flagged: true };
    }
    return { configured: true, error: false, flagged: result.flagged };
  } catch (err) {
    console.error('[chat-mod] Failed to parse OpenAI moderation response:', err?.message || err);
    return { configured: true, error: true, flagged: true };
  }
}

export async function moderateChatSubmission({ ip, clientId, name, text, isDev = false }) {
  const now = Date.now();
  const cleanedName = cleanText(name).slice(0, MAX_NAME_LEN) || 'Viewer';
  const cleanedText = cleanText(text);

  if (!cleanedText) {
    return { ok: false, status: 400, reason: 'Message cannot be empty.' };
  }

  // Verified dev/admin account can post links and bypass viewer cooldown/moderation
  if (isDev) {
    if (cleanedText.length > MAX_DEV_TEXT_LEN) {
      return {
        ok: false,
        status: 400,
        reason: `Message is too long (max ${MAX_DEV_TEXT_LEN} characters).`,
      };
    }
    return { ok: true, name: 'FindingFocus', text: cleanedText };
  }

  const keys = [];
  if (ip) keys.push(`ip:${ip}`);
  if (clientId) keys.push(`cid:${clientId}`);

  // 1. Check mute / in-flight / rate limits
  for (const key of keys) {
    const entry = getEntry(key);
    entry.lastSeen = now;
    if (now < entry.mutedUntil) {
      const mins = Math.max(1, Math.ceil((entry.mutedUntil - now) / 60_000));
      return {
        ok: false,
        status: 429,
        reason: `You are temporarily muted from chat (${mins}m remaining).`,
      };
    }
    if (entry.inFlight || now - entry.lastSent < MIN_INTERVAL_MS) {
      return {
        ok: false,
        status: 429,
        reason: 'Slow down a bit — wait a few seconds between messages.',
      };
    }
    entry.recent = entry.recent.filter((t) => now - t < WINDOW_MS);
    if (entry.recent.length >= MAX_PER_WINDOW) {
      return {
        ok: false,
        status: 429,
        reason: 'Too many messages sent recently. Please wait a minute.',
      };
    }
  }

  // 2. Validate lengths / links
  if (cleanedText.length > MAX_TEXT_LEN) {
    return {
      ok: false,
      status: 400,
      reason: `Message is too long (max ${MAX_TEXT_LEN} characters).`,
    };
  }
  if (URL_PATTERN.test(cleanedText) || URL_PATTERN.test(cleanedName)) {
    return { ok: false, status: 400, reason: 'Links are not allowed in chat.' };
  }

  // 3. Fast local obscenity filter (defeats leetspeak, homoglyphs, repeated chars)
  if (matcher.hasMatch(cleanedName)) {
    recordStrike(keys, now);
    return { ok: false, status: 400, reason: 'Please choose a different display name.' };
  }
  if (matcher.hasMatch(cleanedText)) {
    recordStrike(keys, now);
    return { ok: false, status: 400, reason: 'Message was blocked by chat moderation.' };
  }

  // Acquire per-key in-flight lock before async OpenAI moderation call
  for (const key of keys) {
    getEntry(key).inFlight = true;
  }

  try {
    // 4. OpenAI Moderation API (fail-closed when OPENAI_API_KEY is configured)
    const aiCheck = await checkOpenAIModeration(`${cleanedName}: ${cleanedText}`);
    if (aiCheck.error) {
      return {
        ok: false,
        status: 503,
        reason: 'Chat moderation is temporarily busy. Please try again in a moment.',
      };
    }
    if (aiCheck.flagged) {
      recordStrike(keys, now);
      return { ok: false, status: 400, reason: 'Message was blocked by chat moderation.' };
    }

    // Record accepted message timestamps
    const acceptedAt = Date.now();
    for (const key of keys) {
      const entry = getEntry(key);
      entry.lastSent = acceptedAt;
      entry.recent.push(acceptedAt);
    }

    return { ok: true, name: cleanedName, text: cleanedText };
  } finally {
    for (const key of keys) {
      getEntry(key).inFlight = false;
    }
  }
}
