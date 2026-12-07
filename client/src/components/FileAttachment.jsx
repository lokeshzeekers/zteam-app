import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import api, { API_BASE } from '../api';
import { FileIcon, SpinnerIcon } from './ChatIcons';
import { isVoiceFile, voiceMime } from '../utils/voice';

// Map extension -> MIME type we are willing to render inline. We build the
// blob with this type ourselves (never trusting the response), so an uploaded
// .html/.svg can never execute in the app's origin.
const IMAGE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
};
const PDF_TYPE = 'application/pdf';

function extOf(name = '') {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

// Stored value looks like "/uploads/1712345-123.pdf" — we only need the stored name.
function storedName(fileUrl = '') {
  return decodeURIComponent(fileUrl.split('?')[0].split('/').pop() || '');
}

async function fetchBlob(fileUrl, type) {
  const res = await api.get(`/api/files/${encodeURIComponent(storedName(fileUrl))}`, { responseType: 'blob' });
  return new Blob([res.data], { type: type || res.data.type || 'application/octet-stream' });
}

function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function PreviewModal({ kind, url, fileName, onDownload, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="file-preview-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="file-preview-box" onClick={(e) => e.stopPropagation()}>
        <div className="file-preview-bar">
          <span className="file-preview-title" title={fileName}>{fileName}</span>
          <button type="button" className="btn-primary btn-sm" onClick={onDownload}>Download</button>
          <button type="button" className="btn-secondary btn-sm" onClick={onClose}>Close</button>
        </div>
        <div className="file-preview-body">
          {kind === 'image' ? (
            <img src={url} alt={fileName} />
          ) : (
            <iframe src={url} title={fileName} />
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

// A voice message: a small audio player. The bytes are fetched with the user's login (like every
// other attachment) and played from a local blob, so nothing is ever exposed on a public URL.
function VoiceMessage({ fileUrl, fileName }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    fetchBlob(fileUrl, voiceMime(fileName))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => { if (!cancelled) setError('Could not load voice message'); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [fileUrl, fileName]);

  // Chrome/Electron record WebM without a length, so the player would show 0:00 and refuse to seek.
  // Jumping to the end once makes the browser learn the real duration.
  function fixDuration(e) {
    const el = e.currentTarget;
    if (el.duration === Infinity) {
      el.currentTime = 1e101;
      const reset = () => { el.removeEventListener('timeupdate', reset); el.currentTime = 0; };
      el.addEventListener('timeupdate', reset);
    }
  }

  return (
    <div className="voice-message">
      {src
        ? <audio controls preload="metadata" src={src} onLoadedMetadata={fixDuration} />
        : <span className="muted small voice-message-loading">{error || <><SpinnerIcon size={16} /> Voice message…</>}</span>}
    </div>
  );
}

// The attachment inside a chat bubble: image thumbnail / file chip with
// Preview (images + PDFs) and Download. Voice messages get an audio player instead.
export default function FileAttachment({ fileUrl, fileName }) {
  if (isVoiceFile(fileName)) return <VoiceMessage fileUrl={fileUrl} fileName={fileName} />;
  return <GenericAttachment fileUrl={fileUrl} fileName={fileName} />;
}

function GenericAttachment({ fileUrl, fileName }) {
  const ext = extOf(fileName) || extOf(storedName(fileUrl));
  const imageType = IMAGE_TYPES[ext];
  const kind = imageType ? 'image' : ext === 'pdf' ? 'pdf' : null;

  const [thumb, setThumb] = useState(null);
  const [preview, setPreview] = useState(null); // { url }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Images show a thumbnail straight in the bubble.
  useEffect(() => {
    if (kind !== 'image') return undefined;
    let revoked = false;
    let objectUrl = null;
    fetchBlob(fileUrl, imageType)
      .then((blob) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setThumb(objectUrl);
      })
      .catch(() => { if (!revoked) setError('Could not load image'); });
    return () => { revoked = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [fileUrl, kind, imageType]);

  useEffect(() => () => { if (preview?.url && kind === 'pdf') URL.revokeObjectURL(preview.url); }, [preview, kind]);

  async function download() {
    setBusy(true); setError('');
    try {
      const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
      if (isAndroid) {
        // Android WebView (Capacitor) ignores blob: <a download> links; use a short-lived
        // signed HTTPS URL so Android's native DownloadManager saves it to Downloads.
        const name = storedName(fileUrl);
        const { data } = await api.post(`/api/files/${encodeURIComponent(name)}/download-link`, { fileName });
        const a = document.createElement('a');
        a.href = `${API_BASE}${data.url}`;
        a.download = fileName || name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return;
      }
      saveBlob(await fetchBlob(fileUrl), fileName);
    } catch {
      setError('Download failed');
    } finally {
      setBusy(false);
    }
  }

  async function openPreview() {
    if (kind === 'image') {
      if (thumb) setPreview({ url: thumb });
      return;
    }
    setBusy(true); setError('');
    try {
      const blob = await fetchBlob(fileUrl, PDF_TYPE);
      setPreview({ url: URL.createObjectURL(blob) });
    } catch {
      setError('Could not open preview');
    } finally {
      setBusy(false);
    }
  }

  function closePreview() {
    if (preview?.url && kind === 'pdf') URL.revokeObjectURL(preview.url);
    setPreview(null);
  }

  return (
    <div className="file-attachment">
      {kind === 'image' && thumb && (
        <button type="button" className="file-thumb" onClick={openPreview} title="Click to preview">
          <img
            src={thumb}
            alt={fileName}
            onLoad={(e) => {
              const body = e.currentTarget.closest('.chat-body');
              if (body && body.scrollHeight - body.scrollTop - body.clientHeight < 320) {
                body.scrollTop = body.scrollHeight;
              }
            }}
          />
        </button>
      )}
      <div className="file-chip" title={fileName}>
        <span className="file-chip-icon">{busy ? <SpinnerIcon size={18} /> : <FileIcon size={18} />}</span>
        <span className="file-chip-name">{fileName}</span>
        <span className="file-chip-actions">
          {kind && <button type="button" onClick={openPreview} disabled={busy || (kind === 'image' && !thumb)}>Preview</button>}
          <button type="button" onClick={download} disabled={busy}>Download</button>
        </span>
      </div>
      {error && <div className="file-error">{error}</div>}
      {preview && (
        <PreviewModal kind={kind} url={preview.url} fileName={fileName} onDownload={download} onClose={closePreview} />
      )}
    </div>
  );
}
