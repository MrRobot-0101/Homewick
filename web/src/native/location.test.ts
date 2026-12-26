import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The Android app's position watch follows the member's sharing choice, pauses included. */

const geo = vi.hoisted(() => ({
  checkPermissions: async () => ({ location: 'granted', coarseLocation: 'granted' }),
  requestPermissions: async () => ({ location: 'granted', coarseLocation: 'granted' }),
  watchPosition: vi.fn(async () => 'w1'),
  clearWatch: vi.fn(async () => undefined),
  getCurrentPosition: vi.fn(),
}));
const server = vi.hoisted(() => ({ prefs: {} as Record<string, unknown> }));
vi.mock('./capacitor', () => ({
  PREF: { locationAsked: 'asked' },
  plugins: () => ({ Geolocation: geo }),
  prefGet: async () => null,
  prefSet: async () => undefined,
  quietApi: async () => ({ ok: true, status: 200, data: server.prefs }),
  warn: () => undefined,
}));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: new Date('2026-07-01T10:00:00Z') });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  geo.watchPosition.mockClear();
  geo.clearWatch.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('stops watching while sharing is paused, and starts again when the pause ends', async () => {
  const { refreshLocationSharing } = await import('./location');
  server.prefs = { sharing: true };
  await refreshLocationSharing();
  expect(geo.watchPosition).toHaveBeenCalledTimes(1);

  server.prefs = { sharing: true, pausedUntil: '2026-07-01T18:00:00Z' };
  await refreshLocationSharing();
  expect(geo.clearWatch).toHaveBeenCalledTimes(1);
  await refreshLocationSharing();
  expect(geo.watchPosition).toHaveBeenCalledTimes(1);

  server.prefs = { sharing: true, pausedUntil: null };
  await vi.advanceTimersByTimeAsync(8 * 60 * 60_000 + 2_000);
  expect(geo.watchPosition).toHaveBeenCalledTimes(2);
});
