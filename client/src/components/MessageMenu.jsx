import { useEffect, useRef, useState } from 'react';
import { ChevronDownIcon, EditIcon, EyeIcon, TrashIcon } from './ChatIcons';

function ReplyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14, flexShrink: 0 }} aria-hidden="true">
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function CopyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14, flexShrink: 0 }} aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function PinGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14, flexShrink: 0 }} aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export async function copyTextToClipboard(text) {
  const val = String(text ?? '');
  if (!val) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(val);
      return true;
    } catch (_) {
      // Fallback below if permissions or non-HTTPS block navigator.clipboard
    }
  }
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0.01';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, val.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  return ok;
}

export default function MessageMenu({ onReply, copyText, onPin, isPinned, onEdit, onSeenBy, onDelete }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!onReply && !copyText && !onPin && !onEdit && !onSeenBy && !onDelete) return null;

  async function handleCopyClick(e) {
    e.stopPropagation();
    const ok = await copyTextToClipboard(copyText);
    if (ok) {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 650);
    } else {
      setOpen(false);
    }
  }

  return (
    <div className={`msg-menu${open ? ' open' : ''}`} ref={ref}>
      <button
        type="button"
        className="msg-menu-btn"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Message options"
        title="Message options"
      >
        <ChevronDownIcon size={15} />
      </button>
      {open && (
        <div className="msg-menu-list" role="menu">
          {onReply && (
            <button
              type="button"
              className="msg-menu-item"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onReply();
              }}
            >
              <ReplyGlyph /> Reply
            </button>
          )}
          {copyText && (
            <button type="button" className="msg-menu-item" role="menuitem" onClick={handleCopyClick}>
              <CopyGlyph /> {copied ? 'Copied!' : 'Copy'}
            </button>
          )}
          {onPin && (
            <button
              type="button"
              className="msg-menu-item"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onPin();
              }}
            >
              <PinGlyph /> {isPinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          {onSeenBy && (
            <button
              type="button"
              className="msg-menu-item"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onSeenBy();
              }}
            >
              <EyeIcon size={14} /> Seen by
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              className="msg-menu-item"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onEdit();
              }}
            >
              <EditIcon size={14} /> Edit
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="msg-menu-item danger"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onDelete();
              }}
            >
              <TrashIcon size={14} /> Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}
