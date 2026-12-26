/**
 * Reminders without Firebase.
 *
 * Android WebViews have no Web Push, so inside the app we mirror the server's
 * list of upcoming reminders (`GET /api/notifications/upcoming`) into Android's
 * own alarm scheduler through the LocalNotifications plugin. Once scheduled
 * they fire on time even if the app is closed or the phone has been restarted
 * — no Google push service involved.
 *
 * The mirror is refreshed after sign-in, whenever reminder-relevant data
 * changes while the app is open, every 15 minutes, and each time the app comes
 * back to the foreground.
 */
import type { UpcomingReminder } from '@homewick/shared';
import { PREF, plugins, prefGet, prefSet, quietApi, warn, type LocalNotificationExtra, type LocalNotificationInput, type StoredLocalNotification } from './capacitor';

/** How far ahead to schedule. Further-out reminders are picked up by a later sync. */
const HOURS_AHEAD = 72;
const CHANNEL_ID = 'homewick-reminders';
/** The name of a drawable inside the Android app, so it must not change. */
const SMALL_ICON = 'ic_stat_homewick';
/** Woodland secondary: Android tints the small icon and app name with it (readable on light and dark shades). */
const ICON_COLOR = '#4E745C';
/** Android would fire a reminder whose time has passed immediately, so those are skipped. */
const PAST_GRACE_MS = 5_000;

let running = false;
let queued = false;
let channelReady = false;
let lastSyncAt = 0;
/** Goes up each time the reminders are cancelled: a sync begun before that is for whoever was signed in then. */
let era = 0;

export function lastReminderSyncAt(): number {
  return lastSyncAt;
}

/** Stable positive 31-bit id from the server's string id (FNV-1a). Android needs an int. */
export function numericId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 1) || 1;
}

function signature(r: UpcomingReminder): string {
  return [r.title, r.body, r.fireAt, r.url].join('\u001f');
}

function extraOf(n: StoredLocalNotification): LocalNotificationExtra | null {
  const raw = n.extra;
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as LocalNotificationExtra;
    } catch {
      return null;
    }
  }
  return raw;
}

function isReminder(value: unknown): value is UpcomingReminder {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'string' && typeof r.title === 'string' && typeof r.fireAt === 'string';
}

/** Our notifications that are still waiting to fire. */
async function scheduledByUs(): Promise<Map<number, LocalNotificationExtra>> {
  const ln = plugins().LocalNotifications;
  const mine = new Map<number, LocalNotificationExtra>();
  if (!ln) return mine;
  let list: StoredLocalNotification[] = [];
  try {
    // getAll({ state }) excludes ones that have already been delivered; older plugin versions only have getPending.
    const res = typeof ln.getAll === 'function' ? await ln.getAll({ state: 'SCHEDULED' }) : await ln.getPending();
    list = res?.notifications ?? [];
  } catch {
    const res = await ln.getPending();
    list = res?.notifications ?? [];
  }
  for (const n of list) {
    const extra = extraOf(n);
    if (extra?.homewick === true && typeof n.id === 'number') mine.set(n.id, extra);
  }
  return mine;
}

async function cancelIds(ids: number[]): Promise<void> {
  if (!ids.length) return;
  await plugins().LocalNotifications?.cancel({ notifications: ids.map((id) => ({ id })) });
}

/** Reminders that have already fired stay in the phone's notification list until dismissed: take those down too. */
async function removeShown(): Promise<void> {
  const ln = plugins().LocalNotifications;
  if (!ln) return;
  try {
    if (typeof ln.getAll === 'function') {
      const res = await ln.getAll({ state: 'TRIGGERED' });
      await cancelIds((res?.notifications ?? []).filter((n) => extraOf(n)?.homewick === true && typeof n.id === 'number').map((n) => n.id));
    }
  } catch (err) {
    warn('could not take down shown reminders', err);
  }
  try {
    // Everything this app has on screen is Homewick's, and the list above may not carry our mark.
    await ln.removeAllDeliveredNotifications?.();
  } catch (err) {
    warn('could not take down shown reminders', err);
  }
}

/** Forget every reminder we scheduled or showed (signed out, a new role, or switching to another Homewick). */
export async function cancelAllReminders(): Promise<void> {
  era++;
  try {
    const mine = await scheduledByUs();
    await cancelIds([...mine.keys()]);
  } catch (err) {
    warn('could not cancel reminders', err);
  }
  await removeShown();
}

/** Where notification permission stands, without prompting. */
export async function notificationPermission(): Promise<'granted' | 'denied' | 'prompt'> {
  try {
    const ln = plugins().LocalNotifications;
    if (!ln) return 'denied';
    const { display } = await ln.checkPermissions();
    return display === 'granted' ? 'granted' : display === 'denied' ? 'denied' : 'prompt';
  } catch {
    return 'denied';
  }
}

/** Show Android's notification permission prompt (Android 13+). Resolves true when allowed. */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    const ln = plugins().LocalNotifications;
    if (!ln) return false;
    await prefSet(PREF.notificationsAsked, '1');
    const { display } = await ln.requestPermissions();
    if (display === 'granted') void syncReminders();
    return display === 'granted';
  } catch (err) {
    warn('notification permission request failed', err);
    return false;
  }
}

/** Ask once, automatically, the first time there is something to remind about. Afterwards only on request. */
async function ensurePermission(): Promise<boolean> {
  const state = await notificationPermission();
  if (state === 'granted') return true;
  if (state === 'denied') return false;
  if ((await prefGet(PREF.notificationsAsked)) === '1') return false;
  return requestNotificationPermission();
}

async function ensureChannel(): Promise<void> {
  if (channelReady) return;
  const ln = plugins().LocalNotifications;
  if (typeof ln?.createChannel !== 'function') return;
  try {
    await ln.createChannel({
      id: CHANNEL_ID,
      name: 'Reminders',
      description: 'Events, bin days and chores',
      importance: 4,
      visibility: 0,
      lights: true,
      vibration: true,
    });
    channelReady = true;
  } catch (err) {
    warn('could not create the reminders channel', err);
  }
}

/** Exact alarms can be switched off by the user on Android 12+; never bounce them to system settings for it. */
async function exactAlarmsAllowed(): Promise<boolean> {
  try {
    const ln = plugins().LocalNotifications;
    if (typeof ln?.checkExactNotificationSetting !== 'function') return true;
    const { exact_alarm } = await ln.checkExactNotificationSetting();
    return exact_alarm === 'granted';
  } catch {
    return false;
  }
}

async function runSync(): Promise<void> {
  const ln = plugins().LocalNotifications;
  if (!ln) return;
  const startedIn = era;

  const res = await quietApi<unknown>('GET', `/api/notifications/upcoming?hours=${HOURS_AHEAD}`);
  if (!res.ok) {
    // Signed out on this phone: its reminders must stop. Anything else (offline, server restarting): keep what we have.
    if (res.status === 401 || res.status === 403) await cancelAllReminders();
    return;
  }
  // A saved copy from the service worker is not the server's word on who is signed in: the same as no answer.
  if (res.saved) return;
  lastSyncAt = Date.now();

  const now = Date.now();
  const wanted = new Map<number, LocalNotificationInput>();
  const list = Array.isArray(res.data) ? res.data.filter(isReminder) : [];
  // Sorted so that the (astronomically unlikely) id collision resolves the same way every time.
  for (const r of [...list].sort((a, b) => a.id.localeCompare(b.id))) {
    const at = new Date(r.fireAt).getTime();
    if (!Number.isFinite(at)) continue;
    let id = numericId(r.id);
    while (wanted.has(id) && wanted.get(id)?.extra?.rid !== r.id) id = id >= 0x7fffffff ? 1 : id + 1;
    wanted.set(id, {
      id,
      title: r.title,
      body: r.body ?? '',
      ...(r.body && r.body.length > 60 ? { largeBody: r.body } : {}),
      schedule: { at: new Date(at).toISOString(), allowWhileIdle: true },
      extra: { homewick: true, rid: r.id, url: typeof r.url === 'string' ? r.url : '/', sig: signature(r) },
      channelId: CHANNEL_ID,
      smallIcon: SMALL_ICON,
      iconColor: ICON_COLOR,
      autoCancel: true,
    });
  }

  const current = await scheduledByUs();

  // 1. Cancel what the server no longer lists (event deleted, reminder switched off, already handled elsewhere…).
  await cancelIds([...current.keys()].filter((id) => !wanted.has(id)));

  // 2. Schedule what is new or has changed. Untouched ones are left alone so nothing flickers.
  const fresh = [...wanted.values()].filter((n) => {
    const at = new Date(n.schedule?.at ?? 0).getTime();
    if (at <= now + PAST_GRACE_MS) return false;
    return current.get(n.id)?.sig !== n.extra?.sig;
  });
  if (!fresh.length) return;
  if (!(await ensurePermission())) return;

  await ensureChannel();
  const exact = await exactAlarmsAllowed();
  if (startedIn !== era) return;
  await ln.schedule({ notifications: exact ? fresh : fresh.map((n) => ({ ...n, isExactNotification: false })) });
  // Cancelled while they were being set.
  if (startedIn !== era) await cancelIds(fresh.map((n) => n.id));
}

/**
 * Bring the phone's scheduled reminders in line with the server. Safe to call
 * as often as you like: overlapping calls collapse into one follow-up run.
 */
export async function syncReminders(): Promise<void> {
  if (running) {
    queued = true;
    return;
  }
  running = true;
  try {
    do {
      queued = false;
      await runSync();
    } while (queued);
  } catch (err) {
    warn('reminder sync failed', err);
  } finally {
    running = false;
  }
}

/** Open the reminder's page when its notification is tapped (also when the tap launched the app). */
export function listenForReminderTaps(open: (url: string) => void): void {
  const ln = plugins().LocalNotifications;
  if (!ln) return;
  void Promise.resolve(
    ln.addListener('localNotificationActionPerformed', (action) => {
      try {
        const extra = action?.notification ? extraOf(action.notification) : null;
        if (extra?.homewick && typeof extra.url === 'string' && extra.url) open(extra.url);
      } catch (err) {
        warn('could not open the tapped reminder', err);
      }
    }),
  ).catch((err) => warn('could not listen for reminder taps', err));
}
