import fs from 'node:fs';
import path from 'node:path';

export function sanitizeDescription(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\s*that takes place in the world of The Name of the Wind/gi, '')
    .replace(/https?:\/\/github\.com\/findingfocus\/kvotheDX/gi, 'https://github.com/findingfocus/tashio')
    .replace(/\bkvothe\b/gi, (m) => (m[0] === m[0].toUpperCase() ? 'Tashio' : 'tashio'))
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * Parses an ISO 8601 duration string (e.g. "PT1H12M34S") into total seconds.
 */
export function parseIsoDuration(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Extracts the YouTube devlog number from a video's title or description.
 * Supports formats like:
 *   "Lua Programming Devlog #305: ..."
 *   "Lua Programming Devlog Episode 733 - ..."
 */
export function extractDevlogNumber(video) {
  const title = video.title || '';
  const titleMatch = title.match(/devlog\s+(?:episode\s+)?#?(\d+)/i) || title.match(/#(\d+)/);
  if (titleMatch) return Number(titleMatch[1]);

  const desc = video.description || '';
  const descMatch = desc.match(/devlog\s+(?:episode\s+)?#?(\d+)/i);
  if (descMatch) return Number(descMatch[1]);

  return null;
}

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

/**
 * Extracts the recorded session date (YYYY-MM-DD) from a devlog description line like:
 *   "Finding Focus Lua Programming Devlog Episode 792 - November 29th, 2026"
 */
export function extractRecordedDate(video) {
  const desc = video.description || '';
  const match = desc.match(/Episode\s+\d+\s*[-–—]\s*([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i);
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  if (!month) return null;
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (day < 1 || day > 31 || year < 2000 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Filters candidate videos starting from config.startVideoId and builds
 * a deterministic broadcast schedule while preserving live playback continuity.
 */
export function buildSchedule({ candidates, config, existingSchedule, subscriberCount = null }) {
  const excludeSet = new Set(config.exclude || []);
  const includeSet = new Set(config.include || []);
  const keywords = (config.descriptionKeywords || []).map((k) => k.toLowerCase());
  const minDuration = Number(config.minDurationSeconds ?? 61);

  const anchor = candidates.find((v) => v.id === config.startVideoId);
  const anchorTime = anchor?.publishedAt ? Date.parse(anchor.publishedAt) : null;

  // Determine which videos are at or after the anchor
  let eligible;
  if (anchorTime && !Number.isNaN(anchorTime)) {
    eligible = candidates.filter((v) => {
      if (v.id === config.startVideoId) return true;
      if (!v.publishedAt) return true;
      return Date.parse(v.publishedAt) >= anchorTime;
    });
  } else {
    // Fallback if publishedAt isn't available: assume candidates are already ordered oldest -> newest
    const anchorIdx = candidates.findIndex((v) => v.id === config.startVideoId);
    eligible = anchorIdx >= 0 ? candidates.slice(anchorIdx) : [...candidates];
  }

  // Sort chronologically oldest -> newest first
  eligible.sort((a, b) => {
    if (a.publishedAt && b.publishedAt) {
      const diff = Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
      if (diff !== 0) return diff;
    }
    if (a.id === config.startVideoId) return -1;
    if (b.id === config.startVideoId) return 1;
    return 0;
  });

  // Within any contiguous run of numbered devlogs (from title or description),
  // sort by devlog number (with publishedAt as tiebreaker) so out-of-order uploads
  // play in proper sequence while keeping any unnumbered episodes in their chronological slot.
  let runStart = 0;
  while (runStart < eligible.length) {
    if (extractDevlogNumber(eligible[runStart]) === null) {
      runStart++;
      continue;
    }
    let runEnd = runStart;
    while (runEnd < eligible.length && extractDevlogNumber(eligible[runEnd]) !== null) {
      runEnd++;
    }
    const slice = eligible.slice(runStart, runEnd);
    slice.sort((a, b) => {
      const diff = extractDevlogNumber(a) - extractDevlogNumber(b);
      if (diff !== 0) return diff;
      if (a.publishedAt && b.publishedAt) {
        return Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
      }
      return 0;
    });
    eligible.splice(runStart, runEnd - runStart, ...slice);
    runStart = runEnd;
  }

  const kept = [];
  const skipped = [];

  for (const video of eligible) {
    if (excludeSet.has(video.id)) {
      skipped.push({ id: video.id, title: video.title, publishedAt: video.publishedAt, reason: 'excluded' });
      continue;
    }

    const isForced = includeSet.has(video.id) || video.id === config.startVideoId;

    if (!isForced) {
      if (video.embeddable === false) {
        skipped.push({ id: video.id, title: video.title, publishedAt: video.publishedAt, reason: 'not_embeddable' });
        continue;
      }
      if (!video.durationSeconds || video.durationSeconds < minDuration) {
        skipped.push({
          id: video.id,
          title: video.title,
          publishedAt: video.publishedAt,
          durationSeconds: video.durationSeconds,
          reason: 'too_short',
        });
        continue;
      }
      if (keywords.length > 0 && typeof video.description === 'string') {
        const haystack = `${video.title || ''}\n${video.description}`.toLowerCase();
        const matches = keywords.some((kw) => haystack.includes(kw));
        if (!matches) {
          skipped.push({
            id: video.id,
            title: video.title,
            publishedAt: video.publishedAt,
            reason: 'keyword_mismatch',
          });
          continue;
        }
      }
    }

    if (!video.durationSeconds || video.durationSeconds <= 0) {
      skipped.push({ id: video.id, title: video.title, publishedAt: video.publishedAt, reason: 'zero_duration' });
      continue;
    }

    kept.push(video);
  }

  // Build cumulative offsets & separate descriptions map (lazy-loaded by frontend)
  let cursor = 0;
  const descriptions = {};
  const episodes = kept.map((v, idx) => {
    const ep = {
      index: idx + 1,
      devlogNumber: extractDevlogNumber(v),
      id: v.id,
      title: v.title,
      publishedAt: v.publishedAt || null,
      recordedDate: extractRecordedDate(v),
      durationSeconds: Math.round(v.durationSeconds),
      viewCount: typeof v.viewCount === 'number' && Number.isFinite(v.viewCount) ? v.viewCount : null,
      startOffset: cursor,
    };
    const cleanDesc = sanitizeDescription(v.description);
    if (cleanDesc.length > 0) {
      descriptions[v.id] = cleanDesc;
    }
    cursor += ep.durationSeconds;
    return ep;
  });

  const totalDurationSeconds = cursor;

  // Seamless epoch adjustment so adding new videos doesn't jump the live broadcast
  const nowSec = Math.floor(Date.now() / 1000);
  let epochIso = existingSchedule?.epoch || new Date(nowSec * 1000).toISOString();

  if (
    existingSchedule?.epoch &&
    existingSchedule.totalDurationSeconds > 0 &&
    Array.isArray(existingSchedule.episodes) &&
    existingSchedule.episodes.length > 0 &&
    totalDurationSeconds > 0
  ) {
    const oldEpochSec = Math.floor(Date.parse(existingSchedule.epoch) / 1000);
    const oldTotal = existingSchedule.totalDurationSeconds;
    const oldElapsed = (((nowSec - oldEpochSec) % oldTotal) + oldTotal) % oldTotal;

    const currentOldEp = existingSchedule.episodes.find(
      (ep) => oldElapsed >= ep.startOffset && oldElapsed < ep.startOffset + ep.durationSeconds
    );

    if (currentOldEp) {
      const inEpisodeOffset = oldElapsed - currentOldEp.startOffset;
      const matchingNewEp = episodes.find((ep) => ep.id === currentOldEp.id);
      if (matchingNewEp) {
        const desiredElapsed = matchingNewEp.startOffset + Math.min(inEpisodeOffset, matchingNewEp.durationSeconds - 1);
        const adjustedEpochSec = nowSec - desiredElapsed;
        epochIso = new Date(adjustedEpochSec * 1000).toISOString();
      }
    }
  }

  const schedule = {
    channelName: config.channelName || 'TashioTV',
    channelHandle: config.channelHandle || '@findingfocus',
    subscriberCount:
      typeof subscriberCount === 'number' && Number.isFinite(subscriberCount)
        ? subscriberCount
        : (existingSchedule?.subscriberCount ?? null),
    updatedAt: new Date().toISOString(),
    epoch: epochIso,
    totalEpisodes: episodes.length,
    totalDurationSeconds,
    episodes,
  };

  return { schedule, descriptions, skipped };
}

export function writeScheduleFiles({ rootDir, schedule, descriptions, skipped }) {
  const schedulePath = path.join(rootDir, 'public', 'schedule.json');
  const descriptionsPath = path.join(rootDir, 'public', 'descriptions.json');
  const skippedPath = path.join(rootDir, 'scripts', 'skipped.json');

  fs.mkdirSync(path.dirname(schedulePath), { recursive: true });
  const tmpSchedulePath = `${schedulePath}.tmp`;
  fs.writeFileSync(tmpSchedulePath, JSON.stringify(schedule, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpSchedulePath, schedulePath);

  if (descriptions) {
    const tmpDescPath = `${descriptionsPath}.tmp`;
    fs.writeFileSync(tmpDescPath, JSON.stringify(descriptions) + '\n', 'utf8');
    fs.renameSync(tmpDescPath, descriptionsPath);
  }

  fs.writeFileSync(skippedPath, JSON.stringify(skipped, null, 2) + '\n', 'utf8');

  return { schedulePath, descriptionsPath, skippedPath };
}
