import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, Download, Info, Send, ShieldAlert, Smartphone, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import type { ModuleKey, NotificationPrefs } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { getPushStatus, isIos, PushError, subscribeToPush, unsubscribeFromPush, useInstallPrompt, type PushStatus } from '../../pwa';
import { Button, LoadingBlock, Spinner, Switch, TextInput, toast, toastError } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { notificationKeys } from './data';
import './notifications.css';

/** Settings → Notifications: push on this device, then what the signed-in member wants to hear about. */
export function NotificationSettings() {
  return (
    <div className="notif-settings">
      <DeviceSection />
      <PreferencesSection />
    </div>
  );
}

/* ───────────────────────────── This device ───────────────────────────── */

type Tone = 'on' | 'off' | 'warn' | 'info';

function StatusBlock({ tone, icon, title, children, actions }: { tone: Tone; icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={clsx('notif-status', `notif-status--${tone}`)} role="status">
      <span className="notif-status__icon" aria-hidden="true">
        {icon}
      </span>
      <div className="notif-status__text">
        <strong>{title}</strong>
        {children && <div className="notif-status__detail">{children}</div>}
      </div>
      {actions && <div className="notif-status__actions">{actions}</div>}
    </div>
  );
}

const touchDevice = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

function DeviceSection() {
  const qc = useQueryClient();
  const { me } = useAuth();
  const statusQuery = useQuery({ queryKey: notificationKeys.device, queryFn: getPushStatus, staleTime: 0 });
  const status: PushStatus | undefined = statusQuery.data;
  const { canInstall, installed, promptInstall } = useInstallPrompt();
  const refresh = () => qc.invalidateQueries({ queryKey: notificationKeys.device });

  // Permission can be changed in browser settings while this page is open.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && qc.invalidateQueries({ queryKey: notificationKeys.device });
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [qc]);

  const enable = useMutation({
    mutationFn: subscribeToPush,
    onSuccess: () => toast('Notifications are on for this device', 'success'),
    // "Blocked" is explained in full on the page itself once the state refreshes.
    onError: (err) => (err instanceof PushError && err.code === 'denied' ? undefined : toastError(err)),
    onSettled: refresh,
  });
  const disable = useMutation({
    mutationFn: unsubscribeFromPush,
    onSuccess: () => toast('Notifications are off for this device'),
    onError: toastError,
    onSettled: refresh,
  });
  const test = useMutation({
    mutationFn: () => api.post<{ ok: true; devices: number }>('/api/notifications/test'),
    onSuccess: (res) =>
      res.devices > 0
        ? toast('Test sent. It should pop up in a moment.', 'success')
        : toast("Homewick couldn't reach this device. Turn notifications off and on again, then retry.", 'error'),
    onError: toastError,
  });
  const install = useMutation({
    mutationFn: promptInstall,
    onSuccess: (outcome) => {
      if (outcome === 'accepted') toast('Homewick is being added to your home screen', 'success');
    },
  });

  const phone = touchDevice();

  return (
    <SettingsSection title="Notifications on this device" description="Each device is switched on separately.">
      {!status ? (
        <LoadingBlock label="Checking this device…" />
      ) : !status.supported ? (
        <UnsupportedNotice reason={status.reason} />
      ) : status.permission === 'denied' ? (
        <StatusBlock tone="warn" icon={<ShieldAlert size={22} />} title="Notifications are blocked">
          <p>This browser is blocking notifications from Homewick. To allow them:</p>
          <ol>
            {installed ? (
              <li>Open your phone's Settings, then Apps, then Homewick, then Notifications, and allow them.</li>
            ) : (
              <li>Tap the padlock or settings icon beside the address at the top, choose Permissions or Site settings, and set Notifications to Allow.</li>
            )}
            <li>Come back to this page and turn notifications on.</li>
          </ol>
        </StatusBlock>
      ) : status.subscribed ? (
        <StatusBlock
          tone="on"
          icon={<BellRing size={22} />}
          title="On for this device"
          actions={
            <>
              <Button icon={<Send size={16} />} loading={test.isPending} onClick={() => test.mutate()}>
                Send a test
              </Button>
              <Button variant="ghost" loading={disable.isPending} onClick={() => disable.mutate()}>
                Turn off
              </Button>
            </>
          }
        >
          <p>{me ? `Reminders for ${me.name} arrive here.` : 'Reminders arrive here.'}</p>
        </StatusBlock>
      ) : (
        <StatusBlock
          tone="off"
          icon={<BellOff size={22} />}
          title="Off on this device"
          actions={
            <Button variant="primary" icon={<BellRing size={16} />} loading={enable.isPending} onClick={() => enable.mutate()}>
              Turn on notifications
            </Button>
          }
        >
          <p>
            {status.permission === 'default'
              ? 'Your browser will ask for permission. Choose Allow.'
              : 'Turn on to get event, bin and chore reminders here.'}
          </p>
        </StatusBlock>
      )}

      {canInstall && (
        <div className="notif-install">
          <span className="notif-install__icon" aria-hidden="true">
            <Smartphone size={22} />
          </span>
          <div className="notif-install__text">
            <strong>{phone ? 'Put Homewick on your home screen' : 'Install Homewick as an app'}</strong>
            <span className="muted">Notifications arrive more reliably.</span>
          </div>
          <Button icon={<Download size={16} />} loading={install.isPending} onClick={() => install.mutate()}>
            {phone ? 'Install Homewick on this phone' : 'Install Homewick on this computer'}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}

function UnsupportedNotice({ reason }: { reason: PushStatus['reason'] }) {
  if (reason === 'ios-needs-install') {
    return (
      <StatusBlock tone="info" icon={<Smartphone size={22} />} title="Add Homewick to your Home Screen first">
        <ol>
          <li>In Safari, tap the Share button.</li>
          <li>Choose Add to Home Screen.</li>
          <li>Open Homewick from the new icon and come back to this page.</li>
        </ol>
        <p>
          <Link to="/settings/about/install">Show me how</Link>
        </p>
      </StatusBlock>
    );
  }
  if (reason === 'insecure') {
    return (
      <StatusBlock tone="warn" icon={<TriangleAlert size={22} />} title="Notifications need a secure address">
        <p>
          Browsers only allow notifications on addresses that start with <strong>https://</strong>. Until then, reminders still collect under the bell.
        </p>
      </StatusBlock>
    );
  }
  if (reason === 'no-service-worker') {
    return (
      <StatusBlock tone="info" icon={<Info size={22} />} title="Not available in this development build">
        <p>Push notifications work in the built app (npm run build), where the service worker is registered.</p>
      </StatusBlock>
    );
  }
  return (
    <StatusBlock tone="info" icon={<BellOff size={22} />} title="This browser can't show notifications">
      <p>
        {isIos()
          ? 'Notifications need iOS 16.4 or newer. Update your iPhone or iPad, then add Homewick to your Home Screen.'
          : 'Try a current version of Chrome, Edge, Firefox or Safari.'}{' '}
        Reminders still collect under the bell inside Homewick.
      </p>
    </StatusBlock>
  );
}

/* ───────────────────────────── Preferences ───────────────────────────── */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A time field that saves once the value is a complete HH:mm, not on every keystroke. */
function TimeField({ label, value, onCommit, disabled }: { label: string; value: string; onCommit: (v: string) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<number>();
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const change = (v: string) => {
    setDraft(v);
    window.clearTimeout(timer.current);
    if (HHMM.test(v) && v !== value) timer.current = window.setTimeout(() => onCommit(v), 700);
  };
  const blur = () => {
    window.clearTimeout(timer.current);
    if (!HHMM.test(draft)) setDraft(value);
    else if (draft !== value) onCommit(draft);
  };

  return (
    <label className="notif-pref__time">
      <span>{label}</span>
      <TextInput type="time" value={draft} step={300} disabled={disabled} onChange={(e) => change(e.target.value)} onBlur={blur} />
    </label>
  );
}

type BooleanPref = { [K in keyof NotificationPrefs]: NotificationPrefs[K] extends boolean ? K : never }[keyof NotificationPrefs];
type TimePref = Exclude<keyof NotificationPrefs, BooleanPref>;

interface PrefRow {
  key: BooleanPref;
  label: string;
  description: string;
  time?: { key: TimePref; label: string };
  /** Left out when this area is switched off for the household. */
  module?: ModuleKey;
  /** Grown-ups only (children can't use these areas). */
  adultOnly?: boolean;
}

const PREF_GROUPS: { title: string; rows: PrefRow[] }[] = [
  {
    title: 'Reminders',
    rows: [
      { key: 'eventReminders', label: 'Events', description: 'Before your events, and when one is added or moved.' },
      { key: 'binReminders', label: 'Bin night', description: 'The evening before a collection, with which bins go out.', time: { key: 'binReminderTime', label: 'Remind me at' } },
      { key: 'choreReminders', label: 'Chores', description: 'At 4pm if any of your chores are not ticked off.', module: 'chores' },
      { key: 'dailyDigest', label: 'Daily summary', description: "One message with the day's events, chores and bins.", time: { key: 'dailyDigestTime', label: 'Send it at' } },
    ],
  },
  {
    title: 'Family activity',
    rows: [{ key: 'listChanges', label: 'List changes', description: 'When someone adds to a shared list, or gives you a job on one.', module: 'lists' }],
  },
  {
    title: 'Out and about',
    rows: [
      { key: 'leaveNowReminders', label: 'Time to leave', description: 'When it is time to set off. Needs location sharing.' },
      { key: 'placeReminders', label: 'Places', description: 'Reminders when you arrive at or leave a saved place.' },
    ],
  },
  {
    title: 'Ember',
    rows: [{ key: 'assistantBriefings', label: 'Briefings from Ember', description: 'Like “Bins tonight, swimming at 5”.' }],
  },
  {
    title: 'Renewals and bills',
    rows: [{ key: 'renewalReminders', label: 'Renewal reminders', description: 'Insurance, MOT and other renewals, and better energy deals.', module: 'renewals', adultOnly: true }],
  },
  {
    title: 'Around the house',
    rows: [
      { key: 'houseReminders', label: 'Home upkeep', description: 'Servicing, warranties running out and the mortgage deal ending.', module: 'house', adultOnly: true },
      { key: 'moneyReminders', label: 'Money', description: 'Payments about to go out, budgets and price rises.', module: 'money', adultOnly: true },
      { key: 'vehicleReminders', label: 'Vehicles', description: 'MOT, tax, servicing, finance payments and charging.', module: 'vehicles', adultOnly: true },
      { key: 'smartHomeAlerts', label: 'Smart home alerts', description: 'Like the washing finishing, or a door left open.', module: 'smarthome' },
    ],
  },
  {
    title: 'Family life',
    rows: [
      { key: 'occasionReminders', label: 'Occasions and presents', description: 'Birthdays and anniversaries coming up, and presents still to buy.', module: 'occasions' },
      { key: 'tripReminders', label: 'Trips', description: 'Holidays coming up, payments due and passports to check.', module: 'trips' },
      { key: 'petReminders', label: 'Pets', description: 'Feeding, medication, vet visits and vaccinations.', module: 'pets' },
      { key: 'medicineReminders', label: 'Medicines', description: 'A dose that is due, one reminder if it hasn\u2019t been logged, and running low. Medicine names stay out unless the person chooses.', module: 'medicines' },
      { key: 'mealReminders', label: 'Meals and food', description: 'Tonight\u2019s meal, and food that is about to go off.', module: 'meals' },
    ],
  },
];

const SAVE_PREFS_KEY = ['notifications', 'prefs', 'save'] as const;

function PreferencesSection() {
  const qc = useQueryClient();
  const { me, isAdult } = useAuth();
  const disabled = useSettings()?.disabledModules;
  // Only the switches for areas this person can use: no Money or Vehicles for a child, nothing for an area that is off.
  const groups = PREF_GROUPS.map((g) => ({ ...g, rows: g.rows.filter((r) => (!r.adultOnly || isAdult) && !(r.module && disabled?.includes(r.module))) })).filter((g) => g.rows.length > 0);
  const prefsQuery = useQuery({ queryKey: notificationKeys.prefs, queryFn: () => api.get<NotificationPrefs>('/api/notifications/prefs') });
  const prefs = prefsQuery.data;

  const save = useMutation({
    mutationKey: SAVE_PREFS_KEY,
    mutationFn: (patch: Partial<NotificationPrefs>) => api.put<NotificationPrefs>('/api/notifications/prefs', patch),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: notificationKeys.prefs });
      const before = qc.getQueryData<NotificationPrefs>(notificationKeys.prefs);
      if (before) qc.setQueryData<NotificationPrefs>(notificationKeys.prefs, { ...before, ...patch });
      return { before };
    },
    onError: (err, _patch, ctx) => {
      if (ctx?.before) qc.setQueryData(notificationKeys.prefs, ctx.before);
      toastError(err);
    },
    // With several quick toggles in flight, only the last answer is the whole truth.
    onSuccess: (saved) => {
      if (qc.isMutating({ mutationKey: SAVE_PREFS_KEY }) <= 1) qc.setQueryData(notificationKeys.prefs, saved);
    },
  });

  return (
    <SettingsSection
      title="What to tell me about"
      description={me ? `${me.name}'s choices, on every device.` : undefined}
      actions={save.isPending ? <Spinner size={18} /> : undefined}
    >
      {prefsQuery.isPending ? (
        <LoadingBlock label="Loading your choices…" />
      ) : !prefs ? (
        <div className="notif-error" role="alert">
          <p>{prefsQuery.error instanceof Error ? prefsQuery.error.message : "Couldn't load your notification choices."}</p>
          <Button onClick={() => prefsQuery.refetch()} loading={prefsQuery.isRefetching}>
            Try again
          </Button>
        </div>
      ) : (
        groups.map((group) => (
          <div key={group.title} className="notif-prefs" role="group" aria-label={group.title}>
            <h3 className="notif-prefs__title">{group.title}</h3>
            {group.rows.map((row) => (
              <div key={row.key} className="notif-pref">
                <Switch checked={prefs[row.key]} onChange={(v) => save.mutate({ [row.key]: v })} label={row.label} description={row.description} />
                {row.time && prefs[row.key] && <TimeField label={row.time.label} value={prefs[row.time.key]} onCommit={(v) => save.mutate({ [row.time!.key]: v })} />}
              </div>
            ))}
          </div>
        ))
      )}
    </SettingsSection>
  );
}
