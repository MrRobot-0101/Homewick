import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, X } from 'lucide-react';
import type { AppNotification, NotificationActInput, NotificationActResult } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { ACT_PATH, barView, followTrail, itemPath, pressText, startTrail, topicsAfterPress } from '../../pwa/notices';
import { clearOpenedNotification, useOpenedNotification } from '../../pwa/opened';
import { Button, IconButton, toast, toastError } from '../../ui';
import './notifications.css';

/**
 * Shown at the top of the page when the app was opened by tapping a notification: its title and its button(s), so a phone
 * that has no buttons on notifications (an iPhone) still gets a one-tap "Done". If it was dealt with already, it says so.
 * It sits in the page, above the content and below the header, so it never covers the navigation. It goes when a button
 * is used, when it is dismissed (the X or Escape), or when the person moves to another page.
 */
export function NotificationItemBar() {
  const opened = useOpenedNotification();
  if (!opened) return null;
  return <Bar key={opened.nonce} id={opened.id} />;
}

/** The bar goes with whatever was pressed in it, so hand the keyboard on to the page it sat in. */
function finish(): void {
  document.getElementById('main')?.focus({ preventScroll: true });
  clearOpenedNotification();
}

function Bar({ id }: { id: string }) {
  const qc = useQueryClient();
  const members = useMemberMap();
  const { me } = useAuth();
  const { pathname } = useLocation();
  const trail = useRef(startTrail(pathname, window.location.pathname));
  const path = itemPath(id);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['notifications', 'item', id],
    queryFn: () => api.get<AppNotification>(path!),
    enabled: path !== null,
    retry: false,
    staleTime: 0,
  });

  // Moving elsewhere ends it. Arriving at the notification's own page, which can take a moment to load, does not.
  useEffect(() => {
    trail.current = followTrail(trail.current, pathname);
    if (trail.current.left) clearOpenedNotification();
  }, [pathname]);

  const nameOf = (memberId: string) => (memberId === me?.id ? 'you' : members.get(memberId)?.name);
  const item = query.data;

  const press = useMutation({
    mutationFn: (action: NotificationActInput['action']) => api.post<NotificationActResult>(ACT_PATH, { id, action } satisfies NotificationActInput),
    onSuccess: (res) => {
      toast(pressText(res.result, res.notification, nameOf), 'success');
      for (const topic of topicsAfterPress(res.notification.kind)) void qc.invalidateQueries({ queryKey: [topic] });
      finish();
    },
    onError: (err) => {
      // It has gone, or is out of date: nothing to press any more.
      if (err instanceof ApiRequestError && (err.status === 404 || err.code === 'out_of_date')) {
        toastError(err);
        finish();
        return;
      }
      setError(err instanceof Error ? err.message : 'Something went wrong');
    },
  });

  const view = barView(item, nameOf);
  if (!view) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') finish();
  };

  return (
    <section className="notif-bar" aria-label="Notification" onKeyDown={onKeyDown}>
      <BellRing size={18} aria-hidden className="notif-bar__icon" />
      <div className="notif-bar__text" role="status">
        <strong>{view.title}</strong>
        {view.kind === 'note' && <span>{view.text}</span>}
        {error && <span className="notif-bar__error">{error}</span>}
      </div>
      {view.kind === 'buttons' && (
        <div className="notif-bar__buttons">
          {view.buttons.map((b) => (
            <Button key={b.action} variant="primary" size="sm" loading={press.isPending && press.variables === b.action} disabled={press.isPending} onClick={() => press.mutate(b.action)}>
              {b.label}
            </Button>
          ))}
        </div>
      )}
      <IconButton label="Dismiss" onClick={finish}>
        <X size={18} />
      </IconButton>
    </section>
  );
}
