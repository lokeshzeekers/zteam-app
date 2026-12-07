const { Op } = require('sequelize');
const { Message, MessageReaction, PinnedMessage, HiddenMessage, User, ConversationClear } = require('../models');
const { canCommunicate } = require('../utils/permissions');
const { isPresent } = require('../utils/presence');
const { unlinkUploadIfUnused } = require('../utils/fileCleanup');

const PAGE_SIZE = 50;
const AROUND_CONTEXT = 25; // messages shown above a jumped-to message
const AROUND_MAX = 500;    // cap on the window size

// Same "I'm looking at this chat" read-marking the newest page does in getConversation.
async function markIncomingRead(req, meId, otherId) {
  const now = new Date();
  await Message.update({ readAt: now, deliveredAt: now }, { where: { senderId: otherId, receiverId: meId, readAt: null } });
  const justRead = await Message.findAll({ where: { senderId: otherId, receiverId: meId, readAt: now }, attributes: ['id'] });
  if (justRead.length) {
    req.app.get('io')?.to(`user:${otherId}`).emit('messages-read', { messageIds: justRead.map((m) => m.id), by: meId });
  }
}

// A deleted message is never sent to a client with its content — only a
// "this message was deleted" placeholder (id, sender, time, deletedAt) so both
// people see the same thing in the chat and in the inbox preview.
async function attachReplyTo(items) {
  const replyIds = [...new Set(items.map((m) => m.replyToId).filter(Boolean))];
  if (!replyIds.length) return items.map((m) => ({ ...m, replyTo: null }));
  const parents = await Message.findAll({ where: { id: replyIds } });
  const senderIds = [...new Set(parents.map((p) => p.senderId))];
  const users = senderIds.length ? await User.findAll({ where: { id: senderIds }, attributes: ['id', 'name'] }) : [];
  const nameById = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const byId = Object.fromEntries(parents.map((p) => [p.id, {
    id: p.id,
    senderId: p.senderId,
    senderName: nameById[p.senderId] || 'Member',
    type: p.type,
    content: p.deletedAt ? null : p.content,
    fileName: p.deletedAt ? null : p.fileName,
    deletedAt: p.deletedAt,
  }]));
  return items.map((m) => ({ ...m, replyTo: m.replyToId ? (byId[m.replyToId] || null) : null }));
}

async function attachReactions(items) {
  if (!items.length) return items;
  const ids = items.map((m) => m.id);
  const rows = await MessageReaction.findAll({ where: { messageId: ids } });
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const users = userIds.length ? await User.findAll({ where: { id: userIds }, attributes: ['id', 'name'] }) : [];
  const nameById = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const byMsg = {};
  for (const r of rows) {
    (byMsg[r.messageId] ||= []).push({ userId: r.userId, userName: nameById[r.userId] || 'Member', emoji: r.emoji });
  }
  const withReact = items.map((m) => ({ ...m, reactions: m.deletedAt ? [] : (byMsg[m.id] || []) }));
  return attachReplyTo(withReact);
}

function toClient(m) {
  const j = typeof m.toJSON === 'function' ? m.toJSON() : m;
  if (!j.deletedAt) return j;
  return { ...j, content: null, fileUrl: null, fileName: null };
}

// Paginated: most recent page by default, or the page just older than
// `before` (a message id) when the client asks to load more history.
// Returns ascending order (oldest-first, ready to append to the top of the
// list) plus hasMore so the client knows whether to show "load older".
async function getConversation(req, res) {
  const me = req.user;
  const otherId = Number(req.params.userId);
  const other = await User.findByPk(otherId);
  if (!other) return res.status(404).json({ error: 'User not found' });

  const allowed = await canCommunicate(me, other);
  if (!allowed) return res.status(403).json({ error: 'Not connected with this user yet' });

  // Who this chat is with (additive field) so the header can show a name instead of "Conversation".
  const peer = { id: other.id, name: other.name, position: other.position || null, isActive: isPresent(other), lastSeenAt: other.lastActiveAt || null, avatarUrl: other.avatarUrl };

  // Same per-user clear as the inbox (see listInbox): messages from at/before my own
  // clear point are hidden from ME ONLY. Enforced here, server-side, so every entry
  // point that opens this conversation - Recent Chats, Department -> person, Inbox -
  // goes through this one query and can't be bypassed by calling the API directly.
  const clear = await ConversationClear.findOne({ where: { userId: me.id, otherUserId: otherId } });
  // Deleted messages are included (redacted) so they show as "This message was deleted".
  const where = {
    [Op.or]: [
      { senderId: me.id, receiverId: otherId },
      { senderId: otherId, receiverId: me.id },
    ],
  };
  if (clear) where.createdAt = { [Op.gt]: clear.clearedAt };
  const hiddenRows = await HiddenMessage.findAll({ where: { userId: me.id, scopeType: 'dm' }, attributes: ['messageId'] });
  if (hiddenRows.length) where.id = { [Op.notIn]: hiddenRows.map((h) => h.messageId) };

  // Optional jump-to-message: `around=<messageId>` returns a window that starts a little
  // before that message and runs to the newest one, so the client can scroll to it.
  // Same visibility `where` as every other read of this conversation.
  const around = req.query.around ? Number(req.query.around) : null;
  if (around) {
    const target = await Message.findOne({ where: { ...where, id: around } });
    if (target) {
      const older = await Message.findAll({ where: { ...where, id: { [Op.lt]: around } }, order: [['id', 'DESC']], limit: AROUND_CONTEXT + 1 });
      const hasMoreOlder = older.length > AROUND_CONTEXT;
      const ctx = older.slice(0, AROUND_CONTEXT);
      const startId = ctx.length ? ctx[ctx.length - 1].id : around;
      const windowRows = await Message.findAll({ where: { ...where, id: { [Op.gte]: startId } }, order: [['id', 'ASC']], limit: AROUND_MAX + 1 });
      const reachesNewest = windowRows.length <= AROUND_MAX;
      const rows = windowRows.slice(0, AROUND_MAX);
      if (reachesNewest) await markIncomingRead(req, me.id, otherId);
      return res.json({ messages: await attachReactions(rows.map(toClient)), hasMore: hasMoreOlder, reachesNewest, peer });
    }
  }

  const before = req.query.before ? Number(req.query.before) : null;
  if (before) {
    const anchor = await Message.findByPk(before);
    if (anchor) where.id = { ...(where.id || {}), [Op.lt]: before };
  }
  const limit = Math.min(Number(req.query.limit) || PAGE_SIZE, 200);

  const page = await Message.findAll({ where, order: [['id', 'DESC']], limit: limit + 1 });
  const hasMore = page.length > limit;
  const messages = page.slice(0, limit).reverse(); // oldest-first for rendering

  // Only the newest page (no "before" cursor, and not a background reconnect
  // while the window/tab is unfocused) represents "I just opened this chat".
  const isBackground = req.query.background === '1';
  if (!before && !isBackground) {
    const now = new Date();
    await Message.update(
      { readAt: now, deliveredAt: now },
      { where: { senderId: otherId, receiverId: me.id, readAt: null } }
    );
    const justRead = await Message.findAll({
      where: { senderId: otherId, receiverId: me.id, readAt: now },
      attributes: ['id'],
    });
    if (justRead.length) {
      req.app.get('io')?.to(`user:${otherId}`).emit('messages-read', { messageIds: justRead.map((m) => m.id), by: me.id });
    }
  }

async function getPinnedDm(meId, otherId) {
  const [a, b] = [Number(meId), Number(otherId)].sort((x, y) => x - y);
  const pin = await PinnedMessage.findOne({ where: { scopeType: 'dm', scopeKey: `dm:${a}:${b}` } });
  if (!pin) return null;
  const msg = await Message.findByPk(pin.messageId);
  if (!msg || msg.deletedAt) return null;
  return { id: msg.id, senderId: msg.senderId, type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
}

  res.json({ messages: await attachReactions(messages.map(toClient)), hasMore, peer, pinnedMessage: await getPinnedDm(me.id, otherId) });
}

// Explicit "I'm looking at this chat right now" — marks everything the other
// person sent me as read and tells THEM immediately, so their ticks update live
// while I'm already inside the conversation (getConversation only does this
// once, when the chat is first opened).
async function markConversationRead(req, res) {
  const me = req.user;
  const otherId = Number(req.params.userId);
  const unread = await Message.findAll({
    where: { senderId: otherId, receiverId: me.id, readAt: null, deletedAt: null },
    attributes: ['id'],
  });
  if (unread.length) {
    const now = new Date();
    const ids = unread.map((m) => m.id);
    await Message.update({ readAt: now, deliveredAt: now }, { where: { id: ids, readAt: null } });
    req.app.get('io')?.to(`user:${otherId}`).emit('messages-read', { messageIds: ids, by: me.id });
  }
  res.json({ success: true });
}

// list recent conversations (inbox) - most recent message per counterpart
async function listInbox(req, res) {
  const me = req.user;
  const hiddenRows = await HiddenMessage.findAll({ where: { userId: me.id, scopeType: 'dm' }, attributes: ['messageId'] });
  const hiddenIds = hiddenRows.map((h) => h.messageId);
  const inboxWhere = { [Op.or]: [{ senderId: me.id }, { receiverId: me.id }] };
  if (hiddenIds.length) inboxWhere.id = { [Op.notIn]: hiddenIds };
  // Deleted messages stay in the list (redacted) unless explicitly hidden by this user.
  const messages = await Message.findAll({
    where: inboxWhere,
    order: [['createdAt', 'DESC']],
    limit: 1000,
  });

  const clears = await ConversationClear.findAll({ where: { userId: me.id } });
  const clearedAtByOther = Object.fromEntries(clears.map((c) => [c.otherUserId, c.clearedAt]));

  // Unread = incoming, not read, NOT deleted, and after my own clear point. A message
  // that was deleted (by its sender) never counts as "new", even if I never opened it.
  const incoming = await Message.findAll({
    where: { receiverId: me.id, readAt: null, deletedAt: null },
    attributes: ['senderId', 'createdAt'],
  });
  const unreadBySender = {};
  for (const m of incoming) {
    const c = clearedAtByOther[m.senderId];
    if (c && new Date(m.createdAt) <= new Date(c)) continue;
    unreadBySender[m.senderId] = (unreadBySender[m.senderId] || 0) + 1;
  }

  const seen = new Set();
  const threads = [];
  for (const m of messages) {
    const otherId = m.senderId === me.id ? m.receiverId : m.senderId;
    if (seen.has(otherId)) continue;
    seen.add(otherId);
    // "Deleted" a conversation just hides it until something new happens —
    // if the most recent message is older than (or equal to) when this user
    // cleared it, the thread stays out of their inbox.
    const clearedAt = clearedAtByOther[otherId];
    if (clearedAt && new Date(m.createdAt) <= new Date(clearedAt)) continue;
    threads.push({ otherUserId: otherId, lastMessage: m });
  }

  const users = await User.findAll({ where: { id: Array.from(seen) } });
  const userMap = Object.fromEntries(users.map(u => [u.id, u]));

  res.json({
    threads: threads.map(t => ({
      user: userMap[t.otherUserId] ? {
        id: userMap[t.otherUserId].id,
        name: userMap[t.otherUserId].name,
        position: userMap[t.otherUserId].position,
        isActive: isPresent(userMap[t.otherUserId]),
        lastSeenAt: userMap[t.otherUserId].lastActiveAt || null,
        avatarUrl: userMap[t.otherUserId].avatarUrl,
      } : null,
      lastMessage: toClient(t.lastMessage),
      unread: (unreadBySender[t.otherUserId] || 0) > 0,
    })),
  });
}

// Delete/hide this conversation from MY inbox only. Never touches the other
// participant's view or the shared message rows.
async function clearConversation(req, res) {
  const me = req.user;
  const otherId = Number(req.params.userId);
  const [row] = await ConversationClear.findOrCreate({
    where: { userId: me.id, otherUserId: otherId },
    defaults: { clearedAt: new Date() },
  });
  row.clearedAt = new Date();
  await row.save();
  // Tell every OTHER open session of mine (another tab/device) this thread is gone
  // from Recent Chats too - the same targeted-room pattern already used for
  // messages-deleted / user-removed, so no new sync mechanism is introduced.
  req.app.get('io')?.to(`user:${me.id}`).emit('conversation-cleared', { otherUserId: otherId });
  res.json({ success: true });
}

// Bulk-delete one or more of MY OWN messages in a DM conversation. Soft
// delete (deletedAt) so ids/ordering stay stable and both sides' clients
// can be told exactly which ones disappeared.
async function deleteMessages(req, res) {
  const me = req.user;
  const ids = (req.body.messageIds || []).map(Number).filter(Boolean);
  if (ids.length === 0) return res.status(400).json({ error: 'No messages specified' });

  const messages = await Message.findAll({ where: { id: ids } });
  const notOwned = messages.filter((m) => m.senderId !== me.id);
  if (notOwned.length > 0) {
    return res.status(403).json({ error: 'You can only delete your own messages' });
  }
  if (messages.length === 0) return res.json({ success: true, deletedIds: [] });

  const now = new Date();
  const oldFileUrls = [...new Set(messages.map((m) => m.fileUrl).filter(Boolean))];
  await Message.update(
    { deletedAt: now, content: null, fileUrl: null, fileName: null },
    { where: { id: messages.map((m) => m.id) } }
  );
  for (const url of oldFileUrls) {
    await unlinkUploadIfUnused(url);
  }

  // Both participants could be spread across the same conversation; notify both.
  const otherIds = [...new Set(messages.map((m) => (m.senderId === me.id ? m.receiverId : m.senderId)))];
  const io = req.app.get('io');
  const deletedIds = messages.map((m) => m.id);
  io.to(`user:${me.id}`).emit('messages-deleted', { messageIds: deletedIds, otherUserId: otherIds[0] });
  otherIds.forEach((id) => io.to(`user:${id}`).emit('messages-deleted', { messageIds: deletedIds, otherUserId: me.id }));

  res.json({ success: true, deletedIds });
}

// Edit one of MY OWN, not-deleted DM messages. File messages aren't
// editable (nothing text-based to edit); only plain text content.
async function editMessage(req, res) {
  const me = req.user;
  const id = Number(req.params.id);
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Message content cannot be empty' });

  const message = await Message.findByPk(id);
  if (!message || message.deletedAt) return res.status(404).json({ error: 'Message not found' });
  if (message.senderId !== me.id) return res.status(403).json({ error: 'You can only edit your own messages' });
  if (message.type !== 'text') return res.status(400).json({ error: 'Only text messages can be edited' });

  message.content = content;
  message.editedAt = new Date();
  await message.save();

  const otherId = message.senderId === me.id ? message.receiverId : message.senderId;
  const io = req.app.get('io');
  io.to(`user:${me.id}`).emit('message-edited', { message });
  io.to(`user:${otherId}`).emit('message-edited', { message });

  res.json({ message });
}

// Search inside ONE conversation. Same access + clear-point rules as getConversation,
// deleted messages never match. Newest first; ids let the client jump to each hit.
async function searchConversation(req, res) {
  const me = req.user;
  const otherId = Number(req.params.userId);
  const q = (req.query.q || '').trim();
  if (q.length < 1) return res.json({ matches: [] });
  const other = await User.findByPk(otherId);
  if (!other) return res.status(404).json({ error: 'User not found' });
  if (!(await canCommunicate(me, other))) return res.status(403).json({ error: 'Not connected with this user yet' });

  const clear = await ConversationClear.findOne({ where: { userId: me.id, otherUserId: otherId } });
  const where = {
    deletedAt: null,
    type: 'text',
    content: { [Op.like]: `%${q}%` },
    [Op.or]: [
      { senderId: me.id, receiverId: otherId },
      { senderId: otherId, receiverId: me.id },
    ],
  };
  if (clear) where.createdAt = { [Op.gt]: clear.clearedAt };
  const rows = await Message.findAll({ where, order: [['id', 'DESC']], limit: 200 });
  res.json({ matches: rows.map((m) => ({ id: m.id, content: m.content, createdAt: m.createdAt, senderId: m.senderId })) });
}

async function pinConversationMessage(req, res) {
  const me = req.user;
  const otherId = Number(req.params.userId);
  const { messageId } = req.body || {};
  const [a, b] = [me.id, otherId].sort((x, y) => x - y);
  const scopeKey = `dm:${a}:${b}`;
  const io = req.app.get('io');

  if (!messageId) {
    await PinnedMessage.destroy({ where: { scopeType: 'dm', scopeKey } });
    io?.to([`user:${me.id}`, `user:${otherId}`]).emit('dm-pinned-updated', { userIds: [a, b], pinnedMessage: null });
    return res.json({ pinnedMessage: null });
  }

  const msg = await Message.findByPk(Number(messageId));
  if (!msg || msg.deletedAt) return res.status(404).json({ error: 'Message not found' });
  if (![msg.senderId, msg.receiverId].includes(me.id) || ![msg.senderId, msg.receiverId].includes(otherId)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const [row, created] = await PinnedMessage.findOrCreate({
    where: { scopeKey },
    defaults: { scopeType: 'dm', scopeKey, messageId: msg.id, pinnedBy: me.id },
  });
  if (!created) {
    row.messageId = msg.id;
    row.pinnedBy = me.id;
    await row.save();
  }

  const pinnedMessage = { id: msg.id, senderId: msg.senderId, type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
  io?.to([`user:${me.id}`, `user:${otherId}`]).emit('dm-pinned-updated', { userIds: [a, b], pinnedMessage });
  res.json({ pinnedMessage });
}

async function hideMessageForMe(req, res) {
  const messageId = Number(req.params.id);
  const msg = await Message.findByPk(messageId);
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  if (![msg.senderId, msg.receiverId].includes(req.user.id)) return res.status(403).json({ error: 'Forbidden' });
  await HiddenMessage.findOrCreate({
    where: { userId: req.user.id, scopeType: 'dm', messageId },
    defaults: { userId: req.user.id, scopeType: 'dm', messageId },
  });

  // If every participant in this DM has hidden the message, purge it from DB & disk
  const participants = [...new Set([msg.senderId, msg.receiverId])];
  const hiddenCount = await HiddenMessage.count({
    where: { scopeType: 'dm', messageId, userId: participants },
  });
  if (hiddenCount >= participants.length) {
    const fileUrl = msg.fileUrl;
    await HiddenMessage.destroy({ where: { scopeType: 'dm', messageId } });
    await MessageReaction.destroy({ where: { messageId } });
    await PinnedMessage.destroy({ where: { scopeType: 'dm', messageId } });
    await msg.destroy();
    if (fileUrl) await unlinkUploadIfUnused(fileUrl);
  }

  res.json({ ok: true });
}


async function bulkHideMessagesForMe(req, res) {
  const userId = Number(req.user.id);
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(
    rawIds
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0)
  )];

  if (!ids.length) {
    return res.json({ ok: true, count: 0 });
  }

  const filesToUnlink = [];
  let processedCount = 0;

  await Message.sequelize.transaction(async (t) => {
    const msgs = await Message.findAll({
      where: { id: ids },
      transaction: t,
    });

    const allowedMsgs = msgs.filter((msg) =>
      [Number(msg.senderId), Number(msg.receiverId)].includes(userId)
    );

    if (!allowedMsgs.length) return;
    processedCount = allowedMsgs.length;

    await HiddenMessage.bulkCreate(
      allowedMsgs.map((msg) => ({
        userId,
        scopeType: 'dm',
        messageId: msg.id,
      })),
      {
        ignoreDuplicates: true,
        transaction: t,
      }
    );

    for (const msg of allowedMsgs) {
      const participants = [...new Set([Number(msg.senderId), Number(msg.receiverId)])];
      const hiddenCount = await HiddenMessage.count({
        where: {
          scopeType: 'dm',
          messageId: msg.id,
          userId: participants,
        },
        transaction: t,
      });

      if (hiddenCount >= participants.length) {
        if (msg.fileUrl) {
          filesToUnlink.push(msg.fileUrl);
        }

        await HiddenMessage.destroy({
          where: { scopeType: 'dm', messageId: msg.id },
          transaction: t,
        });
        await MessageReaction.destroy({
          where: { messageId: msg.id },
          transaction: t,
        });
        await PinnedMessage.destroy({
          where: { scopeType: 'dm', messageId: msg.id },
          transaction: t,
        });
        await msg.destroy({ transaction: t });
      }
    }
  });

  for (const fileUrl of filesToUnlink) {
    try {
      await unlinkUploadIfUnused(fileUrl);
    } catch (error) {
      console.error('DM message file cleanup failed:', fileUrl, error);
    }
  }

  return res.json({ ok: true, count: processedCount });
}


module.exports = { bulkHideMessagesForMe, hideMessageForMe, pinConversationMessage, searchConversation, getConversation, listInbox, clearConversation, deleteMessages, editMessage, markConversationRead };
