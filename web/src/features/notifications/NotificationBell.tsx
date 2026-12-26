import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format, formatDistanceToNowStrict, isSameYear } from 'date-fns';
import { Bell, BellRing, CalendarDays, Car, CheckCheck, Gift, Lightbulb, ListChecks, PawPrint, Pill, PiggyBank, Plane, ReceiptText, Settings, ShieldCheck, SprayCan, Sunrise, Trash2, UtensilsCrossed, Wrench, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import type { AppNotification, ID, NotificationActInput, NotificationActResult } from '@homewick/shared';
import { api } from '../../lib/api';
import { safeHref } from '../../lib/safeLink';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { sameSession } from '../../lib/sessionOwner';
import { setAppBadge, syncPushSubscription } from '../../pwa';
import { ACT_PATH, pressText, rowView, topicsAfterPress } from '../../pwa/notices';
import { Button, EmptyState, IconButton, LoadingBlock, Modal, toast, toastError } from '../../ui';
import { notificationKeys } from './data';
import { groupNotifications, type BellRow } from './group';
import './notifications.css';

const KIND_ICON: Record<AppNotification['kind'], LucideIcon> = {
  event: CalendarDays,
  bin: Trash2,
  chore: SprayCan,
  list: ListChecks,
  digest: Sunrise,
  renewal: ReceiptText,
  occasion: Gift,
  pet: PawPrint,
  medicine: Pill,
  trip: Plane,
  house: Wrench,
  money: PiggyBank,
  vehicle: Car,
  meal: UtensilsCrossed,
  smarthome: Lightbulb,
  system: BellRing,
  security: ShieldCheck,
};

/** "just now", "5 minutes ago", "yesterday"-ish, then a date once it is over a week old. */
function relativeTime(iso: string): string {
  const then = new Date(iso);
  const age = Date.now() - then.getTime();
  if (!Number.isFinite(age)) return '';
  if (age < 60_000) return 'just now';
  if (age < 7 * 86_400_000) return formatDistanceToNowStrict(then, { addSuffix: true });
  return format(then, isSameYear(then, new Date()) ? 'd MMM' : 'd MMM yyyy');
}

/** The push subscription follows whoever is signed in on this device; sync once per member per page load. */
let syncedForMember: ID | null = null;

/** Bell button with an unread badge; opens the notification feed. */
export function NotificationBell() {
  const { me } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  const unreadQuery = useQuery({
    queryKey: notificationKeys.unread,
    queryFn: () => api.get<{ count: number }>('/api/notifications/unread-count'),
    enabled: Boolean(me),
    refetchInterval: 5 * 60_000,
  });
  const unread = unreadQuery.data?.count ?? 0;

  const feedQuery = useQuery({
    queryKey: notificationKeys.feed,
    queryFn: () => api.get<AppNotification[]>('/api/notifications'),
    enabled: open && Boolean(me),
  });
  const items = feedQuery.data ?? [];
  const anyUnread = unread > 0 || items.some((n) => !n.read);

  useEffect(() => {
    if (unreadQuery.data) setAppBadge(unreadQuery.data.count);
  }, [unreadQuery.data]);

  useEffect(() => {
    if (!me || syncedForMember === me.id) return;
    syncedForMember = me.id;
    void syncPushSubscription();
  }, [me]);

  const markRead = useMutation({
    /** No ids = everything. */
    mutationFn: (ids?: ID[]) => api.post('/api/notifications/read', ids ? { ids } : {}),
    onMutate: async (ids) => {
      const here = sameSession();
      await Promise.all([qc.cancelQueries({ queryKey: notificationKeys.feed }), qc.cancelQueries({ queryKey: notificationKeys.unread })]);
      const before = { feed: qc.getQueryData<AppNotification[]>(notificationKeys.feed), unread: qc.getQueryData<{ count: number }>(notificationKeys.unread) };
      const hit = (n: AppNotification) => !n.read && (!ids || ids.includes(n.id));
      const cleared = ids ? (before.feed?.filter(hit).length ?? ids.length) : (before.unread?.count ?? 0);
      qc.setQueryData<AppNotification[]>(notificationKeys.feed, (list) => list?.map((n) => (hit(n) ? { ...n, read: true } : n)));
      qc.setQueryData<{ count: number }>(notificationKeys.unread, (u) => (u ? { count: ids ? Math.max(0, u.count - cleared) : 0 } : u));
      return { ...before, here };
    },
    onError: (err, _ids, before) => {
      // Signed out or changed since: what was on screen was theirs, and is not put back for whoever is here now.
      if (before && !before.here()) return;
      if (before?.feed) qc.setQueryData(notificationKeys.feed, before.feed);
      if (before?.unread) qc.setQueryData(notificationKeys.unread, before.unread);
      toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  // A button on a waiting notification: the same thing the button on the lock screen does. Errors say what the server said.
  const members = useMemberMap();
  const nameOf = (memberId: ID) => (memberId === me?.id ? 'you' : members.get(memberId)?.name);
  const byId = new Map(items.map((n) => [n.id, n] as const));
  const press = useMutation({
    mutationFn: (v: { id: ID; action: NotificationActInput['action'] }) => api.post<NotificationActResult>(ACT_PATH, v satisfies NotificationActInput),
    onSuccess: (res) => toast(pressText(res.result, res.notification, nameOf), 'success'),
    onError: (err) => toastError(err),
    // Whatever the press touched (the area the notification was about, and the notifications themselves), and after a failure too:
    // the server may have found it already dealt with.
    onSettled: (res, _err, v) => {
      const kind = res?.notification.kind ?? byId.get(v.id)?.kind ?? '';
      for (const topic of topicsAfterPress(kind)) void qc.invalidateQueries({ queryKey: [topic] });
    },
  });

  /** The button goes once it has worked. Keyboard and screen-reader users stay on the same notification rather than back at the top. */
  const pressFrom = (button: HTMLElement, v: { id: ID; action: NotificationActInput['action'] }) => {
    const row = button.closest('li')?.querySelector<HTMLElement>('button');
    press.mutate(v, { onSuccess: () => row?.focus({ preventScroll: true }) });
  };

  const go = (url: string) => {
    setOpen(false);
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener');
    else navigate(safeHref(url.startsWith('/') ? url : `/${url}`, '/'));
  };

  const openItem = (row: BellRow) => {
    const unreadIds = row.ids.filter((id) => items.some((n) => n.id === id && !n.read));
    if (unreadIds.length) markRead.mutate(unreadIds);
    go(row.url || '/');
  };
  const rows = groupNotifications(items);

  if (!me) return null;

  const label = unread > 0 ? `Notifications, ${unread} unread` : 'Notifications';

  return (
    <>
      <IconButton label={label} className="notif-bell" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Bell size={22} />
        {unread > 0 && (
          <span className="notif-bell__badge" aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </IconButton>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Notifications"
        footer={
          <div className="notif-panel__footer">
            <Button variant="ghost" icon={<Settings size={18} />} onClick={() => go('/settings/notifications')}>
              Settings
            </Button>
            <Button variant="secondary" icon={<CheckCheck size={18} />} disabled={!anyUnread || markRead.isPending} onClick={() => markRead.mutate(undefined)}>
              Mark all read
            </Button>
          </div>
        }
      >
        {feedQuery.isPending ? (
          <LoadingBlock label="Fetching notifications…" />
        ) : feedQuery.isError && !feedQuery.data ? (
          <EmptyState
            icon={<Bell size={40} />}
            title="Couldn't load notifications"
            body={feedQuery.error instanceof Error ? feedQuery.error.message : 'Something went wrong.'}
            action={
              <Button onClick={() => feedQuery.refetch()} loading={feedQuery.isRefetching}>
                Try again
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState icon={<Bell size={40} />} title="Nothing yet" body="Reminders show up here." />
        ) : (
          <ul className="notif-list">
            {rows.map((n) => {
              const Icon = KIND_ICON[n.kind] ?? BellRing;
              const view = rowView(n.ids, byId, nameOf);
              const pressing = press.isPending && press.variables?.id === view.id;
              return (
                <li key={n.key} className={clsx('notif-row', view.note && 'is-settled')}>
                  <button type="button" className={clsx('notif-item', !n.read && 'is-unread')} onClick={() => openItem(n)}>
                    <span className={clsx('notif-item__icon', `notif-item__icon--${n.kind}`)} aria-hidden="true">
                      <Icon size={20} />
                    </span>
                    <span className="notif-item__text">
                      <span className="notif-item__title">{n.title}</span>
                      {n.body && <span className="notif-item__body">{n.body}</span>}
                      {view.note && <span className="notif-item__outcome">{view.note}</span>}
                      <time className="notif-item__time" dateTime={n.createdAt}>
                        {relativeTime(n.createdAt)}
                      </time>
                    </span>
                    {!n.read && (
                      <span className="notif-item__dot">
                        <span className="sr-only">Unread</span>
                      </span>
                    )}
                  </button>
                  {view.id && view.buttons.length > 0 && (
                    <div className="notif-item__actions">
                      {view.buttons.map((b) => (
                        <Button key={b.action} size="sm" variant="secondary" loading={pressing && press.variables?.action === b.action} disabled={pressing} onClick={(e) => pressFrom(e.currentTarget, { id: view.id!, action: b.action })} aria-label={`${b.label}: ${n.title}`}>
                          {b.label}
                        </Button>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Modal>
    </>
  );
}
