import { useEffect, useRef, useState } from 'react';
import { SendIcon, SpinnerIcon, TrashIcon } from './ChatIcons';

// Pick the best recording format this browser/WebView can make. Chrome/Electron/Android -> WebM (Opus);
// Safari/iOS -> MP4 (AAC). The extension is what the chat later uses to know how to play it.
const CANDIDATES = [
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/webm', 'webm'],
  ['audio/ogg;codecs=opus', 'ogg'],
  ['audio/mp4', 'm4a'],
];

function pickFormat() {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const [mime, ext] of CANDIDATES) {
    if (MediaRecorder.isTypeSupported?.(mime)) return { mime, ext };
  }
  return { mime: '', ext: 'webm' };
}

export const MAX_VOICE_SECONDS = 15 * 60;

const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

export function micIcon(size = 19) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
      <line x1="8" y1="22" x2="16" y2="22" />
    </svg>
  );
}

// Mic button + inline recording bar for a chat composer.
//   onRecorded(file: File) -> Promise   uploads and sends the voice message; the bar shows a spinner meanwhile.
//   onBusyChange(boolean)               optional: lets the composer hide its other controls while recording.
// Nothing is sent until the person taps Send; Cancel throws the recording away.
export default function VoiceRecorder({ onRecorded, onError, disabled = false, onBusyChange }) {
  const [state, setState] = useState('idle'); // idle | recording | sending
  const [seconds, setSeconds] = useState(0);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const discardRef = useRef(false);
  const formatRef = useRef(null);
  const secondsRef = useRef(0);

  useEffect(() => { onBusyChange?.(state !== 'idle'); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  function releaseMic() {
    clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  // Leaving the chat mid-recording must free the microphone and send nothing.
  useEffect(() => () => {
    discardRef.current = true;
    try { if (recorderRef.current?.state === 'recording') recorderRef.current.stop(); } catch { /* ignore */ }
    releaseMic();
  }, []);

  async function start() {
    if (disabled || state !== 'idle') return;
    const format = pickFormat();
    if (!format || !navigator.mediaDevices?.getUserMedia) {
      onError?.('Voice messages are not supported on this device or browser.');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      onError?.(err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
        ? 'Microphone access is blocked. Allow the microphone for Zteam and try again.'
        : 'No microphone was found.');
      return;
    }
    streamRef.current = stream;
    formatRef.current = format;
    chunksRef.current = [];
    discardRef.current = false;
    let recorder;
    try {
      recorder = format.mime ? new MediaRecorder(stream, { mimeType: format.mime }) : new MediaRecorder(stream);
    } catch {
      releaseMic();
      onError?.('Could not start recording on this device.');
      return;
    }
    recorderRef.current = recorder;
    recorder.ondataavailable = (e) => { if (e.data?.size) chunksRef.current.push(e.data); };
    recorder.onstop = async () => {
      releaseMic();
      const chunks = chunksRef.current;
      chunksRef.current = [];
      if (discardRef.current || chunks.length === 0) { setState('idle'); setSeconds(0); return; }
      const type = recorder.mimeType || format.mime || 'audio/webm';
      const blob = new Blob(chunks, { type });
      const file = new File([blob], `voice-${Date.now()}.${format.ext}`, { type });
      setState('sending');
      try {
        await onRecorded?.(file, secondsRef.current);
      } catch (err) {
        onError?.(err?.response?.data?.error || err?.message || 'Could not send the voice message.');
      } finally {
        setState('idle');
        setSeconds(0);
      }
    };
    recorder.start(250);
    secondsRef.current = 0;
    setSeconds(0);
    setState('recording');
    timerRef.current = setInterval(() => {
      secondsRef.current += 1;
      setSeconds(secondsRef.current);
      if (secondsRef.current >= MAX_VOICE_SECONDS) stop(false);
    }, 1000);
  }

  function stop(discard) {
    discardRef.current = discard;
    clearInterval(timerRef.current);
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
      else { releaseMic(); setState('idle'); }
    } catch {
      releaseMic();
      setState('idle');
    }
  }

  if (state === 'idle') {
    return (
      <button type="button" className="attach-btn" onClick={start} disabled={disabled} title="Record a voice message" aria-label="Record a voice message">
        {micIcon()}
      </button>
    );
  }

  return (
    <div className="voice-recorder-bar" role="status" aria-live="polite">
      {state === 'recording' ? (
        <>
          <button type="button" className="icon-btn-sm danger" onClick={() => stop(true)} title="Discard recording" aria-label="Discard recording">
            <TrashIcon size={19} />
          </button>
          <span className="voice-rec-dot" aria-hidden="true" />
          <span className="voice-rec-time">{fmt(seconds)}</span>
          <span className="muted small voice-rec-hint">Recording…</span>
          <button type="button" className="send-btn voice-send-btn" onClick={() => stop(false)} aria-label="Send voice message">
            <SendIcon size={16} /> <span className="send-label">Send</span>
          </button>
        </>
      ) : (
        <>
          <SpinnerIcon size={18} />
          <span className="muted small">Sending voice message…</span>
        </>
      )}
    </div>
  );
}
