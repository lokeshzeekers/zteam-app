const { Op } = require('sequelize');
const { Group, GroupMember, GroupMessage, GroupMessageReaction, PinnedMessage, HiddenMessage, User, GroupHide, GroupRead } = require('../models');
const { canCommunicate } = require('../utils/permissions');
const { isPresent } = require('../utils/presence');
const { unlinkUploadIfUnused } = require('../utils/fileCleanup');

const PAGE_SIZE = 50;
const AROUND_CONTEXT = 25; // messages shown above a jumped-to message
const AROUND_MAX = 500;    // cap on the window size

async function isMember(groupId, userId) {
  const row = await GroupMember.findOne({ where: { groupId, userId } });
  return !!row;
}

// Create a group. Every invited member must be someone the creator is
// already allowed to talk to (same department or an accepted connection) —
// you can't add a random locked contact into a group chat.
async function createGroup(req, res) {
  const { name, description, memberIds = [], avatarUrl } = req.body;
  if (!name) return res.status(400).json({ error: 'Group name is required' });

  const uniqueIds = [...new Set(memberIds.map(Number).filter((id) => id !== req.user.id))];
  const members = await User.findAll({ where: { id: uniqueIds } });
  for (const m of members) {
    const allowed = await canCommunicate(req.user, m);
    if (!allowed) return res.status(403).json({ error: `You are not connected with ${m.name}` });
  }

  const group = await Group.create({ name, description, createdBy: req.user.id, avatarUrl: avatarUrl || null });
  await GroupMember.create({ groupId: group.id, userId: req.user.id, role: 'owner' });
  for (const m of members) {
    await GroupMember.create({ groupId: group.id, userId: m.id, role: 'member' });
  }

  const io = req.app.get('io');
  members.forEach((m) => io.to(`user:${m.id}`).emit('group-invite', { group: { id: group.id, name: group.name } }));

  res.status(201).json({ group });
}

// A deleted message is never sent to a client with its content — only a
// "this message was deleted" placeholder.
async function attachGroupReplyTo(items) {
  const replyIds = [...new Set(items.map((m) => m.replyToId).filter(Boolean))];
  if (!replyIds.length) return items.map((m) => ({ ...m, replyTo: null }));
  const parents = await GroupMessage.findAll({ where: { id: replyIds } });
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

async function attachGroupReactions(items) {
  if (!items.length) return items;
  const ids = items.map((m) => m.id);
  const rows = await GroupMessageReaction.findAll({ where: { groupMessageId: ids } });
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const users = userIds.length ? await User.findAll({ where: { id: userIds }, attributes: ['id', 'name'] }) : [];
  const nameById = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const byMsg = {};
  for (const r of rows) {
    (byMsg[r.groupMessageId] ||= []).push({ userId: r.userId, userName: nameById[r.userId] || 'Member', emoji: r.emoji });
  }
  const withReact = items.map((m) => ({ ...m, reactions: m.deletedAt ? [] : (byMsg[m.id] || []) }));
  return attachGroupReplyTo(withReact);
}

function toClient(m) {
  const j = typeof m.toJSON === 'function' ? m.toJSON() : m;
  if (!j.deletedAt) return j;
  return { ...j, content: null, fileUrl: null, fileName: null };
}

async function listMyGroups(req, res) {
  const memberships = await GroupMember.findAll({ where: { userId: req.user.id } });
  const groupIds = memberships.map((m) => m.groupId);
  const groups = await Group.findAll({ where: { id: groupIds }, order: [['name', 'ASC']] });

  const hides = await GroupHide.findAll({ where: { userId: req.user.id, groupId: groupIds } });
  const hiddenAtByGroup = Object.fromEntries(hides.map((h) => [h.groupId, h.hiddenAt]));
  const reads = await GroupRead.findAll({ where: { userId: req.user.id, groupId: groupIds } });
  const lastReadByGroup = Object.fromEntries(reads.map((r) => [r.groupId, r.lastReadAt]));

  const myMembershipByGroup = Object.fromEntries(memberships.map((m) => [m.groupId, m.createdAt]));

  const result = [];
  for (const g of groups) {
    const hiddenAt = hiddenAtByGroup[g.id];
    const joinedAt = myMembershipByGroup[g.id];
    // "Clearing" a group only empties MY view of its messages (anything at or
    // before hiddenAt is ignored). The group itself always stays in my list.
    // A message from before I joined this group is likewise never "mine" to see.
    const latestWhere = { groupId: g.id, deletedAt: null };
    const latestLowerBound = [hiddenAt, joinedAt].filter(Boolean).map((d) => new Date(d));
    if (latestLowerBound.length) latestWhere.createdAt = { [Op.gt]: new Date(Math.max(...latestLowerBound.map((d) => d.getTime()))) };
    const latestMessage = await GroupMessage.findOne({
      where: latestWhere,
      order: [['createdAt', 'DESC']],
    });
    const members = await GroupMember.findAll({ where: { groupId: g.id } });
    const users = await User.findAll({ where: { id: members.map((m) => m.userId) } });
    // Unread = someone ELSE's message, not deleted, newer than when I last caught up
    // (and newer than my own clear point / join time). Deleted messages never count as "new".
    const lastReadAt = lastReadByGroup[g.id];
    const since = [lastReadAt, hiddenAt, joinedAt].filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0];
    const unreadWhere = { groupId: g.id, deletedAt: null, senderId: { [Op.ne]: req.user.id } };
    if (since) unreadWhere.createdAt = { [Op.gt]: since };
    const unread = !!latestMessage && (await GroupMessage.count({ where: unreadWhere })) > 0;
    const userById = Object.fromEntries(users.map((u) => [u.id, u]));
    const lastSender = latestMessage ? userById[latestMessage.senderId] : null;
    result.push({
      id: g.id, name: g.name, description: g.description, createdBy: g.createdBy, createdAt: g.createdAt, avatarUrl: g.avatarUrl,
      members: users.map((u) => ({ id: u.id, name: u.name, position: u.position })),
      unread,
      lastMessage: latestMessage ? {
        id: latestMessage.id,
        senderId: latestMessage.senderId,
        senderName: lastSender ? lastSender.name : null,
        type: latestMessage.type,
        content: latestMessage.content,
        fileName: latestMessage.fileName,
        createdAt: latestMessage.createdAt,
      } : null,
    });
  }
  res.json({ groups: result });
}

async function getGroup(req, res) {
  const group = await Group.findByPk(req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  if (!(await isMember(group.id, req.user.id))) return res.status(403).json({ error: 'Not a member of this group' });

  const members = await GroupMember.findAll({ where: { groupId: group.id } });
  const users = await User.findAll({ where: { id: members.map((m) => m.userId) } });
  const reads = await GroupRead.findAll({ where: { groupId: group.id } });
  res.json({
    group: {
      id: group.id, name: group.name, description: group.description, createdBy: group.createdBy, avatarUrl: group.avatarUrl,
      members: users.map((u) => ({ id: u.id, name: u.name, position: u.position, isActive: isPresent(u), avatarUrl: u.avatarUrl })),
    },
    // userId -> when they last opened / caught up with this group (drives read receipts)
    reads: Object.fromEntries(reads.map((r) => [r.userId, r.lastReadAt])),
  });
}

async function updateGroup(req, res) {
  const group = await Group.findByPk(req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const membership = await GroupMember.findOne({ where: { groupId: group.id, userId: req.user.id } });
  if (!membership || (membership.role !== 'owner' && req.user.role !== 'admin')) {
    return res.status(403).json({ error: 'Only the group owner can edit this group' });
  }
  const { name, description, avatarUrl, addMemberIds = [], removeMemberIds = [] } = req.body;
  if (name) group.name = name;
  if (description !== undefined) group.description = description;
  if (avatarUrl !== undefined) group.avatarUrl = avatarUrl || null;
  await group.save();

  // Track who was actually added/removed (skipping no-ops) so the realtime
  // notifications below only go to people whose membership truly changed.
  const addedMembers = [];
  const removedIds = [];

  for (const id of addMemberIds.map(Number)) {
    const target = await User.findByPk(id);
    if (!target) continue;
    const allowed = await canCommunicate(req.user, target);
    if (!allowed) continue;
    const exists = await GroupMember.findOne({ where: { groupId: group.id, userId: id } });
    if (!exists) {
      await GroupMember.create({ groupId: group.id, userId: id, role: 'member' });
      addedMembers.push(target);
    }
  }
  for (const id of removeMemberIds.map(Number)) {
    if (id === group.createdBy) continue; // the owner can't be removed from their own group
    const deleted = await GroupMember.destroy({ where: { groupId: group.id, userId: id } });
    if (deleted) removedIds.push(id);
  }

  // Real time: previously nothing was emitted here at all, so a newly added
  // member's Groups list, a removed member's open chat, and everyone else's
  // member panel only ever updated on the next full page load/navigation.
  const io = req.app.get('io');
  if (io) {
    // New members: same event createGroup already sends, so their Groups list
    // picks the group up immediately.
    addedMembers.forEach((m) => io.to(`user:${m.id}`).emit('group-invite', { group: { id: group.id, name: group.name } }));
    // Removed members: distinct from the account-deletion 'user-removed' event —
    // this only means "you're out of this one group", so their Groups list drops
    // it and, if they currently have the group chat open, they're notified and
    // sent back to the list live instead of sitting in a chat they can no longer use.
    removedIds.forEach((id) => io.to(`user:${id}`).emit('group-member-removed', { groupId: group.id, groupName: group.name }));
    // Everyone who remains a member (including the just-added ones) gets told the
    // group changed, so an open member list / group name refreshes without reload.
    const remaining = await GroupMember.findAll({ where: { groupId: group.id }, attributes: ['userId'] });
    if (remaining.length) {
      io.to(remaining.map((m) => `user:${m.userId}`)).emit('group-updated', { groupId: group.id });
    }
  }

  res.json({ success: true });
}

async function deleteGroup(req, res) {
  const group = await Group.findByPk(req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const membership = await GroupMember.findOne({ where: { groupId: group.id, userId: req.user.id } });
  if (!membership || (membership.role !== 'owner' && req.user.role !== 'admin')) {
    return res.status(403).json({ error: 'Only the group owner can delete this group' });
  }
  await GroupMessage.destroy({ where: { groupId: group.id } });
  await GroupMember.destroy({ where: { groupId: group.id } });
  await GroupRead.destroy({ where: { groupId: group.id } });
  await GroupHide.destroy({ where: { groupId: group.id } });
  await group.destroy();
  res.json({ success: true });
}

// Paginated the same way as DM history (see messageController.getConversation):
// newest page by default, `before` (a message id) to page further back.
async function getGroupMessages(req, res) {
  const groupId = req.params.id;
  const membership = await GroupMember.findOne({ where: { groupId, userId: req.user.id } });
  if (!membership) return res.status(403).json({ error: 'Not a member of this group' });

  // Deleted messages are included (redacted) so they show as "This message was deleted".
  const where = { groupId };
  // A member only ever sees messages sent from the point they joined onward —
  // someone added to the group later must not see the history that predates them.
  // Combined with whatever they've cleared for themselves (see hideGroup): whichever
  // of the two is more recent wins.
  const hide = await GroupHide.findOne({ where: { userId: req.user.id, groupId } });
  const cutoffs = [membership.createdAt, hide?.hiddenAt].filter(Boolean).map((d) => new Date(d));
  if (cutoffs.length) where.createdAt = { [Op.gt]: new Date(Math.max(...cutoffs.map((d) => d.getTime()))) };
  const hiddenRows = await HiddenMessage.findAll({ where: { userId: req.user.id, scopeType: 'group' }, attributes: ['messageId'] });
  if (hiddenRows.length) where.id = { [Op.notIn]: hiddenRows.map((h) => h.messageId) };
  // Optional jump-to-message: `around=<messageId>` returns a window starting a little
  // before that message and running to the newest, under the same visibility rules.
  const around = req.query.around ? Number(req.query.around) : null;
  if (around) {
    const target = await GroupMessage.findOne({ where: { ...where, id: around } });
    if (target) {
      const older = await GroupMessage.findAll({ where: { ...where, id: { [Op.lt]: around } }, order: [['id', 'DESC']], limit: AROUND_CONTEXT + 1 });
      const hasMoreOlder = older.length > AROUND_CONTEXT;
      const ctx = older.slice(0, AROUND_CONTEXT);
      const startId = ctx.length ? ctx[ctx.length - 1].id : around;
      const windowRows = await GroupMessage.findAll({ where: { ...where, id: { [Op.gte]: startId } }, order: [['id', 'ASC']], limit: AROUND_MAX + 1 });
      const reachesNewest = windowRows.length <= AROUND_MAX;
      if (reachesNewest) await markRead(req.user.id, Number(groupId), req.app.get('io'));
      return res.json({ messages: await attachGroupReactions(windowRows.slice(0, AROUND_MAX).map(toClient)), hasMore: hasMoreOlder, reachesNewest });
    }
  }

  const before = req.query.before ? Number(req.query.before) : null;
  if (before) {
    const anchor = await GroupMessage.findByPk(before);
    if (anchor) where.id = { [Op.lt]: before };
  }
  const limit = Math.min(Number(req.query.limit) || PAGE_SIZE, 200);

  const page = await GroupMessage.findAll({ where, order: [['id', 'DESC']], limit: limit + 1 });
  const hasMore = page.length > limit;
  const messages = page.slice(0, limit).reverse();

  // Opening the group (the first, non-paginated page while visible/focused) marks it read.
  const isBackground = req.query.background === '1';
  if (!before && !isBackground) {
    await markRead(req.user.id, Number(groupId), req.app.get('io'));
  }

async function getPinnedGroup(gid) {
  const pin = await PinnedMessage.findOne({ where: { scopeType: 'group', scopeKey: `group:${Number(gid)}` } });
  if (!pin) return null;
  const msg = await GroupMessage.findByPk(pin.messageId);
  if (!msg || msg.deletedAt) return null;
  const sender = await User.findByPk(msg.senderId, { attributes: ['name'] });
  return { id: msg.id, senderId: msg.senderId, senderName: sender?.name || 'Member', type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
}

  res.json({ messages: await attachGroupReactions(messages.map(toClient)), hasMore, pinnedMessage: await getPinnedGroup(groupId) });
}

// Search inside ONE group. Same membership/join/clear cutoffs as getGroupMessages;
// deleted messages never match. Newest first; ids let the client jump to each hit.
async function searchGroupMessages(req, res) {
  const groupId = req.params.id;
  const membership = await GroupMember.findOne({ where: { groupId, userId: req.user.id } });
  if (!membership) return res.status(403).json({ error: 'Not a member of this group' });
  const q = (req.query.q || '').trim();
  if (q.length < 1) return res.json({ matches: [] });

  const where = {
    groupId, deletedAt: null, type: 'text',
    content: { [Op.like]: `%${q}%` },
  };
  const hide = await GroupHide.findOne({ where: { userId: req.user.id, groupId } });
  const cutoffs = [membership.createdAt, hide?.hiddenAt].filter(Boolean).map((d) => new Date(d));
  if (cutoffs.length) where.createdAt = { [Op.gt]: new Date(Math.max(...cutoffs.map((d) => d.getTime()))) };
  const rows = await GroupMessage.findAll({ where, order: [['id', 'DESC']], limit: 200 });
  res.json({ matches: rows.map((m) => ({ id: m.id, content: m.content, createdAt: m.createdAt, senderId: m.senderId })) });
}

// Shared by getGroupMessages and markGroupRead — findOrCreate+save rather than
// .upsert(), matching the same safe pattern GroupHide/ConversationClear already
// use (there's no unique index on (userId, groupId) for a real upsert to match
// against, so .upsert() would just keep inserting new rows instead of updating).
async function markRead(userId, groupId, io) {
  const [row] = await GroupRead.findOrCreate({
    where: { userId, groupId },
    defaults: { lastReadAt: new Date() },
  });
  row.lastReadAt = new Date();
  await row.save();

  // Let the other members' open chats update their read receipts live.
  if (io) {
    const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
    if (members.length) {
      io.to(members.map((m) => `user:${m.userId}`)).emit('group-read', { groupId, userId, lastReadAt: row.lastReadAt });
    }
  }
}

// Explicit "mark read" for when the client wants to clear the unread badge
// without necessarily having just fetched the first page (e.g. it already
// has the messages cached from a socket push).
async function markGroupRead(req, res) {
  const groupId = req.params.id;
  if (!(await isMember(groupId, req.user.id))) return res.status(403).json({ error: 'Not a member of this group' });
  await markRead(req.user.id, Number(groupId), req.app.get('io'));
  res.json({ success: true });
}

// Clear this group's messages for ME only. The group stays in my Groups list —
// only the messages disappear — and it does not touch membership, other
// members, or the group's shared history in any way. New messages that arrive
// afterwards show up normally.
async function hideGroup(req, res) {
  const groupId = req.params.id;
  if (!(await isMember(groupId, req.user.id))) return res.status(403).json({ error: 'Not a member of this group' });
  const [row] = await GroupHide.findOrCreate({
    where: { userId: req.user.id, groupId },
    defaults: { hiddenAt: new Date() },
  });
  row.hiddenAt = new Date();
  await row.save();
  await markRead(req.user.id, Number(groupId)); // nothing left to be "unread"
  // Keep my other open windows (desktop app + browser) in step.
  req.app.get('io')?.to(`user:${req.user.id}`).emit('group-cleared', { groupId: Number(groupId) });
  res.json({ success: true });
}

// Bulk-delete one or more of MY OWN messages in a group. Any current member
// can delete their own messages; nobody can delete someone else's — there is
// no existing group-admin/moderator permission over other members' messages
// to extend here, so this intentionally stays sender-only for everyone,
// owners included.
async function deleteGroupMessages(req, res) {
  const groupId = req.params.id;
  if (!(await isMember(groupId, req.user.id))) return res.status(403).json({ error: 'Not a member of this group' });

  const ids = (req.body.messageIds || []).map(Number).filter(Boolean);
  if (ids.length === 0) return res.status(400).json({ error: 'No messages specified' });

  const messages = await GroupMessage.findAll({ where: { id: ids, groupId } });
  const notOwned = messages.filter((m) => m.senderId !== req.user.id);
  if (notOwned.length > 0) {
    return res.status(403).json({ error: 'You can only delete your own messages' });
  }
  if (messages.length === 0) return res.json({ success: true, deletedIds: [] });

  const deletedIds = messages.map((m) => m.id);
  const oldFileUrls = [...new Set(messages.map((m) => m.fileUrl).filter(Boolean))];
  await GroupMessage.update(
    { deletedAt: new Date(), content: null, fileUrl: null, fileName: null },
    { where: { id: deletedIds } }
  );
  for (const url of oldFileUrls) {
    await unlinkUploadIfUnused(url);
  }

  // To every member's own room (not just the open chat room) so members who are on the
  // Groups list / another page also drop the "new message" highlight in real time.
  const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
  if (members.length) {
    req.app.get('io').to(members.map((m) => `user:${m.userId}`)).emit('group-messages-deleted', { groupId: Number(groupId), messageIds: deletedIds });
  }

  res.json({ success: true, deletedIds });
}

// Edit one of MY OWN, not-deleted group messages. Same sender-only rule as
// deletion — no group-admin override exists to extend here either.
async function editGroupMessage(req, res) {
  const groupId = req.params.id;
  if (!(await isMember(groupId, req.user.id))) return res.status(403).json({ error: 'Not a member of this group' });

  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Message content cannot be empty' });

  const message = await GroupMessage.findOne({ where: { id: req.params.messageId, groupId } });
  if (!message || message.deletedAt) return res.status(404).json({ error: 'Message not found' });
  if (message.senderId !== req.user.id) return res.status(403).json({ error: 'You can only edit your own messages' });
  if (message.type !== 'text') return res.status(400).json({ error: 'Only text messages can be edited' });

  message.content = content;
  message.editedAt = new Date();
  await message.save();

  const members = await GroupMember.findAll({ where: { groupId }, attributes: ['userId'] });
  if (members.length) req.app.get('io').to(members.map((m) => `user:${m.userId}`)).emit('group-message-edited', { groupId: Number(groupId), message });

  res.json({ message });
}

async function pinGroupMessage(req, res) {
  const gid = Number(req.params.id);
  const membership = await GroupMember.findOne({ where: { groupId: gid, userId: req.user.id } });
  if (!membership) return res.status(403).json({ error: 'Not a group member' });

  const { messageId } = req.body || {};
  const scopeKey = `group:${gid}`;
  const members = await GroupMember.findAll({ where: { groupId: gid }, attributes: ['userId'] });
  const rooms = members.map((m) => `user:${m.userId}`);
  const io = req.app.get('io');

  if (!messageId) {
    await PinnedMessage.destroy({ where: { scopeType: 'group', scopeKey } });
    if (rooms.length) io?.to(rooms).emit('group-pinned-updated', { groupId: gid, pinnedMessage: null });
    return res.json({ pinnedMessage: null });
  }

  const msg = await GroupMessage.findOne({ where: { id: Number(messageId), groupId: gid } });
  if (!msg || msg.deletedAt) return res.status(404).json({ error: 'Message not found' });

  const [row, created] = await PinnedMessage.findOrCreate({
    where: { scopeKey },
    defaults: { scopeType: 'group', scopeKey, messageId: msg.id, pinnedBy: req.user.id },
  });
  if (!created) {
    row.messageId = msg.id;
    row.pinnedBy = req.user.id;
    await row.save();
  }

  const sender = await User.findByPk(msg.senderId, { attributes: ['name'] });
  const pinnedMessage = { id: msg.id, senderId: msg.senderId, senderName: sender?.name || 'Member', type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt };
  if (rooms.length) io?.to(rooms).emit('group-pinned-updated', { groupId: gid, pinnedMessage });
  res.json({ pinnedMessage });
}

async function hideGroupMessageForMe(req, res) {
  const gid = Number(req.params.id);
  const messageId = Number(req.params.messageId);
  const membership = await GroupMember.findOne({ where: { groupId: gid, userId: req.user.id } });
  if (!membership) return res.status(403).json({ error: 'Not a group member' });
  const msg = await GroupMessage.findOne({ where: { id: messageId, groupId: gid } });
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  await HiddenMessage.findOrCreate({
    where: { userId: req.user.id, scopeType: 'group', messageId },
    defaults: { userId: req.user.id, scopeType: 'group', messageId },
  });

  // If every current member of the group has hidden the message, purge it from DB & disk
  const memberRows = await GroupMember.findAll({ where: { groupId: gid }, attributes: ['userId'] });
  const memberIds = memberRows.map((m) => m.userId);
  if (memberIds.length > 0) {
    const hiddenCount = await HiddenMessage.count({
      where: { scopeType: 'group', messageId, userId: memberIds },
    });
    if (hiddenCount >= memberIds.length) {
      const fileUrl = msg.fileUrl;
      await HiddenMessage.destroy({ where: { scopeType: 'group', messageId } });
      await GroupMessageReaction.destroy({ where: { groupMessageId: messageId } });
      await PinnedMessage.destroy({ where: { scopeType: 'group', messageId } });
      await msg.destroy();
      if (fileUrl) await unlinkUploadIfUnused(fileUrl);
    }
  }

  res.json({ ok: true });
}


async function bulkHideGroupMessagesForMe(req, res) {
  const groupId = Number(req.params.id);
  const userId = Number(req.user.id);

  if (!Number.isInteger(groupId) || groupId <= 0) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const member = await GroupMember.findOne({
    where: { groupId, userId }
  });

  if (!member) {
    return res.status(403).json({ error: 'Not a member of this group' });
  }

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

  await GroupMessage.sequelize.transaction(async (t) => {
    const members = await GroupMember.findAll({
      where: { groupId },
      attributes: ['userId'],
      raw: true,
      transaction: t
    });

    const memberIds = [...new Set(
      members.map((m) => Number(m.userId))
    )];

    if (!memberIds.includes(userId)) {
      throw new Error('Current user is not a group member');
    }

    const validMsgs = await GroupMessage.findAll({
      where: {
        id: ids,
        groupId
      },
      transaction: t
    });

    if (!validMsgs.length) return;
    processedCount = validMsgs.length;

    await HiddenMessage.bulkCreate(
      validMsgs.map((msg) => ({
        userId,
        scopeType: 'group',
        messageId: msg.id
      })),
      {
        ignoreDuplicates: true,
        transaction: t
      }
    );

    for (const msg of validMsgs) {
      const hiddenCount = await HiddenMessage.count({
        where: {
          scopeType: 'group',
          messageId: msg.id,
          userId: memberIds
        },
        transaction: t
      });

      if (memberIds.length > 0 && hiddenCount >= memberIds.length) {
        if (msg.fileUrl) {
          filesToUnlink.push(msg.fileUrl);
        }

        await HiddenMessage.destroy({
          where: {
            scopeType: 'group',
            messageId: msg.id
          },
          transaction: t
        });
        await GroupMessageReaction.destroy({
          where: { groupMessageId: msg.id },
          transaction: t
        });
        await PinnedMessage.destroy({
          where: {
            scopeType: 'group',
            messageId: msg.id
          },
          transaction: t
        });
        await msg.destroy({ transaction: t });
      }
    }
  });

  for (const fileUrl of filesToUnlink) {
    try {
      await unlinkUploadIfUnused(fileUrl);
    } catch (error) {
      console.error('Group message file cleanup failed:', fileUrl, error);
    }
  }

  return res.json({
    ok: true,
    count: processedCount
  });
}


module.exports = {
  bulkHideGroupMessagesForMe, hideGroupMessageForMe, pinGroupMessage,
  searchGroupMessages,
  createGroup, listMyGroups, getGroup, updateGroup, deleteGroup, getGroupMessages, isMember,
  hideGroup, deleteGroupMessages, markGroupRead, editGroupMessage,
};
