/**
 * Location reporting through the phone's own location service.
 *
 * Only runs while the signed-in member has location sharing on and not paused
 * (`GET /api/location/prefs` → `sharing`, `pausedUntil`). It uses the Capacitor Geolocation
 * plugin rather than `navigator.geolocation`, so it also works when Homewick is
 * reached over plain http on the home network (where browsers refuse to give a
 * web page the location at all).
 *
 * The web app has its own reporter (features/location/LocationReporter) that
 * may be running in the same page. To avoid telling the server twice:
 *  - `window.__homewickNativeLocation` is set to true while this reporter is
 *    available, so the web reporter can choose to stand down, and
 *  - this reporter watches for the web reporter's own POSTs to /api/location
 *    and stays quiet while those are flowing.
 * Every post carries the fix's own `recordedAt`, so a duplicate is harmless.
 */
import type { LocationPrefs, LocationUpdate } from '@homewick/shared';
import { PREF, plugins, prefGet, prefSet, quietApi, warn, type NativePosition } from './capacitor';

/* Same throttle as the web reporter. */
const MIN_INTERVAL_MS = 2 * 60_000;
const MIN_MOVE_M = 150;
const FLOOR_INTERVAL_MS = 20_000;
const MAX_ACCURACY_M = 1_500;
/** Stand down while the web reporter has posted this recently. */
const WEB_REPORTER_QUIET_MS = MIN_INTERVAL_MS + 45_000;

let watchId: string | null = null;
let starting = false;
/** What was last asked for: a watch that is still being set up when the answer changes is taken down again. */
let wanted = false;
/** Looks again when a pause is due to end. */
let resumeTimer: number | undefined;
let sending = false;
let last: { latitude: number; longitude: number; at: number } | null = null;
let lastWebReportAt = 0;
/** performance.now() of our own posts, to tell them apart from the web reporter's. */
const ownPosts: number[] = [];

function distanceM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function toUpdate(pos: NativePosition): LocationUpdate {
  const recorded = Number.isFinite(pos.timestamp) && pos.timestamp > 0 ? Math.min(pos.timestamp, Date.now()) : Date.now();
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    ...(Number.isFinite(pos.coords.accuracy) ? { accuracyM: Math.max(0, Math.round(pos.coords.accuracy)) } : {}),
    recordedAt: new Date(recorded).toISOString(),
  };
}

function report(pos: NativePosition | null, force = false): void {
  if (!pos?.coords || sending) return;
  const { latitude, longitude, accuracy } = pos.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  if (Number.isFinite(accuracy) && accuracy > MAX_ACCURACY_M) return;

  const now = Date.now();
  // The web reporter is doing the job in this page: leave it to it.
  if (now - lastWebReportAt < (force ? FLOOR_INTERVAL_MS : WEB_REPORTER_QUIET_MS)) return;
  if (last) {
    const since = now - last.at;
    if (since < FLOOR_INTERVAL_MS) return;
    if (!force && since < MIN_INTERVAL_MS && distanceM(last, pos.coords) < MIN_MOVE_M) return;
  }

  const previous = last;
  last = { latitude, longitude, at: now };
  sending = true;
  ownPosts.push(performance.now());
  if (ownPosts.length > 20) ownPosts.shift();
  quietApi<unknown>('POST', '/api/location', toUpdate(pos))
    .then((res) => {
      // Offline or the server hiccuped: forget this attempt so the next fix is sent.
      if (!res.ok) last = previous;
    })
    .finally(() => {
      sending = false;
    });
}

/** Notice POSTs to /api/location that this module did not make — i.e. the web reporter's. */
function watchForWebReporter(): void {
  try {
    if (typeof PerformanceObserver === 'undefined') return;
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        let path = '';
        try {
          path = new URL(entry.name, window.location.origin).pathname;
        } catch {
          continue;
        }
        if (path !== '/api/location') continue;
        const mine = ownPosts.findIndex((t) => Math.abs(t - entry.startTime) < 400);
        if (mine >= 0) ownPosts.splice(mine, 1);
        else lastWebReportAt = Date.now();
      }
    });
    observer.observe({ type: 'resource', buffered: false });
  } catch (err) {
    warn('could not watch for the web location reporter', err);
  }
}

/**
 * Is this phone allowed to read its location? Sharing is the member's own opt-in, so the bridge
 * asks Android for the permission itself: once automatically, and again whenever the member
 * deliberately switches sharing on. A hard "Don't allow" is respected until changed in Android's settings.
 */
async function ensurePermission(deliberate: boolean): Promise<boolean> {
  const geo = plugins().Geolocation;
  if (!geo) return false;
  const granted = (s: { location: string; coarseLocation: string }) => s.location === 'granted' || s.coarseLocation === 'granted';
  let status = await geo.checkPermissions();
  if (granted(status)) return true;
  if (status.location === 'denied' && status.coarseLocation === 'denied') return false;
  if (!deliberate && (await prefGet(PREF.locationAsked)) === '1') return false;
  await prefSet(PREF.locationAsked, '1');
  status = await geo.requestPermissions({ permissions: ['location', 'coarseLocation'] });
  return granted(status);
}

async function start(deliberate: boolean): Promise<void> {
  const geo = plugins().Geolocation;
  if (!geo || watchId !== null || starting) return;
  starting = true;
  try {
    if (!(await ensurePermission(deliberate))) return;
    const id = await geo.watchPosition(
      { enableHighAccuracy: true, maximumAge: 60_000, timeout: 120_000, interval: 30_000, minimumUpdateInterval: FLOOR_INTERVAL_MS },
      (position, err) => {
        if (err) {
          warn('location watch error', err);
          return;
        }
        report(position);
      },
    );
    watchId = typeof id === 'string' ? id : null;
    if (!wanted) await stop();
  } catch (err) {
    warn('could not start watching the location', err);
  } finally {
    starting = false;
  }
}

async function stop(): Promise<void> {
  const id = watchId;
  watchId = null;
  last = null;
  if (id === null) return;
  try {
    await plugins().Geolocation?.clearWatch({ id });
  } catch (err) {
    warn('could not stop watching the location', err);
  }
}

/**
 * Start or stop reporting to match the member's choice. `deliberate` = the member has just
 * flipped the switch themselves, which is a fair moment to show Android's permission prompt again.
 */
export async function applyLocationSharing(sharing: boolean, deliberate = false): Promise<void> {
  wanted = sharing;
  try {
    if (sharing) await start(deliberate);
    else await stop();
  } catch (err) {
    warn('location sharing update failed', err);
  }
}

/** Is the member's position wanted now? Not while sharing is off or paused. */
export function sharingNow(prefs: Partial<LocationPrefs> | undefined, now = Date.now()): boolean {
  return prefs?.sharing === true && !(prefs.pausedUntil && Date.parse(prefs.pausedUntil) > now);
}

/** Follow the member's preferences, and look again when a pause is due to end. */
export async function applyLocationPrefs(prefs: Partial<LocationPrefs> | undefined, deliberate = false): Promise<void> {
  window.clearTimeout(resumeTimer);
  const left = prefs?.sharing && prefs.pausedUntil ? Date.parse(prefs.pausedUntil) - Date.now() : 0;
  if (left > 0) resumeTimer = window.setTimeout(() => void refreshLocationSharing(), left + 1_000);
  await applyLocationSharing(sharingNow(prefs), deliberate);
}

/** Ask the server whether the signed-in member shares their location, then start or stop accordingly. */
export async function refreshLocationSharing(): Promise<void> {
  if (!plugins().Geolocation) return;
  const res = await quietApi<LocationPrefs>('GET', '/api/location/prefs');
  if (res.ok) await applyLocationPrefs(res.data);
  else if (res.status === 401 || res.status === 403) await stop();
  // Any other failure (offline, route not there): leave things as they are.
}

/** Coming back to the app: say where we are straight away rather than waiting for the next change. */
export async function reportLocationNow(): Promise<void> {
  const geo = plugins().Geolocation;
  if (!geo || watchId === null) return;
  try {
    report(await geo.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 30_000, timeout: 30_000 }), true);
  } catch (err) {
    warn('could not get the current location', err);
  }
}

/** Set up the native reporter. Returns false when the Geolocation plugin is not there. */
export function initLocation(): boolean {
  if (!plugins().Geolocation) return false;
  watchForWebReporter();
  return true;
}
