export interface Episode {
  index: number;
  devlogNumber?: number | null;
  id: string;
  title: string;
  publishedAt: string | null;
  durationSeconds: number;
  startOffset: number;
}

export interface Schedule {
  channelName: string;
  channelHandle: string;
  updatedAt: string;
  epoch: string;
  totalEpisodes: number;
  totalDurationSeconds: number;
  episodes: Episode[];
}

export interface UpcomingEpisode {
  episode: Episode;
  airTime: Date;
}

export interface BroadcastPosition {
  episode: Episode;
  episodeArrayIndex: number;
  offsetSeconds: number;
  remainingSeconds: number;
  progressPercent: number;
  upcoming: UpcomingEpisode[];
}
