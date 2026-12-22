import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BellRing, Check, House, LockOpen, Minus, Smartphone, Sparkles, Trash2, Tv, Users, X, type LucideIcon } from 'lucide-react';
import type { OnboardingState, SetupItem, SetupItemId } from '@homewick/shared';
import { api } from '../../lib/api';
import { homewickNative } from '../../native';
import { isStandalone, useInstallPrompt } from '../../pwa';
import { Button, Card, IconButton, toast } from '../../ui';
import { snoozeNudges } from '../notifications/AppNudge';
import { ONBOARDING_KEY, useUpdateOnboarding } from './api';
import './onboarding.css';

const ITEMS: Record<SetupItemId, { title: string; hint: string; to: string; icon: LucideIcon }> = {
  home: { title: 'Home and weather', hint: 'Set where home is', to: '/settings/household', icon: House },
  bins: { title: 'Bin days', hint: 'Which bins go out, and when', to: '/settings/bins', icon: Trash2 },
  family: { title: 'Invite your family', hint: 'Send a link or a QR code', to: '/settings/family', icon: Users },
  https: { title: 'Set up an https address', hint: 'Others on your network could read PINs and sign-ins. Phones need it too.', to: '/settings/about/install', icon: LockOpen },
  install: { title: 'Homewick on your phone', hint: 'Add it, then open it from its icon', to: '/settings/about/install', icon: Smartphone },
  notifications: { title: 'Notifications', hint: 'Reminders on your devices', to: '/settings/notifications', icon: BellRing },
  display: { title: 'Wall display', hint: 'Pair a screen for everyone', to: '/settings/display', icon: Tv },
};

/**
 * What applies at this address. On plain http a phone can neither install Homewick nor show notifications, so the
 * way to an https address stands in for both; at a secure address there is nothing to do about it.
 */
export function itemsHere(list: SetupItem[], secure: boolean): SetupItem[] {
  return list.filter((x) => (secure ? x.id !== 'https' : x.id !== 'install' && x.id !== 'notifications'));
}

const isPhone = () => window.matchMedia('(pointer: coarse)').matches;

/** The short checklist on Today for a new household (core/onboarding.ts): what is left to do, each item skippable. */
export function SetupChecklist({ list }: { list: SetupItem[] }) {
  const update = useUpdateOnboarding();
  const { canInstall, promptInstall } = useInstallPrompt();
  const install = useMutation({ mutationFn: promptInstall });
  const heading = useRef<HTMLHeadingElement>(null);

  // Only the browser can tell that it is running as an installed app, so it says so, once. Quietly: nobody asked for it.
  const qc = useQueryClient();
  const noteInstalled = list.some((x) => x.id === 'install' && x.state !== 'done') && isPhone() && (isStandalone() || homewickNative() !== null);
  useEffect(() => {
    if (!noteInstalled) return;
    api
      .put<OnboardingState>('/api/onboarding', { installed: true })
      .then((data) => qc.setQueryData(ONBOARDING_KEY, data))
      .catch(() => undefined);
  }, [noteInstalled, qc]);

  const hide = () => {
    // Not https: that card is a warning about PINs, and hiding a to-do list is not an answer to it.
    snoozeNudges(['install', 'notifications']);
    update.mutate({ dismissed: true }, { onSuccess: () => toast('Hidden. Everything on it is in Settings.') });
  };
  const skip = (id: SetupItemId) => {
    if (id === 'https' || id === 'install' || id === 'notifications') snoozeNudges([id]);
    // The button pressed goes with its line, so the keyboard carries on from the top of the list.
    update.mutate({ item: id, itemState: 'skipped' }, { onSuccess: () => heading.current?.focus({ preventScroll: true }) });
  };

  const items = itemsHere(list, window.isSecureContext);
  const todo = items.filter((x) => x.state === 'todo');
  const settled = items.filter((x) => x.state !== 'todo');
  if (todo.length === 0) return null;

  return (
    <Card className="onb-list">
      <div className="onb-list__head">
        <span className="onb-card__icon" aria-hidden>
          <Sparkles size={20} />
        </span>
        <div className="onb-list__title">
          <h2 ref={heading} tabIndex={-1}>
            Finish setting up
          </h2>
          <span className="muted">
            {items.filter((x) => x.state === 'done').length} of {items.length} done
          </span>
        </div>
        <IconButton label="Hide this" size="sm" disabled={update.isPending} onClick={hide}>
          <X size={18} />
        </IconButton>
      </div>

      <ul className="onb-list__items">
        {todo.map(({ id }) => {
          const { title, hint, to, icon: Icon } = ITEMS[id];
          return (
            <li key={id}>
              <Link to={to} className="onb-list__link">
                <Icon size={20} className="onb-list__icon" aria-hidden />
                <span className="onb-list__words">
                  <strong>{title}</strong>
                  <span className="muted">{hint}</span>
                </span>
              </Link>
              {id === 'install' && canInstall && isPhone() && (
                <Button size="sm" variant="primary" loading={install.isPending} onClick={() => install.mutate()}>
                  Install
                </Button>
              )}
              <Button size="sm" variant="ghost" aria-label={`Skip ${title}`} disabled={update.isPending} onClick={() => skip(id)}>
                Skip
              </Button>
            </li>
          );
        })}
      </ul>

      {settled.length > 0 && (
        <ul className="onb-list__settled" aria-label="Done or skipped">
          {settled.map(({ id, state }) => (
            <li key={id}>
              <Link to={ITEMS[id].to} className={state === 'done' ? 'is-done' : undefined}>
                {state === 'done' ? <Check size={14} aria-hidden /> : <Minus size={14} aria-hidden />}
                {ITEMS[id].title}
                {state === 'done' ? <span className="sr-only">, done</span> : ', skipped'}
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Link to="/settings/setup" className="onb-list__more">
        More set-up steps <ArrowRight size={16} aria-hidden />
      </Link>
    </Card>
  );
}
