import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AboutModal } from './components/AboutModal';
import { ChatPanel } from './components/ChatPanel';
import { EpisodeModal, loadDescriptions, type EpisodeModalTarget } from './components/EpisodeModal';
import { GuideModal } from './components/GuideModal';
import { loadYouTubeIframeAPI, YouTubePlayer } from './components/YouTubePlayer';
import {
  extractDevlogNumber,
  formatCompactCount,
  formatDisplayTitle,
  formatLocalTime,
  formatTimecode,
  formatTotalHours,
  getBroadcastPosition,
  getYouTubeUrl,
} from './lib/broadcast';
import type { BroadcastPosition, ChatMessage, Episode, Schedule, UpcomingEpisode } from './types';

const VOLUME_STORAGE_KEY = 'tashiotv.volume';
const VIEWER_ID_STORAGE_KEY = 'tashiotv.viewerId';
const CHAT_OPEN_STORAGE_KEY = 'tashiotv.chatOpen';
const FS_HUD_HIDE_MS = 1500;

function readInitialChatOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(CHAT_OPEN_STORAGE_KEY);
    if (raw === '0') return false;
  } catch {
    // Ignore storage access errors
  }
  return true;
}

function getViewerClientId(): string {
  try {
    const existing = window.localStorage.getItem(VIEWER_ID_STORAGE_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(VIEWER_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function readStoredVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
        return Math.round(parsed);
      }
    }
  } catch {
    // Ignore storage access errors (private mode / sandboxed iframe)
  }
  return 80;
}

const UpNextSection = memo(function UpNextSection({
  upcoming,
  clockMs,
  onSelectEpisode,
}: {
  upcoming: UpcomingEpisode[];
  clockMs: number;
  onSelectEpisode: (item: UpcomingEpisode) => void;
}) {
  return (
    <section className="guide-section">
      <div className="guide-header">
        <h2>Up Next</h2>
        <span className="mono guide-clock">Local Time: {formatLocalTime(new Date(clockMs))}</span>
      </div>

      {upcoming.length === 0 ? (
        <p className="glass-card guide-empty">
          Only 1 episode loaded right now. Run <code>npm run sync</code> to pull all devlogs from YouTube.
        </p>
      ) : (
        <div className="up-next-grid">
          {upcoming.map((item, idx) => {
            const { episode, airTime } = item;
            return (
              <button
                key={`${episode.id}-${idx}`}
                type="button"
                onClick={() => onSelectEpisode(item)}
                className="glass-card up-next-card"
              >
                <div className="up-next-top">
                  <span className="air-time">{formatLocalTime(airTime)}</span>
                  <span className="mono ep-len">{formatTimecode(episode.durationSeconds)}</span>
                </div>
                <div className="up-next-title">{formatDisplayTitle(episode.title)}</div>
                <div className="up-next-foot">
                  <span className="mono">
                    Tashio Ep {episode.index}
                    {episode.viewCount != null ? ` • ${formatCompactCount(episode.viewCount)} views` : ''}
                  </span>
                  <span className="open-hint">Details</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
});

export function App() {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewerCount, setViewerCount] = useState<number | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [showChat, setShowChat] = useState<boolean>(readInitialChatOpen);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const clientIdRef = useRef<string>(getViewerClientId());
  const showChatRef = useRef(showChat);
  showChatRef.current = showChat;

  // Playback state
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState<number>(readStoredVolume);
  const [playerReady, setPlayerReady] = useState(false);
  const [showLogoShield, setShowLogoShield] = useState(true);
  const [showBumper, setShowBumper] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [selectedModalEpisode, setSelectedModalEpisode] = useState<EpisodeModalTarget | null>(null);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fsHudVisible, setFsHudVisible] = useState(true);

  // Active video loaded in the player
  const [activeEpisodeIdx, setActiveEpisodeIdx] = useState<number>(0);
  const [activeStartSeconds, setActiveStartSeconds] = useState<number>(0);
  const [loadNonce, setLoadNonce] = useState<number>(0);
  const [playerSeconds, setPlayerSeconds] = useState<number>(0);

  // Clock tick for Local Time & Up Next air times (updates every 15s + on episode transitions)
  const [clockMs, setClockMs] = useState<number>(() => Date.now());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bumperTimerRef = useRef<number | null>(null);
  const logoShieldTimerRef = useRef<number | null>(null);
  const fsHudTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const consecutiveErrorsRef = useRef<number>(0);
  const playerSecondsRef = useRef<number>(0);
  playerSecondsRef.current = playerSeconds;

  // Load schedule.json and warm up YouTube IFrame API in parallel
  useEffect(() => {
    void loadYouTubeIframeAPI();

    fetch('./schedule.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load schedule (${res.status})`);
        return res.json() as Promise<Schedule>;
      })
      .then((data) => {
        const now = Date.now();
        setSchedule(data);
        setClockMs(now);
        const pos = getBroadcastPosition(data, now);
        if (pos) {
          setActiveEpisodeIdx(pos.episodeArrayIndex);
          setActiveStartSeconds(pos.offsetSeconds);
          setPlayerSeconds(pos.offsetSeconds);
        }
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : 'Unable to load broadcast schedule.');
      });
  }, []);

  // Persist chat panel open/hidden preference
  useEffect(() => {
    try {
      window.localStorage.setItem(CHAT_OPEN_STORAGE_KEY, showChat ? '1' : '0');
    } catch {
      // Ignore storage write errors
    }
  }, [showChat]);

  // Persist volume preference
  useEffect(() => {
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
      // Ignore storage write errors
    }
  }, [volume]);

  // Subscribe to live viewer count & chat events via SSE
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(`./api/viewers?id=${encodeURIComponent(clientIdRef.current)}`);
    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { count?: unknown };
        if (typeof data.count === 'number' && Number.isFinite(data.count) && data.count >= 1) {
          setViewerCount(data.count);
        }
      } catch {
        // Ignore malformed payloads
      }
    };
    es.addEventListener('chat_history', (event) => {
      try {
        const history = JSON.parse((event as MessageEvent).data) as ChatMessage[];
        if (Array.isArray(history)) {
          setChatMessages(history);
        }
      } catch {
        // Ignore malformed payloads
      }
    });
    es.addEventListener('chat_message', (event) => {
      try {
        const msg = JSON.parse((event as MessageEvent).data) as ChatMessage;
        if (msg && typeof msg.id === 'string') {
          setChatMessages((prev) => [...prev.slice(-59), msg]);
          if (!showChatRef.current) {
            setUnreadChatCount((n) => n + 1);
          }
        }
      } catch {
        // Ignore malformed payloads
      }
    });
    es.addEventListener('chat_delete', (event) => {
      try {
        const { id } = JSON.parse((event as MessageEvent).data) as { id?: string };
        if (id) {
          setChatMessages((prev) => prev.filter((m) => m.id !== id));
        }
      } catch {
        // Ignore malformed payloads
      }
    });
    es.addEventListener('chat_clear', () => {
      setChatMessages([]);
      setUnreadChatCount(0);
    });
    return () => {
      es.close();
    };
  }, []);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (bumperTimerRef.current) window.clearTimeout(bumperTimerRef.current);
      if (logoShieldTimerRef.current) window.clearTimeout(logoShieldTimerRef.current);
      if (fsHudTimerRef.current) window.clearTimeout(fsHudTimerRef.current);
      if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  // Tick clock every 15s (displayed times are HH:MM)
  useEffect(() => {
    const id = window.setInterval(() => setClockMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const broadcast: BroadcastPosition | null = useMemo(() => {
    if (!schedule) return null;
    return getBroadcastPosition(schedule, clockMs, 8);
  }, [schedule, clockMs]);

  const activeEpisode = schedule?.episodes[activeEpisodeIdx] ?? broadcast?.episode ?? null;

  const triggerBumper = useCallback(() => {
    if (bumperTimerRef.current) window.clearTimeout(bumperTimerRef.current);
    if (logoShieldTimerRef.current) window.clearTimeout(logoShieldTimerRef.current);
    setShowBumper(true);
    setShowLogoShield(true);
    bumperTimerRef.current = window.setTimeout(() => {
      setShowBumper(false);
    }, 600);
    logoShieldTimerRef.current = window.setTimeout(() => {
      setShowLogoShield(false);
    }, 6500);
  }, []);

  // Snap playback to live broadcast schedule (used on tab wake / reconnect)
  const resyncToLive = useCallback(
    (forceReload = false) => {
      if (!schedule || schedule.episodes.length === 0) return;
      const now = Date.now();
      setClockMs(now);
      const pos = getBroadcastPosition(schedule, now);
      if (!pos) return;

      const episodeChanged = pos.episodeArrayIndex !== activeEpisodeIdx;
      const drifted = Math.abs(pos.offsetSeconds - playerSecondsRef.current) > 12;

      if (forceReload || episodeChanged || drifted) {
        if (episodeChanged) triggerBumper();
        setActiveEpisodeIdx(pos.episodeArrayIndex);
        setActiveStartSeconds(pos.offsetSeconds);
        setPlayerSeconds(pos.offsetSeconds);
        setLoadNonce((n) => n + 1);
      }
    },
    [schedule, activeEpisodeIdx, triggerBumper]
  );

  // Resync when returning from a background tab, mobile screen lock, or offline state
  useEffect(() => {
    if (!schedule) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        resyncToLive(false);
      }
    };
    const handleOnline = () => {
      consecutiveErrorsRef.current = 0;
      resyncToLive(true);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [schedule, resyncToLive]);

  // Advance to next episode when current finishes
  const advanceEpisode = useCallback(() => {
    if (!schedule || schedule.episodes.length === 0) return;
    if (errorTimerRef.current) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    triggerBumper();
    const nextIdx = (activeEpisodeIdx + 1) % schedule.episodes.length;
    setActiveEpisodeIdx(nextIdx);
    setActiveStartSeconds(0);
    setPlayerSeconds(0);
    setClockMs(Date.now());
    setLoadNonce((n) => n + 1);
  }, [schedule, activeEpisodeIdx, triggerBumper]);

  // Backoff on video errors so offline/outage conditions don't spin rapidly through episodes
  const handleVideoError = useCallback(() => {
    if (!schedule || schedule.episodes.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      // Wait for the 'online' listener to resync
      return;
    }
    consecutiveErrorsRef.current += 1;
    const delayMs = Math.min(1000 * 2 ** (consecutiveErrorsRef.current - 1), 15_000);
    if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      errorTimerRef.current = null;
      advanceEpisode();
    }, delayMs);
  }, [schedule, advanceEpisode]);

  const handlePlayerReady = useCallback(() => {
    setPlayerReady(true);
    // Warm up descriptions.json in the background once video is playing so Up Next modals open instantly
    void loadDescriptions();
  }, []);

  const handleHudClear = useCallback(() => {
    setShowLogoShield(false);
  }, []);

  const handleTimeUpdate = useCallback((seconds: number) => {
    if (seconds > 0 && consecutiveErrorsRef.current > 0) {
      consecutiveErrorsRef.current = 0;
    }
    setPlayerSeconds(seconds);
  }, []);

  const handleTuneInAudio = useCallback(() => {
    setMuted(false);
  }, []);

  const handleCloseGuideModal = useCallback(() => {
    setShowGuideModal(false);
  }, []);

  const handleCloseAboutModal = useCallback(() => {
    setShowAboutModal(false);
  }, []);

  const handleToggleChat = useCallback(() => {
    setShowChat((open) => {
      const next = !open;
      if (next) setUnreadChatCount(0);
      return next;
    });
  }, []);

  const handleCloseChat = useCallback(() => {
    setShowChat(false);
  }, []);

  const handleCloseEpisodeModal = useCallback(() => {
    setSelectedModalEpisode(null);
  }, []);

  const handleSelectGuideEpisode = useCallback(
    (episode: Episode) => {
      const isLive = activeEpisode?.id === episode.id;
      setSelectedModalEpisode({
        episode,
        isLive,
        startSeconds: isLive ? Math.floor(playerSecondsRef.current) : undefined,
      });
    },
    [activeEpisode?.id]
  );

  const showFsHudTemporarily = useCallback(() => {
    if (fsHudTimerRef.current) window.clearTimeout(fsHudTimerRef.current);
    setFsHudVisible(true);
    fsHudTimerRef.current = window.setTimeout(() => {
      setFsHudVisible(false);
    }, FS_HUD_HIDE_MS);
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    const el = stageRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    if (!el) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    const orientation = screen.orientation as (ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
      unlock?: () => void;
    }) | undefined;

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      try {
        orientation?.unlock?.();
      } catch {
        // Ignore unsupported orientation unlock
      }
      (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      return;
    }

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }

    // Try native Fullscreen API (Desktop + Android); lock landscape on mobile where supported;
    // fall back to viewport fullscreen on iOS Safari
    const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
    if (typeof req === 'function') {
      try {
        const result = req.call(el);
        if (result && typeof (result as Promise<void>).then === 'function') {
          (result as Promise<void>)
            .then(() => {
              if (window.matchMedia('(pointer: coarse)').matches) {
                orientation?.lock?.('landscape')?.catch(() => {});
              }
            })
            .catch(() => setPseudoFullscreen(true));
        }
      } catch {
        setPseudoFullscreen(true);
      }
    } else {
      setPseudoFullscreen(true);
    }
  }, [pseudoFullscreen]);

  // Track native fullscreen state & unlock orientation on exit
  useEffect(() => {
    const onFullscreenChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      setNativeFullscreen(active);
      if (!active) {
        try {
          (screen.orientation as (ScreenOrientation & { unlock?: () => void }) | undefined)?.unlock?.();
        } catch {
          // Ignore unsupported orientation unlock
        }
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, []);

  // Lock body scroll & support Escape key when in mobile pseudo-fullscreen
  useEffect(() => {
    if (!pseudoFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPseudoFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pseudoFullscreen]);

  const isAnyFullscreen = pseudoFullscreen || nativeFullscreen;

  // Auto-hide fullscreen HUD (Exit button + devlog OSD) after inactivity on both desktop & mobile
  useEffect(() => {
    if (!isAnyFullscreen) {
      if (fsHudTimerRef.current) window.clearTimeout(fsHudTimerRef.current);
      setFsHudVisible(true);
      return;
    }
    showFsHudTemporarily();
    return () => {
      if (fsHudTimerRef.current) window.clearTimeout(fsHudTimerRef.current);
    };
  }, [isAnyFullscreen, showFsHudTemporarily]);

  if (loadError) {
    return (
      <div className="app-shell">
        <div className="bg-backdrop" aria-hidden="true">
          <img src="./volcano.webp" alt="" className="bg-image" />
          <div className="bg-gradient" />
        </div>
        <div className="error-screen">
          <div className="glass-card error-card">
            <h1>TashioTV — Signal Lost</h1>
            <p>{loadError}</p>
          </div>
        </div>
      </div>
    );
  }

  const isLoaded = Boolean(schedule && activeEpisode && broadcast);
  const devlogNum = activeEpisode
    ? activeEpisode.devlogNumber != null
      ? String(activeEpisode.devlogNumber)
      : extractDevlogNumber(activeEpisode.title)
    : null;
  const displayElapsed = activeEpisode
    ? Math.min(activeEpisode.durationSeconds, Math.max(0, Math.floor(playerSeconds)))
    : 0;
  const displayProgress = activeEpisode
    ? Math.min(100, (displayElapsed / activeEpisode.durationSeconds) * 100)
    : 0;
  const watchOnYouTubeUrl = activeEpisode
    ? getYouTubeUrl(activeEpisode.id, displayElapsed)
    : 'https://www.youtube.com/@findingfocus';
  const activePublishedDate = (() => {
    if (activeEpisode?.recordedDate) {
      const [y, m, d] = activeEpisode.recordedDate.split('-').map(Number);
      if (y && m && d) return new Date(y, m - 1, d).toLocaleDateString();
    }
    return activeEpisode?.publishedAt
      ? new Date(activeEpisode.publishedAt).toLocaleDateString()
      : null;
  })();

  return (
    <div className={`app-shell ${pseudoFullscreen ? 'is-pseudo-fullscreen-active' : ''}`}>
      {/* Shared tashio.dev volcano + purple gradient backdrop */}
      <div className="bg-backdrop" aria-hidden="true">
        <img src="./volcano.webp" alt="" className="bg-image" />
        <div className="bg-gradient" />
      </div>

      {/* Top "Tune In with Audio" Banner */}
      {muted && (
        <div className="audio-banner" role="region" aria-label="Audio controls">
          <div className="audio-banner-inner">
            <span className="audio-banner-text">
              <strong>TashioTV is playing</strong> — browser autoplay starts muted
            </span>
            <button type="button" className="tune-in-btn" onClick={handleTuneInAudio}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
              Tune In with Audio
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="site-header">
        <div className="brand">
          <a
            href="https://tashio.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="logo-link"
            title="Tashio Tempo - Official Website"
          >
            <img src="./tashiotempologo.webp" alt="Tashio Tempo" className="brand-logo" />
          </a>

          <div className="episode-pills">
            {(!isLoaded || devlogNum) && (
              <span className="pill pill-devlog">
                {isLoaded && devlogNum ? `DEVLOG #${devlogNum}` : 'DEVLOG #---'}
              </span>
            )}
            <span className="pill pill-tashio">
              {isLoaded && activeEpisode && schedule
                ? `TASHIO EP ${activeEpisode.index} / ${schedule.totalEpisodes}`
                : 'TASHIO EP --- / ---'}
            </span>
          </div>
        </div>

        <div className="header-meta">
          <span className="meta-stat">
            {schedule
              ? `${schedule.totalEpisodes} devlogs • ${formatTotalHours(schedule.totalDurationSeconds)} loop${
                  schedule.subscriberCount != null
                    ? ` • ${formatCompactCount(schedule.subscriberCount)} subscribers`
                    : ''
                }`
              : '24/7 Devlog Broadcast'}
          </span>
          <div className="header-actions">
            <button
              type="button"
              className="ghost-btn about-btn"
              onClick={() => setShowAboutModal(true)}
            >
              <span className="btn-label-long">What is Tashio Tempo?</span>
              <span className="btn-label-short">About</span>
            </button>
            <a
              href={`https://www.youtube.com/${schedule?.channelHandle || '@findingfocus'}?sub_confirmation=1`}
              target="_blank"
              rel="noopener noreferrer"
              className="yt-link-btn"
              title="Subscribe on YouTube"
            >
              Subscribe
            </a>
            <button
              type="button"
              className="ghost-btn"
              disabled={!schedule}
              onClick={() => setShowGuideModal(true)}
            >
              <span className="btn-label-long">Episode Guide</span>
              <span className="btn-label-short">Episodes</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Broadcast Stage */}
      <main className="main-content">
        <section className={`glass-card tv-section ${pseudoFullscreen ? 'has-pseudo-fullscreen' : ''}`}>
          <div
            className={`tv-stage ${pseudoFullscreen ? 'is-pseudo-fullscreen' : ''} ${isAnyFullscreen ? 'is-fullscreen' : ''}`}
            ref={stageRef}
            onMouseMove={() => {
              if (isAnyFullscreen) showFsHudTemporarily();
            }}
          >
            {activeEpisode && (
              <YouTubePlayer
                videoId={activeEpisode.id}
                startSeconds={activeStartSeconds}
                loadNonce={loadNonce}
                muted={muted}
                volume={volume}
                onVideoEnded={advanceEpisode}
                onVideoError={handleVideoError}
                onReady={handlePlayerReady}
                onHudClear={handleHudClear}
                onTimeUpdate={handleTimeUpdate}
              />
            )}

            {/* Strict cable shield: prevents pausing/scrubbing; clicking/tapping unmutes if muted or reveals fullscreen HUD */}
            <div
              className={`cable-shield ${muted ? 'is-muted' : ''}`}
              onClick={() => {
                if (muted) setMuted(false);
                if (isAnyFullscreen) showFsHudTemporarily();
              }}
              title={muted ? 'Click to unmute TashioTV' : 'TashioTV 24/7 Devlog Broadcast'}
            />

            {/* Exit button for fullscreen (auto-hides with devlog OSD; mouse move on desktop or tap on mobile reveals) */}
            {isAnyFullscreen && (
              <button
                type="button"
                className={`exit-fs-btn ${fsHudVisible ? 'is-visible' : ''}`}
                onClick={handleToggleFullscreen}
                aria-label="Exit fullscreen"
              >
                ✕ Exit
              </button>
            )}

            {/* Episode bug in top-right (click to toggle episode details modal outside fullscreen) */}
            {activeEpisode && (
              <button
                type="button"
                className={`osd-bug ${fsHudVisible ? 'is-visible' : ''}`}
                onClick={() => {
                  const doc = document as Document & { webkitFullscreenElement?: Element | null };
                  if (pseudoFullscreen || doc.fullscreenElement || doc.webkitFullscreenElement) return;
                  setSelectedModalEpisode((prev) =>
                    prev?.isLive && prev.episode.id === activeEpisode.id
                      ? null
                      : { episode: activeEpisode, isLive: true, startSeconds: displayElapsed }
                  );
                }}
                title="View episode details"
                aria-label="View current episode details"
              >
                {devlogNum && <span className="osd-primary">DEVLOG #{devlogNum}</span>}
                <span className="osd-secondary">TASHIO EP {activeEpisode.index}</span>
              </button>
            )}

            {/* Cinematic intro overlay: purple backdrop + blur fade smoothly together on play; logo + episode text fade as YouTube's pause icon leaves */}
            <div className="bumper-stage" aria-hidden={!(showBumper || !playerReady || showLogoShield)}>
              <div
                className={`bumper-backdrop ${
                  showBumper || !playerReady ? 'is-full' : 'is-fading'
                }`}
              />
              <div className={`bumper-logo-wrap ${showBumper || !playerReady || showLogoShield ? 'is-visible' : ''}`}>
                <img src="./tashiotempologo.webp" alt="TashioTV" className="bumper-logo" />
              </div>
              <div className={`bumper-text ${showBumper || !playerReady || showLogoShield ? 'is-visible' : ''}`}>
                <div className="bumper-eyebrow">
                  {activeEpisode
                    ? devlogNum
                      ? `DEVLOG #${devlogNum}`
                      : `EPISODE ${activeEpisode.index}`
                    : '24/7 BROADCAST'}
                </div>
                <div className="bumper-title">
                  {activeEpisode ? formatDisplayTitle(activeEpisode.title) : 'Tuning TashioTV...'}
                </div>
              </div>
            </div>
          </div>

          {/* Read-only Broadcast Progress Bar */}
          <div className="progress-track" aria-label="Episode progress">
            <div className="progress-fill" style={{ width: `${displayProgress}%` }} />
          </div>

          {/* Broadcast Info & Control Bar */}
          <div className="control-bar">
            <div className="now-playing">
              <div className="now-playing-kicker">
                {viewerCount !== null && (
                  <>
                    <span className="viewer-badge mono" title="Currently tuned in to TashioTV">
                      <span className="viewer-dot" aria-hidden="true" />
                      {viewerCount.toLocaleString()} watching
                    </span>
                    <span className="dot-sep">•</span>
                  </>
                )}
                {activeEpisode && schedule ? (
                  <>
                    <span className="mono kicker-highlight">
                      Tashio Ep {activeEpisode.index} / {schedule.totalEpisodes}
                    </span>
                    <span className="dot-sep">•</span>
                    <span className="mono">
                      {formatTimecode(displayElapsed)} / {formatTimecode(activeEpisode.durationSeconds)}
                    </span>
                    {activePublishedDate && (
                      <>
                        <span className="dot-sep">•</span>
                        <span>{activePublishedDate}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span className="mono">Tuning broadcast schedule...</span>
                )}
              </div>
              <h1 className="episode-title">
                {activeEpisode ? formatDisplayTitle(activeEpisode.title) : 'TashioTV — 24/7 Tashio Tempo Devlogs'}
              </h1>
            </div>

            <div className="controls-right">
              {/* Mute / Volume */}
              <div className="volume-group">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  title={muted ? 'Unmute' : 'Mute'}
                >
                  {muted || volume === 0 ? (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <line x1="23" y1="9" x2="17" y2="15" />
                      <line x1="17" y1="9" x2="23" y2="15" />
                    </svg>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                    </svg>
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setVolume(next);
                    if (next > 0 && muted) setMuted(false);
                    if (next === 0 && !muted) setMuted(true);
                  }}
                  aria-label="Volume"
                  className="volume-slider"
                />
              </div>

              <button
                type="button"
                className={`ghost-btn chat-toggle-btn ${showChat ? 'is-active' : ''}`}
                onClick={handleToggleChat}
                aria-expanded={showChat}
                title={showChat ? 'Hide chat' : 'Open channel chat'}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                Chat
                {!showChat && unreadChatCount > 0 && (
                  <span className="chat-unread-badge mono">
                    {unreadChatCount > 99 ? '99+' : unreadChatCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                className="ghost-btn"
                onClick={handleToggleFullscreen}
                aria-label="Toggle fullscreen"
                title="Fullscreen"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
                Fullscreen
              </button>

              <a
                href={watchOnYouTubeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="yt-link-btn"
              >
                Watch on YouTube
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </a>
            </div>
          </div>
        </section>

        {/* Collapsible Live Channel Chat */}
        {showChat && (
          <ChatPanel
            messages={chatMessages}
            clientId={clientIdRef.current}
            viewerCount={viewerCount}
            onClose={handleCloseChat}
          />
        )}

        {/* Up Next TV Guide Strip */}
        {broadcast && (
          <UpNextSection
            upcoming={broadcast.upcoming}
            clockMs={clockMs}
            onSelectEpisode={setSelectedModalEpisode}
          />
        )}
      </main>

      {/* Social links matching tashio.dev */}
      <div className="social-bar">
        <div className="social-bar-inner">
          <a
            href="https://www.youtube.com/findingfocus"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="YouTube Profile"
            className="social-link social-youtube"
          >
            <svg className="social-icon" viewBox="0 0 24 24">
              <path d="M8.051 1.999h.089c.822.003 4.987.033 6.11.335a2.01 2.01 0 0 1 1.415 1.42c.101.38.172.883.22 1.402l.01.104.022.26.008.104c.065.914.073 1.77.074 1.957v.075c-.001.194-.01 1.108-.082 2.06l-.008.105-.009.104c-.05.572-.124 1.14-.235 1.558a2.01 2.01 0 0 1-1.415 1.42c-1.16.312-5.569.334-6.18.335h-.142c-.309 0-1.587-.006-2.927-.052l-.17-.006-.087-.004-.171-.007-.171-.007c-1.11-.049-2.167-.128-2.654-.26a2.01 2.01 0 0 1-1.415-1.419c-.111-.417-.185-.986-.235-1.558L.09 9.82l-.008-.104A31 31 0 0 1 0 7.68v-.123c.002-.215.01-.958.064-1.778l.007-.103.003-.052.008-.104.022-.26.01-.104c.048-.519.119-1.023.22-1.402a2.01 2.01 0 0 1 1.415-1.42c.487-.13 1.544-.21 2.654-.26l.17-.007.172-.006.086-.003.171-.007A100 100 0 0 1 7.858 2zM6.4 5.209v4.818l4.157-2.408z" />
            </svg>
          </a>
          <a
            href="https://www.github.com/findingfocus"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub Profile"
            className="social-link social-github"
          >
            <svg className="social-icon" viewBox="0 0 24 24">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
            </svg>
          </a>
          <a
            href="https://www.twitch.tv/findingfocusdev"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Twitch Profile"
            className="social-link social-twitch"
          >
            <svg className="social-icon" viewBox="0 0 24 24">
              <path d="M3.857 0 1 2.857v10.286h3.429V16l2.857-2.857H9.57L14.714 8V0zm9.714 7.429-2.285 2.285H9l-2 2v-2H4.429V1.143h9.142z" />
              <path d="M11.857 3.143h-1.143V6.57h1.143zm-3.143 0H7.571V6.57h1.143z" />
            </svg>
          </a>
          <a
            href="https://store.steampowered.com/app/4316650"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Steam Page"
            className="social-link social-steam"
          >
            <svg className="social-icon" viewBox="0 0 24 24">
              <path d="M.329 10.333A8.01 8.01 0 0 0 7.99 16C12.414 16 16 12.418 16 8s-3.586-8-8.009-8A8.006 8.006 0 0 0 0 7.468l.003.006 4.304 1.769A2.2 2.2 0 0 1 5.62 8.88l1.96-2.844-.001-.04a3.046 3.046 0 0 1 3.042-3.043 3.046 3.046 0 0 1 3.042 3.043 3.047 3.047 0 0 1-3.111 3.044l-2.804 2a2.223 2.223 0 0 1-3.075 2.11 2.22 2.22 0 0 1-1.312-1.568L.33 10.333Z" />
              <path d="M4.868 12.683a1.715 1.715 0 0 0 1.318-3.165 1.7 1.7 0 0 0-1.263-.02l1.023.424a1.261 1.261 0 1 1-.97 2.33l-.99-.41a1.7 1.7 0 0 0 .882.84Zm3.726-6.687a2.03 2.03 0 0 0 2.027 2.029 2.03 2.03 0 0 0 2.027-2.029 2.03 2.03 0 0 0-2.027-2.027 2.03 2.03 0 0 0-2.027 2.027m2.03-1.527a1.524 1.524 0 1 1-.002 3.048 1.524 1.524 0 0 1 .002-3.048" />
            </svg>
          </a>
        </div>
      </div>

      {/* Footer matching tashio.dev */}
      <footer className="site-footer">
        <p>© 2026 Finding Focus Productions</p>
      </footer>

      {/* Full Schedule Modal */}
      {showGuideModal && schedule && activeEpisode && (
        <GuideModal
          schedule={schedule}
          activeEpisodeId={activeEpisode.id}
          isChildModalOpen={Boolean(selectedModalEpisode)}
          onSelectEpisode={handleSelectGuideEpisode}
          onClose={handleCloseGuideModal}
        />
      )}

      {/* Episode Preview Modal (Up Next or Currently Playing) */}
      {selectedModalEpisode && (
        <EpisodeModal
          item={selectedModalEpisode}
          onClose={handleCloseEpisodeModal}
        />
      )}

      {/* About Tashio Tempo Modal */}
      {showAboutModal && (
        <AboutModal
          schedule={schedule}
          onClose={handleCloseAboutModal}
        />
      )}
    </div>
  );
}
