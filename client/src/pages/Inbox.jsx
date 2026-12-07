import { useCallback, useEffect, useMemo, useState } from 'react';
import { fileLabel } from '../utils/voice';
import { useNavigate } from 'react-router-dom';
import api from '../api';
import { getSocket } from '../socket';
import { useAuth } from '../context/AuthContext';
import { usePresence } from '../context/PresenceContext';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { FileIcon, TrashIcon } from '../components/ChatIcons';
import { formatRichPreview } from '../components/GifStickerPicker';
import Avatar from '../components/Avatar';
import PresenceLabel from '../components/PresenceLabel';
import { confirmDialog, alertDialog } from '../dialogs';
import { formatDateTime } from '../utils/dates';

export default function Inbox() {
  const [threads, setThreads] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { isUserActive } = usePresence();
  const { isDMUnread, markDMRead, isGroupUnread, markGroupRead } = useNotificationCenter();

  async function deleteConversation(e, otherUserId) {
    e.stopPropagation();
    if (!(await confirmDialog('Delete this conversation from your chat list? The other person keeps their copy.', { confirmText: 'Delete' }))) return;
    try {
      await api.delete(`/api/messages/with/${otherUserId}`);
      setThreads((prev) => prev.filter((t) => t.user?.id !== otherUserId));
      markDMRead(otherUserId);
    } catch (err) {
      alertDialog(err?.response?.data?.error || 'Could not delete the conversation');
    }
  }

  async function clearGroupMessages(e, groupId, groupName) {
    e.stopPropagation();
    if (!(await confirmDialog(`Delete all messages in "${groupName}" for you? The group stays in your list and other members keep their copy.`, { confirmText: 'Delete' }))) return;
    try {
      await api.post(`/api/groups/${groupId}/hide`);
      markGroupRead(groupId);
      load();
    } catch (err) {
      alertDialog(err?.response?.data?.error || 'Could not delete the group messages');
    }
  }

  const load = useCallback(() => (
    Promise.all([
      api.get('/api/messages/inbox').then((r) => setThreads(r.data.threads || [])).catch(() => {}),
      api.get('/api/groups').then((r) => setGroups(r.data.groups || [])).catch(() => {}),
    ]).finally(() => setLoaded(true))
  ), []);

  useEffect(() => {
    load();

    const socket = getSocket();
    const events = [
      'new-message',
      'message-sent',
      'messages-deleted',
      'user-removed',
      'conversation-cleared',
      'group-invite',
      'group-member-removed',
      'group-updated',
      'new-group-message',
      'group-cleared',
      'group-messages-deleted',
      'connect',
    ];
    events.forEach((ev) => socket?.on(ev, load));
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', load);
    return () => {
      events.forEach((ev) => socket?.off(ev, load));
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  const items = useMemo(() => {
    const dmItems = threads
      .filter((t) => t.user)
      .map((t) => ({
        kind: 'dm',
        key: `dm-${t.user.id}`,
        sortTime: t.lastMessage?.createdAt ? new Date(t.lastMessage.createdAt).getTime() : 0,
        thread: t,
      }));

    const groupItems = groups.map((g) => ({
      kind: 'group',
      key: `group-${g.id}`,
      sortTime: g.lastMessage?.createdAt
        ? new Date(g.lastMessage.createdAt).getTime()
        : (g.createdAt ? new Date(g.createdAt).getTime() : 0),
      group: g,
    }));

    return [...dmItems, ...groupItems].sort((a, b) => b.sortTime - a.sortTime);
  }, [threads, groups]);

  return (
    <div className="panel">
      <h2>Inbox</h2>
      {loaded && items.length === 0 && (
        <p className="muted">No conversations or groups yet. Open a department to start chatting or create a group.</p>
      )}
      <div className="thread-list">
        {items.map((item) => {
          if (item.kind === 'dm') {
            const t = item.thread;
            const unread = isDMUnread(t.user.id);
            return (
              <div
                key={item.key}
                className={`thread-row${unread ? ' unread' : ''}`}
                onClick={() => navigate(`/chat/${t.user.id}`)}
              >
                <Avatar name={t.user.name} avatarUrl={t.user.avatarUrl} status={isUserActive(t.user.id, t.user.isActive) ? 'online' : 'offline'} />
                <div className="thread-row-body">
                  <div className="thread-row-top">
                    <strong>{t.user.name}</strong>
                    <span className="muted small">{formatDateTime(t.lastMessage.createdAt)}</span>
                  </div>
                  <div className="thread-row-presence">
                    <PresenceLabel userId={t.user.id} isActive={t.user.isActive} lastSeenAt={t.user.lastSeenAt} />
                  </div>
                  <div className="muted thread-preview">
                    {t.lastMessage.deletedAt
                      ? <em className="msg-deleted-preview">{t.lastMessage.senderId === user.id ? 'You deleted this message' : 'This message was deleted'}</em>
                      : t.lastMessage.type === 'file'
                        ? <><FileIcon size={14} /> {fileLabel(t.lastMessage.fileName)}</>
                        : formatRichPreview(t.lastMessage.content)}
                  </div>
                </div>
                {unread && <span className="unread-dot" title="New message" aria-label="New unread message" />}
                <button
                  type="button"
                  className="icon-btn-sm danger thread-delete-btn"
                  onClick={(e) => deleteConversation(e, t.user.id)}
                  title="Delete conversation"
                  aria-label={`Delete conversation with ${t.user.name}`}
                >
                  <TrashIcon size={19} />
                </button>
              </div>
            );
          }

          const g = item.group;
          const unread = isGroupUnread(g.id) || g.unread;
          const lm = g.lastMessage;
          const senderPrefix = lm
            ? (lm.senderId === user.id ? 'You: ' : (lm.senderName ? `${lm.senderName.split(' ')[0]}: ` : ''))
            : '';

          return (
            <div
              key={item.key}
              className={`thread-row${unread ? ' unread' : ''}`}
              onClick={() => navigate(`/groups/${g.id}`)}
            >
              <Avatar name={g.name} avatarUrl={g.avatarUrl} status="online" bg="#16305c" />
              <div className="thread-row-body">
                <div className="thread-row-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <strong>{g.name}</strong>
                    <span className="muted small" style={{ background: 'rgba(22,48,92,0.1)', padding: '1px 6px', borderRadius: 999, fontSize: 11 }}>
                      Group
                    </span>
                  </div>
                  <span className="muted small">{formatDateTime(lm?.createdAt || g.createdAt)}</span>
                </div>
                <div className="muted thread-preview">
                  {!lm
                    ? <em>No messages yet</em>
                    : lm.type === 'file'
                      ? <>{senderPrefix}<FileIcon size={14} /> {fileLabel(lm.fileName)}</>
                      : `${senderPrefix}${formatRichPreview(lm.content)}`}
                </div>
              </div>
              {unread && <span className="unread-dot" title="New group message" aria-label="New unread group message" />}
              <button
                type="button"
                className="icon-btn-sm danger thread-delete-btn"
                onClick={(e) => clearGroupMessages(e, g.id, g.name)}
                title="Delete group messages"
                aria-label={`Delete messages in ${g.name}`}
              >
                <TrashIcon size={19} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
