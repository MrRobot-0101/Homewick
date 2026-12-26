import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { MapPin } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { sendLocation, useLocationPrefs, useNow } from './data';
import './location.css';
import { distanceM, geolocationAvailable, rememberPermission, toLocationUpdate, useDevicePermission } from './device';

/** Send at most this often while standing still… */
const MIN_INTERVAL_MS = 2 * 60_000;
/** …or sooner after moving this far… */
const MIN_MOVE_M = 150;
/** …but never more often than this, however fast we are moving. */
const FLOOR_INTERVAL_MS = 20_000;
/** The server throws away anything vaguer than this, so do not bother sending it. */
const MAX_ACCURACY_M = 1_500;

/** Whether the signed-in member is sharing their location now: on, paused, or off. */
function useSharingState() {
  const { me } = useAuth();
  const prefs = useLocationPrefs(Boolean(me));
  const now = useNow(60_000);
  const pausedUntil = prefs.data?.pausedUntil ? Date.parse(prefs.data.pausedUntil) : 0;
  const state: 'off' | 'paused' | 'on' = !me || !prefs.data?.sharing ? 'off' : pausedUntil > now ? 'paused' : 'on';
  return state;
}

/**
 * The "you are sharing" sign, in the top bar (phones) and beside the bell in the sidebar (wider screens), so it
 * never sits over the page. A location pin with a green dot while sharing (amber while paused); it links to the
 * sharing settings and says what it means to screen readers and on hover.
 */
export function LocationIndicator({ variant = 'icon' }: { variant?: 'icon' | 'label' }) {
  const state = useSharingState();
  if (state === 'off') return null;
  const label = state === 'paused' ? 'Location sharing is paused — open sharing settings' : 'You are sharing your location — open sharing settings';
  const words = state === 'paused' ? 'Location paused' : 'Sharing location';
  if (variant === 'label') {
    return (
      <Link to="/settings/location" className={clsx('loc-chip', state === 'paused' && 'is-paused')} aria-label={label}>
        <span className="loc-indicator__dot" aria-hidden />
        {words}
      </Link>
    );
  }
  return (
    <Link to="/settings/location" className={clsx('h-iconbtn loc-indicator', state === 'paused' && 'is-paused')} aria-label={label} title={words}>
      <MapPin size={20} aria-hidden />
      <span className="loc-indicator__dot" aria-hidden />
    </Link>
  );
}

/**
 * Reports this device's position while the signed-in member's sharing is on
 * (the sign that they are sharing is LocationIndicator). While sharing is on
 * AND this device has already been allowed to use its location, watches the
 * position and reports it to the server — throttled to roughly every two
 * minutes or every 150 m, plus once whenever the app comes back into view.
 *
 * It never asks for permission itself (that only happens from the switch in
 * Settings), and it stops the moment sharing is switched off. The same code
 * runs inside the Android shell; the native app may add background reporting
 * on top.
 */
export function LocationReporter() {
  const { me } = useAuth();
  const permission = useDevicePermission();
  const state = useSharingState();
  const active = Boolean(me) && state === 'on' && permission === 'granted';

  useEffect(() => {
    if (!active || !geolocationAvailable()) return;

    let stopped = false;
    let sending = false;
    let last: { latitude: number; longitude: number; at: number } | null = null;

    const report = (pos: GeolocationPosition, force = false) => {
      if (stopped || sending) return;
      if (Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy > MAX_ACCURACY_M) return;
      const now = Date.now();
      if (last) {
        const since = now - last.at;
        if (since < FLOOR_INTERVAL_MS) return;
        const moved = distanceM(last, pos.coords);
        if (!force && since < MIN_INTERVAL_MS && moved < MIN_MOVE_M) return;
      }
      const previous = last;
      last = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, at: now };
      sending = true;
      sendLocation({ ...toLocationUpdate(pos), forMember: me?.id })
        .catch(() => {
          // Offline or the server hiccuped: forget this attempt so the next fix is sent.
          last = previous;
        })
        .finally(() => {
          sending = false;
        });
    };

    const onError = (err: GeolocationPositionError) => {
      // Permission withdrawn in the browser's settings: stand down until it is given again in Settings.
      if (err.code === err.PERMISSION_DENIED) rememberPermission(false);
    };

    const watchId = navigator.geolocation.watchPosition((pos) => report(pos), onError, {
      enableHighAccuracy: true,
      maximumAge: 60_000,
      timeout: 120_000,
    });

    // Coming back to the app: say where we are straight away rather than waiting for the next change.
    const onFocus = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      navigator.geolocation.getCurrentPosition((pos) => report(pos, true), onError, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 30_000 });
    };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);

    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, [active, me?.id]);

  return null;
}
