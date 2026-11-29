import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
            onError?: (event: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState: {
        UNSTARTED: -1;
        ENDED: 0;
        PLAYING: 1;
        PAUSED: 2;
        BUFFERING: 3;
        CUED: 5;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YTPlayerInstance {
  loadVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  getPlayerState?: () => number;
  destroy: () => void;
}

let ytApiPromise: Promise<void> | null = null;

export function loadYouTubeIframeAPI(): Promise<void> {
  if (window.YT?.Player) {
    return Promise.resolve();
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<void>((resolve) => {
    const existingCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      existingCallback?.();
      resolve();
    };

    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

interface YouTubePlayerProps {
  videoId: string;
  startSeconds: number;
  loadNonce: number;
  muted: boolean;
  volume: number;
  onVideoEnded: () => void;
  onVideoError: () => void;
  onReady?: () => void;
  onHudClear?: () => void;
  onTimeUpdate?: (seconds: number) => void;
}

export function YouTubePlayer({
  videoId,
  startSeconds,
  loadNonce,
  muted,
  volume,
  onVideoEnded,
  onVideoError,
  onReady,
  onHudClear,
  onTimeUpdate,
}: YouTubePlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const isReadyRef = useRef(false);
  const [apiLoaded, setApiLoaded] = useState(false);

  // Keep latest callbacks & audio settings in refs to avoid recreating the YT player
  const endedRef = useRef(onVideoEnded);
  const errorRef = useRef(onVideoError);
  const readyRef = useRef(onReady);
  const hudClearRef = useRef(onHudClear);
  const timeUpdateRef = useRef(onTimeUpdate);
  const mutedRef = useRef(muted);
  const volumeRef = useRef(volume);
  endedRef.current = onVideoEnded;
  errorRef.current = onVideoError;
  readyRef.current = onReady;
  hudClearRef.current = onHudClear;
  timeUpdateRef.current = onTimeUpdate;
  mutedRef.current = muted;
  volumeRef.current = volume;

  // Initial creation
  useEffect(() => {
    let cancelled = false;
    let hudTimer: number | null = null;
    let fallbackTimer: number | null = null;
    let playingNotified = false;
    let hudCleared = false;

    const markPlaying = () => {
      if (cancelled || playingNotified) return;
      playingNotified = true;
      readyRef.current?.();
      if (!hudCleared && !hudTimer) {
        hudTimer = window.setTimeout(() => {
          if (cancelled || hudCleared) return;
          hudCleared = true;
          if (fallbackTimer) {
            window.clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          hudClearRef.current?.();
        }, 4600);
      }
    };

    const markFallbackClear = () => {
      if (cancelled) return;
      if (!playingNotified) {
        playingNotified = true;
        readyRef.current?.();
      }
      if (!hudCleared) {
        hudCleared = true;
        hudClearRef.current?.();
      }
    };

    loadYouTubeIframeAPI().then(() => {
      if (cancelled || !containerRef.current || !window.YT?.Player) return;
      setApiLoaded(true);

      const playerEl = document.createElement('div');
      containerRef.current.innerHTML = '';
      containerRef.current.appendChild(playerEl);

      playerRef.current = new window.YT.Player(playerEl, {
        videoId,
        playerVars: {
          autoplay: 1,
          mute: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          rel: 0,
          iv_load_policy: 3,
          playsinline: 1,
          start: Math.floor(startSeconds),
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            isReadyRef.current = true;
            if (mutedRef.current) {
              // Avoid calling setVolume() while muted — it can unmute and trip autoplay blocking
              if (!event.target.isMuted?.()) {
                event.target.mute();
              }
            } else {
              event.target.setVolume(volumeRef.current);
              event.target.unMute();
            }

            const state = event.target.getPlayerState?.();
            if (window.YT && state === window.YT.PlayerState.PLAYING) {
              markPlaying();
            } else {
              event.target.playVideo();
            }

            // Safety fallback in case autoplay is blocked by browser policy
            fallbackTimer = window.setTimeout(markFallbackClear, 7500);
          },
          onStateChange: (event) => {
            if (!window.YT) return;
            if (event.data === window.YT.PlayerState.PLAYING) {
              // Fade title card immediately; linger center logo until YouTube's pause icon fades
              markPlaying();
            } else if (event.data === window.YT.PlayerState.PAUSED) {
              // Strict cable mode: never stay paused showing YouTube's pause UI
              event.target.playVideo();
            } else if (event.data === window.YT.PlayerState.ENDED) {
              endedRef.current();
            }
          },
          onError: () => {
            errorRef.current();
          },
        },
      });
    });

    return () => {
      cancelled = true;
      if (hudTimer) window.clearTimeout(hudTimer);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      isReadyRef.current = false;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
    // Intentionally mount once; subsequent video loads happen via loadVideoById
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load new video or resync when videoId / loadNonce changes
  const firstLoadRef = useRef(true);
  useEffect(() => {
    if (firstLoadRef.current) {
      firstLoadRef.current = false;
      return;
    }
    if (!isReadyRef.current || !playerRef.current) return;
    playerRef.current.loadVideoById({
      videoId,
      startSeconds: Math.floor(startSeconds),
    });
  }, [videoId, startSeconds, loadNonce]);

  // Sync mute & volume
  useEffect(() => {
    if (!isReadyRef.current || !playerRef.current) return;
    if (muted) {
      playerRef.current.mute();
    } else {
      playerRef.current.setVolume(volume);
      playerRef.current.unMute();
      playerRef.current.playVideo();
    }
  }, [muted, volume]);

  // Report current playback time once per second (only when integer second changes)
  const lastReportedSecRef = useRef<number>(-1);
  useEffect(() => {
    if (!apiLoaded) return;
    const id = window.setInterval(() => {
      if (isReadyRef.current && playerRef.current) {
        const t = playerRef.current.getCurrentTime?.();
        if (typeof t === 'number' && !Number.isNaN(t)) {
          const floored = Math.floor(t);
          if (floored !== lastReportedSecRef.current) {
            lastReportedSecRef.current = floored;
            timeUpdateRef.current?.(floored);
          }
        }
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [apiLoaded]);

  return <div ref={containerRef} className="yt-iframe-host" />;
}
