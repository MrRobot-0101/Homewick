/**
 * Appearance: which palette (`data-palette`) and light or dark (`data-theme`) the app uses on this device.
 *
 * Each attribute is resolved on its own, first level that has chosen wins:
 *   1. this device only (localStorage: `homewick-palette`, `homewick-theme`),
 *   2. the signed-in member (`MemberPrefs.appearance`, follows them to every device),
 *   3. the household default (`HouseholdSettings.appearance`, admins choose it),
 *   4. the install default (Woodland, following the device's light or dark setting).
 * A wall display ignores all of these and pins its own look (features/display/kiosk.ts).
 *
 * The result is cached in `homewick-appearance` and applied by a small script in index.html before the
 * first paint, so there is no flash of the wrong colours. Other tabs follow through the storage event.
 * Keys saved before 0.8.7 began `hearth-`; index.html renames them once, before anything reads them.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_PALETTE,
  PALETTES,
  isPaletteId,
  isSchemeChoice,
  resolveAppearance,
  type AppearanceChoice,
  type HouseholdAppearance,
  type MemberPrefs,
  type PaletteId,
  type Scheme,
  type SchemeChoice,
} from '@homewick/shared';
import { api } from './api';
import { useAuth } from './auth';
import { useSettings } from './hooks';

const SCHEME_KEY = 'homewick-theme';
const PALETTE_KEY = 'homewick-palette';
const CACHE_KEY = 'homewick-appearance';

export const INSTALL_DEFAULT: HouseholdAppearance = { palette: DEFAULT_PALETTE, scheme: 'system' };

export type AppearanceLevel = 'device' | 'member' | 'household' | 'install';

interface Levels {
  member: AppearanceChoice | null;
  household: HouseholdAppearance | null;
}

interface Cache {
  palette: PaletteId;
  scheme: SchemeChoice;
  levels?: Levels;
  /** Set on a wall display: the look is the display's own, so the device keys are ignored. */
  display?: boolean;
}

export interface AppearanceState {
  /** What is showing now. */
  palette: PaletteId;
  scheme: SchemeChoice;
  /** `scheme` with "system" worked out. */
  effective: Scheme;
  /** Where each attribute came from. */
  paletteFrom: AppearanceLevel;
  schemeFrom: AppearanceLevel;
  device: AppearanceChoice;
  member: AppearanceChoice | null;
  household: HouseholdAppearance | null;
  /** A wall display has taken over this page's look. */
  pinned: boolean;
}

/* ───────── Storage (never throws: private mode and full storage just lose the choice) ───────── */

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function readCache(): Cache | null {
  try {
    const c = JSON.parse(read(CACHE_KEY) ?? 'null') as Cache | null;
    return c && isPaletteId(c.palette) && isSchemeChoice(c.scheme) ? c : null;
  } catch {
    return null;
  }
}

/** This device's own choice. "auto", stored by older versions, means "no choice": follow the account. */
export function getDeviceChoice(): AppearanceChoice {
  const palette = read(PALETTE_KEY);
  const scheme = read(SCHEME_KEY);
  return { palette: isPaletteId(palette) ? palette : null, scheme: isSchemeChoice(scheme) ? scheme : null };
}

/* ───────── State ───────── */

/**
 * Before the server has answered: the cached levels, else (first start of this version) a guess from the
 * cached sign-in status: a household that existed before palettes keeps Classic. Same rule as index.html.
 */
function startingLevels(): Levels {
  const c = readCache();
  if (c?.levels && !c.display) return c.levels;
  try {
    const status = JSON.parse(read('homewick-auth-status') ?? 'null') as { appearance?: HouseholdAppearance } | null;
    if (status) return { member: null, household: status.appearance ?? { palette: 'classic', scheme: 'system' } };
  } catch {
    /* fall through */
  }
  return { member: null, household: null };
}

let levels: Levels = startingLevels();
let pin: { palette: PaletteId; scheme: Scheme; persist: boolean } | null = null;
const listeners = new Set<() => void>();

const systemDark = (): boolean => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches === true;

function compute(): AppearanceState {
  const device = getDeviceChoice();
  if (pin) {
    return { palette: pin.palette, scheme: pin.scheme, effective: pin.scheme, paletteFrom: 'install', schemeFrom: 'install', device, member: levels.member, household: levels.household, pinned: true };
  }
  const chain: [AppearanceLevel, Partial<AppearanceChoice> | null][] = [
    ['device', device],
    ['member', levels.member],
    ['household', levels.household],
    ['install', INSTALL_DEFAULT],
  ];
  const r = resolveAppearance(
    chain.map(([, l]) => l),
    INSTALL_DEFAULT,
  );
  const from = (key: keyof AppearanceChoice, valid: (v: unknown) => boolean): AppearanceLevel => chain.find(([, l]) => valid(l?.[key]))?.[0] ?? 'install';
  return {
    palette: r.palette,
    scheme: r.scheme,
    effective: r.scheme === 'system' ? (systemDark() ? 'dark' : 'light') : r.scheme,
    paletteFrom: from('palette', isPaletteId),
    schemeFrom: from('scheme', isSchemeChoice),
    device,
    member: levels.member,
    household: levels.household,
    pinned: false,
  };
}

let state: AppearanceState = compute();

/** Puts the current look on <html>, the browser's theme colour and the cache. */
export function applyAppearance(): void {
  state = compute();
  const root = document.documentElement;
  if (root.dataset.palette !== state.palette) root.dataset.palette = state.palette;
  if (root.dataset.theme !== state.effective) root.dataset.theme = state.effective;
  const bg = PALETTES[state.palette][state.effective].bg;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    if (m.content !== bg) m.content = bg;
  });
  if (!pin) write(CACHE_KEY, JSON.stringify({ palette: state.palette, scheme: state.scheme, levels } satisfies Cache));
  else if (pin.persist) write(CACHE_KEY, JSON.stringify({ palette: pin.palette, scheme: pin.scheme, display: true } satisfies Cache));
  listeners.forEach((l) => l());
}

/** Change this device's own choice; null clears it (the account's choice applies again). */
export function setDeviceChoice(patch: Partial<AppearanceChoice>): void {
  if ('palette' in patch) write(PALETTE_KEY, patch.palette ?? null);
  if ('scheme' in patch) write(SCHEME_KEY, patch.scheme ?? null);
  applyAppearance();
}

/** The member's and household's choices, as the server last said. */
export function setServerAppearance(next: Partial<Levels>): void {
  const merged = { ...levels, ...next };
  if (JSON.stringify(merged) === JSON.stringify(levels)) return;
  levels = merged;
  applyAppearance();
}

/**
 * A wall display shows its own look whatever this device would choose. `persist` (a real display, not
 * an admin's preview) also caches it, so the display's next reload starts in the right colours.
 */
export function pinAppearance(look: { palette: PaletteId; scheme: Scheme; persist?: boolean } | null): void {
  pin = look ? { ...look, persist: look.persist ?? false } : null;
  applyAppearance();
}

export function getAppearance(): AppearanceState {
  return state;
}

export function subscribeAppearance(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The current look, re-rendering when it changes. */
export function useAppearance(): AppearanceState {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}

export function initTheme(): void {
  applyAppearance();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyAppearance());
  // Another tab changed this device's choice, or heard something new from the server.
  window.addEventListener('storage', (e) => {
    if (e.key === CACHE_KEY) {
      const c = readCache();
      if (c?.levels && !c.display) levels = c.levels;
      if (!pin) applyAppearance();
    } else if (e.key === SCHEME_KEY || e.key === PALETTE_KEY || e.key === null) {
      applyAppearance();
    }
  });
}

/* ───────── Keeping the server's levels up to date ───────── */

/** The same query the navigation uses for the member's preferences. */
export const prefsQueryKey = (memberId: string | null) => ['settings', 'prefs', memberId] as const;

/** Feeds the household's and the signed-in member's choices into the resolver. Mount once, inside the auth provider. */
export function useAppearanceSync(): void {
  const { status, me, isDisplay } = useAuth();
  // Only once signed in. Before that the server refuses, and an answer that says so also clears whatever else is being
  // loaded (lib/auth): an invite link whose details came a moment later stayed on "Loading…" for good.
  const settings = useSettings({ enabled: Boolean(status.session) });
  const prefs = useQuery({
    queryKey: prefsQueryKey(me?.id ?? null),
    queryFn: () => api.get<MemberPrefs>('/api/me/prefs'),
    staleTime: 5 * 60_000,
    enabled: Boolean(me) && !isDisplay,
  }).data;
  const household = settings?.appearance ?? status.appearance ?? null;
  // Signed out or a display: no member level. Signed in but not loaded yet: keep what we had.
  const member = !me || isDisplay ? null : (prefs?.appearance ?? undefined);
  const key = JSON.stringify([household, member ?? null, member === undefined]);
  useEffect(() => {
    setServerAppearance(member === undefined ? { household } : { household, member });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
