#!/usr/bin/env node
/**
 * Mass-updates YouTube video descriptions using the YouTube Data API v3.
 *
 * Performs two targeted edits (in a single API update per video):
 *   1. Replaces:
 *        "wishlist on stream https://steam.tashio.dev"
 *      with:
 *        "wishlist on Steam https://steam.tashio.dev"
 *   2. Inserts the line:
 *        "24/7 Tashio Devlogs https://tashio.tv"
 *      immediately after the line containing "findingfocus.dev"
 *      (skipped if the description already mentions "tashio.tv").
 *
 * All other lines in the description and all other snippet metadata
 * (title, categoryId, tags, defaultLanguage, defaultAudioLanguage) are preserved untouched.
 *
 * Setup:
 *   Add Desktop OAuth 2.0 credentials to .env:
 *     YOUTUBE_OAUTH_CLIENT_ID=...
 *     YOUTUBE_OAUTH_CLIENT_SECRET=...
 *
 * Usage:
 *   node scripts/fix-steam-description.mjs                  # Dry run (default, no changes)
 *   node scripts/fix-steam-description.mjs --apply --limit=1 # Test on 1 video first
 *   node scripts/fix-steam-description.mjs --apply          # Update matched videos (auto-stops on daily quota)
 *   node scripts/fix-steam-description.mjs --only-steam     # Only apply the Steam typo fix
 *   node scripts/fix-steam-description.mjs --only-tashiotv  # Only add the tashio.tv line
 *   node scripts/fix-steam-description.mjs --reauth         # Force fresh OAuth login
 */

import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

for (const envFile of ['.env', '.env.local']) {
  const envPath = path.join(rootDir, envFile);
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

const OLD_STEAM_TEXT = 'wishlist on stream https://steam.tashio.dev';
const NEW_STEAM_TEXT = 'wishlist on Steam https://steam.tashio.dev';
const TASHIO_TV_LINE = '24/7 Tashio Devlogs https://tashio.tv';

const CLIENT_ID = process.env.YOUTUBE_OAUTH_CLIENT_ID;
const CLIENT_SECRET = process.env.YOUTUBE_OAUTH_CLIENT_SECRET;
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const TOKEN_PATH = path.join(os.tmpdir(), 'tashio-yt-oauth-token.json');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const REAUTH = args.includes('--reauth');
const ONLY_STEAM = args.includes('--only-steam');
const ONLY_TASHIOTV = args.includes('--only-tashiotv');
const DO_STEAM = !ONLY_TASHIOTV;
const DO_TASHIOTV = !ONLY_STEAM;
const limitArg = args.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Number(limitArg.split('=')[1]) : null;

if (ONLY_STEAM && ONLY_TASHIOTV) {
  console.error('Error: Cannot pass both --only-steam and --only-tashiotv.');
  process.exit(1);
}

if (LIMIT !== null && (!Number.isInteger(LIMIT) || LIMIT <= 0)) {
  console.error('Error: --limit must be a positive integer (e.g. --limit=1).');
  process.exit(1);
}

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('Error: YOUTUBE_OAUTH_CLIENT_ID and YOUTUBE_OAUTH_CLIENT_SECRET are required in .env.');
  console.error('Create a Desktop app OAuth 2.0 Client ID at:');
  console.error('  https://console.cloud.google.com/apis/credentials');
  process.exit(1);
}

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  execFile(cmd, cmdArgs, () => {
    // Ignore errors — URL is also printed to the console.
  });
}

function saveToken(token) {
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

function loadToken() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

async function refreshAccessToken(refreshToken) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const updated = {
    access_token: data.access_token,
    refresh_token: refreshToken,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60_000,
  };
  saveToken(updated);
  return updated;
}

async function runOAuthFlow() {
  const state = base64Url(crypto.randomBytes(24));
  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());

  const { code, redirectUri } = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const err = reqUrl.searchParams.get('error');
      const returnedState = reqUrl.searchParams.get('state');
      const authCode = reqUrl.searchParams.get('code');

      if (err) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<h1>Authorization failed</h1><p>${err}</p>`);
        server.close();
        reject(new Error(`OAuth error: ${err}`));
        return;
      }
      if (returnedState !== state || !authCode) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end('<h1>Invalid OAuth state or missing code</h1>');
        server.close();
        reject(new Error('Invalid OAuth callback state or missing authorization code.'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>Authorized!</h1><p>You can close this tab and return to your terminal.</p>');
      const address = server.address();
      server.close();
      resolve({ code: authCode, redirectUri: `http://127.0.0.1:${address.port}/callback` });
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const redirect = `http://127.0.0.1:${address.port}/callback`;
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', CLIENT_ID);
      authUrl.searchParams.set('redirect_uri', redirect);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', SCOPE);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'select_account consent');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');

      console.log('\nOpening browser for Google OAuth sign-in...');
      console.log('If it does not open automatically, visit:\n');
      console.log(`  ${authUrl.toString()}\n`);
      openBrowser(authUrl.toString());
    });

    server.on('error', reject);
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    const body = await tokenRes.text();
    throw new Error(`Token exchange failed (${tokenRes.status}): ${body}`);
  }

  const data = await tokenRes.json();
  const token = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || null,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60_000,
  };
  saveToken(token);
  console.log(`OAuth token cached at ${TOKEN_PATH} (chmod 600).`);
  return token;
}

async function getAccessToken() {
  if (!REAUTH) {
    const cached = loadToken();
    if (cached?.access_token && cached.expires_at > Date.now()) {
      return cached.access_token;
    }
    if (cached?.refresh_token) {
      const refreshed = await refreshAccessToken(cached.refresh_token);
      if (refreshed?.access_token) return refreshed.access_token;
    }
  }
  const fresh = await runOAuthFlow();
  return fresh.access_token;
}

async function ytRequest(method, endpoint, accessToken, { params = {}, body = null } = {}) {
  const url = new URL(`${YT_API}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const headers = { Authorization: `Bearer ${accessToken}` };
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`YouTube API ${method} ${endpoint} failed (${res.status}): ${text}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  return res.json();
}

async function getMyChannel(accessToken) {
  const data = await ytRequest('GET', 'channels', accessToken, {
    params: { part: 'contentDetails,snippet', mine: 'true' },
  });
  const channel = data.items?.[0];
  if (!channel) {
    throw new Error('No YouTube channel found for the authenticated Google account.');
  }
  const uploadsId = channel.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsId) {
    throw new Error(`Channel ${channel.snippet?.title} has no uploads playlist.`);
  }
  return {
    id: channel.id,
    title: channel.snippet?.title || 'Unknown',
    uploadsId,
  };
}

async function fetchAllUploadVideoIds(accessToken, uploadsId) {
  const ids = [];
  let pageToken = undefined;
  while (true) {
    const data = await ytRequest('GET', 'playlistItems', accessToken, {
      params: {
        part: 'contentDetails',
        playlistId: uploadsId,
        maxResults: 50,
        pageToken,
      },
    });
    for (const item of data.items || []) {
      if (item.contentDetails?.videoId) ids.push(item.contentDetails.videoId);
    }
    process.stdout.write(`\rScanning uploads playlist: ${ids.length} videos...`);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  console.log('');
  return [...new Set(ids)];
}

async function fetchVideoSnippets(accessToken, videoIds) {
  const videos = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const data = await ytRequest('GET', 'videos', accessToken, {
      params: {
        part: 'snippet,status',
        id: batch.join(','),
        maxResults: 50,
      },
    });
    for (const item of data.items || []) {
      videos.push(item);
    }
    process.stdout.write(`\rFetching video snippets: ${Math.min(i + 50, videoIds.length)}/${videoIds.length}...`);
  }
  console.log('');
  return videos;
}

/**
 * Applies the enabled description transforms and returns the new description
 * plus a list of human-readable diff lines for previewing.
 */
function transformDescription(original) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.split(/\r?\n/);
  const outLines = [];
  const diffLines = [];
  let fixedSteam = false;
  let addedTashioTv = false;

  const alreadyHasTashioTv = /tashio\.tv/i.test(original);

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    if (DO_STEAM && line.includes(OLD_STEAM_TEXT)) {
      const replaced = line.replaceAll(OLD_STEAM_TEXT, NEW_STEAM_TEXT);
      diffLines.push(`    - ${line}`);
      diffLines.push(`    + ${replaced}`);
      line = replaced;
      fixedSteam = true;
    }

    outLines.push(line);

    if (DO_TASHIOTV && !alreadyHasTashioTv && !addedTashioTv && /findingfocus\.dev/i.test(line)) {
      outLines.push(TASHIO_TV_LINE);
      diffLines.push(`      ${line}`);
      diffLines.push(`    + ${TASHIO_TV_LINE}`);
      addedTashioTv = true;
    }
  }

  return {
    newDescription: outLines.join(eol),
    fixedSteam,
    addedTashioTv,
    changed: fixedSteam || addedTashioTv,
    diffLines,
  };
}

function buildUpdatedSnippet(snippet, newDescription) {
  const updated = {
    title: snippet.title,
    description: newDescription,
    categoryId: snippet.categoryId,
  };
  if (snippet.tags !== undefined) updated.tags = snippet.tags;
  if (snippet.defaultLanguage !== undefined) updated.defaultLanguage = snippet.defaultLanguage;
  if (snippet.defaultAudioLanguage !== undefined) updated.defaultAudioLanguage = snippet.defaultAudioLanguage;
  return updated;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const accessToken = await getAccessToken();
  const channel = await getMyChannel(accessToken);
  console.log(`Authenticated channel: ${channel.title} (${channel.id})`);

  const videoIds = await fetchAllUploadVideoIds(accessToken, channel.uploadsId);
  const videos = await fetchVideoSnippets(accessToken, videoIds);

  const candidates = [];
  const steamNearMatches = [];

  for (const video of videos) {
    const desc = video.snippet?.description || '';
    const result = transformDescription(desc);
    if (result.changed) {
      candidates.push({ video, ...result });
    }
    if (DO_STEAM && !result.fixedSteam && /wishlist on stream/i.test(desc) && /steam\.tashio\.dev/i.test(desc)) {
      steamNearMatches.push(video);
    }
  }

  // Prioritize videos needing the Steam typo fix first so they finish on Day 1
  candidates.sort((a, b) => Number(b.fixedSteam) - Number(a.fixedSteam));

  const bothCount = candidates.filter((c) => c.fixedSteam && c.addedTashioTv).length;
  const steamOnlyCount = candidates.filter((c) => c.fixedSteam && !c.addedTashioTv).length;
  const tashioOnlyCount = candidates.filter((c) => !c.fixedSteam && c.addedTashioTv).length;
  const totalQuota = candidates.length * 50;
  const estDays = Math.max(1, Math.ceil(totalQuota / 9500));

  console.log(`\nScanned ${videos.length} total channel videos.`);
  console.log(`Videos to update: ${candidates.length}`);
  console.log(`  - Both Steam fix + TashioTV link: ${bothCount}`);
  console.log(`  - Steam fix only:                 ${steamOnlyCount}`);
  console.log(`  - TashioTV link only:             ${tashioOnlyCount}`);
  console.log(`Estimated update quota cost: ${totalQuota} units (~${estDays} day(s) at 10,000 units/day).`);

  if (steamNearMatches.length > 0) {
    console.log(`\nNote: ${steamNearMatches.length} Steam case/spacing near-match(es) found (NOT auto-replaced):`);
    for (const v of steamNearMatches) {
      const lines = (v.snippet?.description || '')
        .split(/\r?\n/)
        .filter((l) => /wishlist on stream/i.test(l));
      console.log(`  - ${v.id} (${v.snippet?.title}): ${JSON.stringify(lines)}`);
    }
  }

  if (candidates.length === 0) {
    console.log('\nNothing to update!');
    return;
  }

  const targets = LIMIT ? candidates.slice(0, LIMIT) : candidates;
  const previewLimit = APPLY ? 0 : Math.min(targets.length, 15);

  if (!APPLY) {
    console.log(`\nPreviewing first ${previewLimit} of ${targets.length} matched video(s):`);
    for (const item of targets.slice(0, previewLimit)) {
      const { video: v, diffLines } = item;
      console.log(`  ${v.id} [${v.status?.privacyStatus || 'unknown'}] ${v.snippet.title}`);
      for (const dl of diffLines) console.log(dl);
    }
    if (targets.length > previewLimit) {
      console.log(`  ... and ${targets.length - previewLimit} more.`);
    }

    console.log('\nDRY RUN complete — no changes were made.');
    console.log('To test on a single video first:');
    console.log('  node scripts/fix-steam-description.mjs --apply --limit=1');
    console.log('To update matched videos (prioritizes Steam typo fixes first; safe to re-run next day if quota hits):');
    console.log('  node scripts/fix-steam-description.mjs --apply');
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(os.tmpdir(), `yt-description-backup-${stamp}.json`);
  const backupData = targets.map(({ video: v }) => ({
    id: v.id,
    privacyStatus: v.status?.privacyStatus || null,
    snippet: v.snippet,
  }));
  fs.writeFileSync(backupPath, JSON.stringify(backupData, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  console.log(`\nSaved backup of ${targets.length} original snippet(s) to:\n  ${backupPath}\n`);

  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i++) {
    const { video: v, newDescription, fixedSteam, addedTashioTv } = targets[i];
    if (newDescription === v.snippet.description) continue;

    const tags = [fixedSteam && 'steam', addedTashioTv && 'tashio.tv'].filter(Boolean).join('+');
    const updatedSnippet = buildUpdatedSnippet(v.snippet, newDescription);

    try {
      await ytRequest('PUT', 'videos', accessToken, {
        params: { part: 'snippet' },
        body: { id: v.id, snippet: updatedSnippet },
      });
      succeeded++;
      console.log(`[${i + 1}/${targets.length}] Updated (${tags}) ${v.id} — ${v.snippet.title}`);
    } catch (err) {
      failed++;
      console.error(`[${i + 1}/${targets.length}] FAILED ${v.id} — ${err.message}`);
      if (err.status === 403 && err.body?.includes('quotaExceeded')) {
        console.error('Daily quota exceeded — stopping early. Re-run tomorrow; already-updated videos are skipped automatically.');
        break;
      }
    }

    if (i + 1 < targets.length) await sleep(150);
  }

  console.log(`\nDone! Updated: ${succeeded}, Failed: ${failed}.`);
  if (succeeded > 0) {
    console.log('Run `npm run sync` afterward to refresh your local public/descriptions.json.');
  }
}

main().catch((err) => {
  console.error('\nError:', err.message || err);
  process.exit(1);
});
