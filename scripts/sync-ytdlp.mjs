#!/usr/bin/env node
/**
 * Local fallback sync using yt-dlp (no YouTube API key needed).
 *
 * Usage:
 *   npm run sync:ytdlp
 *
 * Note: For automated GitHub Actions runs, prefer `npm run sync` (YouTube Data API v3).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchedule, writeScheduleFiles } from './lib/schedule-builder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const config = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'channel.json'), 'utf8'));
const existingSchedulePath = path.join(rootDir, 'public', 'schedule.json');
const existingSchedule = fs.existsSync(existingSchedulePath)
  ? JSON.parse(fs.readFileSync(existingSchedulePath, 'utf8'))
  : null;

const channelVideosUrl = `${config.channelUrl.replace(/\/$/, '')}/videos`;
console.log(`Fetching video list from ${channelVideosUrl} via yt-dlp...`);

const rawOutput = execFileSync(
  'yt-dlp',
  ['--flat-playlist', '--dump-json', '--no-warnings', channelVideosUrl],
  { encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 }
);

const lines = rawOutput.trim().split('\n').filter(Boolean);
const parsed = lines.map((line) => JSON.parse(line));

// YouTube /videos tab is newest -> oldest. Slice up to startVideoId, then reverse to oldest -> newest.
const anchorIdx = parsed.findIndex((item) => item.id === config.startVideoId);
if (anchorIdx === -1) {
  console.error(`Could not find startVideoId ${config.startVideoId} in ${parsed.length} fetched videos.`);
  process.exit(1);
}

const sliceNewestFirst = parsed.slice(0, anchorIdx + 1);
const sliceOldestFirst = sliceNewestFirst.reverse();

const candidates = sliceOldestFirst.map((item) => {
  let publishedAt = null;
  if (item.upload_date && /^\d{8}$/.test(item.upload_date)) {
    const y = item.upload_date.slice(0, 4);
    const m = item.upload_date.slice(4, 6);
    const d = item.upload_date.slice(6, 8);
    publishedAt = `${y}-${m}-${d}T00:00:00Z`;
  }
  return {
    id: item.id,
    title: item.title || 'Untitled',
    // Flat playlist descriptions can be truncated; pass undefined if absent so we don't falsely reject
    description: typeof item.description === 'string' && item.description.length > 0 ? item.description : undefined,
    publishedAt,
    durationSeconds: Number(item.duration || 0),
    embeddable: true,
  };
});

const { schedule, descriptions, skipped } = buildSchedule({ candidates, config, existingSchedule });
const { schedulePath, skippedPath } = writeScheduleFiles({ rootDir, schedule, descriptions, skipped });

const totalHours = (schedule.totalDurationSeconds / 3600).toFixed(1);
console.log(`\nSync complete (yt-dlp)!`);
console.log(`  Episodes in broadcast: ${schedule.totalEpisodes}`);
console.log(`  Total loop duration:   ${totalHours} hours`);
console.log(`  Skipped after anchor:  ${skipped.length} (review in ${path.relative(rootDir, skippedPath)})`);
console.log(`  Written to:            ${path.relative(rootDir, schedulePath)}`);
