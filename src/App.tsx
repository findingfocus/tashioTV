import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { YouTubePlayer } from './components/YouTubePlayer';
import {
  extractDevlogNumber,
  formatLocalTime,
  formatTimecode,
  formatTotalHours,
  getBroadcastPosition,
  getYouTubeUrl,
} from './lib/broadcast';
import type { BroadcastPosition, Schedule } from './types';

export function App() {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Playback state
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(80);
  const [playerReady, setPlayerReady] = useState(false);
  const [showBumper, setShowBumper] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [guideSearch, setGuideSearch] = useState('');
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);

  // Active video loaded in the player
  const [activeEpisodeIdx, setActiveEpisodeIdx] = useState<number>(0);
  const [activeStartSeconds, setActiveStartSeconds] = useState<number>(0);
  const [loadNonce, setLoadNonce] = useState<number>(0);
  const [playerSeconds, setPlayerSeconds] = useState<number>(0);

  // Live clock tick (updates every second for UI readouts)
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bumperTimerRef = useRef<number | null>(null);

  // Detect iOS / iPadOS where Safari blocks div.requestFullscreen() so we can enable YouTube's native fullscreen
  const isIOS = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    return (
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
  }, []);

  // Load schedule.json
  useEffect(() => {
    fetch('./schedule.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load schedule (${res.status})`);
        return res.json() as Promise<Schedule>;
      })
      .then((data) => {
        setSchedule(data);
        const pos = getBroadcastPosition(data, Date.now());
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

  // Tick live clock
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const broadcast: BroadcastPosition | null = useMemo(() => {
    if (!schedule) return null;
    return getBroadcastPosition(schedule, nowMs, 8);
  }, [schedule, nowMs]);

  const activeEpisode = schedule?.episodes[activeEpisodeIdx] ?? broadcast?.episode ?? null;

  const triggerBumper = useCallback(() => {
    if (bumperTimerRef.current) window.clearTimeout(bumperTimerRef.current);
    setShowBumper(true);
    bumperTimerRef.current = window.setTimeout(() => {
      setShowBumper(false);
    }, 1100);
  }, []);

  // Advance to next episode when current finishes or errors
  const advanceEpisode = useCallback(() => {
    if (!schedule || schedule.episodes.length === 0) return;
    triggerBumper();
    const nextIdx = (activeEpisodeIdx + 1) % schedule.episodes.length;
    setActiveEpisodeIdx(nextIdx);
    setActiveStartSeconds(0);
    setPlayerSeconds(0);
    setLoadNonce((n) => n + 1);
  }, [schedule, activeEpisodeIdx, triggerBumper]);

  const handleTuneInAudio = useCallback(() => {
    setMuted(false);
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

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      return;
    }

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }

    // Try native Fullscreen API (Desktop + Android); fall back to viewport fullscreen on iOS Safari
    const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
    if (typeof req === 'function') {
      try {
        const result = req.call(el);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          (result as Promise<void>).catch(() => setPseudoFullscreen(true));
        }
      } catch {
        setPseudoFullscreen(true);
      }
    } else {
      setPseudoFullscreen(true);
    }
  }, [pseudoFullscreen]);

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

  const filteredEpisodes = useMemo(() => {
    if (!schedule) return [];
    const q = guideSearch.trim().toLowerCase();
    if (!q) return schedule.episodes;
    return schedule.episodes.filter(
      (ep) => ep.title.toLowerCase().includes(q) || String(ep.index).includes(q)
    );
  }, [schedule, guideSearch]);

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

  if (!schedule || !activeEpisode || !broadcast) {
    return (
      <div className="app-shell">
        <div className="bg-backdrop" aria-hidden="true">
          <img src="./volcano.webp" alt="" className="bg-image" />
          <div className="bg-gradient" />
        </div>
        <div className="error-screen">
          <div className="loading-badge">TUNING TASHIO TV...</div>
        </div>
      </div>
    );
  }

  const devlogNum = extractDevlogNumber(activeEpisode.title);
  const displayElapsed = Math.min(activeEpisode.durationSeconds, Math.max(0, Math.floor(playerSeconds)));
  const displayProgress = Math.min(100, (displayElapsed / activeEpisode.durationSeconds) * 100);
  const watchOnYouTubeUrl = getYouTubeUrl(activeEpisode.id, displayElapsed);

  return (
    <div className="app-shell">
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
            {devlogNum && <span className="pill pill-devlog">DEVLOG #{devlogNum}</span>}
            <span className="pill pill-tashio">
              TASHIO EP {activeEpisode.index} / {schedule.totalEpisodes}
            </span>
          </div>
        </div>

        <div className="header-meta">
          <span className="meta-stat">
            {schedule.totalEpisodes} devlogs • {formatTotalHours(schedule.totalDurationSeconds)} loop
          </span>
          <a
            href="https://steam.tashio.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="ghost-btn"
          >
            Wishlist on Steam ↗
          </a>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => setShowGuideModal(true)}
          >
            Full Guide
          </button>
        </div>
      </header>

      {/* Main Broadcast Stage */}
      <main className="main-content">
        <section className={`glass-card tv-section ${pseudoFullscreen ? 'has-pseudo-fullscreen' : ''}`}>
          <div className={`tv-stage ${pseudoFullscreen ? 'is-pseudo-fullscreen' : ''}`} ref={stageRef}>
            <YouTubePlayer
              videoId={activeEpisode.id}
              startSeconds={activeStartSeconds}
              loadNonce={loadNonce}
              muted={muted}
              volume={volume}
              nativeMobileControls={isIOS}
              onVideoEnded={advanceEpisode}
              onVideoError={advanceEpisode}
              onReady={() => setPlayerReady(true)}
              onTimeUpdate={setPlayerSeconds}
            />

            {/* Strict cable shield on desktop/Android; on iOS, let users tap YouTube's native fullscreen once unmuted */}
            {(!isIOS || muted) && (
              <div
                className={`cable-shield ${muted ? 'is-muted' : ''}`}
                onClick={() => {
                  if (muted) setMuted(false);
                }}
                title={muted ? 'Click to unmute TashioTV' : 'TashioTV 24/7 Devlog Broadcast'}
              />
            )}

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
            <div className="osd-bug" aria-hidden="true">
              {devlogNum && <span className="osd-primary">DEVLOG #{devlogNum}</span>}
              <span className="osd-secondary">TASHIO EP {activeEpisode.index}</span>
            </div>

            {/* Transition Bumper / Tuning Overlay */}
            {(showBumper || !playerReady) && (
              <div className="bumper-overlay">
                <div className="bumper-card">
                  <div className="bumper-eyebrow">
                    {devlogNum ? `DEVLOG #${devlogNum} • ` : ''}TASHIO EPISODE {activeEpisode.index} OF{' '}
                    {schedule.totalEpisodes}
                  </div>
                  <div className="bumper-title">{activeEpisode.title}</div>
                  <div className="bumper-sub">TashioTV • 24/7 Game Dev Archive</div>
                </div>
              </div>
            )}
          </div>

          {/* Read-only Broadcast Progress Bar */}
          <div className="progress-track" aria-label="Episode progress">
            <div className="progress-fill" style={{ width: `${displayProgress}%` }} />
          </div>

          {/* Broadcast Info & Control Bar */}
          <div className="control-bar">
            <div className="now-playing">
              <div className="now-playing-kicker">
                {devlogNum && <span className="mono kicker-highlight">Devlog #{devlogNum}</span>}
                {devlogNum && <span className="dot-sep">•</span>}
                <span className="mono">
                  Tashio Ep {activeEpisode.index} / {schedule.totalEpisodes}
                </span>
                <span className="dot-sep">•</span>
                <span className="mono">
                  {formatTimecode(displayElapsed)} / {formatTimecode(activeEpisode.durationSeconds)}
                </span>
                {activeEpisode.publishedAt && (
                  <>
                    <span className="dot-sep">•</span>
                    <span>{new Date(activeEpisode.publishedAt).toLocaleDateString()}</span>
                  </>
                )}
              </div>
              <h1 className="episode-title">{activeEpisode.title}</h1>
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
        <section className="guide-section">
          <div className="guide-header">
            <h2>Up Next</h2>
            <span className="mono guide-clock">Local Time: {formatLocalTime(new Date(nowMs))}</span>
          </div>

          {broadcast.upcoming.length === 0 ? (
            <p className="glass-card guide-empty">
              Only 1 episode loaded right now. Run <code>npm run sync</code> to pull all devlogs from YouTube.
            </p>
          ) : (
            <div className="up-next-grid">
              {broadcast.upcoming.map(({ episode, airTime }) => {
                const nextDevlog = extractDevlogNumber(episode.title);
                return (
                  <a
                    key={`${episode.id}-${airTime.getTime()}`}
                    href={getYouTubeUrl(episode.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="glass-card up-next-card"
                  >
                    <div className="up-next-top">
                      <span className="air-time">{formatLocalTime(airTime)}</span>
                      <span className="mono ep-len">{formatTimecode(episode.durationSeconds)}</span>
                    </div>
                    <div className="up-next-title">{episode.title}</div>
                    <div className="up-next-foot">
                      <span className="mono">
                        {nextDevlog ? `Devlog #${nextDevlog} • ` : ''}Ep {episode.index}
                      </span>
                      <span className="open-hint">YouTube ↗</span>
                    </div>
                  </a>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Footer matching tashio.dev */}
      <footer className="site-footer">
        <p>© 2026 Finding Focus Productions</p>
      </footer>

      {/* Full Schedule Modal */}
      {showGuideModal && (
        <div className="modal-backdrop" onClick={() => setShowGuideModal(false)}>
          <div className="glass-card modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>Complete Devlog Lineup</h2>
                <p className="modal-sub">
                  {schedule.totalEpisodes} episodes • {formatTotalHours(schedule.totalDurationSeconds)} continuous loop
                </p>
              </div>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setShowGuideModal(false)}
              >
                Close
              </button>
            </div>

            <div className="modal-search-wrap">
              <input
                type="search"
                placeholder="Search devlogs by title or episode number..."
                value={guideSearch}
                onChange={(e) => setGuideSearch(e.target.value)}
                className="modal-search"
              />
            </div>

            <div className="modal-list">
              {filteredEpisodes.map((ep) => {
                const isPlaying = ep.id === activeEpisode.id;
                const rowDevlog = extractDevlogNumber(ep.title);
                return (
                  <div key={ep.id} className={`guide-row ${isPlaying ? 'is-playing' : ''}`}>
                    <span className="mono row-num">Ep {ep.index}</span>
                    <div className="row-main">
                      <div className="row-title">
                        {isPlaying && <span className="row-playing-tag">PLAYING</span>}
                        {ep.title}
                      </div>
                      <div className="row-meta mono">
                        {rowDevlog ? `Devlog #${rowDevlog} • ` : ''}
                        {formatTimecode(ep.durationSeconds)}
                        {ep.publishedAt ? ` • ${new Date(ep.publishedAt).toLocaleDateString()}` : ''}
                      </div>
                    </div>
                    <a
                      href={getYouTubeUrl(ep.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="row-yt-link"
                    >
                      YouTube ↗
                    </a>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
