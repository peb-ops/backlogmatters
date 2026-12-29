import { useCallback, useEffect, useState } from 'react';
import type { NotificationList } from '../../shared/types';
import { api } from './api';
import { timeAgo } from './pages/Activity';
import { Menu, type MenuOption } from './ui';

const EVERY_MS = 60_000;

/** The unread count and latest notifications. `route` is the current page: going to another one also checks for new ones. */
export function Bell({ route }: { route: string }) {
  const [{ unread, notifications }, setList] = useState<NotificationList>({ unread: 0, notifications: [] });
  // A failed check keeps what is shown; the next one is a minute away.
  const load = useCallback(() => api<NotificationList>('GET', '/notifications').then(setList, () => {}), []);
  useEffect(() => void load(), [load, route]);
  useEffect(() => {
    const timer = setInterval(() => !document.hidden && load(), EVERY_MS);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  const options: MenuOption[] = notifications.map((n) => ({
    id: n.id,
    label: `${n.actorName ?? 'Someone'} ${n.kind === 'comment' ? 'commented on' : 'assigned you'} ${n.itemKey} ${n.itemTitle}`,
    about: `${n.read ? '' : 'New · '}${timeAgo(n.createdAt)}`,
    className: n.read ? 'read' : undefined,
    onPick: () => {
      location.hash = `#/p/${n.projectId}/backlog/${n.itemId}`;
      if (!n.read) api('POST', '/notifications/read', { itemId: n.itemId }).then(load, () => {});
    },
  }));
  if (!options.length) options.push({ label: 'No notifications yet', className: 'read', onPick: () => {} });

  return (
    <div className="bell">
      <Menu name="Notifications" value={`${unread} unread`} className="ghost" options={options}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 && <span className="unread">{unread > 99 ? '99+' : unread}</span>}
      </Menu>
    </div>
  );
}
