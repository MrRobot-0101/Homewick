/**
 * Signed-in devices and wall displays.
 *
 * - `describeDevice` turns a user agent into "Chrome on Android" for Settings → Devices.
 * - `displayAccess(req)` tells a route which wall display is asking and what it may do
 *   (null for members' phones and browsers). See "Sign-in, step-up and wall displays" in docs/ARCHITECTURE.md.
 * - `settingsForViewer` is what `GET /api/settings` returns: a display gets its own panels and pinned
 *   lists, the areas it may not use listed as switched off, and nothing private (location, keys).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { areasForPlace, cleanDisplaySeasonal, cleanSeasonal, DEFAULT_PALETTE, DISPLAY_PLACES, isPaletteId, planPanels, type DeviceSession, type DisplayDeviceConfig, type DisplayInfo, type DisplayLayout, type DisplayPlace, type DisplaySettings, type HouseholdSettings, type ID, type ModuleKey, type PaletteId } from '@homewick/shared';
import { dayDates, layoutNow, layoutPlan, readLayouts, type DayDates } from './layouts.js';
import { cleanModuleKeys, MODULE_KEYS } from './modules.js';
import { cleanDisplayPanels, sanitiseSettings } from './settings.js';
import { entitled } from './licensing/index.js';

/* ───────────────────────────── Device names ───────────────────────────── */

/** "Chrome on Android", "Safari on iPhone", "Homewick app on Android", "Firefox on Windows". */
export function describeDevice(userAgent: string): { kind: DeviceSession['kind']; device: string } {
  const ua = userAgent || '';
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /CrOS/.test(ua)
          ? 'Chromebook'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Mac OS X|Macintosh/.test(ua)
              ? 'Mac'
              : /Linux/.test(ua)
                ? 'Linux'
                : '';
  // The Android app is a web view ("; wv)" in its user agent).
  if (/Android/.test(ua) && /; wv\)/.test(ua)) return { kind: 'app', device: 'Homewick app on Android' };
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser\//.test(ua)
      ? 'Samsung Internet'
      : /OPR\/|Opera/.test(ua)
        ? 'Opera'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : '';
  const mobile = /Mobile|iPhone|Android/.test(ua) && !/iPad/.test(ua);
  const device = browser && os ? `${browser} on ${os}` : browser || os || 'Unknown device';
  return { kind: mobile ? 'phone' : 'browser', device };
}

/* ───────────────────────────── Display configuration ───────────────────────────── */

export const DEFAULT_DISPLAY_CONFIG: DisplayDeviceConfig = { panels: null, layoutId: null, pinnedListIds: null, areas: null, place: null, allowTicks: true, allowStepUp: true, palette: null, theme: null };

/** A stored place this version does not know (from a newer one, say) is read as the one that allows least. */
const cleanPlace = (v: unknown): DisplayPlace | null => (v === null || v === undefined ? null : ((DISPLAY_PLACES as readonly unknown[]).includes(v) ? (v as DisplayPlace) : 'hallway'));

const DISPLAY_THEMES: readonly DisplaySettings['theme'][] = ['auto', 'light', 'dark'];
const isDisplayTheme = (v: unknown): v is DisplaySettings['theme'] => (DISPLAY_THEMES as readonly unknown[]).includes(v);

/** A stored (or sent) display configuration, cleaned: unknown panels and areas dropped, defaults filled in. */
export function cleanDisplayConfig(value: unknown, base: DisplayDeviceConfig = DEFAULT_DISPLAY_CONFIG): DisplayDeviceConfig {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof DisplayDeviceConfig, unknown>>;
  const pick = <K extends keyof DisplayDeviceConfig>(k: K): boolean => Object.prototype.hasOwnProperty.call(v, k);
  // A list of areas chosen by hand and a place are two answers to one question: the one just given replaces the other.
  const chosen = pick('areas') && v.areas !== null;
  const seasonal = pick('seasonal') ? cleanDisplaySeasonal(v.seasonal) : (base.seasonal ?? null);
  const place = chosen ? null : pick('place') ? cleanPlace(v.place) : (base.place ?? null);
  return {
    panels: pick('panels') ? (v.panels === null ? null : cleanDisplayPanels(v.panels)) : base.panels,
    // A saved layout's id (checked when the plan is worked out: a removed layout means the household default).
    layoutId: pick('layoutId') ? (typeof v.layoutId === 'string' && v.layoutId.length > 0 && v.layoutId.length <= 40 ? v.layoutId : null) : (base.layoutId ?? null),
    pinnedListIds: pick('pinnedListIds')
      ? v.pinnedListIds === null
        ? null
        : Array.isArray(v.pinnedListIds)
          ? [...new Set(v.pinnedListIds.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 40))].slice(0, 20)
          : base.pinnedListIds
      : base.pinnedListIds,
    areas: chosen ? cleanModuleKeys(v.areas) : pick('areas') || place ? null : base.areas,
    place,
    allowTicks: pick('allowTicks') && typeof v.allowTicks === 'boolean' ? v.allowTicks : base.allowTicks,
    allowStepUp: pick('allowStepUp') && typeof v.allowStepUp === 'boolean' ? v.allowStepUp : base.allowStepUp,
    // An unknown palette or theme (from a newer version, say) means "follow the household", not an error.
    palette: pick('palette') ? (isPaletteId(v.palette) ? v.palette : null) : (base.palette ?? null),
    theme: pick('theme') ? (isDisplayTheme(v.theme) ? v.theme : null) : (base.theme ?? null),
    // Left out while the display follows the household.
    ...(seasonal ? { seasonal } : {}),
  };
}

/** Would a display with `after` as its areas show anything it could not with `before`? (null = every area, new ones included.) */
export function widensAreas(before: ModuleKey[] | null, after: ModuleKey[] | null): boolean {
  if (before === null) return false;
  return after === null || after.some((a) => !before.includes(a));
}

/**
 * A display's configuration with `areas` filled in from where the screen is and the panels it shows over the day
 * (null: every area). Worked out each time, so a panel added to its layout later is never left out.
 */
export function withAreas(app: FastifyInstance, config: DisplayDeviceConfig): DisplayDeviceConfig {
  if (!config.place) return config;
  const plan = layoutPlan(config, scheduleIfEntitled(app, app.settings.get()), readLayouts(app.db), MODULE_KEYS);
  return { ...config, areas: areasForPlace(config.place, planPanels(plan)) };
}

const areaWords = (areas: DisplayDeviceConfig['areas']) => (areas === null ? 'every area' : areas.map((a) => (a === 'smarthome' ? 'smart home' : a)).join(', ') || 'no areas');
const PLACE_WORDS: Record<DisplayPlace, string> = { hallway: 'hallway', kitchen: 'kitchen or living room', private: 'private room' };

/** Record for admins that a display can show more, or fewer, areas than before. Both configurations come from `withAreas`. */
export function recordDisplayAreas(app: FastifyInstance, req: FastifyRequest, d: { id: ID; name: string }, before: DisplayDeviceConfig, after: DisplayDeviceConfig, why = ''): void {
  const wider = widensAreas(before.areas, after.areas);
  if (!wider && !widensAreas(after.areas, before.areas)) return;
  const place = (c: DisplayDeviceConfig) => (c.place ? PLACE_WORDS[c.place] : null);
  try {
    app.services.activity?.record({
      module: 'auth',
      action: 'display-areas-changed',
      recordType: 'display',
      recordId: d.id,
      summary: `The wall display "${d.name}" was ${wider ? 'allowed to show more areas' : 'set to show fewer areas'}${why}`,
      changes: [
        ...(place(before) !== place(after) ? [{ field: 'Where it is', from: place(before), to: place(after) }] : []),
        { field: 'Areas', from: areaWords(before.areas), to: areaWords(after.areas) },
      ],
      url: null,
      actor: req,
      adminOnly: true,
    });
  } catch (err) {
    app.log.warn({ err }, 'could not write to the activity log');
  }
}

/**
 * A change to the layouts that displays share also changes what a display may see, if that follows from its place and
 * its panels. Call this before the change, and what it returns afterwards: it records every display that was affected.
 */
export function watchDisplayAreas(app: FastifyInstance, req: FastifyRequest): () => void {
  const read = () =>
    (app.db.prepare('SELECT id, name, config FROM display_links').all() as { id: ID; name: string; config: string }[]).flatMap((d) => {
      try {
        const config = cleanDisplayConfig(JSON.parse(d.config));
        return config.place ? [{ ...d, config: withAreas(app, config) }] : [];
      } catch {
        return [];
      }
    });
  const before = new Map(read().map((d) => [d.id, d.config]));
  return () => {
    for (const d of read()) {
      const was = before.get(d.id);
      if (was) recordDisplayAreas(app, req, d, was, d.config, ' by a change to the shared layouts');
    }
  };
}

/** The display asking, with its configuration resolved against the household's. Set by core auth on every display request. */
export interface DisplayAccess {
  id: ID;
  name: string;
  config: DisplayDeviceConfig;
}

/** Which wall display is asking (null for a member's phone or browser, or when signed out). */
export function displayAccess(req: FastifyRequest): DisplayAccess | null {
  return req.auth?.role === 'display' ? (req.homewickDisplay ?? null) : null;
}

/** May this display use the area at all? (Always true for members.) */
export function displayMayUse(req: FastifyRequest, area: ModuleKey): boolean {
  const d = displayAccess(req);
  if (req.auth?.role !== 'display') return true;
  if (!d) return false;
  return d.config.areas === null || d.config.areas.includes(area);
}

/**
 * A display's look: its own choice, then the household's wall-display default, then the household palette.
 * Members' personal and per-device choices never reach a display.
 */
export function displayLook(config: DisplayDeviceConfig, s: HouseholdSettings): { palette: PaletteId; theme: DisplaySettings['theme'] } {
  return {
    palette: config.palette ?? (isPaletteId(s.display.palette) ? s.display.palette : null) ?? s.appearance?.palette ?? DEFAULT_PALETTE,
    theme: config.theme ?? s.display.theme,
  };
}

/**
 * The display's effective setup: its own choices, or the household's where it has none. Its panels come from
 * its layout (a saved one, its own list, or the household default with its time-of-day changes), with every
 * widget of an area it may not use left out (see `core/layouts.ts`).
 */
/** The household settings a display follows: saved changes by time of day and kind of day are kept, and followed only with Plus. */
export function scheduleIfEntitled(app: FastifyInstance, s: HouseholdSettings): HouseholdSettings {
  if ((!s.display.schedule?.length && !s.display.dayLayouts) || entitled(app, 'displays.scheduledLayouts')) return s;
  return { ...s, display: { ...s.display, schedule: [], dayLayouts: undefined } };
}

export function effectiveDisplay(d: DisplayAccess, s: HouseholdSettings, layouts: readonly DisplayLayout[] = [], at: Date = new Date(), dates: DayDates = {}): DisplayInfo {
  const off = new Set(s.disabledModules);
  const areas = MODULE_KEYS.filter((k) => !off.has(k) && (d.config.areas === null || d.config.areas.includes(k)));
  const layout = layoutPlan(d.config, s, layouts, areas, dates);
  const now = layoutNow(layout, s, at);
  return {
    id: d.id,
    name: d.name,
    panels: now.panels,
    panelSizes: now.panelSizes,
    layout,
    pinnedListIds: d.config.pinnedListIds ?? s.display.pinnedListIds,
    areas,
    allowTicks: d.config.allowTicks,
    allowStepUp: d.config.allowStepUp,
    ...displayLook(d.config, s),
  };
}

/**
 * Settings as the asking device may see them. Members: as before (admins see masked keys, others blanks).
 * Wall displays: their own panels and pinned lists; areas they may not use reported as switched off; and
 * no location, postcode, interests or integration settings at all.
 */
export function settingsForViewer(req: FastifyRequest, s: HouseholdSettings): HouseholdSettings {
  const role = req.auth?.role;
  const safe = sanitiseSettings(s, role === 'admin');
  const d = displayAccess(req);
  const layouts = readLayouts(req.server.db);
  const followed = scheduleIfEntitled(req.server, s);
  const at = new Date();
  const dates = dayDates(req.server, followed, at);
  if (role !== 'display') {
    // Members (the preview, and the settings screens) get the household default's plan, without switched-off areas.
    const areas = MODULE_KEYS.filter((k) => !s.disabledModules.includes(k));
    return { ...safe, display: { ...safe.display, layout: layoutPlan(null, followed, layouts, areas, dates) } };
  }
  const eff = d ? effectiveDisplay(d, followed, layouts, at, dates) : null;
  return {
    ...safe,
    locationName: '',
    latitude: null,
    longitude: null,
    postcode: '',
    interests: [],
    // Pictures from outside websites never load on a wall display, whatever the household chose.
    hideOutsidePictures: true,
    security: { childPinsRequired: false },
    display: {
      ...safe.display,
      panels: eff ? eff.panels : ['clock'],
      panelSizes: eff ? (eff.panelSizes ?? {}) : {},
      // The display's own plan; the household's saved changes themselves are not its business.
      schedule: [],
      dayLayouts: undefined,
      layout: eff?.layout ?? { base: { layoutId: 'household', name: 'Household default', panels: ['clock'], panelSizes: {} }, schedule: [] },
      pinnedListIds: eff ? eff.pinnedListIds : [],
      // The display's own look, resolved, so the display only has to read `display.palette` and `display.theme`.
      ...(eff ? { palette: eff.palette, theme: eff.theme } : { palette: displayLook(DEFAULT_DISPLAY_CONFIG, s).palette }),
      seasonal: { ...cleanSeasonal(s.display.seasonal), ...d?.config.seasonal },
      ...(d && !d.config.allowTicks ? { lookOnly: true } : {}),
    },
    disabledModules: eff ? MODULE_KEYS.filter((k) => !eff.areas.includes(k)) : [...MODULE_KEYS],
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The wall display asking, set by core auth (use `displayAccess(req)`). */
    homewickDisplay: DisplayAccess | null;
  }
}
