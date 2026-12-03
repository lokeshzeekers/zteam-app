import { useCallback, useLayoutEffect, useRef } from 'react';

// A deleted message shrinks to a one-line placeholder. Call the returned function just
// before updating `messages`: the first visible message that is NOT being deleted then
// stays at the same spot on screen. One correction, before paint; no timers or locks.
export default function useKeepScrollOnDelete(bodyRef, messages, instantUntil) {
  const anchorRef = useRef(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const body = bodyRef.current;
    if (!anchor || !body || !anchor.row.isConnected) return;
    body.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
  }, [messages, bodyRef]);

  return useCallback((deletingIds) => {
    const body = bodyRef.current;
    if (!body) return;
    instantUntil.current = 0; // a delete ends the "just opened, stay at the bottom" window
    const deleting = new Set(deletingIds.map((id) => `msg-${id}`));
    const viewTop = body.getBoundingClientRect().top;
    const row = Array.from(body.querySelectorAll('[id^="msg-"]'))
      .find((el) => !deleting.has(el.id) && el.getBoundingClientRect().top >= viewTop);
    anchorRef.current = row ? { row, top: row.getBoundingClientRect().top } : null;
  }, [bodyRef, instantUntil]);
}
