import { useEffect, useRef, useState } from 'react';
import { getSocket } from '../socket';
import { notifyDesktop, closeNotification, flashTaskbar, clearFlash, playPing } from '../notify';
import { MicIcon, MicOffIcon, VideoIcon, VideoOffIcon, LeaveIcon, ScreenShareIcon, ChatBubbleIcon, PinIcon } from './CallIcons';
import { useAuth } from '../context/AuthContext';

const ICE_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const callTag = (callerId) => `zteam-call-${callerId}`;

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
  const [incoming, setIncoming] = useState(null); // { callerId, callerName, callType }
  const [activeCall, setActiveCall] = useState(null); // { withId, peerName, callType, status: calling|connecting|active }
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [peerScreenSharing, setPeerScreenSharing] = useState(false);
  const [pinnedTile, setPinnedTile] = useState(null); // 'local' | 'remote' | null
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [unreadChat, setUnreadChat] = useState(0);
  const [toast, setToast] = useState('');

  const incomingRef = useRef(null);
  const activeRef = useRef(null);
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const cameraTrackRef = useRef(null);
  const screenStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const pendingIceRef = useRef([]);
  const localVideoRef = useRef(null);
  const remoteMediaRef = useRef(null);
  const chatEndRef = useRef(null);
  const toastTimer = useRef(null);

  const setIncomingBoth = (v) => { incomingRef.current = v; setIncoming(v); };
  const setActiveBoth = (v) => { activeRef.current = v; setActiveCall(v); };
  const patchActive = (patch) => { if (activeRef.current) setActiveBoth({ ...activeRef.current, ...patch }); };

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

  function stopScreenShareInternal(notifyPeer = true) {
    const scr = screenStreamRef.current;
    if (scr) {
      scr.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenSharing(false);
    const camTrack = cameraTrackRef.current;
    const pc = pcRef.current;
    const sender = pc?.getSenders?.().find((s) => s.track?.kind === 'video');
    if (sender) {
      sender.replaceTrack(camTrack || null).catch(() => {});
    }
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = camTrack ? new MediaStream([camTrack]) : localStreamRef.current;
    }
    if (notifyPeer && activeRef.current?.withId) {
      getSocket()?.emit('call-screen-share', { to: activeRef.current.withId, sharing: false });
    }
  }

  function teardown() {
    stopScreenShareInternal(false);
    pcRef.current?.close();
    pcRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    cameraTrackRef.current = null;
    remoteStreamRef.current = null;
    pendingIceRef.current = [];
    setActiveBoth(null);
    setAudioMuted(false);
    setVideoOff(false);
    setPeerScreenSharing(false);
    setPinnedTile(null);
    setChatOpen(false);
    setChatMessages([]);
    setChatInput('');
    setUnreadChat(0);
  }

  function createPeerConnection(otherId) {
    pcRef.current?.close();
    const pc = new RTCPeerConnection(ICE_SERVERS);
    pendingIceRef.current = [];
    pc.onicecandidate = (e) => {
      if (e.candidate) getSocket()?.emit('webrtc-ice-candidate', { to: otherId, candidate: e.candidate });
    };
    pc.ontrack = (e) => {
      remoteStreamRef.current = e.streams[0] || new MediaStream([e.track]);
      const el = remoteMediaRef.current;
      if (el) { el.srcObject = remoteStreamRef.current; el.play?.().catch(() => {}); }
    };
    pc.onconnectionstatechange = () => {
      if (pc !== pcRef.current) return;
      if (pc.connectionState === 'connected') patchActive({ status: 'active' });
      if (pc.connectionState === 'failed') {
        showToast('The call connection was lost.');
        getSocket()?.emit('call-end', { otherUserId: otherId });
        teardown();
      }
    };
    const stream = localStreamRef.current;
    stream?.getTracks().forEach((t) => pc.addTrack(t, stream));
    // Ensure a video transceiver exists even on audio calls so screen sharing can be sent/received seamlessly
    if (!pc.getSenders().some((s) => s.track?.kind === 'video')) {
      pc.addTransceiver('video', { direction: 'sendrecv' });
    }
    pcRef.current = pc;
    return pc;
  }

  async function flushIce(pc) {
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const c of queued) { try { await pc.addIceCandidate(c); } catch (e) { /* stale */ } }
  }

  // ---------- Socket events ----------
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;

    const onIncoming = ({ callerId, callerName, callType }) => {
      if (activeRef.current) return;
      setIncomingBoth({ callerId, callerName, callType });
      notifyDesktop({ title: `Incoming ${callType} call`, body: `${callerName} is calling you`, tag: callTag(callerId) });
      flashTaskbar();
      playPing();
    };

    const onAccepted = async ({ by }) => {
      const c = activeRef.current;
      if (!c || c.withId !== by || c.status !== 'calling') return;
      patchActive({ status: 'connecting' });
      try {
        const pc = createPeerConnection(by);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        getSocket()?.emit('webrtc-offer', { to: by, offer });
      } catch (err) {
        console.error('Could not start call', err);
        getSocket()?.emit('call-end', { otherUserId: by });
        teardown();
        showToast('Could not start the call.');
      }
    };

    const onRejected = ({ by }) => {
      if (activeRef.current?.withId === by) { teardown(); showToast('Call declined.'); }
    };

    const onEnded = ({ by, reason }) => {
      if (incomingRef.current?.callerId === by) {
        const name = incomingRef.current.callerName;
        dismissIncoming(by);
        if (reason === 'missed') showToast(`Missed call from ${name}.`);
      }
      if (activeRef.current?.withId === by) {
        teardown();
        if (reason === 'no-answer') showToast('No answer.');
        else if (reason === 'disconnected') showToast('The other person lost connection.');
      }
    };

    const onUnavailable = ({ reason }) => {
      teardown();
      showToast(reason === 'busy' ? 'That person is on another call.' : 'That person is offline.');
    };

    const onOffer = async ({ from, offer }) => {
      const c = activeRef.current;
      if (!c || c.withId !== from) return;
      try {
        const pc = pcRef.current || createPeerConnection(from);
        await pc.setRemoteDescription(offer);
        await flushIce(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        getSocket()?.emit('webrtc-answer', { to: from, answer });
      } catch (err) {
        console.error('Could not answer call', err);
        getSocket()?.emit('call-end', { otherUserId: from });
        teardown();
        showToast('Could not connect the call.');
      }
    };
    const onAnswer = async ({ from, answer }) => {
      const pc = pcRef.current;
      if (!pc || activeRef.current?.withId !== from) return;
      try { await pc.setRemoteDescription(answer); await flushIce(pc); } catch (err) { console.error(err); }
    };
    const onIce = async ({ from, candidate }) => {
      if (activeRef.current?.withId !== from) return;
      const pc = pcRef.current;
      if (!pc || !pc.remoteDescription) { pendingIceRef.current.push(candidate); return; }
      try { await pc.addIceCandidate(candidate); } catch (e) { /* ignore */ }
    };

    const onScreenShare = ({ from, sharing }) => {
      if (activeRef.current?.withId !== from) return;
      setPeerScreenSharing(!!sharing);
      if (sharing) setPinnedTile('remote');
      else setPinnedTile((prev) => (prev === 'remote' ? null : prev));
    };

    const onCallChat = (msg) => {
      if (!activeRef.current || msg.from !== activeRef.current.withId) return;
      setChatMessages((prev) => [...prev, msg]);
      if (!chatOpenRef.current) setUnreadChat((u) => u + 1);
    };

    const onDisconnect = () => {
      if (incomingRef.current) dismissIncoming(incomingRef.current.callerId);
      if (activeRef.current) { teardown(); showToast('Connection lost — the call ended.'); }
    };

    socket.on('incoming-call', onIncoming);
    socket.on('call-accepted', onAccepted);
    socket.on('call-rejected', onRejected);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Notifications for new chat messages (global, so it works from any page)
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;
    const onMsg = ({ message }) => {
      notifyDesktop({ title: 'New message', body: message.type === 'file' ? 'Sent a file' : message.content, tag: `msg-${message.id}` });
      flashTaskbar();
      playPing();
    };
    const onGroupMsg = ({ message }) => {
      if (message.senderId === meRef.current) return;
      notifyDesktop({ title: 'New group message', body: message.type === 'file' ? 'Sent a file' : message.content, tag: `gmsg-${message.id}` });
      flashTaskbar();
      playPing();
    };
    const onMeetingInvite = ({ meeting, from }) => {
      notifyDesktop({ title: 'Meeting invite', body: `${from?.name || 'Someone'} invited you to "${meeting.title}"` });
      flashTaskbar();
      playPing();
    };
    const onMeetingStarting = ({ meeting }) => {
      notifyDesktop({ title: 'Meeting starting now', body: `"${meeting.title}" is starting — join now` });
      flashTaskbar();
      playPing();
    };
    const onMeetingCancelled = ({ title }) => {
      notifyDesktop({ title: 'Meeting cancelled', body: `"${title}" was cancelled` });
    };
    const onMsgsDeleted = ({ messageIds = [] }) => messageIds.forEach((id) => closeNotification(`msg-${id}`));
    const onGroupMsgsDeleted = ({ messageIds = [] }) => messageIds.forEach((id) => closeNotification(`gmsg-${id}`));
    socket.on('new-message', onMsg);
    socket.on('new-group-message', onGroupMsg);
    socket.on('messages-deleted', onMsgsDeleted);
    socket.on('group-messages-deleted', onGroupMsgsDeleted);
    socket.on('meeting-invite', onMeetingInvite);
    socket.on('meeting-starting', onMeetingStarting);
    socket.on('meeting-cancelled', onMeetingCancelled);
    return () => {
      socket.off('new-message', onMsg);
      socket.off('new-group-message', onGroupMsg);
      socket.off('messages-deleted', onMsgsDeleted);
      socket.off('group-messages-deleted', onGroupMsgsDeleted);
      socket.off('meeting-invite', onMeetingInvite);
      socket.off('meeting-starting', onMeetingStarting);
      socket.off('meeting-cancelled', onMeetingCancelled);
    };
  }, []);

  useEffect(() => {
    function onFocus() { clearFlash(); }
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    if (chatOpen) {
      setUnreadChat(0);
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatOpen, chatMessages]);

  // ---------- Actions ----------
  async function startCall(calleeId, callType, peerName = 'Colleague') {
    if (activeRef.current || incomingRef.current) { showToast('Finish your current call first.'); return; }
    let media;
    try { media = await getMedia(callType); } catch (err) { showToast(err.message); return; }
    localStreamRef.current = media.stream;
    cameraTrackRef.current = media.stream.getVideoTracks()[0] || null;
    setActiveBoth({ withId: calleeId, peerName, callType: media.callType, status: 'calling' });
    getSocket().emit('call-request', { calleeId, callType: media.callType });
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
    const c = activeRef.current;
    if (c) getSocket()?.emit('call-end', { otherUserId: c.withId });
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
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('Screen sharing is not supported on this device/browser.');
      return;
    }
    try {
      const scrStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = scrStream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = scrStream;
      setScreenSharing(true);

      const pc = pcRef.current;
      if (pc) {
        const videoTransceiver = pc.getTransceivers().find((t) => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        if (videoTransceiver) {
          videoTransceiver.direction = 'sendrecv';
          await videoTransceiver.sender.replaceTrack(screenTrack);
        } else {
          pc.addTrack(screenTrack, scrStream);
        }
        // Trigger renegotiation in case the call started as audio-only
        if (activeRef.current?.withId && pc.signalingState === 'stable') {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          getSocket()?.emit('webrtc-offer', { to: activeRef.current.withId, offer });
        }
      }

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = scrStream;
      }
      if (activeRef.current?.withId) {
        getSocket()?.emit('call-screen-share', { to: activeRef.current.withId, sharing: true });
      }
      screenTrack.onended = () => stopScreenShareInternal(true);
    } catch (err) {
      if (err?.name !== 'NotAllowedError') {
        showToast('Could not start screen sharing.');
      }
    }
  }

  function sendInCallChat(e) {
    e.preventDefault();
    const text = chatInput.trim();
    const to = activeRef.current?.withId;
    if (!text || !to) return;
    getSocket()?.emit('call-chat-message', { to, text });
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
  const bindRemote = (el) => {
    remoteMediaRef.current = el;
    if (el && remoteStreamRef.current && el.srcObject !== remoteStreamRef.current) {
      el.srcObject = remoteStreamRef.current;
      el.play?.().catch(() => {});
    }
  };

  const statusLabel = { calling: 'Calling…', connecting: 'Connecting…', active: 'On call' };
  const hasAnyVideo = activeCall?.callType === 'video' || screenSharing || peerScreenSharing;

  return (
    <>
      {toast && <div className="call-toast" role="status">{toast}</div>}

      {incoming && !activeCall && (
        <div className="call-banner">
          <span>{incoming.callType === 'video' ? '🎥' : '📞'} {incoming.callerName} is calling...</span>
          <div>
            <button className="btn-accept" onClick={acceptIncoming}>Accept</button>
            <button className="btn-reject" onClick={rejectIncoming}>Decline</button>
          </div>
        </div>
      )}
      {activeCall && (
        <div className="call-modal">
          <div className={`call-modal-inner${chatOpen ? ' with-chat' : ''}`}>
            <div className="call-stage-wrap">
              <div className="call-status">
                <span>{activeCall.peerName ? `${activeCall.peerName} · ` : ''}{statusLabel[activeCall.status] || 'On call'}</span>
                {pinnedTile && (
                  <button type="button" className="call-grid-reset-btn" onClick={() => setPinnedTile(null)}>
                    Grid view
                  </button>
                )}
              </div>

              {hasAnyVideo ? (
                <div className={`meeting-grid call-video-grid${pinnedTile ? ' has-spotlight' : ''}`}>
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
                    >
                      <PinIcon />
                    </button>
                    <div className="meeting-tile-label">
                      You {screenSharing && <span className="presenting-badge">Presenting</span>} {audioMuted && <MicOffIcon />}
                    </div>
                  </div>
                  <div
                    className={`meeting-tile${pinnedTile === 'remote' ? ' spotlight' : pinnedTile ? ' filmstrip' : ''}`}
                    onClick={() => setPinnedTile((p) => (p === 'remote' ? null : 'remote'))}
                    title={pinnedTile === 'remote' ? 'Unpin' : 'Click to spotlight'}
                  >
                    <video ref={bindRemote} autoPlay playsInline className={peerScreenSharing ? 'screen-video' : ''} />
                    <button
                      type="button"
                      className={`tile-pin-btn${pinnedTile === 'remote' ? ' active' : ''}`}
                      onClick={(e) => { e.stopPropagation(); setPinnedTile((p) => (p === 'remote' ? null : 'remote')); }}
                      title={pinnedTile === 'remote' ? 'Unpin' : 'Spotlight'}
                    >
                      <PinIcon />
                    </button>
                    <div className="meeting-tile-label">
                      {activeCall.peerName || 'Colleague'} {peerScreenSharing && <span className="presenting-badge">Presenting</span>}
                    </div>
                  </div>
                </div>
              ) : (
                <audio ref={bindRemote} autoPlay />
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
                  <button type="button" className="icon-btn-sm" onClick={() => setChatOpen(false)} aria-label="Close chat">×</button>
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
