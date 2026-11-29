import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EpisodeModal, loadDescriptions } from './components/EpisodeModal';
import { GuideModal } from './components/GuideModal';
import { loadYouTubeIframeAPI, YouTubePlayer } from './components/YouTubePlayer';
import {
  extractDevlogNumber,
  formatCompactCount,
  formatLocalTime,
  formatTimecode,
  getBroadcastPosition,
  getYouTubeUrl,
} from './lib/broadcast';
import type { BroadcastPosition, Schedule, UpcomingEpisode } from './types';

const VOLUME_STORAGE_KEY = 'tashiotv.volume';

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
                <div className="up-next-title">{episode.title}</div>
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

  // Playback state
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState<number>(readStoredVolume);
  const [playerReady, setPlayerReady] = useState(false);
  const [showLogoShield, setShowLogoShield] = useState(true);
  const [showBumper, setShowBumper] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [selectedUpcoming, setSelectedUpcoming] = useState<UpcomingEpisode | null>(null);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);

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

  // Persist volume preference
  useEffect(() => {
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
      // Ignore storage write errors
    }
  }, [volume]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (bumperTimerRef.current) window.clearTimeout(bumperTimerRef.current);
      if (logoShieldTimerRef.current) window.clearTimeout(logoShieldTimerRef.current);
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

  const handleCloseEpisodeModal = useCallback(() => {
    setSelectedUpcoming(null);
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

  // Unlock screen orientation if user exits native fullscreen via back gesture / Escape
  useEffect(() => {
    const onFullscreenChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      if (!doc.fullscreenElement && !doc.webkitFullscreenElement) {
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
  const activePublishedDate = activeEpisode?.publishedAt
    ? new Date(activeEpisode.publishedAt).toLocaleDateString()
    : null;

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
            title="Visit tashio.dev"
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
              ? `${schedule.totalEpisodes} devlogs • ${Math.round(schedule.totalDurationSeconds / 3600)}h loop${
                  schedule.subscriberCount != null
                    ? ` • ${formatCompactCount(schedule.subscriberCount)} subs`
                    : ''
                }`
              : '24/7 Devlog Broadcast'}
          </span>
          <a
            href={`https://www.youtube.com/${schedule?.channelHandle || '@findingfocus'}?sub_confirmation=1`}
            target="_blank"
            rel="noopener noreferrer"
            className="yt-link-btn"
            title="Subscribe on YouTube"
          >
            Subscribe
          </a>
          <a
            href="https://steam.tashio.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="ghost-btn"
            title="Wishlist on Steam"
          >
            Steam ↗
          </a>
          <button
            type="button"
            className="ghost-btn"
            disabled={!schedule}
            onClick={() => setShowGuideModal(true)}
          >
            Episode Guide
          </button>
        </div>
      </header>

      {/* Main Broadcast Stage */}
      <main className="main-content">
        <section className={`glass-card tv-section ${pseudoFullscreen ? 'has-pseudo-fullscreen' : ''}`}>
          <div className={`tv-stage ${pseudoFullscreen ? 'is-pseudo-fullscreen' : ''}`} ref={stageRef}>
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

            {/* Strict cable shield: prevents pausing/scrubbing; clicking unmutes if muted */}
            <div
              className={`cable-shield ${muted ? 'is-muted' : ''}`}
              onClick={() => {
                if (muted) setMuted(false);
              }}
              title={muted ? 'Click to unmute TashioTV' : 'TashioTV 24/7 Devlog Broadcast'}
            />

            {/* Exit button for mobile pseudo-fullscreen */}
            {pseudoFullscreen && (
              <button
                type="button"
                className="exit-fs-btn"
                onClick={() => setPseudoFullscreen(false)}
                aria-label="Exit fullscreen"
              >
                ✕ Exit
              </button>
            )}

            {/* Subtle episode bug in top-right */}
            {activeEpisode && (
              <div className="osd-bug" aria-hidden="true">
                {devlogNum && <span className="osd-primary">DEVLOG #{devlogNum}</span>}
                <span className="osd-secondary">TASHIO EP {activeEpisode.index}</span>
              </div>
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
                  {activeEpisode ? activeEpisode.title : 'Tuning TashioTV...'}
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
                {activeEpisode && schedule ? (
                  <>
                    {devlogNum && <span className="mono kicker-highlight">Devlog #{devlogNum}</span>}
                    {devlogNum && <span className="dot-sep">•</span>}
                    <span className="mono">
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
                {activeEpisode ? activeEpisode.title : 'TashioTV — 24/7 Tashio Tempo Devlogs'}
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

        {/* Up Next TV Guide Strip */}
        {broadcast && (
          <UpNextSection
            upcoming={broadcast.upcoming}
            clockMs={clockMs}
            onSelectEpisode={setSelectedUpcoming}
          />
        )}
      </main>

      {/* Footer matching tashio.dev */}
      <footer className="site-footer">
        <p>
          © 2026 Finding Focus Productions
          {schedule?.subscriberCount != null && (
            <>
              {' • '}
              <a
                href={`https://www.youtube.com/${schedule.channelHandle || '@findingfocus'}?sub_confirmation=1`}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link"
              >
                {formatCompactCount(schedule.subscriberCount)} YouTube subscribers ↗
              </a>
            </>
          )}
        </p>
      </footer>

      {/* Full Schedule Modal */}
      {showGuideModal && schedule && activeEpisode && (
        <GuideModal
          schedule={schedule}
          activeEpisodeId={activeEpisode.id}
          onClose={handleCloseGuideModal}
        />
      )}

      {/* Up Next Episode Preview Modal */}
      {selectedUpcoming && (
        <EpisodeModal
          item={selectedUpcoming}
          onClose={handleCloseEpisodeModal}
        />
      )}
    </div>
  );
}
