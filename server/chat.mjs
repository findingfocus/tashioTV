import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { moderateChatSubmission } from './moderation.mjs';

const MAX_HISTORY = 60;
const MAX_BODY_BYTES = 4_096;
const MAX_SSE_PER_IP = 20;
const ADMIN_FAIL_WINDOW_MS = 15 * 60_000;
const ADMIN_MAX_FAILS = 5;

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let done = false;
    const chunks = [];
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      fn(val);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        finish(reject, new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        finish(resolve, raw ? JSON.parse(raw) : {});
      } catch {
        finish(reject, new Error('Invalid JSON'));
      }
    });
    req.on('error', (err) => finish(reject, err));
  });
}

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    // Behind a single trusted reverse proxy (e.g., Kamal Proxy), the real client IP is appended last
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isValidAdminKey(provided) {
  const expected = process.env.CHAT_ADMIN_KEY;
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createLiveHub({ persistPath = null } = {}) {
  const viewerGroups = new Map(); // clientId -> Set<http.ServerResponse>
  const sseCountByIp = new Map(); // ip -> count
  const adminFailures = new Map(); // ip -> number[]
  const allResponses = new Set();
  let viewerSeq = 0;
  let lastBroadcastCount = -1;
  let broadcastTimer = null;
  let messages = [];

  function checkAdminAuth(req, res) {
    if (!process.env.CHAT_ADMIN_KEY) {
      sendJson(res, 503, { error: 'Admin mode is not configured on this server.' });
      return false;
    }
    const ip = getClientIp(req);
    const now = Date.now();
    const recentFails = (adminFailures.get(ip) || []).filter((t) => now - t < ADMIN_FAIL_WINDOW_MS);
    if (recentFails.length >= ADMIN_MAX_FAILS) {
      adminFailures.set(ip, recentFails);
      sendJson(res, 429, { error: 'Too many failed admin attempts. Try again later.' });
      return false;
    }

    const key = String(req.headers['x-admin-key'] || '');
    if (!isValidAdminKey(key)) {
      recentFails.push(now);
      adminFailures.set(ip, recentFails);
      sendJson(res, 403, { error: 'Invalid admin key.' });
      return false;
    }
    adminFailures.delete(ip);
    return true;
  }

  // Load persisted chat history if available
  if (persistPath) {
    try {
      if (fs.existsSync(persistPath)) {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
        if (Array.isArray(parsed)) {
          messages = parsed.slice(-MAX_HISTORY);
        }
      }
    } catch (err) {
      console.error('[chat] Failed to load persisted chat history:', err?.message || err);
    }
  }

  function persistMessages() {
    if (!persistPath) return;
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      const tmp = `${persistPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(messages) + '\n', 'utf8');
      fs.renameSync(tmp, persistPath);
    } catch (err) {
      console.error('[chat] Failed to persist chat history:', err?.message || err);
    }
  }

  function broadcastRaw(payload) {
    for (const res of allResponses) {
      try {
        res.write(payload);
      } catch {
        // Closed sockets are cleaned up by close/error listeners
      }
    }
  }

  function flushViewerBroadcast() {
    broadcastTimer = null;
    const count = viewerGroups.size;
    if (count === lastBroadcastCount) return;
    lastBroadcastCount = count;
    broadcastRaw(`data: ${JSON.stringify({ count })}\n\n`);
  }

  function scheduleViewerBroadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(flushViewerBroadcast, 300);
  }

  // Keep SSE connections alive through reverse proxies (e.g., Kamal Proxy)
  setInterval(() => {
    broadcastRaw(': ping\n\n');
  }, 25_000).unref();

  function handleStream(req, res) {
    const ip = getClientIp(req);
    const ipCount = sseCountByIp.get(ip) || 0;
    if (ipCount >= MAX_SSE_PER_IP) {
      sendJson(res, 429, { error: 'Too many open streams.' });
      return;
    }
    sseCountByIp.set(ip, ipCount + 1);

    const parsedUrl = new URL(req.url || '/api/viewers', 'http://localhost');
    const rawId = (parsedUrl.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const clientId = rawId || `anon-${++viewerSeq}`;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    let group = viewerGroups.get(clientId);
    if (!group) {
      group = new Set();
      viewerGroups.set(clientId, group);
    }
    group.add(res);
    allResponses.add(res);

    const currentCount = viewerGroups.size;
    res.write(`data: ${JSON.stringify({ count: currentCount })}\n\n`);
    res.write(`event: chat_history\ndata: ${JSON.stringify(messages)}\n\n`);
    if (currentCount !== lastBroadcastCount) {
      scheduleViewerBroadcast();
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      allResponses.delete(res);
      const nextIpCount = (sseCountByIp.get(ip) || 1) - 1;
      if (nextIpCount <= 0) sseCountByIp.delete(ip);
      else sseCountByIp.set(ip, nextIpCount);
      const clientSet = viewerGroups.get(clientId);
      if (clientSet) {
        clientSet.delete(res);
        if (clientSet.size === 0) {
          viewerGroups.delete(clientId);
        }
      }
      scheduleViewerBroadcast();
    };

    req.on('close', cleanup);
    res.on('error', cleanup);
  }

  async function handlePostMessage(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err?.message || 'Invalid request body' });
      return;
    }

    const clientId =
      typeof body.clientId === 'string'
        ? body.clientId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
        : '';

    const isDev = isValidAdminKey(String(req.headers['x-admin-key'] || ''));

    // Prevent non-admin users from impersonating FindingFocus
    if (!isDev && typeof body.name === 'string' && /finding\s*focus/i.test(body.name)) {
      sendJson(res, 400, { error: 'That display name is reserved.' });
      return;
    }

    const result = await moderateChatSubmission({
      ip: getClientIp(req),
      clientId,
      name: isDev ? 'FindingFocus' : body.name,
      text: body.text,
      isDev,
    });

    if (!result.ok) {
      sendJson(res, result.status, { error: result.reason });
      return;
    }

    const message = {
      id: crypto.randomBytes(8).toString('hex'),
      name: isDev ? 'FindingFocus' : result.name,
      text: result.text,
      ts: Date.now(),
      ...(isDev ? { isDev: true } : {}),
    };

    messages.push(message);
    if (messages.length > MAX_HISTORY) {
      messages = messages.slice(-MAX_HISTORY);
    }
    persistMessages();

    broadcastRaw(`event: chat_message\ndata: ${JSON.stringify(message)}\n\n`);
    sendJson(res, 201, { message });
  }

  async function handleAdminVerify(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (!checkAdminAuth(req, res)) return;
    sendJson(res, 200, { ok: true });
  }

  function handleDeleteMessage(req, res, messageId) {
    if (req.method !== 'DELETE') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (!checkAdminAuth(req, res)) return;

    const before = messages.length;
    messages = messages.filter((m) => m.id !== messageId);
    if (messages.length !== before) {
      persistMessages();
      broadcastRaw(`event: chat_delete\ndata: ${JSON.stringify({ id: messageId })}\n\n`);
    }
    sendJson(res, 200, { ok: true });
  }

  function handleClearChat(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (!checkAdminAuth(req, res)) return;

    messages = [];
    persistMessages();
    broadcastRaw(`event: chat_clear\ndata: {}\n\n`);
    sendJson(res, 200, { ok: true });
  }

  async function handleApiRequest(req, res, urlPath) {
    if (urlPath === '/api/viewers') {
      handleStream(req, res);
      return true;
    }
    if (urlPath === '/api/chat') {
      await handlePostMessage(req, res);
      return true;
    }
    if (urlPath === '/api/chat/admin/verify') {
      await handleAdminVerify(req, res);
      return true;
    }
    if (urlPath === '/api/chat/clear') {
      handleClearChat(req, res);
      return true;
    }
    if (urlPath.startsWith('/api/chat/')) {
      const messageId = urlPath.slice('/api/chat/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
      if (messageId) {
        handleDeleteMessage(req, res, messageId);
        return true;
      }
    }
    return false;
  }

  return { handleApiRequest };
}
