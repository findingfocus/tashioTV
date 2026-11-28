import fs from 'node:fs';
import path from 'node:path';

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
 * Filters candidate videos starting from config.startVideoId and builds
 * a deterministic broadcast schedule while preserving live playback continuity.
 */
export function buildSchedule({ candidates, config, existingSchedule }) {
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

  // Sort chronologically oldest -> newest
  eligible.sort((a, b) => {
    if (a.publishedAt && b.publishedAt) {
      const diff = Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
      if (diff !== 0) return diff;
    }
    if (a.id === config.startVideoId) return -1;
    if (b.id === config.startVideoId) return 1;
    return 0;
  });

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

  // Build cumulative offsets
  let cursor = 0;
  const episodes = kept.map((v, idx) => {
    const ep = {
      index: idx + 1,
      id: v.id,
      title: v.title,
      publishedAt: v.publishedAt || null,
      durationSeconds: Math.round(v.durationSeconds),
      startOffset: cursor,
    };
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
    updatedAt: new Date().toISOString(),
    epoch: epochIso,
    totalEpisodes: episodes.length,
    totalDurationSeconds,
    episodes,
  };

  return { schedule, skipped };
}

export function writeScheduleFiles({ rootDir, schedule, skipped }) {
  const schedulePath = path.join(rootDir, 'public', 'schedule.json');
  const skippedPath = path.join(rootDir, 'scripts', 'skipped.json');

  fs.mkdirSync(path.dirname(schedulePath), { recursive: true });
  fs.writeFileSync(schedulePath, JSON.stringify(schedule, null, 2) + '\n', 'utf8');
  fs.writeFileSync(skippedPath, JSON.stringify(skipped, null, 2) + '\n', 'utf8');

  return { schedulePath, skippedPath };
}
