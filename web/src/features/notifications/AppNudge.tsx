import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Download, LockOpen, Smartphone, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { homewickNative } from '../../native';
import { getPushStatus, isIos, isStandalone, PushError, subscribeToPush, useInstallPrompt } from '../../pwa';
import { Button, Card, IconButton, toast, toastError } from '../../ui';
import { notificationKeys } from './data';
import './notifications.css';

/** "Not now" hides a nudge on this device for this long; it comes back until it is done. */
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const INSTALL_KEY = 'homewick-install-nudge-until';
const NOTIFY_KEY = 'homewick-notify-nudge-until';
const ADDRESS_KEY = 'homewick-address-nudge-until';

function snoozed(key: string): boolean {
  try {
    return Number(localStorage.getItem(key) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

function useSnooze(key: string): [boolean, () => void] {
  const [hidden, setHidden] = useState(() => snoozed(key));
  const snooze = () => {
    saveSnooze(key);
    setHidden(true);
  };
  return [hidden, snooze];
}

function saveSnooze(key: string): void {
  try {
    localStorage.setItem(key, String(Date.now() + SNOOZE_MS));
  } catch {
    /* private browsing: hidden until the page reloads */
  }
}

/** Skipped on the set-up checklist: the card here about the same thing does not follow it straight away. */
export function snoozeNudges(about: ('https' | 'install' | 'notifications')[]): void {
  for (const a of about) saveSnooze(a === 'https' ? ADDRESS_KEY : a === 'install' ? INSTALL_KEY : NOTIFY_KEY);
}

const isAndroid = () => typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/**
 * On Today: "Install Homewick" until this device has it installed, then, inside the installed app,
 * "Turn on notifications" until they are on. Neither is shown inside a self-built copy of the retired
 * Android app (it asks for its own permission). Wall displays never see Today. "Not now" hides a card on
 * this device for a week.
 *
 * Before either, an admin on a plain http address is told what that means: an app installed or allowed to
 * notify at that address would have to be set up again at the https one. That card is shown in a self-built
 * Android app too. One card at a time.
 */
export function AppNudge() {
  const { isAdmin } = useAuth();
  const [addressHidden, snoozeAddress] = useSnooze(ADDRESS_KEY);
  if (isAdmin && !window.isSecureContext && !addressHidden) return <AddressNudge onClose={snoozeAddress} />;
  if (homewickNative()) return null;
  return isStandalone() ? <NotifyNudge /> : <InstallNudge />;
}

function Nudge({ icon, title, children, actions, onClose }: { icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode; onClose: () => void }) {
  return (
    <Card className="app-nudge">
      <span className="app-nudge__icon" aria-hidden>
        {icon}
      </span>
      <div className="app-nudge__main">
        <strong>{title}</strong>
        {children && <div className="app-nudge__body muted">{children}</div>}
        {actions && <div className="app-nudge__actions">{actions}</div>}
      </div>
      <IconButton label="Not now" size="sm" onClick={onClose}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}

function AddressNudge({ onClose }: { onClose: () => void }) {
  return (
    <Nudge icon={<LockOpen size={20} />} title="This address isn't secure (http)" onClose={onClose}>
      Others on your network could read PINs and sign-ins. An https address keeps them private.{' '}
      <Link to="/settings/about/install">What to do</Link>
    </Nudge>
  );
}

function InstallNudge() {
  const { canInstall, installed, promptInstall } = useInstallPrompt();
  const [hidden, snooze] = useSnooze(INSTALL_KEY);
  const install = useMutation({
    mutationFn: promptInstall,
    onSuccess: (outcome) => {
      if (outcome === 'accepted') toast('Installing Homewick', 'success');
    },
  });
  if (installed || hidden) return null;

  const phone = isPhone();
  const steps = <Link to="/settings/about/install">Show me how</Link>;

  if (canInstall) {
    return (
      <Nudge
        icon={<Download size={20} />}
        title={phone ? 'Put Homewick on your home screen' : 'Install Homewick as an app'}
        onClose={snooze}
        actions={
          <Button variant="primary" size="sm" icon={<Download size={16} />} loading={install.isPending} onClick={() => install.mutate()}>
            Install Homewick
          </Button>
        }
      />
    );
  }
  if (isIos()) {
    return (
      <Nudge icon={<Smartphone size={20} />} title="Add Homewick to your Home Screen" onClose={snooze}>
        In Safari: Share → <strong>Add to Home Screen</strong>. {steps}
      </Nudge>
    );
  }
  if (isAndroid()) {
    return (
      <Nudge icon={<Smartphone size={20} />} title="Put Homewick on your home screen" onClose={snooze}>
        Browser menu → <strong>Install app</strong>. {steps}
      </Nudge>
    );
  }
  // A computer whose browser cannot install web apps: nothing useful to offer.
  return null;
}

function NotifyNudge() {
  const qc = useQueryClient();
  const [hidden, snooze] = useSnooze(NOTIFY_KEY);
  const status = useQuery({ queryKey: notificationKeys.device, queryFn: getPushStatus, staleTime: 0 }).data;
  const refresh = () => qc.invalidateQueries({ queryKey: notificationKeys.device });

  // Permission can be changed in the phone's settings while Homewick is open.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && qc.invalidateQueries({ queryKey: notificationKeys.device });
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [qc]);

  const enable = useMutation({
    mutationFn: subscribeToPush,
    onSuccess: () => toast('Notifications are on for this device', 'success'),
    // Blocked: the card goes away and Settings → Notifications explains how to allow them.
    onError: (err) => (err instanceof PushError && (err.code === 'denied' || err.code === 'dismissed') ? undefined : toastError(err)),
    onSettled: refresh,
  });

  // Only ask where the browser can ask: supported, not already on, and not blocked.
  if (hidden || !status?.supported || status.subscribed || status.permission === 'denied') return null;
  return (
    <Nudge
      icon={<BellRing size={20} />}
      title="Turn on notifications"
      onClose={snooze}
      actions={
        <Button variant="primary" size="sm" icon={<BellRing size={16} />} loading={enable.isPending} onClick={() => enable.mutate()}>
          Turn on notifications
        </Button>
      }
    />
  );
}
