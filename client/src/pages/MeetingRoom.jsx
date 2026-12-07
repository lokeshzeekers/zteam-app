import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../api';
import { getSocket } from '../socket';
import { useAuth } from '../context/AuthContext';
import { startScreenShare } from '../utils/screenShare';
import { MicIcon, MicOffIcon, VideoIcon, VideoOffIcon, LeaveIcon, ScreenShareIcon, ChatBubbleIcon, PinIcon } from '../components/CallIcons';
import { resolveAvatarUrl } from '../components/Avatar';
import { confirmDialog } from '../dialogs';

function buildRtcConfig() {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const turn = import.meta.env.VITE_TURN_URL;
  if (turn) {
    iceServers.push({
      urls: turn.split(',').map((u) => u.trim()),
      username: import.meta.env.VITE_TURN_USERNAME,
      credential: import.meta.env.VITE_TURN_CREDENTIAL,
    });
  }
  return { iceServers };
}
const RTC_CONFIG = buildRtcConfig();

function MediaTile({
  stream, name, avatarUrl, isVideoMeeting, isLocal, audioMuted, videoOff,
  isScreenSharing, isPinned, isDimmed, onTogglePin,
}) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== (stream || null)) el.srcObject = stream || null;
    if (stream) el.play?.().catch(() => {});
  }, [stream, isVideoMeeting, isScreenSharing]);

  const hasVideoTrack = !!stream && stream.getVideoTracks().length > 0;
  const showVideo = (isVideoMeeting || isScreenSharing) && hasVideoTrack && (!videoOff || isScreenSharing);

  return (
    <div
      className={`meeting-tile${isPinned ? ' spotlight' : isDimmed ? ' filmstrip' : ''}`}
      onClick={onTogglePin}
      title={isPinned ? 'Click to unpin' : `Click to spotlight ${name}`}
    >
      {(isVideoMeeting || isScreenSharing) && (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted={isLocal}
          className={`${isLocal && !isScreenSharing ? 'mirrored' : ''} ${isScreenSharing ? 'screen-video' : ''} ${showVideo ? '' : 'video-hidden'}`}
        />
      )}
      {!isVideoMeeting && !isScreenSharing && !isLocal && <audio ref={ref} autoPlay />}
      {!showVideo && (
        avatarUrl
          ? <img src={resolveAvatarUrl(avatarUrl)} alt={name} className="meeting-avatar-img" />
          : <div className="meeting-avatar">{(name || '?').trim()[0]?.toUpperCase()}</div>
      )}
      <button
        type="button"
        className={`tile-pin-btn${isPinned ? ' active' : ''}`}
        onClick={(e) => { e.stopPropagation(); onTogglePin?.(); }}
        title={isPinned ? 'Unpin participant' : `Spotlight ${name}`}
        aria-label={isPinned ? 'Unpin participant' : `Spotlight ${name}`}
      >
        <PinIcon />
      </button>
      <div className="meeting-tile-label">
        {name}
        {isScreenSharing && <span className="presenting-badge">Presenting</span>}
        {audioMuted && <MicOffIcon />}
      </div>
    </div>
  );
}

function humanMediaError(err) {
  if (err?.message === 'INSECURE') {
    return "Your browser blocks the camera/microphone on this address. Open Zteam over HTTPS (or localhost) to speak in meetings.";
  }
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera/microphone permission was denied. Allow access in your browser to speak in this meeting.';
    case 'NotFoundError':
      return 'No microphone or camera was found on this device.';
    case 'NotReadableError':
      return 'Your camera/microphone is being used by another application.';
    default:
      return 'Could not access your camera/microphone.';
  }
}

async function getLocalMedia(wantsVideo) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('INSECURE');
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: true, video: wantsVideo }), notice: '' };
  } catch (err) {
    if (wantsVideo && err?.name !== 'NotAllowedError' && err?.name !== 'SecurityError') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        return { stream, notice: 'Your camera is not available, so you joined with audio only.' };
      } catch (err2) { throw err2; }
    }
    throw err;
  }
}

export default function MeetingRoom() {
  const { id } = useParams();
  const meetingId = Number(id);
  const navigate = useNavigate();
  const { user } = useAuth();

  const [meeting, setMeeting] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [notice, setNotice] = useState('');
  const [joined, setJoined] = useState(false);
  const [socketUp, setSocketUp] = useState(true);
  const [localStream, setLocalStream] = useState(null);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [peers, setPeers] = useState({}); // userId -> { name, avatarUrl, stream, audioMuted, videoOff, screenSharing }
  const [pinnedId, setPinnedId] = useState(null); // 'local' | String(userId) | null
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [unreadChat, setUnreadChat] = useState(0);
  const [ending, setEnding] = useState(false);

  const localStreamRef = useRef(null);
  const cameraTrackRef = useRef(null);
  const screenStreamRef = useRef(null);
  const pcsRef = useRef({});
  const pendingIceRef = useRef({});
  const nameMapRef = useRef({});
  const avatarMapRef = useRef({});
  const joinedRef = useRef(false);
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;
  const muteStateRef = useRef({ audioMuted: false, videoOff: false, screenSharing: false });
  const isVideoMeetingRef = useRef(true);
  const leaveRef = useRef(() => {});
  const chatEndRef = useRef(null);

  const setPeer = useCallback((userId, patch) => {
    setPeers((p) => ({
      ...p,
      [userId]: {
        name: nameMapRef.current[userId] || 'Member',
        avatarUrl: avatarMapRef.current[userId] || null,
        ...(p[userId] || {}),
        ...patch,
      },
    }));
  }, []);

  const removePeer = useCallback((userId) => {
    pcsRef.current[userId]?.close();
    delete pcsRef.current[userId];
    delete pendingIceRef.current[userId];
    setPeers((p) => { const next = { ...p }; delete next[userId]; return next; });
    setPinnedId((prev) => (prev === String(userId) ? null : prev));
  }, []);

  const stopScreenShareInternal = useCallback((notifyPeers = true) => {
    const scr = screenStreamRef.current;
    if (scr) {
      scr.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenSharing(false);
    muteStateRef.current.screenSharing = false;
    const camTrack = cameraTrackRef.current;
    Object.values(pcsRef.current).forEach((pc) => {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) sender.replaceTrack(camTrack || null).catch(() => {});
    });
    setLocalStream(localStreamRef.current);
    setPinnedId((prev) => (prev === 'local' ? null : prev));
    if (notifyPeers) {
      getSocket()?.emit('meeting-screen-share', { meetingId, sharing: false });
    }
  }, [meetingId]);

  useEffect(() => {
    let cancelled = false;
    const socket = getSocket();
    if (!socket) {
      setFatal({ title: 'Not connected', message: 'You are not connected to the server. Please refresh the page and sign in again.' });
      return undefined;
    }

    function makePeerConnection(otherId) {
      pcsRef.current[otherId]?.close();
      const pc = new RTCPeerConnection(RTC_CONFIG);
      pendingIceRef.current[otherId] = [];

      pc.onicecandidate = (e) => {
        if (e.candidate) socket.emit('meeting-webrtc-ice-candidate', { meetingId, to: otherId, candidate: e.candidate });
      };
      pc.ontrack = (e) => {
        const stream = e.streams[0] || new MediaStream([e.track]);
        setPeer(otherId, { stream });
      };
      const local = localStreamRef.current;
      if (local) local.getTracks().forEach((t) => pc.addTrack(t, local));

      // If currently screen sharing when a new peer joins, replace video track with screen track
      const activeScreenTrack = screenStreamRef.current?.getVideoTracks?.()[0];
      if (activeScreenTrack) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(activeScreenTrack).catch(() => {});
        else pc.addTrack(activeScreenTrack, screenStreamRef.current);
      } else if (!pc.getSenders().some((s) => s.track?.kind === 'video')) {
        pc.addTransceiver('video', { direction: 'sendrecv' });
      }

      pcsRef.current[otherId] = pc;
      return pc;
    }

    async function flushIce(otherId, pc) {
      const queued = pendingIceRef.current[otherId] || [];
      pendingIceRef.current[otherId] = [];
      for (const c of queued) { try { await pc.addIceCandidate(c); } catch (e) { /* stale candidate */ } }
    }

    async function connectToExistingPeer(otherId) {
      const pc = makePeerConnection(otherId);
      const local = localStreamRef.current;
      if (!local || local.getAudioTracks().length === 0) pc.addTransceiver('audio', { direction: 'recvonly' });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('meeting-webrtc-offer', { meetingId, to: otherId, offer: pc.localDescription });
    }

    function joinRoom() {
      return new Promise((resolve) => {
        socket.emit('meeting-join', { meetingId }, async (ack) => {
          if (cancelled) { if (ack?.ok) socket.emit('meeting-leave', { meetingId }); resolve(false); return; }
          if (!ack || ack.error) {
            setFatal({ title: "Can't join this meeting", message: ack?.error || 'The server did not respond. Please try again.' });
            resolve(false);
            return;
          }
          joinedRef.current = true;
          setJoined(true);
          for (const otherId of ack.existingPeers || []) {
            setPeer(otherId, {});
            try { await connectToExistingPeer(otherId); } catch (err) { console.error('Could not connect to peer', otherId, err); }
          }
          const { audioMuted: am, videoOff: vo, screenSharing: ss } = muteStateRef.current;
          if (am || vo) socket.emit('meeting-mute-update', { meetingId, audioMuted: am, videoMuted: vo });
          if (ss) socket.emit('meeting-screen-share', { meetingId, sharing: true });
          resolve(true);
        });
      });
    }

    const onPeerJoined = ({ userId, name }) => {
      nameMapRef.current[userId] = name;
      setPeer(userId, { name });
      const { audioMuted: am, videoOff: vo, screenSharing: ss } = muteStateRef.current;
      if (am || vo) socket.emit('meeting-mute-update', { meetingId, audioMuted: am, videoMuted: vo });
      if (ss) socket.emit('meeting-screen-share', { meetingId, sharing: true });
    };
    const onOffer = async ({ meetingId: mid, from, offer }) => {
      if (mid !== meetingId) return;
      try {
        const pc = pcsRef.current[from] || makePeerConnection(from);
        await pc.setRemoteDescription(offer);
        await flushIce(from, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('meeting-webrtc-answer', { meetingId, to: from, answer: pc.localDescription });
        setPeer(from, {});
      } catch (err) { console.error('Failed to answer offer', err); }
    };
    const onAnswer = async ({ meetingId: mid, from, answer }) => {
      if (mid !== meetingId) return;
      const pc = pcsRef.current[from];
      if (!pc) return;
      try { await pc.setRemoteDescription(answer); await flushIce(from, pc); } catch (err) { console.error('Failed to apply answer', err); }
    };
    const onIce = async ({ meetingId: mid, from, candidate }) => {
      if (mid !== meetingId) return;
      const pc = pcsRef.current[from];
      if (!pc || !pc.remoteDescription) {
        (pendingIceRef.current[from] ||= []).push(candidate);
        return;
      }
      try { await pc.addIceCandidate(candidate); } catch (err) { /* ignore */ }
    };
    const onPeerLeft = ({ userId }) => removePeer(userId);
    const onMuteUpdate = ({ userId, audioMuted: am, videoMuted: vm }) => setPeer(userId, { audioMuted: am, videoOff: vm });
    const onPeerScreenShare = ({ userId, sharing }) => {
      setPeer(userId, { screenSharing: !!sharing });
      if (sharing) setPinnedId(String(userId));
      else setPinnedId((prev) => (prev === String(userId) ? null : prev));
    };
    const onMeetingChat = (msg) => {
      if (msg.meetingId !== meetingId) return;
      setChatMessages((prev) => [...prev, msg]);
      if (!chatOpenRef.current && msg.senderId !== user?.id) setUnreadChat((u) => u + 1);
    };
    const onEnded = ({ meetingId: mid, title, cancelled: wasCancelled }) => {
      if (mid !== meetingId) return;
      teardown();
      setFatal({
        title: wasCancelled ? 'Meeting cancelled' : 'Meeting ended',
        message: wasCancelled ? `"${title}" was cancelled by the host.` : 'The host ended this meeting for everyone.',
      });
    };
    const onDisconnect = () => setSocketUp(false);
    const onConnect = () => {
      setSocketUp(true);
      if (joinedRef.current) joinRoom();
    };

    socket.on('meeting-peer-joined', onPeerJoined);
    socket.on('meeting-webrtc-offer', onOffer);
    socket.on('meeting-webrtc-answer', onAnswer);
    socket.on('meeting-webrtc-ice-candidate', onIce);
    socket.on('meeting-peer-left', onPeerLeft);
    socket.on('meeting-mute-update', onMuteUpdate);
    socket.on('meeting-screen-share', onPeerScreenShare);
    socket.on('meeting-chat-message', onMeetingChat);
    socket.on('meeting-ended', onEnded);
    socket.on('disconnect', onDisconnect);
    socket.on('connect', onConnect);
    setSocketUp(socket.connected);

    function teardown() {
      stopScreenShareInternal(false);
      if (joinedRef.current) {
        socket.emit('meeting-leave', { meetingId });
        joinedRef.current = false;
      }
      Object.values(pcsRef.current).forEach((pc) => pc.close());
      pcsRef.current = {};
      pendingIceRef.current = {};
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      cameraTrackRef.current = null;
    }
    leaveRef.current = () => { teardown(); navigate('/meetings'); };

    async function start() {
      try {
        const { data } = await api.get('/api/meetings');
        if (cancelled) return;
        const found = data.meetings.find((m) => m.id === meetingId);
        if (!found) {
          setFatal({ title: 'Meeting not found', message: "This meeting doesn't exist any more, or you weren't invited to it." });
          return;
        }
        if (found.status === 'ended' || found.status === 'cancelled') {
          setFatal({ title: 'Meeting over', message: `This meeting has ${found.status}.` });
          return;
        }
        if (found.status === 'scheduled' && !found.isOwner) {
          setFatal({ title: 'Not started yet', message: 'The host has not started this meeting yet. You can join as soon as it goes live.' });
          return;
        }
        setMeeting(found);
        found.participants.forEach((p) => {
          nameMapRef.current[p.id] = p.name;
          avatarMapRef.current[p.id] = p.avatarUrl || null;
        });
        const wantsVideo = found.callType === 'video';
        isVideoMeetingRef.current = wantsVideo;

        try {
          const { stream, notice: n } = await getLocalMedia(wantsVideo);
          if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
          localStreamRef.current = stream;
          cameraTrackRef.current = stream.getVideoTracks()[0] || null;
          setLocalStream(stream);
          if (n) setNotice(n);
        } catch (mediaErr) {
          if (cancelled) return;
          setNotice(`${humanMediaError(mediaErr)} You joined as a viewer.`);
        }

        await joinRoom();
      } catch (err) {
        if (cancelled) return;
        setFatal({ title: "Can't join this meeting", message: err?.response?.data?.error || 'Something went wrong while joining. Please try again.' });
      }
    }
    start();

    return () => {
      cancelled = true;
      socket.off('meeting-peer-joined', onPeerJoined);
      socket.off('meeting-webrtc-offer', onOffer);
      socket.off('meeting-webrtc-answer', onAnswer);
      socket.off('meeting-webrtc-ice-candidate', onIce);
      socket.off('meeting-peer-left', onPeerLeft);
      socket.off('meeting-mute-update', onMuteUpdate);
      socket.off('meeting-screen-share', onPeerScreenShare);
      socket.off('meeting-chat-message', onMeetingChat);
      socket.off('meeting-ended', onEnded);
      socket.off('disconnect', onDisconnect);
      socket.off('connect', onConnect);
      teardown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId]);

  useEffect(() => {
    if (chatOpen) {
      setUnreadChat(0);
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatOpen, chatMessages]);

  const hasAudio = !!localStream && localStream.getAudioTracks().length > 0;
  const hasVideo = !!cameraTrackRef.current;

  function toggleAudio() {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    const muted = !track.enabled;
    setAudioMuted(muted);
    muteStateRef.current.audioMuted = muted;
    getSocket()?.emit('meeting-mute-update', { meetingId, audioMuted: muted, videoMuted: muteStateRef.current.videoOff });
  }

  function toggleVideo() {
    const track = cameraTrackRef.current;
    if (!track) return;
    track.enabled = !track.enabled;
    const off = !track.enabled;
    setVideoOff(off);
    muteStateRef.current.videoOff = off;
    getSocket()?.emit('meeting-mute-update', { meetingId, audioMuted: muteStateRef.current.audioMuted, videoMuted: off });
  }

  async function toggleScreenShare() {
    if (screenSharing) {
      stopScreenShareInternal(true);
      return;
    }
    let scrStream;
    try {
      scrStream = await startScreenShare();
    } catch (err) {
      if (!err.silent) setNotice(err.message);
      return;
    }
    try {
      const screenTrack = scrStream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = scrStream;
      setScreenSharing(true);
      muteStateRef.current.screenSharing = true;
      setLocalStream(scrStream);
      setPinnedId('local');

      for (const [peerId, pc] of Object.entries(pcsRef.current)) {
        const videoTransceiver = pc.getTransceivers().find((t) => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        if (videoTransceiver) {
          videoTransceiver.direction = 'sendrecv';
          await videoTransceiver.sender.replaceTrack(screenTrack);
        } else {
          pc.addTrack(screenTrack, scrStream);
        }
        if (pc.signalingState === 'stable') {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          getSocket()?.emit('meeting-webrtc-offer', { meetingId, to: Number(peerId), offer: pc.localDescription });
        }
      }

      getSocket()?.emit('meeting-screen-share', { meetingId, sharing: true });
      screenTrack.onended = () => stopScreenShareInternal(true);
    } catch (err) {
      scrStream?.getTracks().forEach((t) => t.stop());
      stopScreenShareInternal(false);
      if (err?.name !== 'NotAllowedError') {
        setNotice('Could not start screen sharing.');
      }
    }
  }

  function sendChatMessage(e) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    getSocket()?.emit('meeting-chat-message', { meetingId, text });
    setChatInput('');
  }

  async function endForEveryone() {
    if (!(await confirmDialog('End this meeting for everyone?', { confirmText: 'End meeting' }))) return;
    setEnding(true);
    try {
      await api.post(`/api/meetings/${meetingId}/end`);
    } catch (err) {
      setEnding(false);
      setNotice(err?.response?.data?.error || 'Could not end the meeting.');
    }
  }

  if (fatal) {
    return (
      <div className="meeting-message">
        <div className="meeting-message-card">
          <h3>{fatal.title}</h3>
          <p>{fatal.message}</p>
          <button type="button" className="primary-btn" onClick={() => navigate('/meetings')}>Back to Meetings</button>
        </div>
      </div>
    );
  }

  const isVideoMeeting = meeting ? meeting.callType === 'video' : true;
  const peerEntries = Object.entries(peers);
  const status = !socketUp ? 'Reconnecting…' : joined ? 'Connected' : 'Connecting…';

  // Build unified participant list so pinned participant renders first in spotlight mode
  const allTiles = [
    {
      tileId: 'local',
      isLocal: true,
      stream: localStream,
      name: 'You',
      avatarUrl: user?.avatarUrl,
      audioMuted,
      videoOff,
      isScreenSharing: screenSharing,
    },
    ...peerEntries.map(([userId, p]) => ({
      tileId: String(userId),
      isLocal: false,
      stream: p.stream,
      name: p.name,
      avatarUrl: p.avatarUrl,
      audioMuted: p.audioMuted,
      videoOff: p.videoOff,
      isScreenSharing: !!p.screenSharing,
    })),
  ];

  const hasValidPin = !!pinnedId && allTiles.some((t) => t.tileId === pinnedId);
  const orderedTiles = hasValidPin
    ? [...allTiles.filter((t) => t.tileId === pinnedId), ...allTiles.filter((t) => t.tileId !== pinnedId)]
    : allTiles;

  return (
    <div className="meeting-room">
      <div className="meeting-room-header">
        <strong>{meeting?.title || 'Meeting'}</strong>
        <div className="header-meta">
          {hasValidPin && (
            <button type="button" className="call-grid-reset-btn" onClick={() => setPinnedId(null)}>
              Grid view
            </button>
          )}
          <span className="meeting-pill">{peerEntries.length + 1} in call</span>
          <span className={`meeting-pill ${socketUp && joined ? 'ok' : ''}`}><span className="live-dot" />{status}</span>
        </div>
      </div>

      {notice && <div className="meeting-notice">{notice}</div>}

      <div className={`meeting-main-area${chatOpen ? ' with-chat' : ''}`}>
        <div className={`meeting-grid${hasValidPin ? ' has-spotlight' : ''}`}>
          {orderedTiles.map((t) => (
            <MediaTile
              key={t.tileId}
              isLocal={t.isLocal}
              stream={t.stream}
              name={t.name}
              avatarUrl={t.avatarUrl}
              isVideoMeeting={isVideoMeeting}
              audioMuted={t.audioMuted}
              videoOff={t.videoOff}
              isScreenSharing={t.isScreenSharing}
              isPinned={hasValidPin && pinnedId === t.tileId}
              isDimmed={hasValidPin && pinnedId !== t.tileId}
              onTogglePin={() => setPinnedId((prev) => (prev === t.tileId ? null : t.tileId))}
            />
          ))}
        </div>

        {chatOpen && (
          <aside className="call-chat-drawer" aria-label="In-meeting chat">
            <div className="call-chat-header">
              <strong>Meeting Chat</strong>
              <button type="button" className="icon-btn-sm" onClick={() => setChatOpen(false)} aria-label="Close chat">×</button>
            </div>
            <div className="call-chat-messages">
              {chatMessages.length === 0 && (
                <div className="muted small" style={{ textAlign: 'center', marginTop: 24 }}>
                  Messages sent here are visible to everyone in this meeting.
                </div>
              )}
              {chatMessages.map((m) => (
                <div key={m.id} className={`call-chat-msg${m.senderId === user?.id ? ' me' : ''}`}>
                  <div className="call-chat-meta">
                    <span>{m.senderId === user?.id ? 'You' : m.senderName}</span>
                    <span>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  <div className="call-chat-text">{m.text}</div>
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>
            <form className="call-chat-form" onSubmit={sendChatMessage}>
              <input
                type="text"
                placeholder="Type a message..."
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
              />
              <button type="submit" disabled={!chatInput.trim()}>Send</button>
            </form>
          </aside>
        )}
      </div>

      <div className="meeting-controls">
        <button
          type="button"
          className={`meeting-control-btn ${audioMuted ? 'muted' : ''}`}
          onClick={toggleAudio}
          disabled={!hasAudio}
          title={audioMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-label={audioMuted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {audioMuted ? <MicOffIcon /> : <MicIcon />}
        </button>
        {isVideoMeeting && (
          <button
            type="button"
            className={`meeting-control-btn ${videoOff ? 'muted' : ''}`}
            onClick={toggleVideo}
            disabled={!hasVideo || screenSharing}
            title={videoOff ? 'Turn camera on' : 'Turn camera off'}
            aria-label={videoOff ? 'Turn camera on' : 'Turn camera off'}
          >
            {videoOff ? <VideoOffIcon /> : <VideoIcon />}
          </button>
        )}
        <button
          type="button"
          className={`meeting-control-btn ${screenSharing ? 'active-share' : ''}`}
          onClick={toggleScreenShare}
          title={screenSharing ? 'Stop sharing screen' : 'Share screen'}
          aria-label={screenSharing ? 'Stop sharing screen' : 'Share screen'}
        >
          <ScreenShareIcon />
        </button>
        <button
          type="button"
          className={`meeting-control-btn ${chatOpen ? 'active-chat' : ''}`}
          onClick={() => setChatOpen((o) => !o)}
          title="Meeting chat"
          aria-label="Meeting chat"
        >
          <ChatBubbleIcon />
          {unreadChat > 0 && <span className="call-chat-badge">{unreadChat}</span>}
        </button>
        <button type="button" className="meeting-pill-btn" onClick={() => leaveRef.current()} aria-label="Leave meeting">
          <LeaveIcon /> Leave
        </button>
        {meeting?.isOwner && (
          <button type="button" className="meeting-pill-btn ghost" onClick={endForEveryone} disabled={ending}>
            {ending ? 'Ending…' : 'End for everyone'}
          </button>
        )}
      </div>
    </div>
  );
}
