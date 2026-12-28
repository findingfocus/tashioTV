import { memo, useEffect, useMemo, useState } from 'react';
import { formatCompactCount, formatDisplayTitle, formatTimecode, formatTotalHours, getYouTubeUrl } from '../lib/broadcast';
import type { Episode, Schedule } from '../types';

interface GuideModalProps {
  schedule: Schedule;
  activeEpisodeId: string;
  isChildModalOpen?: boolean;
  onSelectEpisode: (episode: Episode) => void;
  onClose: () => void;
}

export const GuideModal = memo(function GuideModal({
  schedule,
  activeEpisodeId,
  isChildModalOpen = false,
  onSelectEpisode,
  onClose,
}: GuideModalProps) {
  const [guideSearch, setGuideSearch] = useState('');

  // Close on Escape (only when no episode detail modal is stacked on top)
  useEffect(() => {
    if (isChildModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, isChildModalOpen]);

  // Pre-format dates and lowercase search fields once per schedule
  const preparedEpisodes = useMemo(() => {
    return schedule.episodes.map((ep) => ({
      ep,
      titleLower: ep.title.toLowerCase(),
      indexStr: String(ep.index),
      devlogStr: ep.devlogNumber != null ? String(ep.devlogNumber) : '',
      durationText: formatTimecode(ep.durationSeconds),
      viewsText: ep.viewCount != null ? `${formatCompactCount(ep.viewCount)} views` : null,
      publishedDate: (() => {
        if (ep.recordedDate) {
          const [y, m, d] = ep.recordedDate.split('-').map(Number);
          if (y && m && d) return new Date(y, m - 1, d).toLocaleDateString();
        }
        return ep.publishedAt ? new Date(ep.publishedAt).toLocaleDateString() : null;
      })(),
      youtubeUrl: getYouTubeUrl(ep.id),
    }));
  }, [schedule]);

  const filteredEpisodes = useMemo(() => {
    const q = guideSearch.trim().toLowerCase();
    if (!q) return preparedEpisodes;
    return preparedEpisodes.filter(
      (item) =>
        item.titleLower.includes(q) ||
        item.indexStr.includes(q) ||
        (item.devlogStr !== '' && item.devlogStr.includes(q))
    );
  }, [preparedEpisodes, guideSearch]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="glass-card modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>Tashio Tempo Archive</h2>
            <p className="modal-sub">
              {schedule.totalEpisodes} episodes • {formatTotalHours(schedule.totalDurationSeconds)} continuous loop
            </p>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose}>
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
          {filteredEpisodes.map(({ ep, durationText, viewsText, publishedDate, youtubeUrl }) => {
            const isPlaying = ep.id === activeEpisodeId;
            return (
              <div
                key={ep.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectEpisode(ep)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectEpisode(ep);
                  }
                }}
                className={`guide-row ${isPlaying ? 'is-playing' : ''}`}
              >
                <span className="mono row-num">Ep {ep.index}</span>
                <div className="row-main">
                  <div className="row-title">
                    {isPlaying && <span className="row-playing-tag">PLAYING</span>}
                    {formatDisplayTitle(ep.title)}
                  </div>
                  <div className="row-meta mono">
                    Tashio Ep {ep.index} • {durationText}
                    {viewsText ? ` • ${viewsText}` : ''}
                    {publishedDate ? ` • ${publishedDate}` : ''}
                  </div>
                </div>
                <a
                  href={youtubeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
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
  );
});
