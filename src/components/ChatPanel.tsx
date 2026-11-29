import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { formatLocalTime } from '../lib/broadcast';
import { generateTashioUsername } from '../lib/usernames';
import type { ChatMessage } from '../types';

const NAME_STORAGE_KEY = 'tashiotv.chatName';
const ADMIN_STORAGE_KEY = 'tashiotv.adminKey';
const MAX_TEXT_LEN = 240;
const MAX_DEV_TEXT_LEN = 400;
const URL_REGEX = /(https?:\/\/[^\s<>"']+)/g;

function renderDevMessageText(text: string) {
  const parts = text.split(URL_REGEX);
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

function readInitialName(): string {
  try {
    const saved = window.localStorage.getItem(NAME_STORAGE_KEY);
    if (saved && saved.trim() && !/^Tempo-\d{3}$/.test(saved.trim())) {
      return saved.trim().slice(0, 24);
    }
    const generated = generateTashioUsername();
    window.localStorage.setItem(NAME_STORAGE_KEY, generated);
    return generated;
  } catch {
    return generateTashioUsername();
  }
}

function readStoredAdminKey(): string {
  try {
    return window.sessionStorage.getItem(ADMIN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

interface ChatPanelProps {
  messages: ChatMessage[];
  clientId: string;
  viewerCount: number | null;
  onClose: () => void;
}

export const ChatPanel = memo(function ChatPanel({
  messages,
  clientId,
  viewerCount,
  onClose,
}: ChatPanelProps) {
  const [name] = useState<string>(readInitialName);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adminKey, setAdminKey] = useState<string>(readStoredAdminKey);

  const listRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  // Auto-scroll to latest message if viewer hasn't scrolled up
  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const verifyAdminKey = async (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    try {
      const res = await fetch('./api/chat/admin/verify', {
        method: 'POST',
        headers: { 'x-admin-key': trimmed },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || 'Invalid admin key.');
        return;
      }
      setAdminKey(trimmed);
      setError(null);
      try {
        window.sessionStorage.setItem(ADMIN_STORAGE_KEY, trimmed);
      } catch {
        // Ignore storage write errors
      }
    } catch {
      setError('Could not verify admin key.');
    }
  };

  const handleDeleteMessage = async (id: string) => {
    if (!adminKey) return;
    try {
      const res = await fetch(`./api/chat/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'x-admin-key': adminKey },
      });
      if (res.status === 403) {
        setAdminKey('');
        setError('Admin session expired.');
      }
    } catch {
      setError('Failed to delete message.');
    }
  };

  const handleClearChat = async () => {
    if (!adminKey) return;
    try {
      const res = await fetch('./api/chat/clear', {
        method: 'POST',
        headers: { 'x-admin-key': adminKey },
      });
      if (res.status === 403) {
        setAdminKey('');
        setError('Admin session expired.');
      }
    } catch {
      setError('Failed to clear chat.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;

    // Shortcut: `/admin <key>` unlocks admin controls
    if (trimmed.startsWith('/admin ')) {
      const key = trimmed.slice(7).trim();
      setDraft('');
      await verifyAdminKey(key);
      return;
    }

    setSending(true);
    setError(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (adminKey) {
        headers['x-admin-key'] = adminKey;
      }
      const res = await fetch('./api/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          clientId,
          name: name.trim() || 'Viewer',
          text: trimmed,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Unable to send message.');
        return;
      }
      setDraft('');
      stickToBottomRef.current = true;
    } catch {
      setError('Network error — could not send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="glass-card chat-section" aria-label="Live chat">
      <div className="chat-header">
        <div className="chat-header-left">
          <h2 className="chat-title">Channel Chat</h2>
          {viewerCount !== null && (
            <span className="chat-meta mono">{viewerCount.toLocaleString()} watching</span>
          )}
          <span className="chat-rules">Moderated • No links</span>
        </div>

        <div className="chat-header-right">
          <div className="chat-user-pill" title="Your assigned TashioTV chat name">
            {adminKey ? (
              <>
                <span className="chat-dev-badge mono">✓ DEV</span>
                <span className="chat-user-name is-dev">FindingFocus</span>
              </>
            ) : (
              <>
                <span className="chat-name-label mono">You</span>
                <span className="chat-user-name">{name}</span>
              </>
            )}
          </div>

          {adminKey && (
            <button
              type="button"
              className="chat-mini-btn chat-mini-danger"
              onClick={handleClearChat}
              title="Clear all chat messages"
            >
              Clear
            </button>
          )}

          <button type="button" className="chat-mini-btn" onClick={onClose}>
            Hide Chat
          </button>
        </div>
      </div>

      <div className="chat-messages" ref={listRef} onScroll={handleScroll}>
        {messages.length === 0 ? (
          <p className="chat-empty">No messages yet — say hi while the devlogs roll.</p>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className="chat-msg">
              <span className="chat-msg-time mono">{formatLocalTime(new Date(msg.ts))}</span>
              {msg.isDev && <span className="chat-dev-badge mono">✓ DEV</span>}
              <span className={`chat-msg-name ${msg.isDev ? 'is-dev' : ''}`}>{msg.name}</span>
              <span className="chat-msg-text">
                {msg.isDev ? renderDevMessageText(msg.text) : msg.text}
              </span>
              {adminKey && (
                <button
                  type="button"
                  className="chat-del-btn"
                  onClick={() => void handleDeleteMessage(msg.id)}
                  title="Delete message"
                  aria-label="Delete message"
                >
                  ✕
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {error && (
        <div className="chat-error" role="alert">
          {error}
        </div>
      )}

      <form className="chat-form" onSubmit={(e) => void handleSubmit(e)}>
        <input
          type="text"
          value={draft}
          maxLength={adminKey ? MAX_DEV_TEXT_LEN : MAX_TEXT_LEN}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          placeholder="Join the broadcast chat..."
          className="chat-input"
          aria-label="Chat message"
        />
        {draft.length > 180 && (
          <span className="chat-char-count mono">
            {draft.length}/{adminKey ? MAX_DEV_TEXT_LEN : MAX_TEXT_LEN}
          </span>
        )}
        <button
          type="submit"
          className="chat-send-btn"
          disabled={sending || draft.trim().length === 0}
        >
          {sending ? 'Sending...' : 'Send'}
        </button>
      </form>
    </section>
  );
});
