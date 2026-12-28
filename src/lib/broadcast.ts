import type { BroadcastPosition, Episode, Schedule, UpcomingEpisode } from '../types';

/**
 * Binary search for the episode active at `elapsedSeconds` within [0, totalDurationSeconds).
 */
function findEpisodeIndex(episodes: Episode[], elapsedSeconds: number): number {
  let low = 0;
  let high = episodes.length - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const ep = episodes[mid];
    if (elapsedSeconds < ep.startOffset) {
      high = mid - 1;
    } else if (elapsedSeconds >= ep.startOffset + ep.durationSeconds) {
      low = mid + 1;
    } else {
      return mid;
    }
  }
  return 0;
}

export function getBroadcastPosition(
  schedule: Schedule,
  nowMs: number = Date.now(),
  upcomingCount: number = 8
): BroadcastPosition | null {
  if (!schedule.episodes.length || schedule.totalDurationSeconds <= 0) {
    return null;
  }

  const epochMs = Date.parse(schedule.epoch);
  const elapsedTotalSec = (nowMs - epochMs) / 1000;
  const total = schedule.totalDurationSeconds;
  const cycleElapsed = ((elapsedTotalSec % total) + total) % total;

  const idx = findEpisodeIndex(schedule.episodes, cycleElapsed);
  const episode = schedule.episodes[idx];
  const offsetSeconds = Math.max(0, Math.min(episode.durationSeconds - 1, Math.floor(cycleElapsed - episode.startOffset)));
  const remainingSeconds = Math.max(0, episode.durationSeconds - offsetSeconds);
  const progressPercent = Math.min(100, Math.max(0, (offsetSeconds / episode.durationSeconds) * 100));

  const upcoming: UpcomingEpisode[] = [];
  let cursorMs = nowMs + remainingSeconds * 1000;
  const count = Math.min(upcomingCount, Math.max(0, schedule.episodes.length - 1));

  for (let i = 1; i <= count; i++) {
    const nextEp = schedule.episodes[(idx + i) % schedule.episodes.length];
    upcoming.push({
      episode: nextEp,
      airTime: new Date(cursorMs),
    });
    cursorMs += nextEp.durationSeconds * 1000;
  }

  return {
    episode,
    episodeArrayIndex: idx,
    offsetSeconds,
    remainingSeconds,
    progressPercent,
    upcoming,
  };
}

export function formatTimecode(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatLocalTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatTotalHours(totalSeconds: number): string {
  const hours = totalSeconds / 3600;
  if (hours >= 24) {
    const days = (hours / 24).toFixed(1);
    return `${Math.round(hours)}h (${days} days)`;
  }
  return `${hours.toFixed(1)}h`;
}

export function getYouTubeUrl(videoId: string, startSeconds?: number): string {
  const base = `https://youtu.be/${encodeURIComponent(videoId)}`;
  if (startSeconds && startSeconds > 5) {
    return `${base}?t=${Math.floor(startSeconds)}`;
  }
  return base;
}

export function extractDevlogNumber(title: string): string | null {
  const match = title.match(/#(\d+)/);
  return match ? match[1] : null;
}

export function formatDisplayTitle(title: string): string {
  return title.replace(/\s*[-–—]\s*Love2d(?:\s*\+.*)?$/i, '').trim();
}

export function formatCompactCount(count: number): string {
  if (count >= 1_000_000) {
    const m = count / 1_000_000;
    return `${m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (count >= 1_000) {
    const k = count / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return count.toLocaleString();
}
