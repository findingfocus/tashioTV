import { Fragment, memo, useEffect, useState } from 'react';
import { formatDisplayTitle, formatLocalTime, formatTimecode, getYouTubeUrl } from '../lib/broadcast';
import type { Episode } from '../types';

type DescriptionsMap = Record<string, string>;

let descriptionsCache: DescriptionsMap | null = null;
let descriptionsPromise: Promise<DescriptionsMap> | null = null;

export function loadDescriptions(): Promise<DescriptionsMap> {
  if (descriptionsCache) return Promise.resolve(descriptionsCache);
  if (descriptionsPromise) return descriptionsPromise;

  const req: Promise<DescriptionsMap> = fetch('./descriptions.json')
    .then((res): Promise<DescriptionsMap> => {
      if (!res.ok) {
        descriptionsPromise = null;
        return Promise.resolve({});
      }
      return res.json() as Promise<DescriptionsMap>;
    })
    .then((data): DescriptionsMap => {
      const safe: DescriptionsMap = data && typeof data === 'object' ? data : {};
      if (Object.keys(safe).length > 0) {
        descriptionsCache = safe;
      } else {
        descriptionsPromise = null;
      }
      return safe;
    })
    .catch((): DescriptionsMap => {
      descriptionsPromise = null;
      return {};
    });

  descriptionsPromise = req;
  return req;
}

const URL_REGEX = /(https?:\/\/[^\s<>"']+)/g;

function sanitizeDescription(text: string): string {
  return text
    .replace(/\s*that takes place in the world of The Name of the Wind/gi, '')
    .replace(/https?:\/\/github\.com\/findingfocus\/kvotheDX/gi, 'https://github.com/findingfocus/tashio')
    .replace(/\bkvothe\b/gi, (m) => (m[0] === m[0].toUpperCase() ? 'Tashio' : 'tashio'))
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function renderLinkedText(text: string) {
  const parts = sanitizeDescription(text).split(URL_REGEX);
  return parts.map((part, idx) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="ep-desc-link"
        >
          {part}
        </a>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

export interface EpisodeModalTarget {
  episode: Episode;
  airTime?: Date;
  isLive?: boolean;
  startSeconds?: number;
}

interface EpisodeModalProps {
  item: EpisodeModalTarget;
  onClose: () => void;
}

export const EpisodeModal = memo(function EpisodeModal({ item, onClose }: EpisodeModalProps) {
  const { episode, airTime, isLive, startSeconds } = item;
  const [description, setDescription] = useState<string | null>(
    () => (descriptionsCache ? (descriptionsCache[episode.id] ?? '') : null)
  );

  useEffect(() => {
    let cancelled = false;
    loadDescriptions().then((map) => {
      if (!cancelled) {
        setDescription(map[episode.id] ?? '');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [episode.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const publishedDate = (() => {
    if (episode.recordedDate) {
      const [y, m, d] = episode.recordedDate.split('-').map(Number);
      if (y && m && d) return new Date(y, m - 1, d).toLocaleDateString();
    }
    return episode.publishedAt ? new Date(episode.publishedAt).toLocaleDateString() : null;
  })();

  return (
    <div className="modal-backdrop ep-modal-backdrop" onClick={onClose}>
      <div
        className="glass-card modal-panel ep-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="ep-modal-heading">
            <div className="ep-modal-kicker mono">
              {isLive ? (
                <span className="kicker-highlight">NOW PLAYING</span>
              ) : airTime ? (
                <span className="kicker-highlight">Airs {formatLocalTime(airTime)}</span>
              ) : null}
              {(isLive || airTime) && <span className="dot-sep">•</span>}
              <span>Tashio Ep {episode.index}</span>
              <span className="dot-sep">•</span>
              <span>{formatTimecode(episode.durationSeconds)}</span>
              {episode.viewCount != null && (
                <>
                  <span className="dot-sep">•</span>
                  <span>{episode.viewCount.toLocaleString()} views</span>
                </>
              )}
              {publishedDate && (
                <>
                  <span className="dot-sep">•</span>
                  <span>{publishedDate}</span>
                </>
              )}
            </div>
            <h2 id="ep-modal-title">{formatDisplayTitle(episode.title)}</h2>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="ep-modal-body">
          {description === null ? (
            <p className="ep-desc-empty">Loading description...</p>
          ) : description.length > 0 ? (
            <div className="ep-desc-text">{renderLinkedText(description)}</div>
          ) : (
            <p className="ep-desc-empty">No description available for this episode yet.</p>
          )}
        </div>

        <div className="ep-modal-footer">
          <a
            href={getYouTubeUrl(episode.id, startSeconds)}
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
    </div>
  );
});
