import { memo, useEffect } from 'react';
import type { Schedule } from '../types';

interface AboutModalProps {
  schedule: Schedule | null;
  onClose: () => void;
}

export const AboutModal = memo(function AboutModal({ schedule, onClose }: AboutModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop about-modal-backdrop" onClick={onClose}>
      <div
        className="glass-card modal-panel about-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="about-modal-title">What is Tashio Tempo?</h2>
          <button type="button" className="ghost-btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="about-modal-body">
          <div className="about-hero">
            <img src="./tashiotempologo.webp" alt="Tashio Tempo" className="about-logo" />
            <div className="about-text">
              <p className="about-lead">
                <strong>Tashio Tempo</strong> is a GameBoy-inspired, top-down adventure game filled with magic and
                music. Programmed using Lua and{' '}
                <a
                  href="https://love2d.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ep-desc-link"
                >
                  LÖVE (Love2D)
                </a>
                .
              </p>
              <p className="about-copy">
                <strong>TashioTV</strong> broadcasts the full development journey 24/7
                {schedule
                  ? ` across ${schedule.totalEpisodes} devlogs (${Math.round(schedule.totalDurationSeconds / 3600)}h loop)`
                  : ''}
                , synced so everyone watches the same moment together.
              </p>
            </div>
          </div>

          <div className="about-primary-actions">
            <a
              href="https://tashio.dev"
              target="_blank"
              rel="noopener noreferrer"
              className="about-cta about-cta-play"
            >
              Play Demo on Web
            </a>
            <a
              href="https://store.steampowered.com/app/4316650"
              target="_blank"
              rel="noopener noreferrer"
              className="about-cta about-cta-steam"
            >
              Wishlist on Steam
            </a>
          </div>

          <div className="about-release">
            <div className="about-release-bar">
              <span className="about-release-label">Desktop Download</span>
              <a
                href="https://github.com/findingfocus/tashio/releases/tag/v2.1.2"
                target="_blank"
                rel="noopener noreferrer"
                className="about-release-link mono"
              >
                Latest Release: v2.1.2
              </a>
            </div>
            <div className="about-downloads">
              <a
                href="https://github.com/findingfocus/tashio/releases/download/v2.1.2/Tashio_win64-v2.1.2.zip"
                className="about-dl-btn"
              >
                <img src="./windows-icon.png" alt="" className="about-dl-icon" />
                Windows
              </a>
              <a
                href="https://github.com/findingfocus/tashio/releases/download/v2.1.2/Tashio_osx-v2.1.2.zip"
                className="about-dl-btn"
              >
                <img src="./apple-icon.png" alt="" className="about-dl-icon" />
                macOS
              </a>
              <a
                href="https://github.com/findingfocus/tashio/releases/download/v2.1.2/Tashio_linux-v2.1.2.tar.gz"
                className="about-dl-btn"
              >
                <img src="./linux-icon.png" alt="" className="about-dl-icon" />
                Linux
              </a>
            </div>
          </div>
        </div>

        <div className="about-modal-footer">
          <a
            href="https://findingfocus.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="about-source-link mono"
          >
            findingfocus.dev
          </a>
          <div className="about-footer-actions">
            <a
              href="https://tashio.findingfocus.io"
              target="_blank"
              rel="noopener noreferrer"
              className="about-cta about-cta-forgejo"
            >
              <svg className="about-btn-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M16.7773 0c1.6018 0 2.9004 1.2986 2.9004 2.9005s-1.2986 2.9004-2.9004 2.9004c-1.0854 0-2.0315-.596-2.5288-1.4787H12.91c-2.3322 0-4.2272 1.8718-4.2649 4.195l-.0007 2.1175a7.0759 7.0759 0 0 1 4.148-1.4205l.1176-.001 1.3385.0002c.4973-.8827 1.4434-1.4788 2.5288-1.4788 1.6018 0 2.9004 1.2986 2.9004 2.9005s-1.2986 2.9004-2.9004 2.9004c-1.0854 0-2.0315-.596-2.5288-1.4787H12.91c-2.3322 0-4.2272 1.8718-4.2649 4.195l-.0007 2.319c.8827.4973 1.4788 1.4434 1.4788 2.5287 0 1.602-1.2986 2.9005-2.9005 2.9005-1.6018 0-2.9004-1.2986-2.9004-2.9005 0-1.0853.596-2.0314 1.4788-2.5287l-.0002-9.9831c0-3.887 3.1195-7.0453 6.9915-7.108l.1176-.001h1.3385C14.7458.5962 15.692 0 16.7773 0ZM7.2227 19.9052c-.6596 0-1.1943.5347-1.1943 1.1943s.5347 1.1943 1.1943 1.1943 1.1944-.5347 1.1944-1.1943-.5348-1.1943-1.1944-1.1943Zm9.5546-10.4644c-.6596 0-1.1944.5347-1.1944 1.1943s.5348 1.1943 1.1944 1.1943c.6596 0 1.1943-.5347 1.1943-1.1943s-.5347-1.1943-1.1943-1.1943Zm0-7.7346c-.6596 0-1.1944.5347-1.1944 1.1943s.5348 1.1943 1.1944 1.1943c.6596 0 1.1943-.5347 1.1943-1.1943s-.5347-1.1943-1.1943-1.1943Z" />
              </svg>
              Forgejo
            </a>
            <a
              href="https://github.com/findingfocus/tashio"
              target="_blank"
              rel="noopener noreferrer"
              className="about-cta about-cta-github"
            >
              <svg className="about-btn-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
              </svg>
              GitHub
            </a>
          </div>
        </div>
      </div>
    </div>
  );
});
