#!/usr/bin/env node
/**
 * Syncs the TashioTV broadcast schedule using the official YouTube Data API v3.
 *
 * Usage:
 *   YOUTUBE_API_KEY=your_key npm run sync
 *
 * Quota cost for ~700 videos: ~28 units/run (out of 10,000 free units/day).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchedule, parseIsoDuration } from './lib/schedule-builder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Auto-load .env if present (works even without direnv)
const envPath = path.join(rootDir, '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const API_KEY = process.env.YOUTUBE_API_KEY;
if (!API_KEY) {
  console.error('Error: YOUTUBE_API_KEY environment variable is required.');
  console.error('Add it to .env or pass YOUTUBE_API_KEY=... npm run sync');
  console.error('Or run `npm run sync:ytdlp` to sync locally using yt-dlp without an API key.');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'channel.json'), 'utf8'));
const outputSchedulePath = process.env.SCHEDULE_OUTPUT_PATH
  ? path.resolve(process.env.SCHEDULE_OUTPUT_PATH)
  : path.join(rootDir, 'public', 'schedule.json');
const existingSchedule = fs.existsSync(outputSchedulePath)
  ? JSON.parse(fs.readFileSync(outputSchedulePath, 'utf8'))
  : null;

const YT_API = 'https://www.googleapis.com/youtube/v3';

async function ytGet(endpoint, params) {
  const url = new URL(`${YT_API}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  url.searchParams.set('key', API_KEY);

  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`YouTube API ${endpoint} failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function getChannelInfo(handle) {
  const cleanHandle = handle.startsWith('@') ? handle : `@${handle}`;
  const data = await ytGet('channels', {
    part: 'contentDetails,snippet,statistics',
    forHandle: cleanHandle,
  });
  const channel = data.items?.[0];
  if (!channel) {
    throw new Error(`Could not find YouTube channel for handle ${cleanHandle}`);
  }
  const uploadsId = channel.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsId) {
    throw new Error(`Channel ${cleanHandle} has no uploads playlist.`);
  }
  const rawSubs = channel.statistics?.subscriberCount;
  const subscriberCount = rawSubs != null && !Number.isNaN(Number(rawSubs)) ? Number(rawSubs) : null;
  console.log(
    `Found channel: ${channel.snippet.title} (uploads playlist: ${uploadsId}, subscribers: ${subscriberCount ?? 'hidden'})`
  );
  return { uploadsId, subscriberCount };
}

async function fetchPlaylistVideoIds(playlistId, startVideoId) {
  const videoIds = [];
  let pageToken = undefined;
  let foundAnchor = false;

  while (true) {
    const data = await ytGet('playlistItems', {
      part: 'contentDetails',
      playlistId,
      maxResults: 50,
      pageToken,
    });

    for (const item of data.items || []) {
      const id = item.contentDetails?.videoId;
      if (!id) continue;
      videoIds.push(id);
      if (id === startVideoId) {
        foundAnchor = true;
      }
    }

    process.stdout.write(`\rFetched ${videoIds.length} video IDs...`);

    // YouTube uploads playlist is newest -> oldest. Once we pass the anchor page,
    // fetch one extra safety page in case of out-of-order publish dates, then stop.
    if (foundAnchor && !data.nextPageToken) break;
    if (foundAnchor) {
      // Grab one more page as a buffer for any minor timestamp reordering
      const extra = await ytGet('playlistItems', {
        part: 'contentDetails',
        playlistId,
        maxResults: 50,
        pageToken: data.nextPageToken,
      });
      for (const item of extra.items || []) {
        if (item.contentDetails?.videoId) videoIds.push(item.contentDetails.videoId);
      }
      break;
    }

    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  console.log(`\nCollected ${videoIds.length} candidate IDs (anchor ${startVideoId} found: ${foundAnchor}).`);
  return [...new Set(videoIds)];
}

async function fetchVideoDetails(videoIds) {
  const details = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const data = await ytGet('videos', {
      part: 'snippet,contentDetails,status,statistics',
      id: batch.join(','),
      maxResults: 50,
    });

    for (const item of data.items || []) {
      if (item.status?.privacyStatus !== 'public') continue;
      const rawViews = item.statistics?.viewCount;
      details.push({
        id: item.id,
        title: item.snippet?.title || 'Untitled',
        description: item.snippet?.description || '',
        publishedAt: item.snippet?.publishedAt || null,
        durationSeconds: parseIsoDuration(item.contentDetails?.duration),
        viewCount: rawViews != null && !Number.isNaN(Number(rawViews)) ? Number(rawViews) : null,
        embeddable: item.status?.embeddable !== false,
      });
    }
    process.stdout.write(`\rFetched details for ${Math.min(i + 50, videoIds.length)}/${videoIds.length} videos...`);
  }
  console.log('');
  return details;
}

async function main() {
  const { uploadsId, subscriberCount } = await getChannelInfo(config.channelHandle);
  const videoIds = await fetchPlaylistVideoIds(uploadsId, config.startVideoId);
  const candidates = await fetchVideoDetails(videoIds);

  const { schedule, descriptions, skipped } = buildSchedule({
    candidates,
    config,
    existingSchedule,
    subscriberCount,
  });
  const skippedPath = path.join(rootDir, 'scripts', 'skipped.json');
  const descriptionsPath = path.join(path.dirname(outputSchedulePath), 'descriptions.json');
  fs.mkdirSync(path.dirname(outputSchedulePath), { recursive: true });

  const tmpSchedulePath = `${outputSchedulePath}.tmp`;
  fs.writeFileSync(tmpSchedulePath, JSON.stringify(schedule, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpSchedulePath, outputSchedulePath);

  const tmpDescPath = `${descriptionsPath}.tmp`;
  fs.writeFileSync(tmpDescPath, JSON.stringify(descriptions) + '\n', 'utf8');
  fs.renameSync(tmpDescPath, descriptionsPath);

  fs.writeFileSync(skippedPath, JSON.stringify(skipped, null, 2) + '\n', 'utf8');

  const totalHours = (schedule.totalDurationSeconds / 3600).toFixed(1);
  console.log(`\nSync complete!`);
  console.log(`  Episodes in broadcast: ${schedule.totalEpisodes}`);
  console.log(`  Total loop duration:   ${totalHours} hours`);
  console.log(`  Skipped after anchor:  ${skipped.length} (review in ${path.relative(rootDir, skippedPath)})`);
  console.log(`  Written to:            ${outputSchedulePath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
