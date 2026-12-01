import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import api, { API_BASE } from '../api';

export function resolveAvatarUrl(avatarUrl) {
  if (!avatarUrl) return null;
  if (avatarUrl.startsWith('http://') || avatarUrl.startsWith('https://') || avatarUrl.startsWith('data:') || avatarUrl.startsWith('blob:')) {
    return avatarUrl;
  }
  return `${API_BASE}${avatarUrl}`;
}

export default function Avatar({ name, avatarUrl, status, size = 36, bg, className = '', isHeader = false, zoomable = true }) {
  const [broken, setBroken] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  useEffect(() => { setBroken(false); }, [avatarUrl]);

  useEffect(() => {
    if (!lightboxOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setLightboxOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightboxOpen]);

  const src = !broken ? resolveAvatarUrl(avatarUrl) : null;
  const initial = (name || '?').trim().charAt(0).toUpperCase();
  const statusClass = status === 'online' ? ' online' : status === 'offline' ? ' offline' : '';
  const baseClass = isHeader ? 'chat-avatar' : 'avatar';
  const canZoom = Boolean(src && zoomable);
  const style = {
    ...(size !== 36 && !isHeader ? { width: size, height: size, fontSize: Math.round(size * 0.42) } : {}),
    ...(bg && !src ? { background: bg } : {}),
    ...(canZoom ? { cursor: 'zoom-in' } : {}),
  };

  function handleClick(e) {
    if (!canZoom) return;
    e.stopPropagation();
    setLightboxOpen(true);
  }

  return (
    <>
      <div
        className={`${baseClass}${statusClass}${src ? ' has-photo' : ''}${className ? ` ${className}` : ''}`}
        style={style}
        onClick={handleClick}
        title={canZoom ? `View ${name || 'profile'} photo` : undefined}
      >
        {src ? (
          <img
            src={src}
            alt={name || 'Avatar'}
            className="avatar-img"
            onError={() => setBroken(true)}
          />
        ) : (
          initial
        )}
      </div>

      {lightboxOpen && src && createPortal(
        <div
          className="dp-lightbox-backdrop"
          onClick={(e) => { e.stopPropagation(); setLightboxOpen(false); }}
          role="dialog"
          aria-modal="true"
          aria-label={name ? `${name} profile photo` : 'Profile photo'}
        >
          <div className="dp-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="dp-lightbox-header">
              <strong>{name || 'Profile photo'}</strong>
              <button
                type="button"
                className="dp-lightbox-close"
                onClick={() => setLightboxOpen(false)}
                aria-label="Close photo"
              >
                ×
              </button>
            </div>
            <img src={src} alt={name || 'Profile photo'} className="dp-lightbox-img" />
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export function AvatarUploader({ name, avatarUrl, onChange, label = 'Profile photo', bg }) {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState('');

  async function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    setUploading(true);
    try {
      const form = new FormData();
      form.append('avatar', file);
      const { data } = await api.post('/api/files/avatar', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      onChange(data.avatarUrl);
    } catch (error) {
      setErr(error?.response?.data?.error || 'Could not upload photo');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="avatar-uploader">
      <Avatar name={name || '?'} avatarUrl={avatarUrl} size={64} bg={bg} />
      <div className="avatar-uploader-actions">
        <div className="avatar-uploader-label">{label}</div>
        <div className="avatar-uploader-btns">
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            style={{ display: 'none' }}
            onChange={handleFile}
          />
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? 'Uploading…' : (avatarUrl ? 'Change photo' : 'Upload photo')}
          </button>
          {avatarUrl && (
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={uploading}
              onClick={() => onChange(null)}
            >
              Remove
            </button>
          )}
        </div>
        {err && <div className="auth-error" style={{ marginTop: 6, padding: '4px 8px', fontSize: 12 }}>{err}</div>}
      </div>
    </div>
  );
}
