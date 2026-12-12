import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Download, Smartphone, X } from 'lucide-react';
import { homewickNative } from '../../native';
import { getPushStatus, isIos, isStandalone, PushError, subscribeToPush, useInstallPrompt } from '../../pwa';
import { Button, Card, IconButton, toast, toastError } from '../../ui';
import { notificationKeys } from './data';
import './notifications.css';

/** "Not now" hides a nudge on this device for this long; it comes back until it is done. */
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const INSTALL_KEY = 'hearth-install-nudge-until';
const NOTIFY_KEY = 'hearth-notify-nudge-until';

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
    try {
      localStorage.setItem(key, String(Date.now() + SNOOZE_MS));
    } catch {
      /* private browsing: hidden until the page reloads */
    }
    setHidden(true);
  };
  return [hidden, snooze];
}

const isAndroid = () => typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/**
 * On Today: "Install Homewick" until this device has it installed, then, inside the installed app,
 * "Turn on notifications" until they are on. Never in the Android app (it asks for its own permission)
 * or on wall displays (they never see Today). "Not now" hides it on this device for a week.
 */
export function AppNudge() {
  if (homewickNative()) return null;
  return isStandalone() ? <NotifyNudge /> : <InstallNudge />;
}

function Nudge({ icon, title, children, actions, onClose }: { icon: ReactNode; title: string; children: ReactNode; actions?: ReactNode; onClose: () => void }) {
  return (
    <Card className="app-nudge">
      <span className="app-nudge__icon" aria-hidden>
        {icon}
      </span>
      <div className="app-nudge__main">
        <strong>{title}</strong>
        <div className="app-nudge__body muted">{children}</div>
        {actions && <div className="app-nudge__actions">{actions}</div>}
      </div>
      <IconButton label="Not now" size="sm" onClick={onClose}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}

function InstallNudge() {
  const { canInstall, installed, promptInstall } = useInstallPrompt();
  const [hidden, snooze] = useSnooze(INSTALL_KEY);
  const install = useMutation({
    mutationFn: promptInstall,
    onSuccess: (outcome) => {
      if (outcome === 'accepted') toast('Homewick is being installed. Open it from its new icon.', 'success');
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
      >
        It opens full screen like any other app, and reminders can reach you as notifications.
      </Nudge>
    );
  }
  if (isIos()) {
    return (
      <Nudge icon={<Smartphone size={20} />} title="Add Homewick to your Home Screen" onClose={snooze}>
        In Safari, tap the Share button, then <strong>Add to Home Screen</strong>. Open Homewick from the new icon to get notifications. {steps}
      </Nudge>
    );
  }
  if (isAndroid()) {
    return (
      <Nudge icon={<Smartphone size={20} />} title="Put Homewick on your home screen" onClose={snooze}>
        Open the browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>. {steps}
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
    >
      Get event, bin and chore reminders on this device, even when Homewick is closed. You choose which ones in{' '}
      <Link to="/settings/notifications">Settings → Notifications</Link>.
    </Nudge>
  );
}
