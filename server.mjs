import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function getLiveSchedulePath() {
  if (DATA_DIR) {
    const persisted = path.join(DATA_DIR, 'schedule.json');
    if (fs.existsSync(persisted)) return persisted;
  }
  return path.join(DIST_DIR, 'schedule.json');
}

// Seed DATA_DIR/schedule.json from bundled dist/schedule.json on first boot
if (DATA_DIR) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const persisted = path.join(DATA_DIR, 'schedule.json');
  const bundled = path.join(DIST_DIR, 'schedule.json');
  if (!fs.existsSync(persisted) && fs.existsSync(bundled)) {
    fs.copyFileSync(bundled, persisted);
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
    const current = JSON.parse(fs.readFileSync(getLiveSchedulePath(), 'utf8'));
    const ageHours = (Date.now() - Date.parse(current.updatedAt || 0)) / 36e5;
    if ((current.totalEpisodes || 0) <= 1 || Number.isNaN(ageHours) || ageHours >= SYNC_INTERVAL_HOURS) {
      runBackgroundSync();
    }
  } catch {
    runBackgroundSync();
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  // Kamal healthcheck endpoint
  if (urlPath === '/up') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK\n');
    return;
  }

  // Always serve the freshest schedule.json without aggressive caching
  if (urlPath === '/schedule.json') {
    const schedPath = getLiveSchedulePath();
    if (!fs.existsSync(schedPath)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, max-age=0',
    });
    fs.createReadStream(schedPath).pipe(res);
    return;
  }

  // Serve static files from dist/
  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath === '/' ? 'index.html' : safePath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = safePath.startsWith('/assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';

  res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`TashioTV listening on http://0.0.0.0:${PORT}`);
  maybeSyncOnStartup();
  if (process.env.YOUTUBE_API_KEY && SYNC_INTERVAL_HOURS > 0) {
    setInterval(runBackgroundSync, SYNC_INTERVAL_HOURS * 3600 * 1000);
  }
});
