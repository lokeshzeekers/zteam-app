const jwt = require('jsonwebtoken');
const { User, Message, MessageReaction, PinnedMessage, CallLog, GroupMessage, GroupMessageReaction, GroupMember, Meeting, MeetingParticipant } = require('../models');
const { canCommunicate } = require('../utils/permissions');
const { isMember: isGroupMember } = require('../controllers/groupController');
const { addSocket, removeSocket, isOnline } = require('../utils/presence');

// Track who's currently inside which meeting room, for the mesh signaling relay.
const meetingRooms = new Map(); // meetingId -> Set(userId)

// ---- 1:1 call state (server is the source of truth, so a call that was
// cancelled / answered elsewhere / timed out can never be "accepted" later) ----
const CALL_RING_MS = (Number(process.env.CALL_RING_SECONDS) || 45) * 1000;
const pendingCalls = new Map(); // `${callerId}>${calleeId}` -> { callerId, calleeId, callType, callerSocketId, timer }
const activeCalls = new Map();
// --- Call room state helper ---
const callRooms = new Map();   // roomId -> Set<number>
const userToRoom = new Map();  // userId -> roomId
const callRoomLogs = new Map(); // roomId -> callLogId
let ioRef = null; // set by initSockets so module-level helpers can emit

function ensureCallRoom(seedUsers, callLogId = null) {
  for (const uid of seedUsers) {
    const existing = userToRoom.get(Number(uid));
    if (existing && callRooms.has(existing)) {
      if (callLogId && !callRoomLogs.get(existing)) callRoomLogs.set(existing, callLogId);
      return existing;
    }
  }
  const roomId = `room-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  callRooms.set(roomId, new Set());
  if (callLogId) callRoomLogs.set(roomId, callLogId);
  return roomId;
}

function joinCallRoom(roomId, uid, callLogId = null) {
  uid = Number(uid);
  const prevRoom = userToRoom.get(uid);
  if (prevRoom && prevRoom !== roomId) endCallForUser(uid, 'hangup').catch(() => {});
  if (!callRooms.has(roomId)) callRooms.set(roomId, new Set());
  callRooms.get(roomId).add(uid);
  userToRoom.set(uid, roomId);
  if (callLogId && !callRoomLogs.get(roomId)) callRoomLogs.set(roomId, callLogId);
}

function areInSameCallRoom(a, b) {
  const ra = userToRoom.get(Number(a));
  const rb = userToRoom.get(Number(b));
  return Boolean(ra && rb && ra === rb);
}

// Remove ONE user from whatever call they are in, exactly once and idempotently
// (calling it again for a user who is no longer in a call is a harmless no-op).
//
//  - Others still left in the room (2 or more): the call carries on for them, each is told
//    "peer-left" so they drop only that participant's tile.
//  - Exactly one person left: nobody to talk to, so their call ends too ("hangup").
//  - Nobody left: the room is simply cleaned up.
// The call-log row is closed once, when the room is gone.
async function endCallForUser(userId, reason = 'hangup') {
  const io = ioRef;
  userId = Number(userId);
  // Invites this person sent from inside the call and nobody has answered yet: stop them ringing,
  // otherwise someone could "join" a call whose host has already left.
  for (const [key, p] of [...pendingCalls.entries()]) {
    if (p.callerId === userId && p.fromActiveCall) {
      takePending(key);
      io?.to(`user:${p.calleeId}`).emit('call-ended', { by: userId, reason: 'cancelled' });
    }
  }
  const roomId = userToRoom.get(userId);
  const peerIds = getAllPeerIdsForUser(userId);
  if (!roomId && peerIds.length === 0) return [];

  const logId = (roomId && callRoomLogs.get(roomId)) || activeCalls.get(userId)?.callLogId || null;

  // Detach this user from the room and from every peer link first (links are removed on both sides,
  // and removePeerLink promotes another peer to "primary" for anyone who had this user as primary).
  userToRoom.delete(userId);
  for (const pid of peerIds) {
    removePeerLink(userId, pid);
    removePeerLink(pid, userId);
  }
  activeCalls.delete(userId);
  extraCallPeers.delete(userId);

  let remaining;
  if (roomId && callRooms.has(roomId)) {
    const members = callRooms.get(roomId);
    members.delete(userId);
    remaining = [...members].map(Number);
  } else {
    remaining = peerIds.filter((id) => id !== userId);
  }

  const logged = [userId, ...remaining];
  if (remaining.length >= 2) {
    for (const rid of remaining) io?.to(`user:${rid}`).emit('call-ended', { by: userId, reason: 'peer-left' });
    return remaining;
  }

  // Zero or one person left: the call is over for everybody.
  for (const lastId of remaining) {
    if (userToRoom.get(lastId) === roomId) userToRoom.delete(lastId);
    for (const pid of getAllPeerIdsForUser(lastId)) {
      removePeerLink(lastId, pid);
      removePeerLink(pid, lastId);
    }
    activeCalls.delete(lastId);
    extraCallPeers.delete(lastId);
    io?.to(`user:${lastId}`).emit('call-ended', { by: userId, reason: reason === 'disconnected' ? 'disconnected' : 'hangup' });
  }
  if (roomId) { callRooms.delete(roomId); callRoomLogs.delete(roomId); }
  if (logId) {
    try {
      await CallLog.update({ endedAt: new Date() }, { where: { id: logId } });
      notifyCallLogUpdate(io, logged);
    } catch (err) { console.error('Could not close call log', err?.message); }
  }
  return remaining;
}

// --- Multi-peer active call helper ---
const extraCallPeers = new Map(); // userId -> Map<peerUserId, { peerSocketId, callLogId }>

function getPeerLink(ownerId, targetPeerId) {
  ownerId = Number(ownerId);
  targetPeerId = Number(targetPeerId);
  const primary = activeCalls.get(ownerId);
  if (primary && Number(primary.withId) === targetPeerId) {
    return primary;
  }
  const extras = extraCallPeers.get(ownerId);
  if (extras && extras.has(targetPeerId)) {
    return extras.get(targetPeerId);
  }
  return null;
}

function addPeerLink(ownerId, targetPeerId, peerSocketId, callLogId = null) {
  ownerId = Number(ownerId);
  targetPeerId = Number(targetPeerId);
  const primary = activeCalls.get(ownerId);
  if (!primary || Number(primary.withId) === targetPeerId) {
    activeCalls.set(ownerId, {
      withId: targetPeerId,
      mySocketId: primary?.mySocketId || null,
      peerSocketId,
      callLogId: callLogId || primary?.callLogId || null,
    });
    return;
  }
  let extras = extraCallPeers.get(ownerId);
  if (!extras) {
    extras = new Map();
    extraCallPeers.set(ownerId, extras);
  }
  extras.set(targetPeerId, { peerSocketId, callLogId: callLogId || primary.callLogId || null });
}

function removePeerLink(ownerId, targetPeerId) {
  ownerId = Number(ownerId);
  targetPeerId = Number(targetPeerId);
  const primary = activeCalls.get(ownerId);
  if (primary && Number(primary.withId) === targetPeerId) {
    const extras = extraCallPeers.get(ownerId);
    if (extras && extras.size > 0) {
      const [[nextId, nextLink]] = extras.entries();
      extras.delete(nextId);
      activeCalls.set(ownerId, {
        withId: Number(nextId),
        mySocketId: primary.mySocketId,
        peerSocketId: nextLink.peerSocketId,
        callLogId: nextLink.callLogId || primary.callLogId,
      });
    } else {
      activeCalls.delete(ownerId);
    }
  }
  const extras = extraCallPeers.get(ownerId);
  if (extras) {
    extras.delete(targetPeerId);
    if (extras.size === 0) extraCallPeers.delete(ownerId);
  }
}

function getAllPeerIdsForUser(uid) {
  uid = Number(uid);
  const ids = new Set();
  const primary = activeCalls.get(uid);
  if (primary?.withId) ids.add(Number(primary.withId));
  const extras = extraCallPeers.get(uid);
  if (extras) {
    for (const pid of extras.keys()) ids.add(Number(pid));
  }
  // Also include anyone whose primary or extra link points to uid
  for (const [otherId, link] of activeCalls.entries()) {
    if (Number(link?.withId) === uid) ids.add(Number(otherId));
  }
  for (const [otherId, map] of extraCallPeers.entries()) {
    if (map.has(uid)) ids.add(Number(otherId));
  }
  return [...ids];
}
 // userId -> { withId, mySocketId, peerSocketId }

function takePending(key) {
  const p = pendingCalls.get(key);
  if (p) { clearTimeout(p.timer); pendingCalls.delete(key); }
  return p;
}
function clearActive(userId) {
  const c = activeCalls.get(userId);
  if (!c) return null;
  activeCalls.delete(userId);
  if (activeCalls.get(c.withId)?.withId === userId) activeCalls.delete(c.withId);
  return c;
}

// Lets an open chat between these two people know their call history changed
// (missed / connected / declined), so it can refetch and show it inline
// without the user needing to reopen the conversation.
function notifyCallLogUpdate(io, userIds) {
  userIds.forEach((id) => io.to(`user:${id}`).emit('call-log-updated', {}));
}

// Used by the meeting controller / scheduler.
function isMeetingRoomEmpty(meetingId) {
  const members = meetingRooms.get(Number(meetingId));
  return !members || members.size === 0;
}
function clearMeetingRoom(meetingId) {
  meetingRooms.delete(Number(meetingId));
}

// Tell every other invitee that a meeting just went live.
async function notifyMeetingStarting(io, meeting, starter) {
  const invited = await MeetingParticipant.findAll({ where: { meetingId: meeting.id } });
  invited.filter((p) => p.userId !== starter.id).forEach((p) => {
    io.to(`user:${p.userId}`).emit('meeting-starting', {
      meeting: {
        id: meeting.id, title: meeting.title, scheduledAt: meeting.scheduledAt,
        callType: meeting.callType, status: meeting.status, createdBy: meeting.createdBy,
      },
      from: { id: starter.id, name: starter.name },
    });
  });
}

// Lightweight in-memory flood guard for message sending over the socket
// (express-rate-limit only covers REST, not Socket.IO events). Generous on
// purpose for ~20 real users — this exists to stop a stuck retry loop or
// flooding, not to slow down normal typing/sending.
const MESSAGE_RATE_WINDOW_MS = 10 * 1000;
const MESSAGE_RATE_MAX = 25; // 25 messages / 10s per user
const messageTimestamps = new Map(); // userId -> number[] (recent send times)

function isRateLimited(userId) {
  const now = Date.now();
  const times = (messageTimestamps.get(userId) || []).filter((t) => now - t < MESSAGE_RATE_WINDOW_MS);
  times.push(now);
  messageTimestamps.set(userId, times);
  return times.length > MESSAGE_RATE_MAX;
}

function initSockets(io) {
  ioRef = io;
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('No token'));
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findByPk(payload.id);
      if (!user) return next(new Error('Invalid user'));
      socket.user = user;
      next();
    } catch (err) {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.user;
    socket.join(`user:${user.id}`);
    const openConnections = addSocket(user.id, socket.id);
    // First connection for this user and they had pressed "Go Active" earlier:
    // they are visibly active again for everyone.
    if (openConnections === 1 && user.isActive) {
      io.emit('presence-update', { userId: user.id, isActive: true });
    }

    // Snapshot of who is active right now. Clients ask for it on every (re)connect,
    // so an update missed while offline / asleep can never leave a stale status.
    socket.on('get-presence', async (payload, ack) => {
      try {
        const rows = await User.findAll({ where: { isActive: true }, attributes: ['id'] });
        ack?.({ activeUserIds: rows.map((r) => r.id).filter((id) => isOnline(id)) });
      } catch (err) {
        ack?.({ activeUserIds: [] });
      }
    });

    // ---- Presence: user must explicitly go active ----
    socket.on('go-active', async (payload, ack) => {
      try {
        user.isActive = true;
        user.lastActiveAt = new Date();
        await User.update({ isActive: true, lastActiveAt: new Date() }, { where: { id: user.id } });
        io.emit('presence-update', { userId: user.id, isActive: true });
        ack?.({ ok: true, isActive: true });
      } catch (err) {
        ack?.({ ok: false, error: 'Failed to go active' });
      }
    });

    socket.on('go-inactive', async (payload, ack) => {
      try {
        user.isActive = false;
        const lastSeenAt = new Date();
        user.lastActiveAt = lastSeenAt;
        await User.update({ isActive: false, lastActiveAt: lastSeenAt }, { where: { id: user.id } });
        io.emit('presence-update', { userId: user.id, isActive: false, lastSeenAt });
        ack?.({ ok: true, isActive: false });
      } catch (err) {
        ack?.({ ok: false, error: 'Failed to go inactive' });
      }
    });

    // ---- Messaging ----
    socket.on('send-message', async (payload, ack) => {
      try {
        if (isRateLimited(user.id)) return ack?.({ error: 'You are sending messages too fast. Please slow down a moment.' });
        const { receiverId, content, type = 'text', fileUrl, fileName, replyToId = null } = payload;
        const receiver = await User.findByPk(receiverId);
        if (!receiver) return ack?.({ error: 'Recipient not found' });

        const allowed = await canCommunicate(user, receiver);
        if (!allowed) return ack?.({ error: 'Not connected with this user' });

        let replyTo = null;
        const cleanReplyId = replyToId ? Number(replyToId) : null;
        if (cleanReplyId) {
          const parent = await Message.findByPk(cleanReplyId);
          if (parent) {
            const pSender = parent.senderId === user.id ? user : receiver;
            replyTo = {
              id: parent.id,
              senderId: parent.senderId,
              senderName: pSender?.name || 'Member',
              type: parent.type,
              content: parent.deletedAt ? null : parent.content,
              fileName: parent.deletedAt ? null : parent.fileName,
              deletedAt: parent.deletedAt,
            };
          }
        }

        const created = await Message.create({
          senderId: user.id, receiverId, type, content: content || null, fileUrl: fileUrl || null, fileName: fileName || null,
          replyToId: replyTo ? replyTo.id : null,
          deliveredAt: isOnline(receiverId) ? new Date() : null,
        });
        const message = { ...created.toJSON(), reactions: [], replyTo };

        io.to(`user:${receiverId}`).emit('new-message', { message });
        io.to(`user:${user.id}`).emit('message-sent', { message });
        ack?.({ message });
      } catch (err) {
        ack?.({ error: 'Failed to send message' });
      }
    });

    socket.on('typing', ({ receiverId } = {}) => {
      io.to(`user:${Number(receiverId)}`).emit('typing', { userId: user.id });
    });
    socket.on('stop-typing', ({ receiverId } = {}) => {
      io.to(`user:${Number(receiverId)}`).emit('stop-typing', { userId: user.id });
    });

    socket.on('react-message', async ({ messageId, emoji } = {}, ack) => {
      try {
        const msg = await Message.findByPk(Number(messageId));
        if (!msg || msg.deletedAt) return ack?.({ error: 'Message not found' });
        if (msg.senderId !== user.id && msg.receiverId !== user.id) return ack?.({ error: 'Forbidden' });
        const cleanEmoji = emoji ? String(emoji).trim().slice(0, 16) : '';
        const existing = await MessageReaction.findOne({ where: { messageId: msg.id, userId: user.id } });
        if (!cleanEmoji || (existing && existing.emoji === cleanEmoji)) {
          if (existing) await existing.destroy();
        } else if (existing) {
          existing.emoji = cleanEmoji;
          await existing.save();
        } else {
          await MessageReaction.create({ messageId: msg.id, userId: user.id, emoji: cleanEmoji });
        }
        const rows = await MessageReaction.findAll({ where: { messageId: msg.id } });
        const users = rows.length ? await User.findAll({ where: { id: rows.map((r) => r.userId) }, attributes: ['id', 'name'] }) : [];
        const nameMap = Object.fromEntries(users.map((u) => [u.id, u.name]));
        const reactions = rows.map((r) => ({ userId: r.userId, userName: nameMap[r.userId] || 'Member', emoji: r.emoji }));
        io.to([`user:${msg.senderId}`, `user:${msg.receiverId}`]).emit('message-reaction', { messageId: msg.id, reactions });
        ack?.({ ok: true, reactions });
      } catch (err) {
        ack?.({ error: 'Failed to react' });
      }
    });

    socket.on('pin-message', async ({ otherUserId, messageId } = {}, ack) => {
      try {
        const otherId = Number(otherUserId);
        const [a, b] = [user.id, otherId].sort((x, y) => x - y);
        const scopeKey = `dm:${a}:${b}`;
        if (!messageId) {
          await PinnedMessage.destroy({ where: { scopeType: 'dm', scopeKey } });
          io.to([`user:${user.id}`, `user:${otherId}`]).emit('dm-pinned-updated', { userIds: [a, b], pinnedMessage: null });
          return ack?.({ ok: true, pinnedMessage: null });
        }
        const msg = await Message.findByPk(Number(messageId));
        if (!msg || msg.deletedAt) return ack?.({ error: 'Message not found' });
        if (![msg.senderId, msg.receiverId].includes(user.id) || ![msg.senderId, msg.receiverId].includes(otherId)) {
          return ack?.({ error: 'Forbidden' });
        }
        const [row, created] = await PinnedMessage.findOrCreate({
          where: { scopeKey },
          defaults: { scopeType: 'dm', scopeKey, messageId: msg.id, pinnedBy: user.id },
        });
        if (!created) {
          row.messageId = msg.id;
          row.pinnedBy = user.id;
          await row.save();
        }
        const pinnedMessage = { id: msg.id, senderId: msg.senderId, type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
        io.to([`user:${user.id}`, `user:${otherId}`]).emit('dm-pinned-updated', { userIds: [a, b], pinnedMessage });
        ack?.({ ok: true, pinnedMessage });
      } catch (err) {
        ack?.({ error: 'Failed to pin message' });
      }
    });

    socket.on('pin-group-message', async ({ groupId, messageId } = {}, ack) => {
      try {
        const gid = Number(groupId);
        if (!(await isGroupMember(gid, user.id))) return ack?.({ error: 'Forbidden' });
        const scopeKey = `group:${gid}`;
        const members = await GroupMember.findAll({ where: { groupId: gid }, attributes: ['userId'] });
        const rooms = members.map((m) => `user:${m.userId}`);
        if (!messageId) {
          await PinnedMessage.destroy({ where: { scopeType: 'group', scopeKey } });
          if (rooms.length) io.to(rooms).emit('group-pinned-updated', { groupId: gid, pinnedMessage: null });
          return ack?.({ ok: true, pinnedMessage: null });
        }
        const msg = await GroupMessage.findOne({ where: { id: Number(messageId), groupId: gid } });
        if (!msg || msg.deletedAt) return ack?.({ error: 'Message not found' });
        const [row, created] = await PinnedMessage.findOrCreate({
          where: { scopeKey },
          defaults: { scopeType: 'group', scopeKey, messageId: msg.id, pinnedBy: user.id },
        });
        if (!created) {
          row.messageId = msg.id;
          row.pinnedBy = user.id;
          await row.save();
        }
        const sender = await User.findByPk(msg.senderId, { attributes: ['name'] });
        const pinnedMessage = { id: msg.id, senderId: msg.senderId, senderName: sender?.name || 'Member', type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
        if (rooms.length) io.to(rooms).emit('group-pinned-updated', { groupId: gid, pinnedMessage });
        ack?.({ ok: true, pinnedMessage });
      } catch (err) {
        ack?.({ error: 'Failed to pin message' });
      }
    });

    socket.on('react-group-message', async ({ groupId, messageId, emoji } = {}, ack) => {
      try {
        const gid = Number(groupId);
        if (!(await isGroupMember(gid, user.id))) return ack?.({ error: 'Forbidden' });
        const msg = await GroupMessage.findOne({ where: { id: Number(messageId), groupId: gid } });
        if (!msg || msg.deletedAt) return ack?.({ error: 'Message not found' });
        const cleanEmoji = emoji ? String(emoji).trim().slice(0, 16) : '';
        const existing = await GroupMessageReaction.findOne({ where: { groupMessageId: msg.id, userId: user.id } });
        if (!cleanEmoji || (existing && existing.emoji === cleanEmoji)) {
          if (existing) await existing.destroy();
        } else if (existing) {
          existing.emoji = cleanEmoji;
          await existing.save();
        } else {
          await GroupMessageReaction.create({ groupMessageId: msg.id, userId: user.id, emoji: cleanEmoji });
        }
        const rows = await GroupMessageReaction.findAll({ where: { groupMessageId: msg.id } });
        const users = rows.length ? await User.findAll({ where: { id: rows.map((r) => r.userId) }, attributes: ['id', 'name'] }) : [];
        const nameMap = Object.fromEntries(users.map((u) => [u.id, u.name]));
        const reactions = rows.map((r) => ({ userId: r.userId, userName: nameMap[r.userId] || 'Member', emoji: r.emoji }));
        const members = await GroupMember.findAll({ where: { groupId: gid }, attributes: ['userId'] });
        if (members.length) io.to(members.map((m) => `user:${m.userId}`)).emit('group-message-reaction', { groupId: gid, messageId: msg.id, reactions });
        ack?.({ ok: true, reactions });
      } catch (err) {
        ack?.({ error: 'Failed to react' });
      }
    });

    // ---- Calls (WebRTC signaling relay) ----
    socket.on('call-request', async ({ calleeId, callType } = {}) => {
      calleeId = Number(calleeId);
      const callee = await User.findByPk(calleeId);
      if (!callee) return;
      const allowed = await canCommunicate(user, callee);
      if (!allowed) return;
      if (!isOnline(calleeId)) {
        socket.emit('call-unavailable', { calleeId, reason: 'offline' });
        return;
      }
      if (activeCalls.has(calleeId) || activeCalls.has(user.id)) {
        socket.emit('call-unavailable', { calleeId, reason: 'busy' });
        return;
      }

      const key = `${user.id}>${calleeId}`;
      takePending(key); // re-dialling replaces any earlier ring

      // Ring the callee FIRST: the call log is bookkeeping and must never delay the ring.
      // It is created in the background (defaults to 'missed', upgraded to 'completed'/'rejected'
      // later) and every handler that needs its id waits on `logReady` before using it.
      const entry = { callerId: user.id, calleeId, callType: callType || 'audio', callerSocketId: socket.id, timer: null, callLogId: null, logReady: null };

      entry.timer = setTimeout(async () => {
        const p = takePending(key);
        if (!p) return;
        // Nobody picked up: stop ringing on every device of the callee, tell the caller.
        io.to(`user:${calleeId}`).emit('call-ended', { by: user.id, reason: 'missed' });
        io.to(p.callerSocketId).emit('call-ended', { by: calleeId, reason: 'no-answer' });
        if (p.logReady) await p.logReady;
        if (p.callLogId) {
          await CallLog.update({ endedAt: new Date() }, { where: { id: p.callLogId } });
          notifyCallLogUpdate(io, [user.id, calleeId]);
        }
      }, CALL_RING_MS);
      pendingCalls.set(key, entry);

      io.to(`user:${calleeId}`).emit('incoming-call', {
        callerId: user.id, callerName: user.name, callType: callType || 'audio',
      });

      entry.logReady = CallLog.create({
        callerId: user.id, calleeId, callType: callType || 'audio', status: 'missed', startedAt: new Date(),
      }).then((log) => { entry.callLogId = log.id; }).catch((err) => {
        console.error('Could not create call log:', err?.message || err);
      });
    });

      socket.on('call-invite', async ({ calleeId, callType } = {}) => {
        calleeId = Number(calleeId);
        if (!calleeId || calleeId === user.id) return;
        const callee = await User.findByPk(calleeId);
        if (!callee) return;
        const allowed = await canCommunicate(user, callee);
        if (!allowed) return;
        if (!isOnline(calleeId)) {
          socket.emit('call-unavailable', { calleeId, reason: 'offline' });
          return;
        }
        if (activeCalls.has(calleeId)) {
          socket.emit('call-unavailable', { calleeId, reason: 'busy' });
          return;
        }
        const key = `${user.id}>${calleeId}`;
        takePending(key);
        const currentCall = activeCalls.get(user.id);
        const timer = setTimeout(() => {
          const p = takePending(key);
          if (!p) return;
          io.to(`user:${calleeId}`).emit('call-ended', { by: user.id, reason: 'missed' });
          const stillInCall = activeCalls.has(user.id) || Boolean(userToRoom.get(user.id));
          io.to(p.callerSocketId).emit('call-invite-timeout', {
            calleeId,
            reason: 'no-answer',
            keepCall: stillInCall,
          });
        }, CALL_RING_MS);
        pendingCalls.set(key, {
          callerId: user.id,
          calleeId,
          callType: callType || 'video',
          callerSocketId: socket.id,
          timer,
          callLogId: currentCall?.callLogId || null,
          fromActiveCall: true,
        });
        io.to(`user:${calleeId}`).emit('incoming-call', {
          callerId: user.id,
          callerName: user.name,
          callType: callType || 'video',
          fromActiveCall: true,
        });
      });

    socket.on('call-accept', async ({ callerId } = {}) => {
      callerId = Number(callerId);
      const p = takePending(`${callerId}>${user.id}`);
      if (p?.logReady) await p.logReady;
      // Call was cancelled, timed out or already answered on another device.
      if (!p || activeCalls.has(user.id)) {
        socket.emit('call-ended', { by: callerId, reason: 'gone' });
        return;
      }
      if (activeCalls.has(callerId) && !p.fromActiveCall) {
        socket.emit('call-ended', { by: callerId, reason: 'gone' });
        return;
      }
      const roomId = ensureCallRoom([callerId, user.id], p.callLogId);
      joinCallRoom(roomId, callerId, p.callLogId);
      joinCallRoom(roomId, user.id, p.callLogId);
      addPeerLink(user.id, callerId, p.callerSocketId, p.callLogId);
      addPeerLink(callerId, user.id, socket.id, p.callLogId);

      if (p.fromActiveCall) {
        const roomMembers = [...(callRooms.get(roomId) || [])].filter(
          (pid) => pid !== user.id && pid !== callerId
        );
        const existingPeerDetails = [];
        for (const existingPeerId of roomMembers) {
          const existingLink = getPeerLink(callerId, existingPeerId);
          const peerUser = await User.findByPk(existingPeerId, { attributes: ['id', 'name'] });
          if (existingLink?.peerSocketId) {
            addPeerLink(user.id, existingPeerId, existingLink.peerSocketId, p.callLogId);
            addPeerLink(existingPeerId, user.id, socket.id, p.callLogId);
          }
          existingPeerDetails.push({
            userId: existingPeerId,
            userName: peerUser?.name || `User ${existingPeerId}`,
          });
          io.to(`user:${existingPeerId}`).emit('call-peer-joined', {
            userId: user.id,
            userName: user.name,
            callType: p.callType || 'video',
          });
        }
        if (existingPeerDetails.length > 0) {
          socket.emit('call-existing-peers', { peers: existingPeerDetails });
        }
      } else {
        activeCalls.set(user.id, { withId: callerId, mySocketId: socket.id, peerSocketId: p.callerSocketId, callLogId: p.callLogId });
        activeCalls.set(callerId, { withId: user.id, mySocketId: p.callerSocketId, peerSocketId: socket.id, callLogId: p.callLogId });
      }
      io.to(p.callerSocketId).emit('call-accepted', { by: user.id });
      // Stop ringing on the callee's other devices.
      socket.to(`user:${user.id}`).emit('call-ended', { by: callerId, reason: 'answered-elsewhere' });
      // Anyone else who was ringing this user gets a busy signal.
      for (const other of [...pendingCalls.values()].filter((x) => x.calleeId === user.id)) {
        takePending(`${other.callerId}>${other.calleeId}`);
        io.to(other.callerSocketId).emit('call-unavailable', { calleeId: user.id, reason: 'busy' });
      }
      if (p.callLogId) {
        await CallLog.update({ status: 'completed' }, { where: { id: p.callLogId } });
        notifyCallLogUpdate(io, [user.id, callerId]);
      }
    });

    socket.on('call-reject', async ({ callerId } = {}) => {
      callerId = Number(callerId);
      const p = takePending(`${callerId}>${user.id}`);
      if (!p) return;
      io.to(p.callerSocketId).emit('call-rejected', { by: user.id });
      if (p.logReady) await p.logReady;
      socket.to(`user:${user.id}`).emit('call-ended', { by: callerId, reason: 'declined-elsewhere' });
      // An invite to an already-running call has no log of its own: declining it must not touch the call's log.
      if (p.callLogId && !p.fromActiveCall) {
        await CallLog.update({ status: 'rejected', endedAt: new Date() }, { where: { id: p.callLogId } });
        notifyCallLogUpdate(io, [user.id, callerId]);
      }
    });

    socket.on('call-end', async ({ otherUserId } = {}) => {
      otherUserId = Number(otherUserId);
      // Caller hanging up while it is still ringing -> stop it everywhere.
      const ringing = takePending(`${user.id}>${otherUserId}`);
      if (ringing) {
        io.to(`user:${otherUserId}`).emit('call-ended', { by: user.id, reason: 'cancelled' });
        if (ringing.logReady) await ringing.logReady;
        if (ringing.callLogId) {
          await CallLog.update({ endedAt: new Date() }, { where: { id: ringing.callLogId } }); // stays 'missed' — never answered
          notifyCallLogUpdate(io, [user.id, otherUserId]);
        }
        return;
      }
      // Hanging up leaves the call ONCE, however many people are in it. (Older clients sent one
      // call-end per participant; the repeats find nothing left to leave and do nothing.)
      const wasInCall = Boolean(userToRoom.get(user.id)) || getAllPeerIdsForUser(user.id).length > 0;
      if (wasInCall) {
        await endCallForUser(user.id, 'hangup');
        return;
      }
      // Server lost track of the call (e.g. it restarted): still let the other side know,
      // but never hang up someone who is busy in a different call.
      if (otherUserId && !userToRoom.get(otherUserId) && !activeCalls.has(otherUserId)) {
        io.to(`user:${otherUserId}`).emit('call-ended', { by: user.id, reason: 'hangup' });
      }
    });

    // Media signalling only flows between the two sockets that are in the call.
    function relayCall(to, event, data) {
      const targetId = Number(to);
      const link = getPeerLink(user.id, targetId);
      if (!link && !areInSameCallRoom(user.id, targetId)) return;
      if (link?.peerSocketId) {
        io.to(link.peerSocketId).emit(event, { from: user.id, fromName: user.name, ...data });
      } else {
        io.to(`user:${targetId}`).emit(event, { from: user.id, fromName: user.name, ...data });
      }
    }
    socket.on('webrtc-offer', ({ to, offer } = {}) => relayCall(to, 'webrtc-offer', { offer }));
    socket.on('webrtc-answer', ({ to, answer } = {}) => relayCall(to, 'webrtc-answer', { answer }));
    socket.on('webrtc-ice-candidate', ({ to, candidate } = {}) => relayCall(to, 'webrtc-ice-candidate', { candidate }));
    socket.on('call-screen-share', ({ to, sharing } = {}) => relayCall(to, 'call-screen-share', { sharing: !!sharing }));
    socket.on('call-chat-message', ({ to, text } = {}) => {
      const clean = String(text || '').trim().slice(0, 2000);
      if (!clean) return;
      relayCall(to, 'call-chat-message', {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderId: user.id,
        senderName: user.name,
        text: clean,
        createdAt: new Date().toISOString(),
      });
    });

    // ---- Group text chat ----
    socket.on('send-group-message', async (payload, ack) => {
      try {
        if (isRateLimited(user.id)) return ack?.({ error: 'You are sending messages too fast. Please slow down a moment.' });
        const { groupId, content, type = 'text', fileUrl, fileName, replyToId = null } = payload;
        if (!(await isGroupMember(groupId, user.id))) return ack?.({ error: 'Not a member of this group' });

        let replyTo = null;
        const cleanReplyId = replyToId ? Number(replyToId) : null;
        if (cleanReplyId) {
          const parent = await GroupMessage.findOne({ where: { id: cleanReplyId, groupId: Number(groupId) } });
          if (parent) {
            const pUser = await User.findByPk(parent.senderId, { attributes: ['name'] });
            replyTo = {
              id: parent.id,
              senderId: parent.senderId,
              senderName: pUser?.name || 'Member',
              type: parent.type,
              content: parent.deletedAt ? null : parent.content,
              fileName: parent.deletedAt ? null : parent.fileName,
              deletedAt: parent.deletedAt,
            };
          }
        }

        const created = await GroupMessage.create({
          groupId, senderId: user.id, type, content: content || null, fileUrl: fileUrl || null, fileName: fileName || null,
          replyToId: replyTo ? replyTo.id : null,
        });
        const message = { ...created.toJSON(), reactions: [], replyTo };
        // Deliver to every CURRENT member's personal room (user:<id>), on any page and
        // whether or not the group chat is open. Membership is read from the DB at send
        // time, so only real members ever receive it, and removed members stop at once.
        // One emit to a room list = each socket gets it exactly once.
        const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
        if (members.length) io.to(members.map((m) => `user:${m.userId}`)).emit('new-group-message', { message });
        ack?.({ message });
      } catch (err) {
        ack?.({ error: 'Failed to send message' });
      }
    });

    // Legacy: group messages are now delivered to members' personal rooms (see
    // send-group-message), so joining a group room is no longer needed to receive them.
    // Kept so already-open older clients keep working. Membership is re-checked here too.
    socket.on('join-group-room', async ({ groupId }, ack) => {
      if (!(await isGroupMember(groupId, user.id))) return ack?.({ error: 'Not a member of this group' });
      socket.join(`group:${groupId}`);
      ack?.({ ok: true });
    });
    socket.on('leave-group-room', ({ groupId }) => {
      socket.leave(`group:${groupId}`);
    });

    // Not persisted anywhere — purely a live, ephemeral relay to the other
    // current members. Membership is checked so a non-member can't probe who's in a group.
    socket.on('group-typing', async ({ groupId } = {}) => {
      if (!(await isGroupMember(groupId, user.id))) return;
      const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
      const rooms = members.filter((m) => m.userId !== user.id).map((m) => `user:${m.userId}`);
      if (rooms.length) io.to(rooms).emit('group-typing', { groupId: Number(groupId), userId: user.id, name: user.name });
    });
    socket.on('group-stop-typing', async ({ groupId } = {}) => {
      if (!(await isGroupMember(groupId, user.id))) return;
      const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
      const rooms = members.filter((m) => m.userId !== user.id).map((m) => `user:${m.userId}`);
      if (rooms.length) io.to(rooms).emit('group-stop-typing', { groupId: Number(groupId), userId: user.id });
    });

    // ---- Group meetings (mesh WebRTC: every participant connects to every other) ----
    socket.on('meeting-join', async ({ meetingId } = {}, ack) => {
      try {
        meetingId = Number(meetingId);
        const meeting = await Meeting.findByPk(meetingId);
        if (!meeting) return ack?.({ error: 'Meeting not found' });
        if (meeting.status === 'cancelled' || meeting.status === 'ended') {
          return ack?.({ error: `This meeting has ${meeting.status}` });
        }
        const participant = await MeetingParticipant.findOne({ where: { meetingId, userId: user.id } });
        if (!participant) return ack?.({ error: 'You are not invited to this meeting' });

        // Only the organizer can open a meeting that has not started yet;
        // everybody else waits until it is ongoing.
        if (meeting.status === 'scheduled') {
          if (meeting.createdBy !== user.id) {
            return ack?.({ error: 'The host has not started this meeting yet. Please try again in a moment.' });
          }
          meeting.status = 'ongoing';
          meeting.startedAt = meeting.startedAt || new Date();
          await meeting.save();
          await notifyMeetingStarting(io, meeting, user);
        }

        participant.status = 'joined';
        await participant.save();

        const room = `meeting:${meetingId}`;
        // Never hand back ourselves (happens when a tab is refreshed / the
        // socket reconnects before the old one is cleaned up).
        const existing = [...(meetingRooms.get(meetingId) || [])].filter((id) => id !== user.id);
        if (!meetingRooms.has(meetingId)) meetingRooms.set(meetingId, new Set());
        meetingRooms.get(meetingId).add(user.id);
        socket.join(room);

        socket.to(room).emit('meeting-peer-joined', { userId: user.id, name: user.name });
        ack?.({ ok: true, existingPeers: existing, callType: meeting.callType, title: meeting.title });
      } catch (err) {
        console.error('meeting-join failed:', err.message);
        ack?.({ error: 'Failed to join meeting' });
      }
    });

    socket.on('meeting-leave', ({ meetingId } = {}) => {
      meetingId = Number(meetingId);
      meetingRooms.get(meetingId)?.delete(user.id);
      socket.leave(`meeting:${meetingId}`);
      socket.to(`meeting:${meetingId}`).emit('meeting-peer-left', { userId: user.id });
    });

    socket.on('meeting-mute-update', ({ meetingId, audioMuted, videoMuted } = {}) => {
      socket.to(`meeting:${Number(meetingId)}`).emit('meeting-mute-update', { userId: user.id, audioMuted, videoMuted });
    });

    socket.on('meeting-screen-share', ({ meetingId, sharing } = {}) => {
      const mid = Number(meetingId);
      if (!meetingRooms.get(mid)?.has(user.id)) return;
      socket.to(`meeting:${mid}`).emit('meeting-screen-share', { userId: user.id, sharing: !!sharing });
    });

    socket.on('meeting-chat-message', ({ meetingId, text } = {}) => {
      const mid = Number(meetingId);
      if (!meetingRooms.get(mid)?.has(user.id)) return;
      const clean = String(text || '').trim().slice(0, 2000);
      if (!clean) return;
      io.to(`meeting:${mid}`).emit('meeting-chat-message', {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        meetingId: mid,
        senderId: user.id,
        senderName: user.name,
        text: clean,
        createdAt: new Date().toISOString(),
      });
    });

    // WebRTC signaling relay - only between two people who are both inside the
    // same meeting room, so a random user can't inject signaling into a call.
    function inSameMeeting(meetingId, otherId) {
      const members = meetingRooms.get(Number(meetingId));
      return !!members && members.has(user.id) && members.has(Number(otherId));
    }
    socket.on('meeting-webrtc-offer', ({ meetingId, to, offer }) => {
      if (!inSameMeeting(meetingId, to)) return;
      io.to(`user:${to}`).emit('meeting-webrtc-offer', { meetingId: Number(meetingId), from: user.id, offer });
    });
    socket.on('meeting-webrtc-answer', ({ meetingId, to, answer }) => {
      if (!inSameMeeting(meetingId, to)) return;
      io.to(`user:${to}`).emit('meeting-webrtc-answer', { meetingId: Number(meetingId), from: user.id, answer });
    });
    socket.on('meeting-webrtc-ice-candidate', ({ meetingId, to, candidate }) => {
      if (!inSameMeeting(meetingId, to)) return;
      io.to(`user:${to}`).emit('meeting-webrtc-ice-candidate', { meetingId: Number(meetingId), from: user.id, candidate });
    });

    // ---- Disconnect ----
    socket.on('disconnect', async () => {
      removeSocket(user.id, socket.id);

      // Calls this socket was part of must not be left ringing / half-open.
      for (const [key, p] of [...pendingCalls.entries()]) {
        if (p.callerSocketId === socket.id) {
          takePending(key);
          io.to(`user:${p.calleeId}`).emit('call-ended', { by: user.id, reason: 'cancelled' });
        }
      }
      const liveCall = activeCalls.get(user.id);
      if (!isOnline(user.id) || (liveCall && liveCall.mySocketId === socket.id)) {
        await endCallForUser(user.id, 'disconnected');
      }
      if (!isOnline(user.id)) {
        // Their last device is gone: calls still ringing for them can't be answered.
        for (const [key, p] of [...pendingCalls.entries()]) {
          if (p.calleeId === user.id) {
            takePending(key);
            io.to(p.callerSocketId).emit('call-unavailable', { calleeId: user.id, reason: 'offline' });
          }
        }
        // ...and everyone stops seeing them as active - unless they already signed out /
        // went inactive (everyone was told then), or they reconnected in the meantime.
        // Their last device just went away: that moment is their "last seen".
        const lastSeenAt = new Date();
        try {
          await User.update({ lastActiveAt: lastSeenAt }, { where: { id: user.id } });
        } catch (err) { /* non-fatal: presence still flips below */ }
        if (!isOnline(user.id)) {
          io.emit('presence-update', { userId: user.id, isActive: false, lastSeenAt });
        }
      }
      // NOTE: we intentionally do NOT flip isActive to false here anymore.
      // isActive is a user-controlled status (the "Go Active" button), not a
      // connection state — a page reload or brief network drop used to wipe it
      // out because this handler force-set it false on every disconnect.
      // It now only changes via explicit 'go-inactive' or on sign-out (the
      // client already emits 'go-inactive' before disconnecting on logout).

      // Clean up any meeting rooms this socket was in (only if this was
      // their last open tab/connection — a user with two tabs shouldn't be
      // dropped from a call because they closed one of them).
      if (!isOnline(user.id)) {
        for (const [meetingId, members] of meetingRooms.entries()) {
          if (members.has(user.id)) {
            members.delete(user.id);
            socket.to(`meeting:${meetingId}`).emit('meeting-peer-left', { userId: user.id });
          }
        }
      }
    });
  });
}

module.exports = { initSockets, isOnline, isMeetingRoomEmpty, clearMeetingRoom };
