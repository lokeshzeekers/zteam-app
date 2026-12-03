import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../api';
import { getSocket } from '../socket';
import { useAuth } from '../context/AuthContext';
import { usePresence } from '../context/PresenceContext';
import FileAttachment from '../components/FileAttachment';
import { AttachButton, SendIcon, TrashIcon, CheckSquareIcon, PhoneIncomingIcon, PhoneMissedIcon, PhoneXIcon, CheckIcon, VideoIcon, PhoneIcon, BanIcon, UsersIcon, SettingsIcon, SearchIcon, SmileIcon } from '../components/ChatIcons';
import GifStickerPicker, { parseRichMessage, RichMediaBubble } from '../components/GifStickerPicker';
import { ReactionTrigger, ReactionPills, ExpandableText } from '../components/MessageReactions';
import BackButton from '../components/BackButton';
import Avatar, { AvatarUploader } from '../components/Avatar';
import MessageMenu from '../components/MessageMenu';
import ChatMenu from '../components/ChatMenu';
import DateSeparator from '../components/DateSeparator';
import ScrollToBottomButton from '../components/ScrollToBottomButton';
import ChatSearchBar from '../components/ChatSearchBar';
import Highlight from '../components/Highlight';
import useChatJump from '../hooks/useChatJump';
import { withDateSeparators } from '../utils/dates';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { confirmDialog, alertDialog } from '../dialogs';

function GroupCallHistoryRow({ call }) {
  const label = call.callType === 'video' ? 'Video meeting' : 'Audio meeting';
  let Icon = PhoneIncomingIcon;
  let text = `${label} · ${call.title}`;
  if (call.status === 'cancelled') { Icon = PhoneXIcon; text = `${label} cancelled · ${call.title}`; }
  else if (call.myStatus === 'invited') { Icon = PhoneMissedIcon; text = `${label} · You missed it · ${call.title}`; }
  else {
    const secs = call.endedAt && call.startedAt ? Math.max(0, Math.round((new Date(call.endedAt) - new Date(call.startedAt)) / 1000)) : null;
    text = `${label} · ${call.title}${secs !== null ? ` · ${secs < 60 ? `${secs}s` : `${Math.round(secs / 60)} min`}` : ''}`;
  }
  const statusClass = call.status === 'cancelled' || call.myStatus === 'invited' ? 'missed' : 'completed';
  return (
    <div className={`call-log-row ${statusClass}`}>
      <Icon size={15} />
      <span>{text}</span>
      <span className="muted small">{new Date(call.scheduledAt).toLocaleTimeString()}</span>
    </div>
  );
}

// Group read receipts on my own messages:
//   1 check   = sent (nobody else has caught up yet)
//   2 checks  = read by some members
//   2 green checks in a white pill = read by everyone (clearly visible on the blue bubble)
function GroupReceipt({ message, members, reads, myId }) {
  const others = members.filter((m) => m.id !== myId);
  if (others.length === 0) return <span className="receipt" title="Sent"><CheckIcon size={12} /></span>;
  const readers = others.filter((m) => reads[m.id] && new Date(reads[m.id]) >= new Date(message.createdAt));
  if (readers.length === others.length) {
    return <span className="receipt read" title="Read by everyone"><CheckIcon size={12} /><CheckIcon size={12} /></span>;
  }
  if (readers.length > 0) {
    return <span className="receipt" title={`Read by ${readers.map((m) => m.name).join(', ')}`}><CheckIcon size={12} /><CheckIcon size={12} /></span>;
  }
  return <span className="receipt" title="Sent"><CheckIcon size={12} /></span>;
}

// Remembers each group's name/size so re-opening a group shows the header instantly.
const groupHeadCache = new Map();

export default function GroupChat() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const { markGroupRead } = useNotificationCenter();
  const { isUserActive } = usePresence();
  const navigate = useNavigate();
  const [group, setGroup] = useState(null);
  const instantUntil = useRef(0); // scrolls before this time jump instantly (opening a chat) instead of animating
  const [reads, setReads] = useState({}); // userId -> lastReadAt
  const [messages, setMessages] = useState([]);
  const [calls, setCalls] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploading, setUploading] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [seenFor, setSeenFor] = useState(null); // message whose "Seen by" list is open
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [editName, setEditName] = useState('');
  const [editAvatarUrl, setEditAvatarUrl] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [addIds, setAddIds] = useState([]);
  const [removeIds, setRemoveIds] = useState([]);
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [typingUsers, setTypingUsers] = useState({}); // userId -> name
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentMatchId, setCurrentMatchId] = useState(null);
  const bottomRef = useRef(null);
  const bodyRef = useRef(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const onBodyScroll = (e) => {
    const el = e.currentTarget;
    setShowScrollBtn(el.scrollHeight - el.scrollTop - el.clientHeight > 240);
  };
  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [pendingFiles, setPendingFiles] = useState([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pinnedMessage, setPinnedMessage] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [flashId, setFlashId] = useState(null);
  const flashTimerRef = useRef(null);
  function triggerRowFlash(id) {
    const numId = Number(id);
    if (!numId) return;
    setFlashId(null);
    clearTimeout(flashTimerRef.current);
    let attempts = 0;
    const runBlink = () => {
      const el = document.getElementById(`msg-${numId}`);
      if (!el) {
        if (attempts++ < 40) requestAnimationFrame(runBlink);
        return;
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFlashId(numId);
      flashTimerRef.current = setTimeout(() => setFlashId(null), 1000);
    };
    requestAnimationFrame(runBlink);
  }
  const [replyTarget, setReplyTarget] = useState(null);
  const swipeRef = useRef({ id: null, startX: 0, startY: 0, dx: 0 });
  const [swipingId, setSwipingId] = useState(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const pendingFilesRef = useRef([]);
  pendingFilesRef.current = pendingFiles;
  const typingTimeoutRef = useRef(null);
  const lastTypingEmitRef = useRef(0);
  const typingClearTimersRef = useRef({});

  // Header text: only trust `group` if it is THIS group (state can briefly hold the previous one).
  const curGroup = group && String(group.id) === String(groupId) ? group : null;
  const cachedHead = groupHeadCache.get(Number(groupId));
  const headName = curGroup?.name ?? cachedHead?.name;
  const headCount = curGroup ? (curGroup.members?.length || 0) : cachedHead?.count;
  useEffect(() => {
    if (curGroup) groupHeadCache.set(Number(groupId), { name: curGroup.name, count: curGroup.members?.length || 0 });
  }, [curGroup, groupId]);

  function loadGroup() {
    return api.get(`/api/groups/${groupId}`).then((r) => { setGroup(r.data.group); setReads(r.data.reads || {}); });
  }
  function loadCalls() {
    api.get(`/api/calls/group/${groupId}`).then((r) => setCalls(r.data.calls)).catch(() => {});
  }
  const fetchAround = useCallback((id) => (
    api.get(`/api/groups/${groupId}/messages`, { params: { around: id } }).then((r) => r.data)
  ), [groupId]);
  const jump = useChatJump({ scopeKey: groupId, setMessages, setHasMore, fetchAround });
  const { takeInitial, applyWindow, clearDetached } = jump;

  const isChatVisible = useCallback(() => (
    typeof document !== 'undefined'
    && document.visibilityState === 'visible'
    && (typeof document.hasFocus !== 'function' || document.hasFocus())
  ), []);

  const loadFirstPage = useCallback(() => {
    // Coming from global Search with ?msg=<id>: open the group positioned on that message.
    const around = takeInitial();
    const params = isChatVisible() ? undefined : { background: 1 };
    const req = around ? fetchAround(around) : api.get(`/api/groups/${groupId}/messages`, { params }).then((r) => r.data);
    return req
      .then((data) => {
        if (around) { applyWindow(around, data); return; }
        instantUntil.current = Date.now() + 1500;
        setMessages(data.messages); setHasMore(data.hasMore);
        if ('pinnedMessage' in data) setPinnedMessage(data.pinnedMessage);
        clearDetached();
      })
      .catch(() => {});
  }, [groupId, takeInitial, fetchAround, applyWindow, clearDetached]);

  async function loadOlder() {
    if (!hasMore || loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const oldestId = messages[0].id;
      const { data } = await api.get(`/api/groups/${groupId}/messages`, { params: { before: oldestId } });
      setMessages((prev) => [...data.messages, ...prev]);
      setHasMore(data.hasMore);
    } catch (err) {
      // non-fatal; leave "Load older" visible so they can retry
    } finally {
      setLoadingOlder(false);
    }
  }

  useEffect(() => {
    setError('');
    setSelecting(false);
    setSelectedIds([]);
    setEditingId(null);
    if (isChatVisible()) markGroupRead(Number(groupId));
    loadFirstPage();
    loadGroup().catch(() => setError('Group not found or you are not a member'));
    loadCalls();

    const markVisibleGroupRead = () => {
      if (!isChatVisible()) return;
      markGroupRead(Number(groupId));
      api.post(`/api/groups/${groupId}/read`).catch(() => {});
    };

    window.addEventListener('focus', markVisibleGroupRead);
    document.addEventListener('visibilitychange', markVisibleGroupRead);

    const socket = getSocket();
    if (!socket) {
      return () => {
        window.removeEventListener('focus', markVisibleGroupRead);
        document.removeEventListener('visibilitychange', markVisibleGroupRead);
      };
    }
    socket.emit('join-group-room', { groupId: Number(groupId) });
    const handler = ({ message }) => {
      if (String(message.groupId) === String(groupId)) {
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
        if (isChatVisible()) {
          markGroupRead(Number(groupId));
          if (message.senderId !== user.id) api.post(`/api/groups/${groupId}/read`).catch(() => {});
        }
        setTypingUsers((prev) => { const next = { ...prev }; delete next[message.senderId]; return next; });
      }
    };
    const onDeleted = ({ groupId: gid, messageIds }) => {
      if (String(gid) !== String(groupId)) return;
      // Real time: the message turns into "This message was deleted" for every member.
      const at = new Date().toISOString();
      captureDeleteAnchor(messageIds);
      if (typeof saveDeleteScrollTop === 'function') saveDeleteScrollTop();
      setMessages((prev) => prev.map((m) => (messageIds.includes(m.id) ? { ...m, deletedAt: at, content: null, fileUrl: null, fileName: null } : m)));
      setSelectedIds((prev) => prev.filter((id) => !messageIds.includes(id)));
      setEditingId((cur) => (messageIds.includes(cur) ? null : cur));
      setSeenFor((cur) => (cur && messageIds.includes(cur.id) ? null : cur));
    };
    const onEdited = ({ groupId: gid, message }) => {
      if (String(gid) !== String(groupId)) return;
      setMessages((prev) => prev.map((m) => (m.id === message.id ? message : m)));
    };
    const onGroupRead = ({ groupId: gid, userId: readerId, lastReadAt }) => {
      if (String(gid) !== String(groupId)) return;
      setReads((prev) => ({ ...prev, [readerId]: lastReadAt }));
    };
    // I cleared this group's messages from another window (desktop app / browser).
    const onCleared = ({ groupId: gid }) => {
      if (String(gid) !== String(groupId)) return;
      setMessages([]);
      setHasMore(false);
      setSelectedIds([]);
    };
    // After a reconnect the server has forgotten our room: rejoin it and catch up.
    const onReconnect = () => {
      socket.emit('join-group-room', { groupId: Number(groupId) });
      loadFirstPage();
      loadGroup().catch(() => {});
      loadCalls();
    };
    // Whole account deleted somewhere (admin action) — may or may not involve this group;
    // just re-check the member list. Not scoped to a groupId in its payload.
    const onRemoved = () => { loadGroup().catch(() => {}); };
    // I specifically was taken out of THIS group (this event only ever reaches the
    // person who was removed) — leave the chat live instead of sitting in a group
    // I'm no longer part of and getting silent 403s.
    const onMemberRemoved = ({ groupId: gid, groupName } = {}) => {
      if (String(gid) !== String(groupId)) return;
      setNotice(`You were removed from ${groupName || 'this group'}.`);
      setTimeout(() => navigate('/groups'), 1800);
    };
    // Membership changed (someone added or removed) but I'm still in the group —
    // refresh the member list / owner-only controls live.
    const onGroupUpdated = ({ groupId: gid } = {}) => {
      if (String(gid) !== String(groupId)) return;
      loadGroup().catch(() => {});
    };
    const onMeetingChange = () => loadCalls();
    const onGroupTyping = ({ groupId: gid, userId: fromId, name }) => {
      if (String(gid) !== String(groupId) || fromId === user.id) return;
      setTypingUsers((prev) => ({ ...prev, [fromId]: name }));
      clearTimeout(typingClearTimersRef.current[fromId]);
      typingClearTimersRef.current[fromId] = setTimeout(() => {
        setTypingUsers((prev) => { const next = { ...prev }; delete next[fromId]; return next; });
      }, 4000);
    };
    const onGroupStopTyping = ({ groupId: gid, userId: fromId }) => {
      if (String(gid) !== String(groupId)) return;
      setTypingUsers((prev) => { const next = { ...prev }; delete next[fromId]; return next; });
      clearTimeout(typingClearTimersRef.current[fromId]);
    };
    socket.on('new-group-message', handler);
    socket.on('group-messages-deleted', onDeleted);
    socket.on('group-message-edited', onEdited);
    socket.on('group-read', onGroupRead);
    socket.on('group-cleared', onCleared);
    socket.on('connect', onReconnect);
    socket.on('user-removed', onRemoved);
    socket.on('group-member-removed', onMemberRemoved);
    socket.on('group-updated', onGroupUpdated);
    socket.on('meeting-updated', onMeetingChange);
    socket.on('meeting-cancelled', onMeetingChange);
    socket.on('meeting-starting', onMeetingChange);
    socket.on('meeting-ended', onMeetingChange);
    socket.on('group-typing', onGroupTyping);
    const onGroupReaction = ({ groupId: gid, messageId, reactions }) => {
      if (String(gid) !== String(groupId)) return;
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, reactions } : m)));
    };
    const onGroupPinnedUpdated = ({ groupId: gid, pinnedMessage: pm }) => {
      if (String(gid) !== String(groupId)) return;
      setPinnedMessage(pm || null);
    };
    socket.on('group-stop-typing', onGroupStopTyping);
    socket.on('group-message-reaction', onGroupReaction);
    socket.on('group-pinned-updated', onGroupPinnedUpdated);
    return () => {
      window.removeEventListener('focus', markVisibleGroupRead);
      document.removeEventListener('visibilitychange', markVisibleGroupRead);
      socket.off('new-group-message', handler);
      socket.off('group-messages-deleted', onDeleted);
      socket.off('group-message-edited', onEdited);
      socket.off('group-read', onGroupRead);
      socket.off('group-cleared', onCleared);
      socket.off('connect', onReconnect);
      socket.off('user-removed', onRemoved);
      socket.off('group-member-removed', onMemberRemoved);
      socket.off('group-updated', onGroupUpdated);
      socket.off('meeting-updated', onMeetingChange);
      socket.off('meeting-cancelled', onMeetingChange);
      socket.off('meeting-starting', onMeetingChange);
      socket.off('meeting-ended', onMeetingChange);
      socket.off('group-typing', onGroupTyping);
      socket.off('group-stop-typing', onGroupStopTyping);
      socket.off('group-message-reaction', onGroupReaction);
      socket.off('group-pinned-updated', onGroupPinnedUpdated);
      socket.emit('group-stop-typing', { groupId: Number(groupId) });
      socket.emit('leave-group-room', { groupId: Number(groupId) });
      clearTimeout(typingTimeoutRef.current);
      Object.values(typingClearTimersRef.current).forEach(clearTimeout);
    };
  }, [groupId, loadFirstPage, markGroupRead, isChatVisible, user.id]);

  const deleteAnchorRef = useRef(null);
  const deleteLockUntilRef = useRef(0);
  const captureDeleteAnchor = useCallback((deletingIds = []) => {
    const el = bodyRef.current;
    if (!el) return;
    saveDeleteScrollTop();
    deleteLockUntilRef.current = Date.now() + 250;
    const excluded = new Set((Array.isArray(deletingIds) ? deletingIds : [deletingIds]).map(String));
    const viewTop = el.scrollTop;
    const rows = Array.from(el.querySelectorAll('[id^="msg-"]'));
    let anchorRow = null;
    for (const row of rows) {
      const id = row.id.replace(/^msg-/, '');
      if (excluded.has(id)) continue;
      if (row.offsetTop + row.offsetHeight >= viewTop) {
        anchorRow = row;
        break;
      }
    }
    deleteAnchorRef.current = anchorRow
      ? { rowId: anchorRow.id, offsetInView: anchorRow.offsetTop - viewTop }
      : { rowId: null, scrollTop: viewTop };
  }, []);

  const deleteScrollTopRef = useRef(null);
  const saveDeleteScrollTop = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    if (typeof instantUntil !== 'undefined' && instantUntil.current) instantUntil.current = 0;
    deleteScrollTopRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
    };
    deleteLockUntilRef.current = Date.now() + 600;
  }, []);

  const scrollToBottom = useCallback((behavior = 'auto') => {
    if (deleteAnchorRef.current || Date.now() < deleteLockUntilRef.current) return;
    const el = bodyRef.current;
    if (!el) return;
    if (behavior === 'auto') {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  // Layout effect = scroll before paint, so opening a chat lands on the newest message with no
  // visible scroll-down animation. Only NEW messages after that animate.
  const lastMsgIdRef = useRef(null);
  useLayoutEffect(() => {
    if (jump.pendingRef.current || jump.detached) return;
    if (deleteScrollTopRef.current !== null && bodyRef.current) {
  const el = bodyRef.current;
  const { scrollTop: prevTop, scrollHeight: prevHeight } = deleteScrollTopRef.current;
  const heightDelta = Math.max(0, prevHeight - el.scrollHeight);
  const nextTop = Math.min(
    Math.max(0, el.scrollHeight - el.clientHeight),
    Math.max(0, prevTop - heightDelta)
  );
  deleteScrollTopRef.current = { scrollTop: nextTop, scrollHeight: el.scrollHeight };
  el.scrollTop = nextTop;
  if (Date.now() >= deleteLockUntilRef.current) {
    deleteScrollTopRef.current = null;
    deleteAnchorRef.current = null;
  }
  return;
}

const isInitial = Date.now() < instantUntil.current;
    const newestId = messages.length ? messages[messages.length - 1].id : null;
    const hasNewMessage = newestId !== null && newestId !== lastMsgIdRef.current;
    lastMsgIdRef.current = newestId;
    if (!isInitial && !hasNewMessage) return;
    const el = bodyRef.current;
    const nearBottom = !el || (el.scrollHeight - el.scrollTop - el.clientHeight < 260);
    if (isInitial || nearBottom) {
      scrollToBottom(isInitial ? 'auto' : 'smooth');
    }
  }, [messages, calls, scrollToBottom, jump.detached]); // eslint-disable-line react-hooks/exhaustive-deps

  // Right after opening, late-arriving content (read receipts, header) can grow the list a little;
  // keep the view pinned to the newest message during that short window only.
  useLayoutEffect(() => {
    if (Date.now() < instantUntil.current && !jump.pendingRef.current && !jump.detached) scrollToBottom('auto');
  }, [reads, group, scrollToBottom, jump.detached]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep pinned to bottom during initial load window as images/attachments/fonts finish layout
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const snapIfInitial = () => {
      if (Date.now() < deleteLockUntilRef.current || deleteScrollTopRef.current !== null) return;
      if (!jump.pendingRef.current && !jump.detached && Date.now() < instantUntil.current) {
        el.scrollTop = el.scrollHeight;
      }
    };
    snapIfInitial();
    const raf = requestAnimationFrame(snapIfInitial);
    const t1 = setTimeout(snapIfInitial, 80);
    const t2 = setTimeout(snapIfInitial, 300);
    el.addEventListener('load', snapIfInitial, true);
    let mutObserver;
    if (typeof MutationObserver !== 'undefined') {
      mutObserver = new MutationObserver(snapIfInitial);
      mutObserver.observe(el, { childList: true, subtree: true });
    }
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1);
      clearTimeout(t2);
      el.removeEventListener('load', snapIfInitial, true);
      mutObserver?.disconnect();
    };
  }, [groupId, messages.length, calls.length, jump.detached]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    pendingFilesRef.current.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
  }, []);

  // After a jump window renders, scroll to the target message.
  useEffect(() => { jump.afterRender(); }, [messages]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchMatches = useCallback((q) => (
    api.get(`/api/groups/${groupId}/messages/search`, { params: { q } }).then((r) => r.data.matches)
  ), [groupId]);
  function onSearchJump(match) { setCurrentMatchId(match.id); jump.jumpTo(match.id); }
  function closeSearch() { setSearchOpen(false); setSearchTerm(''); setCurrentMatchId(null); }

  async function backToLatest() {
    await loadFirstPage();
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }));
  }

  const isOwner = group && (group.createdBy === user.id || user.role === 'admin');

  // Merge messages + past-meeting entries into one time-ordered timeline.
  const timeline = useMemo(() => {
    const items = [
      ...messages.map((m) => ({ kind: 'message', time: m.createdAt, data: m })),
      ...calls.map((c) => ({ kind: 'call', time: c.startedAt || c.scheduledAt, data: c })),
    ];
    items.sort((a, b) => new Date(a.time) - new Date(b.time));
    return withDateSeparators(items, (i) => i.time);
  }, [messages, calls]);

  function resizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
  }

  // WhatsApp-style @mention autocomplete state
  const [mentionQuery, setMentionQuery] = useState(null); // { start, end, query } | null
  const [mentionIndex, setMentionIndex] = useState(0);

  const mentionCandidates = useMemo(() => {
    if (!mentionQuery || !group?.members) return [];
    const q = mentionQuery.query.trim().toLowerCase();
    const list = group.members.filter((m) => {
      if (m.id === user?.id) return false;
      if (!q) return true;
      return (
        (m.name && m.name.toLowerCase().includes(q)) ||
        (m.position && m.position.toLowerCase().includes(q))
      );
    });
    return list.slice(0, 8);
  }, [mentionQuery, group?.members, user?.id]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionQuery?.query, mentionCandidates.length]);

  function detectMentionTrigger(value, cursorPos) {
    if (cursorPos == null) return null;
    const before = value.slice(0, cursorPos);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return null;
    const query = match[1];
    const atStart = cursorPos - query.length - 1;
    return { start: atStart, end: cursorPos, query };
  }

  function insertMention(member) {
    if (!mentionQuery || !member) return;
    const before = text.slice(0, mentionQuery.start);
    const after = text.slice(mentionQuery.end);
    const inserted = `@${member.name} `;
    const nextText = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    setText(nextText);
    setMentionQuery(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        resizeTextarea(el);
      }
    });
  }

  function onTextChange(e) {
    const val = e.target.value;
    const cursor = e.target.selectionStart;
    setText(val);
    setMentionQuery(detectMentionTrigger(val, cursor));
    resizeTextarea(e.target);
    const socket = getSocket();
    if (!socket) return;
    const now = Date.now();
    if (now - lastTypingEmitRef.current > 1500) {
      socket.emit('group-typing', { groupId: Number(groupId) });
      lastTypingEmitRef.current = now;
    }
    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('group-stop-typing', { groupId: Number(groupId) });
    }, 2500);
  }

  function stageFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(Boolean);
    if (incoming.length === 0) return;
    setNotice('');
    const staged = incoming.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    }));
    setPendingFiles((prev) => [...prev, ...staged]);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function removePendingFile(id) {
    setPendingFiles((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }

  async function send(e) {
    e?.preventDefault();
    if (uploading) return;
    const trimmed = text.trim();
    const filesToSend = [...pendingFiles];
    const currentReplyId = replyTarget?.id || null;
    if (!trimmed && filesToSend.length === 0) return;

    const socket = getSocket();
    if (trimmed) {
      socket.emit('send-group-message', { groupId: Number(groupId), content: text, type: 'text', replyToId: currentReplyId }, (res) => {
        if (res?.error) setError(res.error);
      });
      setText('');
      setMentionQuery(null);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      setReplyTarget(null);
      jump?.clearDetached?.();
      requestAnimationFrame(() => scrollToBottom('smooth'));
      clearTimeout(typingTimeoutRef.current);
      socket.emit('group-stop-typing', { groupId: Number(groupId) });
    }

    if (filesToSend.length > 0) {
      setNotice('');
      setUploading(true);
      const failed = [];
      try {
        for (const item of filesToSend) {
          try {
            // Materialize file bytes into an in-memory Blob so iOS WebKit PHPicker streams never truncate mid-upload
            const rawBuf = await item.file.arrayBuffer();
            const safeBlob = new Blob([rawBuf], { type: item.file.type || 'application/octet-stream' });
            const safeForm = new FormData();
            safeForm.append('file', safeBlob, item.file.name || `upload-${Date.now()}.png`);
            const { data } = await api.post('/api/files/upload', safeForm);
            socket.emit('send-group-message', {
              groupId: Number(groupId), type: 'file', fileUrl: data.fileUrl, fileName: data.fileName, replyToId: currentReplyId,
            }, (res) => { if (res?.error) setNotice(res.error); });
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
          } catch (err) {
            failed.push(item);
            setNotice(err?.response?.data?.error || `Could not upload "${item.file.name}".`);
          }
        }
        setPendingFiles(failed);
      setReplyTarget(null);
      jump?.clearDetached?.();
      requestAnimationFrame(() => scrollToBottom('smooth'));
      } finally {
        setUploading(false);
      }
    }
  }

  const [isMobileView, setIsMobileView] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  );
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e) => setIsMobileView(e.matches);
    setIsMobileView(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  function onInputPaste(e) {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item, idx) => {
        const blob = item.getAsFile();
        if (!blob) return null;
        if (blob.name && blob.name !== 'image.png') return blob;
        const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
        return new File([blob], `pasted-image-${Date.now()}-${idx + 1}.${ext}`, { type: blob.type });
      })
      .filter(Boolean);
    if (imageFiles.length > 0) {
      e.preventDefault();
      stageFiles(imageFiles);
    }
  }

  function onInputKeyDown(e) {
    if (mentionQuery && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        insertMention(mentionCandidates[mentionIndex] || mentionCandidates[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function onFilePick(e) {
    stageFiles(e.target.files);
    e.target.value = '';
  }

  function hasFiles(e) {
    return Array.from(e.dataTransfer?.types || []).includes('Files');
  }

  function onDragEnter(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  }

  function onDragOver(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  }

  function onDrop(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    stageFiles(e.dataTransfer?.files);
  }

  async function startMeetingNow(callType = 'video') {
    try {
      const { data } = await api.post('/api/meetings', {
        title: `${group?.name || 'Group'} ${callType === 'audio' ? 'audio call' : 'call'}`, groupId: Number(groupId), callType, startNow: true,
      });
      navigate(`/meetings/${data.meeting.id}/room`);
    } catch (err) {
      setError(err?.response?.data?.error || 'Could not start meeting');
    }
  }

  async function openEdit() {
    setEditError('');
    setConfirmingDelete(false);
    setDeleteConfirmText('');
    setEditName(group.name);
    setEditAvatarUrl(group.avatarUrl || '');
    setAddIds([]);
    setRemoveIds([]);
    const people = new Map();
    if (user.departmentId) {
      const { data } = await api.get(`/api/directory/departments/${user.departmentId}/members`);
      data.members.forEach((m) => { if (!m.isSelf) people.set(m.id, m); });
    }
    const { data: conns } = await api.get('/api/connections');
    conns.connections.filter((c) => c.status === 'accepted').forEach((c) => people.set(c.user.id, c.user));
    group.members.forEach((m) => people.delete(m.id));
    setCandidates([...people.values()]);
    setShowEdit(true);
  }

  function toggleAdd(id) {
    setAddIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }
  function toggleRemove(id) {
    setRemoveIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  async function saveEdit(e) {
    e.preventDefault();
    setSavingEdit(true);
    setEditError('');
    try {
      await api.put(`/api/groups/${groupId}`, { name: editName, avatarUrl: editAvatarUrl || null, addMemberIds: addIds, removeMemberIds: removeIds });
      setShowEdit(false);
      await loadGroup();
    } catch (err) {
      setEditError(err?.response?.data?.error || 'Could not save changes');
    } finally {
      setSavingEdit(false);
    }
  }

  // Only reachable from Group settings -> Danger zone, and only after the group
  // name has been typed to confirm (see the button's disabled state below).
  async function deleteGroup() {
    if (deleteConfirmText.trim() !== (group.name || '').trim()) return;
    try {
      await api.delete(`/api/groups/${groupId}`);
      navigate('/groups');
    } catch (err) {
      setEditError(err?.response?.data?.error || 'Could not delete group');
    }
  }

  async function togglePinMessage(msg) {
    const nextId = pinnedMessage?.id === msg.id ? null : msg.id;
    const senderName = msg.senderId === user.id ? user.name : (group?.members.find((m) => m.id === msg.senderId)?.name || 'Member');
    setPinnedMessage(nextId ? { id: msg.id, senderId: msg.senderId, senderName, type: msg.type, content: msg.content, fileName: msg.fileName, createdAt: msg.createdAt } : null);
    try {
      const { data } = await api.post(`/api/groups/${groupId}/pin`, { messageId: nextId });
      if (data && 'pinnedMessage' in data) setPinnedMessage(data.pinnedMessage);
    } catch (err) {
      setNotice(err?.response?.data?.error || 'Could not pin message');
    }
  }

  function jumpToPinned() {
    if (!pinnedMessage?.id) return;
    const el = document.getElementById(`msg-${pinnedMessage.id}`);
    if (!el && jump?.jumpTo) {
      jump.jumpTo(pinnedMessage.id);
    }
    triggerRowFlash(pinnedMessage.id);
  }

  async function confirmDeleteForMe() {
    const msg = deleteTarget;
    if (!msg) return;
    setDeleteTarget(null);
    try {
      await api.post(`/api/groups/${groupId}/messages/${msg.id}/hide`);
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
    } catch (err) {
      setNotice(err?.response?.data?.error || 'Could not delete message');
    }
  }

  async function confirmDeleteForEveryone() {
    const msg = deleteTarget;
    if (!msg) return;
    setDeleteTarget(null);
    try {
      await api.post(`/api/groups/${groupId}/messages/delete`, { messageIds: [msg.id] });
      const now = new Date().toISOString();
      captureDeleteAnchor([msg.id]);
      if (typeof saveDeleteScrollTop === 'function') saveDeleteScrollTop();
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, deletedAt: now, content: null, fileUrl: null, fileName: null } : m)));
      if (pinnedMessage?.id === msg.id) setPinnedMessage(null);
    } catch (err) {
      setNotice(err?.response?.data?.error || 'Could not delete message');
    }
  }

  function reactToMessage(messageId, emoji) {
    getSocket()?.emit('react-group-message', { groupId: Number(groupId), messageId, emoji }, (ack) => {
      if (ack?.ok && Array.isArray(ack.reactions)) {
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, reactions: ack.reactions } : m)));
      }
    });
  }

  function formatReplySummary(target) {
    if (!target) return '';
    if (target.deletedAt) return 'Deleted message';
    if (target.type === 'file') return `📎 ${target.fileName || 'Attachment'}`;
    const rich = parseRichMessage(target.content);
    if (rich) return rich.kind === 'gif' ? 'GIF' : 'Sticker';
    return target.content || '';
  }

  function startReply(msg) {
    if (!msg || msg.deletedAt) return;
    const senderName = msg.senderId === user.id
      ? 'You'
      : (group?.members.find((m) => m.id === msg.senderId)?.name || 'Member');
    setReplyTarget({
      id: msg.id,
      senderId: msg.senderId,
      senderName,
      type: msg.type,
      content: msg.content,
      fileName: msg.fileName,
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function scrollToMessageById(targetId) {
    if (!targetId) return;
    const el = document.getElementById(`msg-${targetId}`);
    if (!el && jump?.jumpTo) {
      jump.jumpTo(targetId);
    }
    triggerRowFlash(targetId);
  }

  function onMsgTouchStart(e, msg) {
    if (selecting || msg.deletedAt || e.touches.length !== 1) return;
    const t = e.touches[0];
    swipeRef.current = { id: msg.id, startX: t.clientX, startY: t.clientY, dx: 0 };
  }

  function onMsgTouchMove(e, msg) {
    const st = swipeRef.current;
    if (st.id !== msg.id || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - st.startX;
    const dy = Math.abs(t.clientY - st.startY);
    if (dy > 28 && dx < 20) {
      st.id = null;
      setSwipingId(null);
      setSwipeOffset(0);
      return;
    }
    if (dx > 8) {
      const clamped = Math.min(72, dx);
      st.dx = clamped;
      setSwipingId(msg.id);
      setSwipeOffset(clamped);
    }
  }

  function onMsgTouchEnd(msg) {
    const st = swipeRef.current;
    if (st.id === msg.id && st.dx >= 52) {
      startReply(msg);
    }
    swipeRef.current = { id: null, startX: 0, startY: 0, dx: 0 };
    setSwipingId(null);
    setSwipeOffset(0);
  }

  function toggleSelecting() {
    setSelecting((s) => !s);
    setSelectedIds([]);
    setEditingId(null);
  }
  function toggleSelected(id) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function startEdit(m) {
    setEditingId(m.id);
    setEditText(m.content || '');
  }
  function cancelEdit() {
    setEditingId(null);
    setEditText('');
  }
  async function saveMessageEdit(id) {
    const content = editText.trim();
    if (!content) return;
    try {
      const { data } = await api.put(`/api/groups/${groupId}/messages/${id}`, { content });
      setMessages((prev) => prev.map((m) => (m.id === id ? data.message : m)));
      cancelEdit();
    } catch (err) {
      window.alert(err?.response?.data?.error || 'Could not save the edit');
    }
  }

  function deleteSelected() {
    if (selectedIds.length === 0) return;
    setBulkDeleteOpen(true);
  }

  async function confirmBulkDeleteForMe() {
  const ids = [...selectedIds];
  setBulkDeleteOpen(false);
  if (!ids.length) return;
  try {
    await api.post(`/api/groups/${groupId}/messages/bulk-hide`, { ids });
    const idSet = new Set(ids);
    setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
    setSelectedIds([]);
    setSelecting(false);
  } catch (err) {
    setNotice(err?.response?.data?.error || 'Could not delete the selected messages');
  }
}

  async function confirmBulkDeleteForEveryone() {
    const ids = [...selectedIds];
    setBulkDeleteOpen(false);
    if (!ids.length) return;
    try {
      await api.post(`/api/groups/${groupId}/messages/delete`, { messageIds: ids });
      const now = new Date().toISOString();
      captureDeleteAnchor(ids);
      if (typeof saveDeleteScrollTop === 'function') saveDeleteScrollTop();
      setMessages((prev) => prev.map((m) => (ids.includes(m.id) ? { ...m, deletedAt: now, content: null, fileUrl: null, fileName: null } : m)));
      if (pinnedMessage && ids.includes(pinnedMessage.id)) setPinnedMessage(null);
      setSelectedIds([]);
      setSelecting(false);
    } catch (err) {
      setNotice(err?.response?.data?.error || 'Could not delete the selected messages');
    }
  }

  // Clears the messages for me only — I stay in the chat and the group stays in my list.
  async function clearMessagesForMe() {
    if (!(await confirmDialog(`Delete all messages in "${group.name}" for you? The group stays in your list and other members keep their copy.`, { confirmText: 'Delete' }))) return;
    try {
      await api.post(`/api/groups/${groupId}/hide`);
      setMessages([]);
      setHasMore(false);
      setSelectedIds([]);
      setSelecting(false);
      markGroupRead(Number(groupId));
    } catch (err) {
      window.alert(err?.response?.data?.error || 'Could not delete the messages');
    }
  }

  if (error && !group) return <div className="panel"><p className="auth-error">{error}</p></div>;

  return (
    <div
      className={`chat-window${isDragging ? ' dragging' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isDragging && (
        <div className="chat-drop-overlay" aria-hidden="true">
          <div className="chat-drop-card">Drop files to attach</div>
        </div>
      )}
      <div className="chat-header">
        <div className="chat-header-left">
          <BackButton fallback="/groups" />
          <Avatar isHeader name={headName} avatarUrl={group?.avatarUrl} bg="#16305c" className={headName ? '' : 'skeleton'} />
          <div className="chat-title">
            {headName ? (
              <>
                <strong>{headName}</strong>
                {headCount != null && <span className="chat-subtitle">{headCount} members</span>}
              </>
            ) : (
              <span className="chat-skeleton-line" role="status" aria-label="Loading chat" />
            )}
          </div>
        </div>
        <div className="chat-header-actions chat-actions-inline">
          <button
            type="button"
            className={`icon-btn-sm has-badge${showMembers ? ' active' : ''}`}
            onClick={() => setShowMembers((s) => !s)}
            title={`Members (${group?.members.length || 0})`}
            aria-label={`Members (${group?.members.length || 0})`}
          >
            <UsersIcon size={19} />
            <span className="icon-badge">{group?.members.length || 0}</span>
          </button>
          <button
            type="button"
            className={`icon-btn-sm${searchOpen ? ' active' : ''}`}
            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
            title="Search in group"
            aria-label="Search in group"
          >
            <SearchIcon size={19} />
          </button>
          <button type="button" className="icon-btn-sm" onClick={() => startMeetingNow('audio')} title="Start a group audio meeting now" aria-label="Start group audio meeting">
            <PhoneIcon size={19} />
          </button>
          <button type="button" className="icon-btn-sm" onClick={() => startMeetingNow('video')} title="Start a group video meeting now" aria-label="Start group video meeting">
            <VideoIcon size={19} />
          </button>
          <button
            type="button"
            className={`icon-btn-sm${selecting ? ' active' : ''}`}
            onClick={toggleSelecting}
            title={selecting ? 'Cancel selection' : 'Select messages'}
            aria-label={selecting ? 'Cancel selection' : 'Select messages'}
          >
            <CheckSquareIcon size={19} />
          </button>
          {isOwner && (
            <button type="button" className="icon-btn-sm" onClick={openEdit} title="Group settings" aria-label="Group settings">
              <SettingsIcon size={19} />
            </button>
          )}
          <button type="button" className="icon-btn-sm danger" onClick={clearMessagesForMe} title="Delete all messages (for me)" aria-label="Delete all messages for me">
            <TrashIcon size={19} />
          </button>
        </div>
        <ChatMenu
          className="chat-actions-menu"
          items={[
            { label: `Members (${group?.members.length || 0})`, icon: <UsersIcon size={19} />, onClick: () => setShowMembers((v) => !v), active: showMembers },
            { label: searchOpen ? 'Close search' : 'Search', icon: <SearchIcon size={19} />, onClick: () => (searchOpen ? closeSearch() : setSearchOpen(true)) },
            { label: 'Voice meeting', icon: <PhoneIcon size={19} />, onClick: () => startMeetingNow('audio') },
            { label: 'Video meeting', icon: <VideoIcon size={19} />, onClick: () => startMeetingNow('video') },
            { label: selecting ? 'Cancel selection' : 'Select messages', icon: <CheckSquareIcon size={19} />, onClick: toggleSelecting },
            { label: 'Group settings', icon: <SettingsIcon size={19} />, onClick: openEdit, hidden: !isOwner },
            { label: 'Delete my messages', icon: <TrashIcon size={19} />, onClick: clearMessagesForMe, danger: true },
          ]}
        />
      </div>

      {searchOpen && (
        <ChatSearchBar fetchMatches={fetchMatches} onJump={onSearchJump} onTermChange={setSearchTerm} onClose={closeSearch} />
      )}

      {selecting && selectedIds.length > 0 && (
        <div className="selection-bar">
          <span>{selectedIds.length} selected</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {selectedIds.length === 1 && (() => {
              const target = messages.find((m) => m.id === selectedIds[0]);
              return target && !target.deletedAt ? (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    startReply(target);
                    setSelecting(false);
                    setSelectedIds([]);
                  }}
                >
                  Reply
                </button>
              ) : null;
            })()}
            <button type="button" className="btn-danger btn-sm" onClick={deleteSelected}>
              <TrashIcon size={14} /> Delete
            </button>
          </div>
        </div>
      )}

      {showMembers && group && (
        <div className="group-members-panel">
          {group.members.map((m) => (
            <div className="group-member-row" key={m.id}>
              <span className={`dot-mini ${isUserActive(m.id, m.isActive) ? 'online' : ''}`} />
              <span>{m.name}</span>
              <span className="muted small">{m.position || 'Member'}</span>
              {m.id === group.createdBy && <span className="status-pill accepted">Owner</span>}
            </div>
          ))}
        </div>
      )}

      {pinnedMessage && (
        <div className="pinned-banner" onClick={jumpToPinned} role="button" tabIndex={0}>
          <div className="pinned-banner-body">
            <span className="pinned-banner-label">
              Pinned{pinnedMessage.senderName ? ` · ${pinnedMessage.senderName}` : ''}
            </span>
            <span className="pinned-banner-text">
              {pinnedMessage.type === 'file' ? `📎 ${pinnedMessage.fileName}` : (pinnedMessage.content || '')}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn-sm"
            title="Unpin message"
            aria-label="Unpin message"
            onClick={(e) => { e.stopPropagation(); setPinnedMessage(null); api.post(`/api/groups/${groupId}/pin`, { messageId: null }).catch(() => {}); }}
          >
            ×
          </button>
        </div>
      )}

      <div className="chat-body" ref={bodyRef} onScroll={onBodyScroll}>
        {error && <div className="auth-error">{error}</div>}
        {hasMore && (
          <button type="button" className="load-older-btn" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? 'Loading…' : 'Load older messages'}
          </button>
        )}
        {timeline.length === 0 && (
          <div className="empty-state small">
            <p><strong>No messages yet</strong></p>
            <p className="muted">Start the conversation.</p>
          </div>
        )}
        {timeline.map((item) => item.kind === 'date' ? (
          <DateSeparator key={item.key} time={item.time} />
        ) : item.kind === 'call' ? (
          <GroupCallHistoryRow key={`call-${item.data.id}`} call={item.data} />
        ) : (
          <div
            key={item.data.id}
            id={`msg-${item.data.id}`}
            className={`msg ${item.data.senderId === user.id ? 'me' : 'them'} ${selecting ? 'selectable' : ''}${(Number(jump.highlightId) === Number(item.data.id) || Number(flashId) === Number(item.data.id)) ? ' msg-flash' : ''}${currentMatchId === item.data.id && searchOpen ? ' msg-current-match' : ''}`}
            onTouchStart={(e) => onMsgTouchStart(e, item.data)}
            onTouchMove={(e) => onMsgTouchMove(e, item.data)}
            onTouchEnd={() => onMsgTouchEnd(item.data)}
            style={{ ...(swipingId === item.data.id ? { transform: `translateX(${swipeOffset}px)`, transition: 'none' } : {}), ...(Number(jump.highlightId) === Number(item.data.id) || Number(flashId) === Number(item.data.id) ? { backgroundColor: '#dce7fb', transition: 'background-color 0.25s ease' } : {}) }}
          >
            {selecting && (
              <input
                type="checkbox"
                className="msg-select-checkbox"
                checked={selectedIds.includes(item.data.id)}
                onChange={() => toggleSelected(item.data.id)}
              />
            )}
            <div className="msg-bubble-col">
              <div className="msg-bubble-row">
                {!item.data.deletedAt && !selecting && item.data.senderId === user.id && (
                  <ReactionTrigger isMe reactions={item.data.reactions} meId={user.id} onReact={(em) => reactToMessage(item.data.id, em)} />
                )}
                <div className="msg-content">
                  {item.data.senderId !== user.id && (
                    <div className="msg-sender">{group?.members.find((mem) => mem.id === item.data.senderId)?.name || 'Member'}</div>
                  )}
                  {item.data.deletedAt ? (
                    <>
                      <span className="msg-text msg-deleted">
                        <BanIcon size={14} /> {item.data.senderId === user.id ? 'You deleted this message' : 'This message was deleted'}
                      </span>
                      <div className="msg-time">{new Date(item.data.createdAt).toLocaleTimeString()}</div>
                    </>
                  ) : editingId === item.data.id ? (
                    <div className="msg-edit-form">
                      <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={2} autoFocus />
                      <div className="msg-edit-actions">
                        <button type="button" className="btn-secondary btn-sm" onClick={cancelEdit}>Cancel</button>
                        <button type="button" className="btn-primary btn-sm" onClick={() => saveMessageEdit(item.data.id)}>Save</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {item.data.replyTo && (
                      <div
                        className="msg-reply-quote"
                        role="button"
                        tabIndex={0}
                        onClick={(e) => { e.stopPropagation(); scrollToMessageById(item.data.replyTo.id); }}
                      >
                        <span className="msg-reply-quote-author">
                          {item.data.replyTo.senderId === user.id ? 'You' : (item.data.replyTo.senderName || 'Member')}
                        </span>
                        <span className="msg-reply-quote-text">
                          {formatReplySummary(item.data.replyTo)}
                        </span>
                      </div>
                    )}
                    {(() => {
                        const rich = item.data.type === 'text' ? parseRichMessage(item.data.content) : null;
                        if (item.data.type === 'file') return <FileAttachment fileUrl={item.data.fileUrl} fileName={item.data.fileName} />;
                        if (rich) return <RichMediaBubble parsed={rich} />;
                        return <ExpandableText text={item.data.content} term={searchOpen ? searchTerm : ''} mentions={group?.members} currentUserId={user?.id} />;
                      })()}
                      {!selecting && (
                        <MessageMenu
                          onReply={() => startReply(item.data)}
                          copyText={item.data.type === 'text' && !parseRichMessage(item.data.content) ? (item.data.content || '') : undefined}
                          onPin={() => togglePinMessage(item.data)}
                          isPinned={pinnedMessage?.id === item.data.id}
                          onSeenBy={item.data.senderId === user.id ? () => setSeenFor(item.data) : undefined}
                          onEdit={item.data.senderId === user.id && item.data.type === 'text' && !parseRichMessage(item.data.content) ? () => startEdit(item.data) : undefined}
                          onDelete={() => setDeleteTarget(item.data)}
                        />
                      )}
                      <div className="msg-time">
                        {item.data.editedAt && <span className="edited-tag">edited</span>}
                        {new Date(item.data.createdAt).toLocaleTimeString()}
                        {item.data.senderId === user.id && group && <GroupReceipt message={item.data} members={group.members} reads={reads} myId={user.id} />}
                      </div>
                    </>
                  )}
                </div>
                {!item.data.deletedAt && !selecting && item.data.senderId !== user.id && (
                  <ReactionTrigger isMe={false} reactions={item.data.reactions} meId={user.id} onReact={(em) => reactToMessage(item.data.id, em)} />
                )}
              </div>
              {!item.data.deletedAt && (
                <ReactionPills
                  reactions={item.data.reactions}
                  meId={user.id}
                  onReact={(em) => reactToMessage(item.data.id, em)}
                />
              )}
            </div>
          </div>
        ))}
        {Object.keys(typingUsers).length > 0 && (
          <div className="typing-indicator" aria-live="polite">
            <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
            <span className="muted small">{Object.values(typingUsers).join(', ')} typing…</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      <ScrollToBottomButton
        visible={showScrollBtn || jump.detached}
        onClick={() => {
          if (jump.detached) backToLatest();
          else bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'smooth' });
        }}
      />
      {notice && <div className="chat-notice" role="alert">{notice}</div>}
            <form className="chat-composer" onSubmit={send}>
        {replyTarget && (
          <div className="composer-reply-bar">
            <div className="composer-reply-body">
              <span className="composer-reply-author">Replying to {replyTarget.senderName}</span>
              <span className="composer-reply-text">{formatReplySummary(replyTarget)}</span>
            </div>
            <button
              type="button"
              className="staged-file-remove"
              onClick={() => setReplyTarget(null)}
              aria-label="Cancel reply"
              title="Cancel reply"
            >
              ×
            </button>
          </div>
        )}
        {pendingFiles.length > 0 && (
          <div className="staged-files-bar">
            {pendingFiles.map((item) => (
              <div className="staged-file-item" key={item.id}>
                {item.previewUrl ? (
                  <img src={item.previewUrl} alt={item.file.name} className="staged-file-thumb" />
                ) : (
                  <span className="staged-file-badge">{(item.file.name.split('.').pop() || 'FILE').slice(0, 4).toUpperCase()}</span>
                )}
                <span className="staged-file-name" title={item.file.name}>{item.file.name}</span>
                <button
                  type="button"
                  className="staged-file-remove"
                  onClick={() => removePendingFile(item.id)}
                  aria-label={`Remove ${item.file.name}`}
                  title="Remove"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {pickerOpen && (
          <GifStickerPicker
            onClose={() => setPickerOpen(false)}
            onSelect={(payload) => {
              getSocket()?.emit('send-group-message', { groupId: Number(groupId), content: payload, type: 'text', replyToId: replyTarget?.id || null }, (res) => {
                if (res?.error) setError(res.error);
              });
              setPickerOpen(false);
              setReplyTarget(null);
              jump?.clearDetached?.();
              requestAnimationFrame(() => scrollToBottom('smooth'));
            }}
          />
        )}
        {mentionQuery && mentionCandidates.length > 0 && (
          <div className="mention-popup" role="listbox" aria-label="Mention group member">
            <div className="mention-popup-header">Mention member</div>
            <div className="mention-popup-list">
              {mentionCandidates.map((m, idx) => (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIndex}
                  className={`mention-item${idx === mentionIndex ? ' active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(m);
                  }}
                >
                  <Avatar name={m.name} avatarUrl={m.avatarUrl} size={30} />
                  <div className="mention-item-info">
                    <span className="mention-item-name">
                      <span className={`dot-mini ${isUserActive(m.id, m.isActive) ? 'online' : ''}`} />
                      {m.name}
                    </span>
                    <span className="mention-item-role">{m.position || 'Member'}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="chat-input">
          <button
            type="button"
            className={`attach-btn${pickerOpen ? ' active' : ''}`}
            onClick={() => setPickerOpen((o) => !o)}
            title="Stickers & GIFs"
            aria-label="Stickers and GIFs"
          >
            <SmileIcon size={19} />
          </button>
          <AttachButton onClick={() => fileInputRef.current.click()} uploading={uploading} />
          <input type="file" multiple ref={fileInputRef} style={{ display: 'none' }} onChange={onFilePick} />
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={onTextChange}
            onKeyDown={onInputKeyDown}
            onPaste={onInputPaste}
            placeholder={isMobileView ? "Message the group..." : "Message the group... (Shift+Enter for new line)"}
          />
          <button
            type="submit"
            className="send-btn"
            disabled={uploading || (!text.trim() && pendingFiles.length === 0)}
            aria-label="Send"
          >
            <SendIcon size={16} /> <span className="send-label">{uploading ? 'Sending…' : 'Send'}</span>
          </button>
        </div>
      </form>

      {seenFor && group && (() => {
        const others = group.members
          .filter((m) => m.id !== user.id)
          .map((m) => ({ ...m, seen: !!reads[m.id] && new Date(reads[m.id]) >= new Date(seenFor.createdAt) }));
        const seen = others.filter((m) => m.seen);
        const notSeen = others.filter((m) => !m.seen);
        return (
          <div className="call-modal" onClick={() => setSeenFor(null)}>
            <div className="edit-modal-inner seen-modal" onClick={(e) => e.stopPropagation()}>
              <h3>Message seen by</h3>
              <div className="seen-section-title">Seen ({seen.length})</div>
              {seen.length === 0 && <p className="muted small">Nobody has seen this message yet.</p>}
              {seen.map((m) => (
                <div className="seen-row" key={m.id}>
                  <span className="seen-check"><CheckIcon size={14} /><CheckIcon size={14} /></span>
                  <span>{m.name}</span>
                  <span className="muted small">{m.position || 'Member'}</span>
                </div>
              ))}
              {notSeen.length > 0 && <div className="seen-section-title">Not seen yet ({notSeen.length})</div>}
              {notSeen.map((m) => (
                <div className="seen-row pending" key={m.id}>
                  <span className="seen-check"><CheckIcon size={14} /></span>
                  <span>{m.name}</span>
                  <span className="muted small">{m.position || 'Member'}</span>
                </div>
              ))}
              <div className="edit-modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setSeenFor(null)}>Close</button>
              </div>
            </div>
          </div>
        );
      })()}

      {showEdit && (
        <div className="call-modal" onClick={() => setShowEdit(false)}>
          <div className="edit-modal-inner" onClick={(e) => e.stopPropagation()}>
            <h3>Group settings</h3>
            <form className="profile-form flat" onSubmit={saveEdit}>
              {editError && <div className="auth-error">{editError}</div>}
              <AvatarUploader
                name={editName || headName || 'Group'}
                avatarUrl={editAvatarUrl}
                onChange={(url) => setEditAvatarUrl(url || '')}
                label="Group profile picture"
                bg="#16305c"
              />
              <label>Group name</label>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} required />

              <label>Current members</label>
              <div className="checkbox-list">
                {group.members.map((m) => (
                  <label key={m.id} className={`checkbox-row ${m.id === group.createdBy ? 'disabled' : ''}`}>
                    <input
                      type="checkbox"
                      checked={!removeIds.includes(m.id)}
                      disabled={m.id === group.createdBy}
                      onChange={() => toggleRemove(m.id)}
                    />
                    {m.name} <span className="muted small">— {m.position || 'Member'}{m.id === group.createdBy ? ' (owner)' : ''}</span>
                  </label>
                ))}
              </div>
              <p className="muted small">Uncheck someone to remove them when you save.</p>

              <label>Add members</label>
              <div className="checkbox-list">
                {candidates.length === 0 && <p className="muted small">No more connected colleagues to add.</p>}
                {candidates.map((c) => (
                  <label key={c.id} className="checkbox-row">
                    <input type="checkbox" checked={addIds.includes(c.id)} onChange={() => toggleAdd(c.id)} />
                    {c.name} <span className="muted small">— {c.position || 'Member'}</span>
                  </label>
                ))}
              </div>

              <div className="edit-modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setShowEdit(false)}>Cancel</button>
                <button type="submit" disabled={savingEdit}>{savingEdit ? 'Saving...' : 'Save changes'}</button>
              </div>
            </form>

            {isOwner && (
              <div className="danger-zone">
                <div className="danger-zone-title">Danger zone</div>
                {!confirmingDelete ? (
                  <>
                    <p className="muted small">Deleting the group removes it and all of its messages for every member. This is different from deleting the messages just for yourself.</p>
                    <button type="button" className="btn-outline-danger" onClick={() => setConfirmingDelete(true)}>Delete this group…</button>
                  </>
                ) : (
                  <>
                    <p className="small">
                      This permanently deletes <strong>{group.name}</strong> and all its messages for <strong>every member</strong>. This cannot be undone.
                      Type the group name to confirm.
                    </p>
                    <input
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={group.name}
                      aria-label="Type the group name to confirm deletion"
                      autoFocus
                    />
                    <div className="edit-modal-actions">
                      <button type="button" className="btn-secondary" onClick={() => { setConfirmingDelete(false); setDeleteConfirmText(''); }}>Cancel</button>
                      <button type="button" className="btn-danger" disabled={deleteConfirmText.trim() !== (group.name || '').trim()} onClick={deleteGroup}>Delete group permanently</button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {deleteTarget && createPortal(
        <div className="dialog-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(15, 31, 61, 0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 4500, padding: 16 }} onClick={() => setDeleteTarget(null)}>
          <div className="edit-modal-inner dialog-card" style={{ background: '#fff', borderRadius: 14, padding: 20, maxWidth: 380, width: '100%', boxShadow: '0 20px 48px rgba(15, 31, 61, 0.25)' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Delete message?</h3>
            <p className="muted small" style={{ marginBottom: 16 }}>Choose how you want to delete this message.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {deleteTarget.senderId === user.id && (
                <button type="button" className="btn-danger" onClick={confirmDeleteForEveryone}>
                  Delete for everyone
                </button>
              )}
              <button type="button" className="btn-secondary" onClick={confirmDeleteForMe}>
                Delete for me
              </button>
              <button type="button" className="btn-secondary" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {bulkDeleteOpen && selectedIds.length > 0 && (() => {
        const selectedMsgs = messages.filter((m) => selectedIds.includes(m.id));
        const allMine = selectedMsgs.length > 0 && selectedMsgs.every((m) => m.senderId === user.id && !m.deletedAt);
        return createPortal(
          <div className="dialog-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(15, 31, 61, 0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 4500, padding: 16 }} onClick={() => setBulkDeleteOpen(false)}>
            <div className="edit-modal-inner dialog-card" style={{ background: '#fff', borderRadius: 14, padding: 20, maxWidth: 380, width: '100%', boxShadow: '0 20px 48px rgba(15, 31, 61, 0.25)' }} onClick={(e) => e.stopPropagation()}>
              <h3 style={{ marginTop: 0 }}>Delete {selectedIds.length} message{selectedIds.length > 1 ? 's' : ''}?</h3>
              <p className="muted small" style={{ marginBottom: 16 }}>
                {allMine ? 'Choose how you want to delete the selected messages.' : 'These selected messages can only be deleted for you.'}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {allMine && (
                  <button type="button" className="btn-danger" onClick={confirmBulkDeleteForEveryone}>
                    Delete for everyone
                  </button>
                )}
                <button type="button" className="btn-secondary" onClick={confirmBulkDeleteForMe}>
                  Delete for me
                </button>
                <button type="button" className="btn-secondary" onClick={() => setBulkDeleteOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body
        );
      })()}
    </div>
  );
}
