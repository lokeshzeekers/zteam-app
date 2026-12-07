// Voice messages are ordinary file messages whose name is voice-<timestamp>.<ext>
// (see components/VoiceRecorder.jsx). No separate message type, so nothing in the database
// or the older apps needs to change; the chat just recognises the name and plays it.
const VOICE_RE = /^voice-\d+\.(webm|ogg|m4a|mp4)$/i;

export const VOICE_MIME = { webm: 'audio/webm', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'audio/mp4' };

export function isVoiceFile(fileName) {
  return VOICE_RE.test(String(fileName || ''));
}

export function voiceMime(fileName) {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  return VOICE_MIME[ext] || 'audio/webm';
}

// What to show in a one-line preview (inbox, reply bar, pinned bar).
export function fileLabel(fileName) {
  return isVoiceFile(fileName) ? 'Voice message' : (fileName || 'Attachment');
}
