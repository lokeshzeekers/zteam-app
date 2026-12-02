import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Highlight from './Highlight';

export const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const normEmoji = (e) => String(e || '').replace(/\uFE0F/g, '').trim();

const FULL_EMOJIS = [
  '👍', '👎', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💖', '💯',
  '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤩', '🥳', '😇', '🙂', '😉',
  '😮', '😲', '🤯', '🤔', '🤨', '😐', '😑', '🙄', '😴', '🤤', '😬', '😅',
  '😢', '😭', '😤', '😡', '🤬', '😱', '😨', '😰', '😓', '🤗', '🤝', '🙏',
  '👏', '🙌', '🫶', '💪', '✌️', '🤞', '👌', '🤙', '👋', '🫡', '🔥', '✨',
  '🎉', '🎊', '🏆', '🚀', '💡', '✅', '❌', '⭐', '☕', '💻', '📌', '👀',
];

function usePopoverPosition(open, anchorRef, popoverRef, preferRight = false, depKey = '') {
  const [coords, setCoords] = useState({ top: -9999, left: -9999, ready: false });

  useLayoutEffect(() => {
    if (!open) {
      setCoords({ top: -9999, left: -9999, ready: false });
      return undefined;
    }

    function updatePosition() {
      const anchor = anchorRef.current;
      const pop = popoverRef.current;
      if (!anchor || !pop) return;

      const aRect = anchor.getBoundingClientRect();
      const pRect = pop.getBoundingClientRect();
      const pad = 12;
      const gap = 8;

      // Vertical: place above anchor if there's enough space below chat header (~70px), otherwise flip below
      const minTop = 72;
      let top = aRect.top - pRect.height - gap;
      if (top < minTop) {
        top = aRect.bottom + gap;
      }
      if (top + pRect.height > window.innerHeight - pad) {
        top = Math.max(pad, window.innerHeight - pRect.height - pad);
      }

      // Horizontal: align right or left edge to anchor, then clamp strictly inside viewport
      let left = preferRight ? (aRect.right - pRect.width) : aRect.left;
      if (left + pRect.width > window.innerWidth - pad) {
        left = window.innerWidth - pRect.width - pad;
      }
      if (left < pad) {
        left = pad;
      }

      setCoords({ top: Math.round(top), left: Math.round(left), ready: true });
    }

    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, anchorRef, popoverRef, preferRight, depKey]);

  return coords;
}

function renderTextWithMentions(display, term, mentions, currentUserId) {
  if (!Array.isArray(mentions) || mentions.length === 0 || !display.includes('@')) {
    return <Highlight text={display} term={term} />;
  }
  const sorted = [...mentions]
    .filter((m) => m && m.name)
    .sort((a, b) => b.name.length - a.name.length);
  if (sorted.length === 0) {
    return <Highlight text={display} term={term} />;
  }
  const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(@(?:${sorted.map((m) => escapeReg(m.name)).join('|')}))(?=$|[\\s.,!?;:)'"\]])`, 'gi');
  const byLowerName = new Map(sorted.map((m) => [m.name.toLowerCase(), m]));
  const parts = display.split(pattern);

  return parts.map((part, idx) => {
    if (part.startsWith('@')) {
      const matched = byLowerName.get(part.slice(1).toLowerCase());
      if (matched) {
        const isMe = currentUserId != null && String(matched.id) === String(currentUserId);
        return (
          <span key={idx} className={`mention-pill${isMe ? ' is-me' : ''}`}>
            <Highlight text={part} term={term} />
          </span>
        );
      }
    }
    return <Highlight key={idx} text={part} term={term} />;
  });
}

export function ExpandableText({ text, term = '', mentions = null, currentUserId = null, limit = 360, maxLines = 6 }) {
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
      {renderTextWithMentions(display, term, mentions, currentUserId)}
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

export function ReactionTrigger({ isMe, reactions = [], meId = null, myEmoji: myEmojiProp = null, onReact }) {
  const myEmoji = useMemo(() => {
    if (myEmojiProp) return myEmojiProp;
    const found = (reactions || []).find((r) => Number(r?.userId) === Number(meId));
    return found?.emoji || null;
  }, [reactions, meId, myEmojiProp]);
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const coords = usePopoverPosition(open, btnRef, popRef, isMe, String(showFull));

  useEffect(() => {
    if (!open) { setShowFull(false); return undefined; }
    const onDown = (e) => {
      if (!btnRef.current?.contains(e.target) && !popRef.current?.contains(e.target)) {
        setOpen(false);
      }
    };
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
    <div className={`msg-react-wrap${open ? ' open' : ''}${isMe ? ' me' : ' them'}`}>
      <button
        ref={btnRef}
        type="button"
        className="msg-react-trigger"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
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

      {open && createPortal(
        <div
          ref={popRef}
          className="react-bar-popover react-bar-portaled"
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            visibility: coords.ready ? 'visible' : 'hidden',
            zIndex: 4200,
          }}
          role="dialog"
          aria-label="Emoji reactions"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="react-quick-row">
            {QUICK_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                className={`react-emoji-btn${myEmoji && normEmoji(myEmoji) === normEmoji(em) ? ' selected' : ''}`} style={myEmoji && normEmoji(myEmoji) === normEmoji(em) ? { backgroundColor: '#dbeafe', outline: '2px solid #2f6feb', outlineOffset: '-2px', borderRadius: '10px' } : undefined}
                title={myEmoji && normEmoji(myEmoji) === normEmoji(em) ? 'Click to remove' : em}
                onClick={() => pick(em)}
              >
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
                <button
                  key={em}
                  type="button"
                  className={`react-emoji-btn sm${myEmoji && normEmoji(myEmoji) === normEmoji(em) ? ' selected' : ''}`} style={myEmoji && normEmoji(myEmoji) === normEmoji(em) ? { backgroundColor: '#dbeafe', outline: '2px solid #2f6feb', outlineOffset: '-2px', borderRadius: '10px' } : undefined}
                  title={myEmoji && normEmoji(myEmoji) === normEmoji(em) ? 'Click to remove' : em}
                  onClick={() => pick(em)}
                >
                  {em}
                </button>
              ))}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

export function ReactionPills({ reactions = [], meId, onReact }) {
  const [activePill, setActivePill] = useState(null);
  const [showFull, setShowFull] = useState(false);
  const rowRef = useRef(null);
  const popRef = useRef(null);
  const coords = usePopoverPosition(Boolean(activePill), rowRef, popRef, true, `${activePill}-${showFull}`);

  useEffect(() => {
    if (!activePill) { setShowFull(false); return undefined; }
    const onDown = (e) => {
      if (!rowRef.current?.contains(e.target) && !popRef.current?.contains(e.target)) {
        setActivePill(null);
      }
    };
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
    <div className="msg-reactions-row" ref={rowRef}>
      {grouped.map((g) => (
        <button
          key={g.emoji}
          type="button"
          className={`msg-reaction-pill${g.mine ? ' mine' : ''}`}
          title={g.names.join(', ')}
          onClick={(e) => {
            e.stopPropagation();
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

      {activePill && createPortal(
        <div
          ref={popRef}
          className="react-bar-popover react-bar-portaled pill-menu"
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            visibility: coords.ready ? 'visible' : 'hidden',
            zIndex: 4200,
          }}
          role="dialog"
          aria-label="Change or remove reaction"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="react-quick-row">
            {QUICK_EMOJIS.map((em) => {
              const isSel = activePill && normEmoji(activePill) === normEmoji(em);
              return (
                <button
                  key={em}
                  type="button"
                  className={`react-emoji-btn${isSel ? ' selected' : ''}`}
                  style={isSel ? { backgroundColor: '#dbeafe', outline: '2px solid #2f6feb', outlineOffset: '-2px', borderRadius: '10px' } : undefined}
                  title={isSel ? 'Click to remove' : `Change to ${em}`}
                  onClick={() => { setActivePill(null); onReact(em); }}
                >
                  {em}
                </button>
              );
            })}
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
              {FULL_EMOJIS.map((em) => {
                const isSel = activePill && normEmoji(activePill) === normEmoji(em);
                return (
                  <button
                    key={em}
                    type="button"
                    className={`react-emoji-btn sm${isSel ? ' selected' : ''}`}
                    style={isSel ? { backgroundColor: '#dbeafe', outline: '2px solid #2f6feb', outlineOffset: '-2px', borderRadius: '10px' } : undefined}
                    title={isSel ? 'Click to remove' : `Change to ${em}`}
                    onClick={() => { setActivePill(null); onReact(em); }}
                  >
                    {em}
                  </button>
                );
              })}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}
