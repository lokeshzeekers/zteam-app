import { usePresence } from '../context/PresenceContext';
import { formatLastSeen } from '../utils/dates';

// "Active now" while the person is active, otherwise "last seen today at 6:41 PM".
// `isActive` / `lastSeenAt` are what the page's own fetch returned; live presence updates override them.
export default function PresenceLabel({ userId, isActive = false, lastSeenAt = null, className = '' }) {
  const { isUserActive, getLastSeen } = usePresence();
  const active = isUserActive(userId, isActive);
  const text = active ? 'Active now' : formatLastSeen(getLastSeen(userId, lastSeenAt));
  if (!text) return null;
  return <span className={`presence-label${active ? ' is-active' : ''} ${className}`.trim()}>{text}</span>;
}
