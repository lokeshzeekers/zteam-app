import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../api';
import { getSocket } from '../socket';
import { notifyDesktop, closeNotification, flashTaskbar, clearFlash, playPing } from '../notify';
import { startScreenShare } from '../utils/screenShare';
import { MicIcon, MicOffIcon, VideoIcon, VideoOffIcon, LeaveIcon, ScreenShareIcon, ChatBubbleIcon, PinIcon, PhoneCallIcon } from './CallIcons';
import { useAuth } from '../context/AuthContext';

const ICE_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const callTag = (callerId) => `zteam-call-${callerId}`;

function FullscreenToggleIcon({ active }) {
  return active ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" y1="10" x2="21" y2="3" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function ParticipantBadgeIcon({ sharing }) {
  return sharing ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 21a8 8 0 0 0-16 0" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

function RemotePeerTile({ peer, callType, isPinned, hasSpotlight, onTogglePin }) {
  const mediaRef = useRef(null);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !peer.stream) return;
    if (el.srcObject !== peer.stream) {
      el.srcObject = peer.stream;
    }
    el.play?.().catch(() => {});
  }, [peer.stream]);

  const showVideo = callType === 'video' || peer.screenSharing;

  return (
    <div
      className={`meeting-tile${isPinned ? ' spotlight' : hasSpotlight ? ' filmstrip' : ''}`}
      onClick={onTogglePin}
      title={isPinned ? 'Unpin' : 'Click to spotlight'}
    >
      {showVideo ? (
        <video
          ref={mediaRef}
          autoPlay
          playsInline
          className={peer.screenSharing ? 'screen-video' : ''}
        />
      ) : (
        <audio ref={mediaRef} autoPlay />
      )}
      <button
        type="button"
        className={`tile-pin-btn${isPinned ? ' active' : ''}`}
        onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
        title={isPinned ? 'Unpin' : 'Spotlight'}
        aria-label={isPinned ? `Unpin ${peer.name || 'Colleague'}` : `Spotlight ${peer.name || 'Colleague'}`}
      >
        <PinIcon />
      </button>
      <div className="meeting-tile-label">
        <ParticipantBadgeIcon sharing={peer.screenSharing} />
        <span>{peer.name || 'Colleague'}</span>
        {peer.screenSharing && <span className="presenting-badge">Presenting</span>}
      </div>
    </div>
  );
}

async function getMedia(callType) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Your browser blocks the microphone on this address. Open Zteam over HTTPS (or localhost) to make calls.');
  }
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: true, video: callType === 'video' }), callType };
  } catch (err) {
    if (callType === 'video' && err?.name !== 'NotAllowedError') {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      return { stream, callType: 'audio' };
    }
    if (err?.name === 'NotAllowedError') throw new Error('Microphone/camera permission was denied. Allow access in your browser and try again.');
    if (err?.name === 'NotFoundError') throw new Error('No microphone was found on this device.');
    throw new Error('Could not access your microphone/camera.');
  }
}

export default function CallManager() {
  const { user } = useAuth();
  const meRef = useRef(user?.id);
  meRef.current = user?.id;

  const [incoming, setIncoming] = useState(null);
  const [activeCall, setActiveCall] = useState(null);
  const [remotePeers, setRemotePeers] = useState([]);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [pinnedTile, setPinnedTile] = useState(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [unreadChat, setUnreadChat] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteSearch, setInviteSearch] = useState('');
  const [friends, setFriends] = useState([]);
  const [invitedIds, setInvitedIds] = useState([]);
  const [toast, setToast] = useState('');

  const incomingRef = useRef(null);
  const activeRef = useRef(null);
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;

  const peersMapRef = useRef(new Map());
  const localStreamRef = useRef(null);
  const cameraTrackRef = useRef(null);
  const screenStreamRef = useRef(null);
  const localVideoRef = useRef(null);
  const callModalRef = useRef(null);
  const invitePopoverRef = useRef(null);
  const inviteBtnRef = useRef(null);
  const chatEndRef = useRef(null);
  const toastTimer = useRef(null);

  const setIncomingBoth = (v) => { incomingRef.current = v; setIncoming(v); };
  const setActiveBoth = (v) => { activeRef.current = v; setActiveCall(v); };
  const patchActive = (patch) => { if (activeRef.current) setActiveBoth({ ...activeRef.current, ...patch }); };

  function syncRemotePeersState() {
    const list = [...peersMapRef.current.values()].map((p) => ({
      id: p.id,
      name: p.name,
      stream: p.stream,
      screenSharing: Boolean(p.screenSharing),
    }));
    setRemotePeers(list);
    return list;
  }

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  }

  function dismissIncoming(callerId) {
    setIncomingBoth(null);
    closeNotification(callTag(callerId));
    clearFlash();
  }

  function removePeer(peerId) {
    const pid = Number(peerId);
    const entry = peersMapRef.current.get(pid);
    if (entry) {
      try { entry.pc?.close(); } catch { /* ignore */ }
      peersMapRef.current.delete(pid);
    }
    setPinnedTile((prev) => (prev === `peer-${pid}` ? null : prev));
    const remaining = syncRemotePeersState();
    if (activeRef.current && remaining.length === 0) {
      teardown();
    }
  }

  function stopScreenShareInternal(notifyPeer = true) {
    const scr = screenStreamRef.current;
    if (scr) {
      scr.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenSharing(false);
    const camTrack = cameraTrackRef.current;

    for (const entry of peersMapRef.current.values()) {
      const sender = entry.pc?.getSenders?.().find((s) => s.track?.kind === 'video');
      if (sender && typeof sender.replaceTrack === 'function') {
        sender.replaceTrack(camTrack || null).catch(() => {});
      }
      if (notifyPeer) {
        getSocket()?.emit('call-screen-share', { to: entry.id, sharing: false });
      }
    }

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = camTrack ? new MediaStream([camTrack]) : localStreamRef.current;
    }
  }

  function teardown() {
    if (document.fullscreenElement === callModalRef.current) {
      document.exitFullscreen?.().catch(() => {});
    }
    stopScreenShareInternal(false);
    for (const entry of peersMapRef.current.values()) {
      try { entry.pc?.close(); } catch { /* ignore */ }
    }
    peersMapRef.current.clear();
    setRemotePeers([]);
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    cameraTrackRef.current = null;
    setActiveBoth(null);
    setAudioMuted(false);
    setVideoOff(false);
    setPinnedTile(null);
    setChatOpen(false);
    setChatMessages([]);
    setChatInput('');
    setUnreadChat(0);
    setInviteOpen(false);
    setInviteSearch('');
    setInvitedIds([]);
  }

  function ensurePeerEntry(peerId, peerName = '') {
    const pid = Number(peerId);
    const existing = peersMapRef.current.get(pid);
    if (existing) {
      if (peerName && !existing.name) {
        existing.name = peerName;
        syncRemotePeersState();
      }
      return existing;
    }

    const pc = new RTCPeerConnection(ICE_SERVERS);
    const defaultName = Number(activeRef.current?.withId) === pid && activeRef.current?.peerName
      ? activeRef.current.peerName
      : `Participant ${pid}`;
    const entry = {
      id: pid,
      name: peerName || defaultName,
      pc,
      stream: null,
      screenSharing: false,
      pendingIce: [],
    };
    peersMapRef.current.set(pid, entry);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        getSocket()?.emit('webrtc-ice-candidate', { to: pid, candidate: e.candidate });
      }
    };

    pc.ontrack = (e) => {
      const current = peersMapRef.current.get(pid);
      if (!current) return;
      current.stream = e.streams?.[0] || new MediaStream([e.track]);
      syncRemotePeersState();
    };

    pc.onconnectionstatechange = () => {
      const current = peersMapRef.current.get(pid);
      if (!current || current.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        patchActive({ status: 'active' });
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        removePeer(pid);
      }
    };

    const activeVideoTrack = screenStreamRef.current?.getVideoTracks?.()[0] || cameraTrackRef.current;
    const audioTrack = localStreamRef.current?.getAudioTracks?.()[0];
    if (audioTrack && localStreamRef.current) {
      pc.addTrack(audioTrack, localStreamRef.current);
    }
    if (activeVideoTrack) {
      pc.addTrack(activeVideoTrack, screenStreamRef.current || localStreamRef.current);
    } else if (!pc.getSenders().some((s) => s.track?.kind === 'video')) {
      pc.addTransceiver('video', { direction: 'sendrecv' });
    }

    syncRemotePeersState();
    return entry;
  }

  async function flushIce(entry) {
    if (!entry?.pc?.remoteDescription || !entry.pendingIce?.length) return;
    const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
    for (const c of queued) {
      try { await entry.pc.addIceCandidate(c); } catch { /* stale */ }
    }
  }

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(document.fullscreenElement === callModalRef.current);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!inviteOpen) return undefined;
    const onDocMouseDown = (e) => {
      const pop = invitePopoverRef.current;
      const btn = inviteBtnRef.current;
      if (pop?.contains(e.target) || btn?.contains(e.target)) return;
      setInviteOpen(false);
      setInviteSearch('');
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [inviteOpen]);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === callModalRef.current) {
        await document.exitFullscreen();
      } else if (callModalRef.current?.requestFullscreen) {
        await callModalRef.current.requestFullscreen();
      }
    } catch {
      showToast('Could not toggle fullscreen mode in this browser.');
    }
  }

  async function openInvitePicker() {
    const next = !inviteOpen;
    setInviteOpen(next);
    if (!next) {
      setInviteSearch('');
      return;
    }
    setInviteSearch('');
    try {
      const map = new Map();
      const activePeerIds = new Set([
        Number(user?.id),
        Number(activeRef.current?.withId),
        ...[...peersMapRef.current.keys()].map(Number),
      ]);
      const addPerson = (person) => {
        if (!person?.id || !person?.name) return;
        const pid = Number(person.id);
        if (activePeerIds.has(pid)) return;
        if (!map.has(pid)) map.set(pid, { id: pid, name: person.name });
      };

      const [connsRes, inboxRes] = await Promise.allSettled([
        api.get('/api/connections'),
        api.get('/api/messages/inbox'),
      ]);

      if (connsRes.status === 'fulfilled') {
        for (const c of connsRes.value?.data?.connections || []) {
          if (c.status !== 'accepted') continue;
          addPerson(c.user || (c.requesterId === user?.id ? c.receiver : c.requester));
        }
      }

      if (inboxRes.status === 'fulfilled') {
        for (const t of inboxRes.value?.data?.threads || []) {
          addPerson(t.user || t.peer || (t.otherUserId && t.otherUserName ? { id: t.otherUserId, name: t.otherUserName } : null));
        }
      }

      setFriends([...map.values()]);
    } catch {
      showToast('Could not load your friends list.');
    }
  }

  const filteredFriends = useMemo(() => {
    const q = inviteSearch.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => (f.name || '').toLowerCase().includes(q));
  }, [friends, inviteSearch]);

  function inviteColleague(target) {
    if (!target?.id || !activeRef.current) return;
    const pid = Number(target.id);
    getSocket()?.emit('call-invite', {
      calleeId: pid,
      callType: activeRef.current.callType || 'video',
    });
    setInvitedIds((prev) => (prev.includes(pid) ? prev : [...prev, pid]));
    showToast(`Invited ${target.name} to the call.`);
  }

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;

    const onIncoming = ({ callerId, callerName, callType, fromActiveCall }) => {
      if (activeRef.current && !fromActiveCall) return;
      // Alert first (sound + OS toast + taskbar), render second: the person is notified as soon as the
      // event arrives, not after React has finished re-rendering.
      playPing();
      notifyDesktop({
        title: fromActiveCall ? 'Call invitation' : callType === 'video' ? 'Incoming video call' : 'Incoming voice call',
        body: fromActiveCall ? `${callerName} invited you to join a call` : `${callerName} is calling you`,
        tag: callTag(callerId),
        kind: 'call',
      });
      flashTaskbar();
      setIncomingBoth({ callerId, callerName, callType, fromActiveCall: Boolean(fromActiveCall) });
    };

    const onAccepted = async ({ by }) => {
      const pid = Number(by);
      if (!activeRef.current) return;
      patchActive({ status: 'connecting' });
      try {
        const entry = ensurePeerEntry(pid);
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        getSocket()?.emit('webrtc-offer', { to: pid, offer });
      } catch (err) {
        console.error('Could not start peer connection with', pid, err);
        removePeer(pid);
      }
    };

    const onPeerJoined = async ({ userId, userName }) => {
      const pid = Number(userId);
      if (!activeRef.current || !pid || pid === Number(user?.id)) return;
      const entry = ensurePeerEntry(pid, userName);
      try {
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        getSocket()?.emit('webrtc-offer', { to: pid, offer });
      } catch (err) {
        console.error('Could not send offer to joined peer', pid, err);
      }
    };

    const onExistingPeers = ({ peers }) => {
      if (!activeRef.current || !Array.isArray(peers)) return;
      for (const p of peers) {
        const pid = Number(p.userId);
        if (pid && pid !== Number(user?.id)) {
          ensurePeerEntry(pid, p.userName);
        }
      }
    };

    const onRejected = ({ by }) => {
      const pid = Number(by);
      removePeer(pid);
      if (!peersMapRef.current.size && activeRef.current?.status === 'calling') {
        teardown();
        showToast('Call declined.');
      } else {
        showToast('Invite declined.');
      }
    };

    const onEnded = ({ by, reason } = {}) => {
      const pid = Number(by);
      if (incomingRef.current?.callerId === pid) {
        const name = incomingRef.current.callerName;
        dismissIncoming(pid);
        if (reason === 'missed') showToast(`Missed call from ${name}.`);
      }
      if (!activeRef.current) return;
      // Someone left but others are still in the call: drop only that person, stay in the call.
      if (reason === 'peer-left') {
        if (pid && peersMapRef.current.has(pid)) {
          const leaving = peersMapRef.current.get(pid)?.name;
          const pc = peersMapRef.current.get(pid)?.pc;
          try { pc?.close(); } catch { /* ignore */ }
          peersMapRef.current.delete(pid);
          setPinnedTile((prev) => (prev === `peer-${pid}` ? null : prev));
          syncRemotePeersState();
          showToast(`${leaving || 'A participant'} left the call.`);
        }
        if (peersMapRef.current.size > 0) return;
      }
      teardown();
      if (reason === 'no-answer') showToast('No answer.');
      else if (reason === 'disconnected') showToast('The call ended due to connection loss.');
      else if (reason === 'hangup' || reason === 'peer-left') showToast('The call ended.');
    };

    const onUnavailable = ({ calleeId, reason } = {}) => {
      const invitedId = Number(calleeId);
      const current = activeRef.current;
      const msg = reason === 'busy' ? 'That person is on another call.' : 'That person is offline.';
      if (invitedId) {
        setInvitedIds((prev) => prev.filter((id) => Number(id) !== invitedId));
      }
      if (current && invitedId && invitedId !== Number(current.withId)) {
        const entry = peersMapRef.current.get(invitedId);
        if (entry && !entry.stream) {
          try { entry.pc?.close(); } catch { /* ignore */ }
          peersMapRef.current.delete(invitedId);
          syncRemotePeersState();
        }
        showToast(msg);
        return;
      }
      if (current && current.status === 'calling') {
        teardown();
        showToast(msg);
        return;
      }
      showToast(msg);
    };

    const onOffer = async ({ from, fromName, offer }) => {
      const pid = Number(from);
      if (!activeRef.current) return;
      try {
        const entry = ensurePeerEntry(pid, fromName);
        await entry.pc.setRemoteDescription(offer);
        await flushIce(entry);
        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        getSocket()?.emit('webrtc-answer', { to: pid, answer });
      } catch (err) {
        console.error('Could not answer offer from', pid, err);
      }
    };

    const onAnswer = async ({ from, fromName, answer }) => {
      const pid = Number(from);
      const entry = peersMapRef.current.get(pid);
      if (!entry?.pc) return;
      if (fromName && entry.name.startsWith('Participant ')) {
        entry.name = fromName;
        syncRemotePeersState();
      }
      try {
        await entry.pc.setRemoteDescription(answer);
        await flushIce(entry);
      } catch (err) {
        console.error('Could not apply answer from', pid, err);
      }
    };

    const onIce = async ({ from, candidate }) => {
      const pid = Number(from);
      const entry = peersMapRef.current.get(pid);
      if (!entry) return;
      if (!entry.pc?.remoteDescription) {
        entry.pendingIce.push(candidate);
        return;
      }
      try { await entry.pc.addIceCandidate(candidate); } catch { /* stale */ }
    };

    const onScreenShare = ({ from, sharing }) => {
      const pid = Number(from);
      const entry = peersMapRef.current.get(pid);
      if (!entry) return;
      entry.screenSharing = Boolean(sharing);
      syncRemotePeersState();
      if (sharing) setPinnedTile(`peer-${pid}`);
      else setPinnedTile((prev) => (prev === `peer-${pid}` ? null : prev));
    };

    const onCallChat = (msg) => {
      if (!activeRef.current) return;
      setChatMessages((prev) => [...prev, msg]);
      if (!chatOpenRef.current) setUnreadChat((u) => u + 1);
    };

    const onDisconnect = () => {
      if (incomingRef.current) dismissIncoming(incomingRef.current.callerId);
      if (activeRef.current) {
        teardown();
        showToast('Connection lost — the call ended.');
      }
    };

    socket.on('incoming-call', onIncoming);
    socket.on('call-accepted', onAccepted);
    socket.on('call-peer-joined', onPeerJoined);
    socket.on('call-existing-peers', onExistingPeers);
    socket.on('call-rejected', onRejected);
          socket.on('call-invite-timeout', ({ calleeId, keepCall } = {}) => {
        const targetId = Number(calleeId);
        if (targetId && peersMapRef.current.has(targetId)) {
          const entry = peersMapRef.current.get(targetId);
          const hasRemoteStream = Boolean(entry?.stream && entry.stream.getTracks().length > 0);
          if (!hasRemoteStream) {
            removePeer(targetId);
          }
        }
        if (activeRef.current || keepCall) {
          showToast('No answer to invite.');
        }
      });

      socket.on('call-ended', onEnded);
    socket.on('call-unavailable', onUnavailable);
    socket.on('webrtc-offer', onOffer);
    socket.on('webrtc-answer', onAnswer);
    socket.on('webrtc-ice-candidate', onIce);
    socket.on('call-screen-share', onScreenShare);
    socket.on('call-chat-message', onCallChat);
    socket.on('disconnect', onDisconnect);

    return () => {
      socket.off('incoming-call', onIncoming);
      socket.off('call-accepted', onAccepted);
      socket.off('call-peer-joined', onPeerJoined);
      socket.off('call-existing-peers', onExistingPeers);
      socket.off('call-rejected', onRejected);
      socket.off('call-ended', onEnded);
      socket.off('call-unavailable', onUnavailable);
      socket.off('webrtc-offer', onOffer);
      socket.off('webrtc-answer', onAnswer);
      socket.off('webrtc-ice-candidate', onIce);
      socket.off('call-screen-share', onScreenShare);
      socket.off('call-chat-message', onCallChat);
      socket.off('disconnect', onDisconnect);
    };
  }, [user?.id]);

  useEffect(() => {
    if (chatOpen) {
      setUnreadChat(0);
      chatEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
    }
  }, [chatOpen, chatMessages.length]);

  useEffect(() => () => {
    clearTimeout(toastTimer.current);
    teardown();
  }, []);

  async function startCall(arg1, arg2 = 'video', arg3 = '') {
    const isObj = arg1 && typeof arg1 === 'object';
    const userId = Number(isObj ? arg1.userId : arg1);
    const callType = isObj ? (arg1.callType || 'video') : (arg2 || 'video');
    const userName = isObj ? (arg1.userName || '') : (arg3 || '');
    if (!userId || userId === meRef.current) return;
    if (activeRef.current) { showToast('You are already in a call.'); return; }
    const socket = getSocket();
    if (!socket?.connected) { showToast('Not connected to server.'); return; }
    let media;
    try { media = await getMedia(callType); }
    catch (err) { showToast(err.message); return; }
    localStreamRef.current = media.stream;
    cameraTrackRef.current = media.stream.getVideoTracks()[0] || null;
    setAudioMuted(false);
    setVideoOff(media.callType !== 'video');
    let resolvedName = (userName || '').trim();
    if (!resolvedName) {
      const targetId = Number(userId);
      const extractName = (item) => {
        if (!item || typeof item !== 'object') return '';
        const direct = item.name || item.fullName || item.displayName || item.userName || item.peerName || item.otherUserName || '';
        return typeof direct === 'string' && direct.trim() ? direct.trim() : '';
      };
      try {
        const [connsRes, inboxRes] = await Promise.allSettled([
          api.get('/api/connections'),
          api.get('/api/messages/inbox'),
        ]);
        if (!resolvedName && connsRes.status === 'fulfilled') {
          const rows = Array.isArray(connsRes.value?.data)
            ? connsRes.value.data
            : (connsRes.value?.data?.connections || connsRes.value?.data?.data || []);
          for (const c of rows) {
            const cands = [
              c.user,
              c.peer,
              c.target,
              Number(c.requesterId) === Number(meRef.current) ? c.receiver : c.requester,
              c.receiver,
              c.requester,
            ];
            for (const cand of cands) {
              const cid = Number(cand?.id ?? cand?.userId ?? cand?.peerId);
              if (cid === targetId) {
                const n = extractName(cand) || extractName(c);
                if (n) { resolvedName = n; break; }
              }
            }
            if (resolvedName) break;
          }
        }
        if (!resolvedName && inboxRes.status === 'fulfilled') {
          const threads = Array.isArray(inboxRes.value?.data)
            ? inboxRes.value.data
            : (inboxRes.value?.data?.threads || inboxRes.value?.data?.inbox || inboxRes.value?.data?.data || []);
          for (const t of threads) {
            const cands = [
              t.user,
              t.peer,
              t.otherUser,
              t.otherUserId ? { id: t.otherUserId, name: t.otherUserName || t.name } : null,
              t.peerId ? { id: t.peerId, name: t.peerName || t.name } : null,
            ];
            for (const cand of cands) {
              const cid = Number(cand?.id ?? cand?.userId ?? cand?.peerId);
              if (cid === targetId) {
                const n = extractName(cand) || extractName(t);
                if (n) { resolvedName = n; break; }
              }
            }
            if (resolvedName) break;
          }
        }
      } catch { /* fallback below */ }
    }
    peersMapRef.current.clear();
    ensurePeerEntry(userId, resolvedName);
    setActiveBoth({ withId: userId, peerName: resolvedName, callType: media.callType, status: 'calling' });
    socket.emit('call-request', { calleeId: userId, callType: media.callType });
  }

  async function acceptIncoming() {
    const inc = incomingRef.current;
    if (!inc) return;
    let media;
    try { media = await getMedia(inc.callType); }
    catch (err) {
      getSocket()?.emit('call-reject', { callerId: inc.callerId });
      dismissIncoming(inc.callerId);
      showToast(err.message);
      return;
    }
    if (incomingRef.current?.callerId !== inc.callerId) {
      media.stream.getTracks().forEach((t) => t.stop());
      return;
    }
    localStreamRef.current = media.stream;
    cameraTrackRef.current = media.stream.getVideoTracks()[0] || null;
    peersMapRef.current.clear();
    ensurePeerEntry(inc.callerId, inc.callerName);
    setActiveBoth({ withId: inc.callerId, peerName: inc.callerName, callType: inc.callType, status: 'connecting' });
    dismissIncoming(inc.callerId);
    getSocket().emit('call-accept', { callerId: inc.callerId });
  }

  function rejectIncoming() {
    const inc = incomingRef.current;
    if (!inc) return;
    getSocket()?.emit('call-reject', { callerId: inc.callerId });
    dismissIncoming(inc.callerId);
  }

  function endCall() {
    // Leave the call ONCE. The server knows who is in the call and tells the others; sending one
    // hang-up per participant used to end the call for people who should have stayed in it.
    const otherUserId = Number(activeRef.current?.withId || [...peersMapRef.current.keys()][0] || 0);
    getSocket()?.emit('call-end', { otherUserId });
    teardown();
  }

  function toggleAudio() {
    const track = localStreamRef.current?.getAudioTracks?.()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setAudioMuted(!track.enabled);
  }

  function toggleVideo() {
    const track = cameraTrackRef.current || localStreamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setVideoOff(!track.enabled);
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
      if (!err.silent) showToast(err.message);
      return;
    }
    try {
      const screenTrack = scrStream.getVideoTracks()[0];
      if (!screenTrack) {
        scrStream.getTracks().forEach((t) => t.stop());
        return;
      }
      screenStreamRef.current = scrStream;
      setScreenSharing(true);

      for (const entry of peersMapRef.current.values()) {
        try {
          const videoSender = entry.pc?.getSenders?.().find((s) => s.track?.kind === 'video')
            || entry.pc?.getTransceivers?.().find((t) => t.receiver?.track?.kind === 'video')?.sender;
          if (videoSender && typeof videoSender.replaceTrack === 'function') {
            await videoSender.replaceTrack(screenTrack);
          } else if (typeof entry.pc?.addTrack === 'function') {
            entry.pc.addTrack(screenTrack, scrStream);
          }
          getSocket()?.emit('call-screen-share', { to: entry.id, sharing: true });
        } catch (trackErr) {
          console.warn('Peer video track swap warning:', trackErr);
        }
      }

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = scrStream;
        localVideoRef.current.play?.().catch(() => {});
      }
      screenTrack.onended = () => stopScreenShareInternal(true);
    } catch (err) {
      stopScreenShareInternal(false);
      scrStream?.getTracks().forEach((t) => t.stop());
      showToast(err?.message || 'Could not start screen sharing.');
    }
  }

  function sendInCallChat(e) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || !activeRef.current) return;
    const recipients = new Set();
    if (activeRef.current.withId) recipients.add(Number(activeRef.current.withId));
    for (const pid of peersMapRef.current.keys()) recipients.add(Number(pid));
    for (const to of recipients) {
      getSocket()?.emit('call-chat-message', { to, text });
    }
    setChatMessages((prev) => [
      ...prev,
      { id: `local-${Date.now()}`, senderId: user?.id, senderName: 'You', text, createdAt: new Date().toISOString() },
    ]);
    setChatInput('');
  }

  useEffect(() => { window.__zteamStartCall = startCall; }, []);

  const bindLocal = (el) => {
    localVideoRef.current = el;
    const src = screenStreamRef.current || localStreamRef.current;
    if (el && src && el.srcObject !== src) el.srcObject = src;
  };

  const statusLabel = { calling: 'Calling…', connecting: 'Connecting…', active: 'On call' };
  const anyPeerSharing = remotePeers.some((p) => p.screenSharing);
  const hasAnyVideo = activeCall?.callType === 'video' || screenSharing || anyPeerSharing;
  const headerPeerLabel = remotePeers.length > 1
    ? `${remotePeers.length + 1} participants`
    : (remotePeers[0]?.name || activeCall?.peerName || '');

  return (
    <>
      {toast && <div className="call-toast" role="status">{toast}</div>}

      {incoming && !activeCall && (
        <div className="call-banner" role="alertdialog" aria-live="assertive" aria-label={`Incoming ${incoming.callType} call from ${incoming.callerName}`}>
          <span className="call-banner-icon" aria-hidden="true">
            {incoming.callType === 'video' ? <VideoIcon /> : <PhoneCallIcon />}
          </span>
          <span className="call-banner-text">
            <span className="call-banner-kind">
              {incoming.fromActiveCall
                ? 'Call invitation'
                : incoming.callType === 'video' ? 'Incoming video call' : 'Incoming voice call'}
            </span>
            <strong className="call-banner-name">{incoming.callerName}</strong>
            <span className="call-banner-sub">{incoming.fromActiveCall ? 'invited you to join a call' : 'Zteam · ringing'}</span>
          </span>
          <span className="call-banner-actions">
            <button type="button" className="call-banner-btn decline btn-reject" onClick={rejectIncoming} aria-label="Decline call">
              <LeaveIcon /><span>Decline</span>
            </button>
            <button type="button" className="call-banner-btn accept btn-accept" onClick={acceptIncoming} aria-label="Accept call">
              {incoming.callType === 'video' ? <VideoIcon /> : <PhoneCallIcon />}<span>Accept</span>
            </button>
          </span>
        </div>
      )}

      {activeCall && (
        <div className="call-modal" ref={callModalRef}>
          <div className={`call-modal-inner${chatOpen ? ' with-chat' : ''}`}>
            <div className="call-stage-wrap">
              <div className="call-status">
                <span>{headerPeerLabel ? `${headerPeerLabel} · ` : ''}{statusLabel[activeCall.status] || 'On call'}</span>
                <div className="call-status-actions">
                  {pinnedTile && (
                    <button type="button" className="call-grid-reset-btn" onClick={() => setPinnedTile(null)}>
                      Grid view
                    </button>
                  )}
                  <button
                    type="button"
                    className="call-fullscreen-btn"
                    onClick={toggleFullscreen}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                    title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  >
                    <FullscreenToggleIcon active={isFullscreen} />
                    <span>{isFullscreen ? 'Exit full screen' : 'Full screen'}</span>
                  </button>
                </div>
              </div>

              {hasAnyVideo ? (
                <div className={`meeting-grid call-video-grid${pinnedTile ? ' has-spotlight' : ''}${remotePeers.length > 1 ? ' multi-peer' : ''}`}>
                  <div
                    className={`meeting-tile${pinnedTile === 'local' ? ' spotlight' : pinnedTile ? ' filmstrip' : ''}`}
                    onClick={() => setPinnedTile((p) => (p === 'local' ? null : 'local'))}
                    title={pinnedTile === 'local' ? 'Unpin' : 'Click to spotlight'}
                  >
                    <video
                      ref={bindLocal}
                      autoPlay
                      muted
                      playsInline
                      className={`${screenSharing ? 'screen-video' : 'mirrored'} ${videoOff && !screenSharing ? 'video-hidden' : ''}`}
                    />
                    <button
                      type="button"
                      className={`tile-pin-btn${pinnedTile === 'local' ? ' active' : ''}`}
                      onClick={(e) => { e.stopPropagation(); setPinnedTile((p) => (p === 'local' ? null : 'local')); }}
                      title={pinnedTile === 'local' ? 'Unpin' : 'Spotlight'}
                      aria-label={pinnedTile === 'local' ? 'Unpin You' : 'Spotlight You'}
                    >
                      <PinIcon />
                    </button>
                    <div className="meeting-tile-label">
                      <ParticipantBadgeIcon sharing={screenSharing} />
                      <span>You</span>
                      {screenSharing && <span className="presenting-badge">Presenting</span>}
                      {audioMuted && <MicOffIcon />}
                    </div>
                  </div>

                  {remotePeers.map((peer) => {
                    const keyId = `peer-${peer.id}`;
                    return (
                      <RemotePeerTile
                        key={peer.id}
                        peer={peer}
                        callType={activeCall.callType}
                        isPinned={pinnedTile === keyId}
                        hasSpotlight={Boolean(pinnedTile)}
                        onTogglePin={() => setPinnedTile((p) => (p === keyId ? null : keyId))}
                      />
                    );
                  })}
                </div>
              ) : (
                remotePeers.map((peer) => (
                  <RemotePeerTile
                    key={peer.id}
                    peer={peer}
                    callType="audio"
                    isPinned={false}
                    hasSpotlight={false}
                    onTogglePin={() => {}}
                  />
                ))
              )}

              {inviteOpen && (
                <div className="call-invite-popover" ref={invitePopoverRef} role="dialog" aria-label="Invite a friend to call">
                  <div className="call-invite-header">
                    <strong>Invite friend</strong>
                    <button
                      type="button"
                      className="call-close-x-btn"
                      onClick={() => { setInviteOpen(false); setInviteSearch(''); }}
                      aria-label="Close invite list"
                    >
                      ×
                    </button>
                  </div>
                  <input
                    type="text"
                    className="call-invite-search"
                    placeholder="Search friends..."
                    value={inviteSearch}
                    onChange={(e) => setInviteSearch(e.target.value)}
                    aria-label="Search friends"
                    autoFocus
                  />
                  {filteredFriends.length === 0 ? (
                    <div className="muted small">
                      {friends.length === 0 ? 'No friends found in your connections.' : 'No matching friends.'}
                    </div>
                  ) : (
                    filteredFriends.map((person) => {
                      const alreadyInvited = invitedIds.includes(person.id);
                      return (
                        <button
                          key={person.id}
                          type="button"
                          className="call-invite-item"
                          onClick={() => inviteColleague(person)}
                        >
                          <span>{person.name}</span>
                          <span>{alreadyInvited ? 'Invited' : 'Invite'}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              <div className="meeting-controls">
                <button
                  type="button"
                  className={`meeting-control-btn ${audioMuted ? 'muted' : ''}`}
                  onClick={toggleAudio}
                  title={audioMuted ? 'Unmute microphone' : 'Mute microphone'}
                  aria-label={audioMuted ? 'Unmute microphone' : 'Mute microphone'}
                >
                  {audioMuted ? <MicOffIcon /> : <MicIcon />}
                </button>
                {activeCall.callType === 'video' && (
                  <button
                    type="button"
                    className={`meeting-control-btn ${videoOff ? 'muted' : ''}`}
                    onClick={toggleVideo}
                    disabled={screenSharing}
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
                  ref={inviteBtnRef}
                  type="button"
                  className={`meeting-control-btn ${inviteOpen ? 'active-chat' : ''}`}
                  onClick={openInvitePicker}
                  title="Add person to call"
                  aria-label="Add person to call"
                >
                  +
                </button>
                <button
                  type="button"
                  className={`meeting-control-btn ${chatOpen ? 'active-chat' : ''}`}
                  onClick={() => setChatOpen((o) => !o)}
                  title="In-call chat"
                  aria-label="In-call chat"
                >
                  <ChatBubbleIcon />
                  {unreadChat > 0 && <span className="call-chat-badge">{unreadChat}</span>}
                </button>
                <button type="button" className="meeting-pill-btn" onClick={endCall} aria-label="End call">
                  <LeaveIcon /> {activeCall.status === 'calling' ? 'Cancel' : 'End Call'}
                </button>
              </div>
            </div>

            {chatOpen && (
              <aside className="call-chat-drawer" aria-label="In-call chat">
                <div className="call-chat-header">
                  <strong>In-Call Chat</strong>
                  <button
                    type="button"
                    className="call-close-x-btn"
                    onClick={() => setChatOpen(false)}
                    aria-label="Close chat"
                    title="Close chat"
                  >
                    ×
                  </button>
                </div>
                <div className="call-chat-messages">
                  {chatMessages.length === 0 && (
                    <div className="muted small" style={{ textAlign: 'center', marginTop: 24 }}>
                      Messages sent here are visible to everyone on this call.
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
                <form className="call-chat-form" onSubmit={sendInCallChat}>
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
        </div>
      )}
    </>
  );
}
