import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { createLiveHub } from './server/chat.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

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

const liveHub = createLiveHub({
  persistPath: DATA_DIR ? path.join(DATA_DIR, 'chat.json') : null,
});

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

function preserveLiveEpoch(existingSchedule, incomingSchedule) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    existingSchedule?.epoch &&
    existingSchedule.totalDurationSeconds > 0 &&
    Array.isArray(existingSchedule.episodes) &&
    existingSchedule.episodes.length > 0 &&
    incomingSchedule?.totalDurationSeconds > 0 &&
    Array.isArray(incomingSchedule.episodes)
  ) {
    const oldEpochSec = Math.floor(Date.parse(existingSchedule.epoch) / 1000);
    const oldTotal = existingSchedule.totalDurationSeconds;
    const oldElapsed = (((nowSec - oldEpochSec) % oldTotal) + oldTotal) % oldTotal;
    const currentOldEp = existingSchedule.episodes.find(
      (ep) => oldElapsed >= ep.startOffset && oldElapsed < ep.startOffset + ep.durationSeconds
    );
    if (currentOldEp) {
      const inEpisodeOffset = oldElapsed - currentOldEp.startOffset;
      const matchingNewEp = incomingSchedule.episodes.find((ep) => ep.id === currentOldEp.id);
      if (matchingNewEp) {
        const desiredElapsed =
          matchingNewEp.startOffset + Math.min(inEpisodeOffset, matchingNewEp.durationSeconds - 1);
        const adjustedEpochSec = nowSec - desiredElapsed;
        return { ...incomingSchedule, epoch: new Date(adjustedEpochSec * 1000).toISOString() };
      }
    }
  }
  return incomingSchedule;
}

function writeFileAtomic(destPath, content) {
  const tmpPath = `${destPath}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, destPath);
}

// Seed DATA_DIR files from bundled dist/ on first boot, or refresh if bundled schedule is newer
if (DATA_DIR) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const persistedSchedulePath = path.join(DATA_DIR, 'schedule.json');
  const bundledSchedulePath = path.join(DIST_DIR, 'schedule.json');
  const persistedDescPath = path.join(DATA_DIR, 'descriptions.json');
  const bundledDescPath = path.join(DIST_DIR, 'descriptions.json');

  let updatedFromBundle = false;
  if (fs.existsSync(bundledSchedulePath)) {
    if (!fs.existsSync(persistedSchedulePath)) {
      fs.copyFileSync(bundledSchedulePath, persistedSchedulePath);
      updatedFromBundle = true;
    } else {
      try {
        const persisted = JSON.parse(fs.readFileSync(persistedSchedulePath, 'utf8'));
        const bundled = JSON.parse(fs.readFileSync(bundledSchedulePath, 'utf8'));
        const persistedTs = Date.parse(persisted.updatedAt || 0);
        const bundledTs = Date.parse(bundled.updatedAt || 0);
        if (!Number.isNaN(bundledTs) && (Number.isNaN(persistedTs) || bundledTs > persistedTs)) {
          const merged = preserveLiveEpoch(persisted, bundled);
          writeFileAtomic(persistedSchedulePath, JSON.stringify(merged, null, 2) + '\n');
          updatedFromBundle = true;
          console.log(`[boot] Updated ${persistedSchedulePath} from newer bundled schedule (${bundled.updatedAt})`);
        }
      } catch (err) {
        console.error('[boot] Failed comparing bundled vs persisted schedule:', err?.message || err);
      }
    }
  }

  if (fs.existsSync(bundledDescPath) && (updatedFromBundle || !fs.existsSync(persistedDescPath))) {
    const tmpDescPath = `${persistedDescPath}.tmp`;
    fs.copyFileSync(bundledDescPath, tmpDescPath);
    fs.renameSync(tmpDescPath, persistedDescPath);
    if (updatedFromBundle) {
      console.log(`[boot] Updated ${persistedDescPath} from bundle`);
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
  try {
    const urlPath = (req.url || '/').split('?')[0];

    // Kamal healthcheck endpoint
    if (urlPath === '/up') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('OK\n');
      return;
    }

    // Live viewer count + chat API (SSE & REST)
    if (urlPath.startsWith('/api/')) {
      const handled = await liveHub.handleApiRequest(req, res, urlPath);
      if (handled) return;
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
  } catch (err) {
    console.error('[server] Unhandled request error:', err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (!res.writableEnded) {
      res.end('Internal Server Error');
    }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`TashioTV listening on http://0.0.0.0:${PORT}`);
  maybeSyncOnStartup();
  if (process.env.YOUTUBE_API_KEY && SYNC_INTERVAL_HOURS > 0) {
    setInterval(runBackgroundSync, SYNC_INTERVAL_HOURS * 3600 * 1000);
  }
});
