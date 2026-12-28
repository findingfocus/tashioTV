export interface Episode {
  index: number;
  devlogNumber?: number | null;
  id: string;
  title: string;
  publishedAt: string | null;
  recordedDate?: string | null;
  durationSeconds: number;
  viewCount?: number | null;
  startOffset: number;
}

export interface Schedule {
  channelName: string;
  channelHandle: string;
  subscriberCount?: number | null;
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

export interface ChatMessage {
  id: string;
  name: string;
  text: string;
  ts: number;
  isDev?: boolean;
}
