import { useEffect, useMemo, useRef, useState } from 'react';
import Highlight from './Highlight';

export const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

const FULL_EMOJIS = [
  '👍', '👎', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💖', '💯',
  '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤩', '🥳', '😇', '🙂', '😉',
  '😮', '😲', '🤯', '🤔', '🤨', '😐', '😑', '🙄', '😴', '🤤', '😬', '😅',
  '😢', '😭', '😤', '😡', '🤬', '😱', '😨', '😰', '😓', '🤗', '🤝', '🙏',
  '👏', '🙌', '🫶', '💪', '✌️', '🤞', '👌', '🤙', '👋', '🫡', '🔥', '✨',
  '🎉', '🎊', '🏆', '🚀', '💡', '✅', '❌', '⭐', '☕', '💻', '📌', '👀',
];

export function ExpandableText({ text, term = '', limit = 360, maxLines = 6 }) {
  const [expanded, setExpanded] = useState(false);
  const str = String(text || '');
  const lines = str.split('\n');
  const isLong = str.length > limit || lines.length > maxLines;

  let display = str;
  if (isLong && !expanded) {
    const byLines = lines.length > maxLines ? lines.slice(0, maxLines).join('\n') : str;
    display = byLines.length > limit ? `${byLines.slice(0, limit).trimEnd()}…` : `${byLines.trimEnd()}…`;
  }

  return (
    <span className="msg-text">
      <Highlight text={display} term={term} />
      {isLong && (
        <button
          type="button"
          className="read-more-btn"
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
    </span>
  );
}

export function ReactionTrigger({ isMe, onReact }) {
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) { setShowFull(false); return undefined; }
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function pick(emoji) {
    setOpen(false);
    setShowFull(false);
    onReact(emoji);
  }

  return (
    <div className={`msg-react-wrap${open ? ' open' : ''}${isMe ? ' me' : ' them'}`} ref={ref}>
      <button
        type="button"
        className="msg-react-trigger"
        onClick={() => setOpen((o) => !o)}
        title="React"
        aria-label="React to message"
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#475569"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ width: 17, height: 17, minWidth: 17, minHeight: 17, display: 'block', flexShrink: 0 }}
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="10" />
          <path d="M8 14s1.5 2 4 2 4-2 4-2" />
          <line x1="9" y1="9" x2="9.01" y2="9" />
          <line x1="15" y1="9" x2="15.01" y2="9" />
        </svg>
      </button>

      {open && (
        <div className={`react-bar-popover${isMe ? ' align-right' : ' align-left'}`} role="dialog" aria-label="Emoji reactions">
          <div className="react-quick-row">
            {QUICK_EMOJIS.map((em) => (
              <button key={em} type="button" className="react-emoji-btn" onClick={() => pick(em)}>
                {em}
              </button>
            ))}
            <button
              type="button"
              className={`react-plus-btn${showFull ? ' active' : ''}`}
              onClick={() => setShowFull((f) => !f)}
              title="More emojis"
              aria-label="More emojis"
            >
              +
            </button>
          </div>
          {showFull && (
            <div className="react-full-grid">
              {FULL_EMOJIS.map((em) => (
                <button key={em} type="button" className="react-emoji-btn sm" onClick={() => pick(em)}>
                  {em}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ReactionPills({ reactions = [], meId, onReact }) {
  const [activePill, setActivePill] = useState(null);
  const [showFull, setShowFull] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!activePill) { setShowFull(false); return undefined; }
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setActivePill(null); };
    const onKey = (e) => { if (e.key === 'Escape') setActivePill(null); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [activePill]);

  const grouped = useMemo(() => {
    const map = new Map();
    for (const r of reactions || []) {
      if (!r?.emoji) continue;
      if (!map.has(r.emoji)) map.set(r.emoji, { emoji: r.emoji, count: 0, mine: false, names: [] });
      const entry = map.get(r.emoji);
      entry.count += 1;
      if (r.userId === meId) entry.mine = true;
      entry.names.push(r.userId === meId ? 'You' : (r.userName || 'Member'));
    }
    return [...map.values()];
  }, [reactions, meId]);

  if (grouped.length === 0) return null;

  return (
    <div className="msg-reactions-row" ref={ref}>
      {grouped.map((g) => (
        <button
          key={g.emoji}
          type="button"
          className={`msg-reaction-pill${g.mine ? ' mine' : ''}`}
          title={g.names.join(', ')}
          onClick={() => {
            if (g.mine) {
              setActivePill((cur) => (cur === g.emoji ? null : g.emoji));
            } else {
              onReact(g.emoji);
            }
          }}
        >
          <span>{g.emoji}</span>
          {g.count > 1 && <span className="msg-reaction-count">{g.count}</span>}
        </button>
      ))}

      {activePill && (
        <div className="react-bar-popover pill-menu" role="dialog" aria-label="Change or remove reaction">
          <div className="react-quick-row">
            {QUICK_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                className={`react-emoji-btn${em === activePill ? ' selected' : ''}`}
                title={em === activePill ? 'Click to remove' : `Change to ${em}`}
                onClick={() => { setActivePill(null); onReact(em); }}
              >
                {em}
              </button>
            ))}
            <button
              type="button"
              className="react-plus-btn"
              onClick={() => setShowFull((f) => !f)}
              title="More emojis"
            >
              +
            </button>
          </div>
          {showFull && (
            <div className="react-full-grid">
              {FULL_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  className="react-emoji-btn sm"
                  onClick={() => { setActivePill(null); onReact(em); }}
                >
                  {em}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
