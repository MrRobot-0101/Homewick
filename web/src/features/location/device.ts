/**
 * This device's side of location sharing: browser geolocation, its permission
 * state, and turning a browser position into the API's `LocationUpdate`.
 *
 * Browsers only hand out positions on secure origins (https, or localhost) and
 * only while the page is open.
 */
import { useEffect, useState } from 'react';
import type { LocationUpdate } from '@homewick/shared';

/** "unsupported" = no geolocation here at all (old browser, or not a secure origin). */
export type DevicePermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

const GRANTED_FLAG = 'homewick.location.granted';
const CHANGE_EVENT = 'homewick:location-permission';

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
}

/** True inside the Capacitor Android shell. */
export function isNativeShell(): boolean {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export function geolocationAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'geolocation' in navigator && (window.isSecureContext || isNativeShell());
}

function readFlag(): boolean {
  try {
    return localStorage.getItem(GRANTED_FLAG) === '1';
  } catch {
    return false;
  }
}

/**
 * Remember (per device) whether a position was ever handed over. Used where
 * the Permissions API is missing — older Safari, Android WebView — so the
 * background reporter can tell "already allowed" from "would have to ask".
 */
export function rememberPermission(granted: boolean): void {
  try {
    if (granted) localStorage.setItem(GRANTED_FLAG, '1');
    else localStorage.removeItem(GRANTED_FLAG);
  } catch {
    /* private mode: nothing to remember */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

async function permissionStatus(): Promise<PermissionStatus | null> {
  try {
    if (!navigator.permissions?.query) return null;
    return await navigator.permissions.query({ name: 'geolocation' });
  } catch {
    return null;
  }
}

/** Where this device stands, without ever showing a permission prompt. */
export async function queryDevicePermission(): Promise<DevicePermission> {
  if (!geolocationAvailable()) return 'unsupported';
  const status = await permissionStatus();
  if (status) return status.state;
  return readFlag() ? 'granted' : 'prompt';
}

/** Live permission state for this device (null while it is being worked out). */
export function useDevicePermission(): DevicePermission | null {
  const [state, setState] = useState<DevicePermission | null>(null);
  useEffect(() => {
    let cancelled = false;
    let status: PermissionStatus | null = null;
    const refresh = () => {
      queryDevicePermission().then((s) => {
        if (!cancelled) setState(s);
      });
    };
    refresh();
    permissionStatus().then((s) => {
      if (cancelled || !s) return;
      status = s;
      s.addEventListener('change', refresh);
    });
    window.addEventListener(CHANGE_EVENT, refresh);
    return () => {
      cancelled = true;
      status?.removeEventListener('change', refresh);
      window.removeEventListener(CHANGE_EVENT, refresh);
    };
  }, []);
  return state;
}

export type PositionFailure = 'denied' | 'unavailable' | 'unsupported';

export class PositionError extends Error {
  constructor(public reason: PositionFailure) {
    super(reason);
  }
}

/**
 * Ask the browser where we are. This is the ONLY call that may show the
 * permission prompt, so use it from a deliberate tap — never in the background.
 */
export function currentPosition(options: PositionOptions = {}): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!geolocationAvailable()) {
      reject(new PositionError('unsupported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        rememberPermission(true);
        resolve(pos);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          rememberPermission(false);
          reject(new PositionError('denied'));
        } else {
          reject(new PositionError('unavailable'));
        }
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000, ...options },
    );
  });
}

/** The server throws away anything vaguer than this. */
export const MAX_ACCURACY_M = 1_500;

export function toLocationUpdate(pos: GeolocationPosition): LocationUpdate {
  const recorded = Number.isFinite(pos.timestamp) && pos.timestamp > 0 ? Math.min(pos.timestamp, Date.now()) : Date.now();
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    ...(Number.isFinite(pos.coords.accuracy) ? { accuracyM: Math.max(0, Math.round(pos.coords.accuracy)) } : {}),
    recordedAt: new Date(recorded).toISOString(),
  };
}

/** Great-circle distance in metres. */
export function distanceM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}
