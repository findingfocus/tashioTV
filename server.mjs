import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DIST_DIR = path.join(__dirname, 'dist');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : null;
const SYNC_INTERVAL_HOURS = Number(process.env.SYNC_INTERVAL_HOURS || 24);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.svg', '.webmanifest']);
const LONG_CACHE_EXTS = new Set(['.webp', '.png', '.ico', '.svg', '.woff2']);

// Live viewer tracking via Server-Sent Events (deduplicated per browser clientId)
const viewerGroups = new Map(); // clientId -> Set<http.ServerResponse>
const allViewerResponses = new Set();
let viewerSeq = 0;
let lastBroadcastCount = -1;
let broadcastTimer = null;

function flushViewerBroadcast() {
  broadcastTimer = null;
  const count = viewerGroups.size;
  if (count === lastBroadcastCount) return;
  lastBroadcastCount = count;
  const payload = `data: ${JSON.stringify({ count })}\n\n`;
  for (const res of allViewerResponses) {
    try {
      res.write(payload);
    } catch {
      // Closed socket will be cleaned up by its close/error handler
    }
  }
}

function scheduleViewerBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(flushViewerBroadcast, 300);
}

function handleViewersStream(req, res) {
  const parsedUrl = new URL(req.url || '/api/viewers', 'http://localhost');
  const rawId = (parsedUrl.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const clientId = rawId || `anon-${++viewerSeq}`;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let group = viewerGroups.get(clientId);
  if (!group) {
    group = new Set();
    viewerGroups.set(clientId, group);
  }
  group.add(res);
  allViewerResponses.add(res);

  const currentCount = viewerGroups.size;
  res.write(`data: ${JSON.stringify({ count: currentCount })}\n\n`);
  if (currentCount !== lastBroadcastCount) {
    scheduleViewerBroadcast();
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    allViewerResponses.delete(res);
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

// Keep SSE connections alive through reverse proxies (e.g., Kamal Proxy)
setInterval(() => {
  for (const res of allViewerResponses) {
    try {
      res.write(': ping\n\n');
    } catch {
      // Ignore write errors; close/error handler cleans up
    }
  }
}, 25_000).unref();

async function getLiveDataFilePath(filename) {
  if (DATA_DIR) {
    const persisted = path.join(DATA_DIR, filename);
    try {
      await fs.promises.access(persisted);
      return persisted;
    } catch {
      // Fall back to bundled file in dist/
    }
  }
  return path.join(DIST_DIR, filename);
}

function getLiveDataFilePathSync(filename) {
  if (DATA_DIR) {
    const persisted = path.join(DATA_DIR, filename);
    if (fs.existsSync(persisted)) return persisted;
  }
  return path.join(DIST_DIR, filename);
}

function makeEtag(stat) {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function pickEncoding(req, ext) {
  if (!COMPRESSIBLE_EXTS.has(ext)) return null;
  const accept = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/i.test(accept)) return 'br';
  if (/\bgzip\b/i.test(accept)) return 'gzip';
  return null;
}

async function serveFile(req, res, filePath, cacheControl) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  } catch {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const etag = makeEtag(stat);
  const encoding = pickEncoding(req, ext);

  const headers = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ETag: etag,
  };
  if (COMPRESSIBLE_EXTS.has(ext)) {
    headers.Vary = 'Accept-Encoding';
  }

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (encoding) {
    headers['Content-Encoding'] = encoding;
  } else {
    headers['Content-Length'] = stat.size;
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });

  if (encoding === 'br') {
    stream.pipe(zlib.createBrotliCompress()).pipe(res);
  } else if (encoding === 'gzip') {
    stream.pipe(zlib.createGzip()).pipe(res);
  } else {
    stream.pipe(res);
  }
}

// Seed DATA_DIR files from bundled dist/ on first boot
if (DATA_DIR) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const filename of ['schedule.json', 'descriptions.json']) {
    const persisted = path.join(DATA_DIR, filename);
    const bundled = path.join(DIST_DIR, filename);
    if (!fs.existsSync(persisted) && fs.existsSync(bundled)) {
      fs.copyFileSync(bundled, persisted);
    }
  }
}

let syncInProgress = false;
function runBackgroundSync() {
  if (!process.env.YOUTUBE_API_KEY || syncInProgress) return;
  syncInProgress = true;
  const targetPath = DATA_DIR ? path.join(DATA_DIR, 'schedule.json') : path.join(DIST_DIR, 'schedule.json');
  console.log(`[sync] Starting YouTube schedule sync -> ${targetPath}`);

  const child = spawn(process.execPath, [path.join(__dirname, 'scripts', 'sync-youtube.mjs')], {
    env: { ...process.env, SCHEDULE_OUTPUT_PATH: targetPath },
    stdio: 'inherit',
  });

  child.on('exit', (code) => {
    syncInProgress = false;
    console.log(`[sync] Finished with exit code ${code}`);
  });
}

// Trigger startup sync if schedule is stale or still on the 1-episode placeholder
function maybeSyncOnStartup() {
  if (!process.env.YOUTUBE_API_KEY) {
    console.log('[sync] YOUTUBE_API_KEY not set; serving static schedule.json only.');
    return;
  }
  try {
    const current = JSON.parse(fs.readFileSync(getLiveDataFilePathSync('schedule.json'), 'utf8'));
    const hasDescriptions = fs.existsSync(getLiveDataFilePathSync('descriptions.json'));
    const ageHours = (Date.now() - Date.parse(current.updatedAt || 0)) / 36e5;
    if (
      !hasDescriptions ||
      current.subscriberCount === undefined ||
      (current.totalEpisodes || 0) <= 1 ||
      Number.isNaN(ageHours) ||
      ageHours >= SYNC_INTERVAL_HOURS
    ) {
      runBackgroundSync();
    }
  } catch {
    runBackgroundSync();
  }
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  // Kamal healthcheck endpoint
  if (urlPath === '/up') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK\n');
    return;
  }

  // Live viewer count stream (SSE)
  if (urlPath === '/api/viewers') {
    handleViewersStream(req, res);
    return;
  }

  // Always revalidate schedule.json & descriptions.json (fast 304 via ETag when unchanged)
  if (urlPath === '/schedule.json' || urlPath === '/descriptions.json') {
    const dataPath = await getLiveDataFilePath(urlPath.slice(1));
    await serveFile(req, res, dataPath, 'no-cache');
    return;
  }

  // Serve static files from dist/
  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath === '/' ? 'index.html' : safePath);
  let isFallbackIndex = false;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
      isFallbackIndex = true;
    }
  } catch {
    filePath = path.join(DIST_DIR, 'index.html');
    isFallbackIndex = true;
  }

  const ext = path.extname(filePath);
  let cacheControl = 'no-cache';
  if (!isFallbackIndex && safePath.startsWith('/assets/')) {
    cacheControl = 'public, max-age=31536000, immutable';
  } else if (!isFallbackIndex && LONG_CACHE_EXTS.has(ext)) {
    cacheControl = 'public, max-age=604800';
  }

  await serveFile(req, res, filePath, cacheControl);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`TashioTV listening on http://0.0.0.0:${PORT}`);
  maybeSyncOnStartup();
  if (process.env.YOUTUBE_API_KEY && SYNC_INTERVAL_HOURS > 0) {
    setInterval(runBackgroundSync, SYNC_INTERVAL_HOURS * 3600 * 1000);
  }
});
