import type Database from 'better-sqlite3';
import { z } from 'zod';
import { cleanPanelSizes, cleanSeasonal, DAY_KINDS, DEFAULT_PALETTE, defaultSeasonal, DISPLAY_PANELS as WIDGET_PANELS, HOUSEHOLD_LAYOUT_ID, isHHmm, isPaletteId, isSchemeChoice, isSeasonMode, isSeasonTheme, type DayLayouts, type DisplayPanel, type DisplayScheduleEntry, type HouseholdAppearance, type HouseholdSettings, type SavedKeyId, type SettingsPatch } from '@homewick/shared';
import type { Config } from './config.js';
import { hostReaches } from './reach.js';
import type { Migration, SettingsStore } from './types.js';
import { badRequest, httpError, isTimeZone, parse, TIME_ZONE_MESSAGE } from './util.js';

export const settingsMigrations: Migration[] = [
  { id: 'core-settings-001', sql: `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);` },
];

/**
 * Palettes arrived with Homewick. A household that already existed (it has members) keeps today's look,
 * Classic, until an admin chooses otherwise; a new installation gets the default (Woodland) from
 * `defaultSettings()`. Runs after the members table exists, so it goes after the auth migrations.
 */
export const appearanceMigrations: Migration[] = [
  {
    id: 'core-settings-002-appearance',
    sql: `
      UPDATE settings SET value = json_set(value, '$.appearance', json('{"palette":"classic","scheme":"system"}'))
        WHERE key = 'household' AND json_valid(value) AND json_extract(value, '$.appearance') IS NULL
          AND EXISTS (SELECT 1 FROM members);
      INSERT INTO settings (key, value)
        SELECT 'household', '{"appearance":{"palette":"classic","scheme":"system"}}'
        WHERE EXISTS (SELECT 1 FROM members) AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'household');
    `,
  },
];

/** A stored or sent household appearance, cleaned: unknown palettes and schemes fall back to `base`. */
export function cleanAppearance(value: unknown, base: HouseholdAppearance): HouseholdAppearance {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return { palette: isPaletteId(v.palette) ? v.palette : base.palette, scheme: isSchemeChoice(v.scheme) ? v.scheme : base.scheme };
}

/** Every panel a wall display can show (the widgets offered to the display). Anything else stored or sent as a panel name is dropped. */
export const DISPLAY_PANELS: readonly DisplayPanel[] = WIDGET_PANELS;

/**
 * What a new household's display shows, top to bottom. Tonight's dinner is on from the start;
 * the smart home and pets panels are there to switch on (Settings → Wall display → Panels).
 * A household that has already chosen its panels keeps exactly that choice.
 */
export const DEFAULT_DISPLAY_PANELS: readonly DisplayPanel[] = ['clock', 'weather', 'dinner', 'today', 'upcoming', 'bins', 'chores', 'lists', 'suggestions', 'photos'];

/** The known panel names from whatever was stored or sent, in order, each once. Not a list → the default. */
export function cleanDisplayPanels(value: unknown): DisplayPanel[] {
  if (!Array.isArray(value)) return [...DEFAULT_DISPLAY_PANELS];
  const out: DisplayPanel[] = [];
  for (const p of value) {
    if ((DISPLAY_PANELS as readonly unknown[]).includes(p) && !out.includes(p as DisplayPanel)) out.push(p as DisplayPanel);
  }
  return out;
}

export function defaultSettings(): Omit<HouseholdSettings, 'integrationStatus'> {
  return {
    householdName: 'Our Family',
    locationName: '',
    latitude: null,
    longitude: null,
    postcode: '',
    timezone: 'Europe/London',
    country: 'GB',
    bankHolidayRegion: 'england-and-wales',
    weekStartsOn: 1,
    units: 'metric',
    timeFormat: '24h',
    searchRadiusKm: 40,
    interests: [],
    schoolHolidays: [],
    hideOutsidePictures: false,
    appearance: { palette: DEFAULT_PALETTE, scheme: 'system' },
    display: {
      theme: 'auto',
      palette: null,
      nightStart: '21:30',
      nightEnd: '06:30',
      slideshowSeconds: 20,
      photoMovement: false,
      nightView: 'board',
      seasonal: defaultSeasonal(),
      panels: [...DEFAULT_DISPLAY_PANELS],
      pinnedListIds: [],
      dinnerRollover: DEFAULT_DINNER_ROLLOVER,
    },
    integrations: { ticketmasterApiKey: '', anthropicApiKey: '', dealFeeds: [], googleClientId: '', googleClientSecret: '', dvlaApiKey: '', homeAssistantUrl: '', homeAssistantToken: '' },
    disabledModules: [],
    security: { childPinsRequired: false },
  };
}

/**
 * A position is a pair. Both numbers (zero is a real place), or both null to clear it; one on its own, a number out of
 * range or one that is not finite is refused, so a half-saved position can never leave the weather pointing somewhere
 * the label does not say. Returns the problem in words, or null.
 */
export function coordinateProblem(latitude: unknown, longitude: unknown): string | null {
  const given = (v: unknown) => v !== undefined;
  if (!given(latitude) && !given(longitude)) return null;
  if (!given(latitude) || !given(longitude)) return 'latitude and longitude: send both together, or neither';
  if (latitude === null && longitude === null) return null;
  if (latitude === null || longitude === null) return 'latitude and longitude: clear both together, or set both';
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return 'latitude: expected a number from -90 to 90';
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return 'longitude: expected a number from -180 to 180';
  return null;
}

/** At most this many time-of-day layout changes. */
export const MAX_SCHEDULE = 12;

/** Valid entries only (times and a layout id); unknown layout ids are dropped later, when a plan is worked out. */
export function cleanSchedule(value: unknown): DisplayScheduleEntry[] {
  if (!Array.isArray(value)) return [];
  const out: DisplayScheduleEntry[] = [];
  for (const e of value as Record<string, unknown>[]) {
    if (!e || typeof e !== 'object' || !isHHmm(e.from) || !isHHmm(e.to) || e.from === e.to) continue;
    if (typeof e.layoutId !== 'string' || !e.layoutId || e.layoutId.length > 40) continue;
    out.push({ from: e.from, to: e.to, layoutId: e.layoutId });
    if (out.length >= MAX_SCHEDULE) break;
  }
  return out;
}

/** The kinds of day that have a saved layout, nothing else; unknown layout ids are dropped later, when a plan is worked out. */
export function cleanDayLayouts(value: unknown): DayLayouts {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const out: DayLayouts = {};
  for (const kind of DAY_KINDS) {
    const id = v[kind];
    if (typeof id === 'string' && id && id.length <= 40 && id !== HOUSEHOLD_LAYOUT_ID) out[kind] = id;
  }
  return out;
}

/** From this time ("HH:mm", household time) the wall display's dinner panel looks ahead to tomorrow. */
export const DEFAULT_DINNER_ROLLOVER = '20:00';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/* ───────── What may be stored ─────────
 * The household's settings are one JSON document that every member's app reads, some of it before sign-in.
 * Only the keys below are ever stored, each with the type and size it should have: anything else in a
 * request is left out, and a value of the wrong shape is refused before it is written. Fields with their own,
 * more helpful checks further down (time zone, palettes, panels, the schedule, sign-in rules) pass through here.
 */
const line = (max: number) => z.string().max(max);
const clock = z.string().refine((v) => HHMM.test(v), 'expected a time like 07:00');

const INTEGRATION_FIELDS = {
  ticketmasterApiKey: line(300),
  anthropicApiKey: line(400),
  dealFeeds: z.array(line(2000)).max(50),
  googleClientId: line(400),
  googleClientSecret: line(400),
  dvlaApiKey: line(300),
  homeAssistantUrl: line(500),
  homeAssistantToken: line(4000),
};

const HOUSEHOLD_FIELDS = {
  householdName: z.string().trim().min(1, 'give the household a name').max(80),
  locationName: line(160),
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  postcode: line(16),
  country: z.string().regex(/^[A-Za-z]{2}$/, 'expected a two-letter country code'),
  bankHolidayRegion: z.enum(['england-and-wales', 'scotland', 'northern-ireland']),
  weekStartsOn: z.union([z.literal(0), z.literal(1)]),
  units: z.enum(['metric', 'imperial']),
  timeFormat: z.enum(['12h', '24h']),
  searchRadiusKm: z.number().min(1).max(500),
  interests: z.array(line(80)).max(60),
  // Dates are read leniently where holidays are worked out (an entry that is not a real range is skipped there).
  schoolHolidays: z.array(z.object({ name: line(100), start: line(20), end: line(20) })).max(80),
  hideOutsidePictures: z.boolean(),
};

const DISPLAY_FIELDS = {
  nightStart: clock,
  nightEnd: clock,
  slideshowSeconds: z.number().int().min(3).max(3600),
  photoMovement: z.boolean(),
  nightView: z.enum(['board', 'clock']),
  pinnedListIds: z.array(line(40)).max(60),
};

const settingsPatchSchema = z
  .object({
    ...HOUSEHOLD_FIELDS,
    timezone: z.unknown(),
    disabledModules: z.array(line(40)).max(60),
    appearance: z.unknown(),
    security: z.unknown(),
    display: z.object({ ...DISPLAY_FIELDS, theme: z.unknown(), palette: z.unknown(), panels: z.unknown(), panelSizes: z.unknown(), schedule: z.unknown(), dayLayouts: z.unknown(), seasonal: z.unknown(), dinnerRollover: z.unknown(), layout: z.unknown() }).partial(),
    integrations: z.object(INTEGRATION_FIELDS).partial(),
  })
  .partial();

/** A stored value read back: kept when it has the right shape, otherwise the default (never an error). */
function readField<T>(schema: z.ZodType<T>, stored: unknown, fallback: T): T {
  const r = schema.safeParse(stored);
  return r.success ? r.data : fallback;
}

/** Home Assistant is or was connected (Smart home keeps its own token; a disconnect keeps the address, to connect again). */
function homeAssistantSaved(db: Database.Database): boolean {
  try {
    return !!db.prepare("SELECT 1 FROM smarthome_kv WHERE key IN ('token', 'address') AND value NOT IN ('\"\"', '')").get();
  } catch {
    return false; // that area's table is not there yet
  }
}

export function createSettingsStore(db: Database.Database, config: Config, warn: (message: string) => void = () => undefined): SettingsStore {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?');
  const write = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  let cache: HouseholdSettings | null = null;
  let warnedTimezone: string | null = null;

  function load(): HouseholdSettings {
    const row = read.get('household') as { value: string } | undefined;
    const stored = row ? (JSON.parse(row.value) as Partial<HouseholdSettings>) : {};
    const d = defaultSettings();
    // Only known settings are read, each with the shape it should have: a document written by an older version,
    // or edited by hand, can never stop the household's settings from loading.
    const household = { ...d } as unknown as Record<string, unknown>;
    for (const [key, schema] of Object.entries(HOUSEHOLD_FIELDS)) household[key] = readField(schema as z.ZodType<unknown>, (stored as Record<string, unknown>)[key], household[key]);
    const storedDisplay = (stored.display && typeof stored.display === 'object' && !Array.isArray(stored.display) ? stored.display : {}) as Record<string, unknown>;
    const display = { ...d.display, ...storedDisplay } as unknown as Record<string, unknown>;
    for (const [key, schema] of Object.entries(DISPLAY_FIELDS)) display[key] = readField(schema as z.ZodType<unknown>, storedDisplay[key], (d.display as unknown as Record<string, unknown>)[key]);
    const storedIntegrations = (stored.integrations && typeof stored.integrations === 'object' && !Array.isArray(stored.integrations) ? stored.integrations : {}) as Record<string, unknown>;
    const integrations = { ...d.integrations } as unknown as Record<string, unknown>;
    for (const [key, schema] of Object.entries(INTEGRATION_FIELDS)) integrations[key] = readField(schema as z.ZodType<unknown>, storedIntegrations[key], integrations[key]);
    const storedSecurity = (stored.security && typeof stored.security === 'object' ? stored.security : {}) as Partial<NonNullable<HouseholdSettings['security']>>;
    const merged = {
      ...(household as unknown as HouseholdSettings),
      timezone: (stored.timezone ?? d.timezone) as string,
      disabledModules: readField(z.array(line(40)).max(60), stored.disabledModules, d.disabledModules) as HouseholdSettings['disabledModules'],
      display: display as unknown as HouseholdSettings['display'],
      integrations: integrations as unknown as HouseholdSettings['integrations'],
      security: { ...d.security!, ...storedSecurity },
    };
    merged.display.panels = cleanDisplayPanels(merged.display.panels);
    // Sizes and the time-of-day schedule came with layouts: settings saved before then have neither (all medium, no schedule).
    merged.display.panelSizes = cleanPanelSizes(merged.display.panelSizes);
    merged.display.schedule = cleanSchedule(merged.display.schedule);
    // Layouts for kinds of day came later still, and are left out until a household has some.
    const dayLayouts = cleanDayLayouts(merged.display.dayLayouts);
    if (Object.keys(dayLayouts).length) merged.display.dayLayouts = dayLayouts;
    else delete merged.display.dayLayouts;
    delete merged.display.layout;
    merged.display.seasonal = cleanSeasonal(merged.display.seasonal);
    if (typeof merged.display.dinnerRollover !== 'string' || !HHMM.test(merged.display.dinnerRollover)) merged.display.dinnerRollover = DEFAULT_DINNER_ROLLOVER;
    merged.security = { childPinsRequired: merged.security.childPinsRequired === true };
    // A zone saved before zones were checked (or restored from such a backup) that this server does not know:
    // read as the default, so calendars and reminders keep working, until an admin saves a real one.
    if (!isTimeZone(merged.timezone)) {
      if (warnedTimezone !== String(merged.timezone)) {
        warnedTimezone = String(merged.timezone);
        warn(`The household time zone "${warnedTimezone}" is not one this server knows; using ${d.timezone} until an admin chooses one in Settings → Household.`);
      }
      merged.timezone = d.timezone;
    }
    merged.appearance = cleanAppearance(stored.appearance, d.appearance!);
    if (!isPaletteId(merged.display.palette)) merged.display.palette = null;
    if (!['auto', 'light', 'dark'].includes(merged.display.theme)) merged.display.theme = 'auto';
    // Service keys come from the server's environment. One saved in the app by an earlier version still works, and is
    // used first, so nothing already connected changes; an admin can remove it (Settings → Integrations).
    if (!merged.integrations.ticketmasterApiKey) merged.integrations.ticketmasterApiKey = config.ticketmasterApiKey;
    if (!merged.integrations.anthropicApiKey) merged.integrations.anthropicApiKey = config.anthropicApiKey;
    if (!merged.integrations.dvlaApiKey) merged.integrations.dvlaApiKey = config.dvlaApiKey;
    // Both halves of the Google client from the same place, never one from each.
    if (!(merged.integrations.googleClientId.trim() && merged.integrations.googleClientSecret.trim()) && config.googleClientId) {
      merged.integrations.googleClientId = config.googleClientId;
      merged.integrations.googleClientSecret = config.googleClientSecret;
    }
    return {
      ...merged,
      integrationStatus: {
        // On Homewick Cloud, events come from Cloud itself: a household key is never used there.
        ticketmaster: !config.cloud && Boolean(merged.integrations.ticketmasterApiKey),
        ai: Boolean(merged.integrations.anthropicApiKey),
        dealFeeds: merged.integrations.dealFeeds.length,
        providedByCloud: Boolean(config.cloud),
        calendarLinks: hostReaches(config, 'calendar-links'),
        homeAssistant: hostReaches(config, 'home-assistant') || homeAssistantSaved(db),
        recipeImport: hostReaches(config, 'recipe-sites'),
        energyPrices: hostReaches(config, 'energy-prices'),
      },
    };
  }

  return {
    get() {
      return (cache ??= load());
    },
    savedKeys() {
      const row = read.get('household') as { value: string } | undefined;
      const saved = ((row ? (JSON.parse(row.value) as Partial<HouseholdSettings>) : {}).integrations ?? {}) as unknown as Record<string, unknown>;
      return (Object.keys(SERVICE_KEYS) as SavedKeyId[]).filter((id) => SERVICE_KEYS[id].some((field) => typeof saved[field] === 'string' && saved[field].trim() !== ''));
    },
    patch(patch: SettingsPatch) {
      const row = read.get('household') as { value: string } | undefined;
      const stored = row ? (JSON.parse(row.value) as Record<string, unknown>) : {};
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('Expected an object');
      const { display, integrations, security, appearance, ...rest } = parse(settingsPatchSchema, patch) as SettingsPatch;
      const position = coordinateProblem(rest.latitude, rest.longitude);
      if (position) throw badRequest(position);
      if ('timezone' in rest && !isTimeZone(rest.timezone)) throw badRequest(`timezone: ${TIME_ZONE_MESSAGE}`);
      // Start from what is stored, without anything this version does not know.
      const known = new Set([...Object.keys(HOUSEHOLD_FIELDS), 'timezone', 'disabledModules', 'appearance', 'security', 'display', 'integrations']);
      const next: Record<string, unknown> = { ...Object.fromEntries(Object.entries(stored).filter(([k]) => known.has(k))), ...rest };
      if (appearance !== undefined) {
        if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) throw badRequest('appearance: expected an object');
        if ('palette' in appearance && !isPaletteId(appearance.palette)) throw badRequest('appearance.palette: not a palette this version knows');
        if ('scheme' in appearance && !isSchemeChoice(appearance.scheme)) throw badRequest('appearance.scheme: expected system, light or dark');
        const current = cleanAppearance(stored.appearance, defaultSettings().appearance!);
        next.appearance = cleanAppearance({ ...current, ...appearance }, current);
      }
      if (display) {
        next.display = { ...(stored.display as object), ...display };
        delete (next.display as { layout?: unknown }).layout;
        if ('panels' in display) {
          // Only known panel names are ever stored (a name this version does not know is left out, not refused).
          if (!Array.isArray(display.panels)) throw badRequest('display.panels: expected a list of panel names');
          (next.display as { panels: DisplayPanel[] }).panels = cleanDisplayPanels(display.panels);
        }
        if ('panelSizes' in display) {
          if (!display.panelSizes || typeof display.panelSizes !== 'object' || Array.isArray(display.panelSizes)) throw badRequest('display.panelSizes: expected panel names and sizes');
          (next.display as { panelSizes: unknown }).panelSizes = cleanPanelSizes(display.panelSizes);
        }
        if ('schedule' in display) {
          if (!Array.isArray(display.schedule)) throw badRequest('display.schedule: expected a list of times and layouts');
          if (display.schedule.length > MAX_SCHEDULE) throw badRequest(`display.schedule: at most ${MAX_SCHEDULE} changes a day`);
          for (const e of display.schedule) {
            if (!e || !isHHmm(e.from) || !isHHmm(e.to)) throw badRequest('display.schedule: each change needs a from and to time like 07:00');
            if (e.from === e.to) throw badRequest('display.schedule: a change has to start and end at different times');
            if (typeof e.layoutId !== 'string' || !e.layoutId || e.layoutId.length > 40) throw badRequest('display.schedule: each change needs a layout');
          }
          (next.display as { schedule: unknown }).schedule = cleanSchedule(display.schedule);
        }
        if ('dayLayouts' in display) {
          const given: unknown = display.dayLayouts;
          if (!given || typeof given !== 'object' || Array.isArray(given)) throw badRequest('display.dayLayouts: expected kinds of day and layouts');
          for (const [kind, id] of Object.entries(given)) {
            if (!(DAY_KINDS as readonly string[]).includes(kind)) throw badRequest('display.dayLayouts: expected school, weekend or holiday');
            if (id !== null && (typeof id !== 'string' || !id || id.length > 40)) throw badRequest('display.dayLayouts: each kind of day needs a layout');
          }
          (next.display as { dayLayouts: unknown }).dayLayouts = cleanDayLayouts(given);
        }
        if ('seasonal' in display) {
          const given = display.seasonal as unknown;
          if (!given || typeof given !== 'object' || Array.isArray(given)) throw badRequest('display.seasonal: expected mode, themes and movement');
          const v = given as Record<string, unknown>;
          if ('mode' in v && !isSeasonMode(v.mode)) throw badRequest('display.seasonal.mode: expected off, automatic or a theme this version knows');
          if ('themes' in v && !(Array.isArray(v.themes) && v.themes.every(isSeasonTheme))) throw badRequest('display.seasonal.themes: expected a list of themes this version knows');
          if ('movement' in v && typeof v.movement !== 'boolean') throw badRequest('display.seasonal.movement: expected true or false');
          // Only what was sent changes.
          (next.display as { seasonal: unknown }).seasonal = cleanSeasonal({ ...cleanSeasonal((stored.display as { seasonal?: unknown } | undefined)?.seasonal), ...v });
        }
        // Filled in for each viewer when settings are read; never stored.
        delete (next.display as { layout?: unknown }).layout;
        if ('palette' in display && display.palette !== null && !isPaletteId(display.palette)) throw badRequest('display.palette: not a palette this version knows');
        if ('theme' in display && !['auto', 'light', 'dark'].includes(display.theme as string)) throw badRequest('display.theme: expected auto, light or dark');
        if ('dinnerRollover' in display && (typeof display.dinnerRollover !== 'string' || !HHMM.test(display.dinnerRollover))) {
          throw badRequest('display.dinnerRollover: expected a time like 20:00');
        }
      }
      if (security) {
        if (typeof security !== 'object' || Array.isArray(security)) throw badRequest('security: expected an object');
        if ('childPinsRequired' in security && typeof security.childPinsRequired !== 'boolean') throw badRequest('security.childPinsRequired: expected true or false');
        next.security = { ...(stored.security as object), ...security };
      }
      if (integrations) next.integrations = { ...(stored.integrations as object), ...integrations };
      delete next.integrationStatus;
      write.run('household', JSON.stringify(next));
      cache = null;
      return load();
    },
  };
}

/**
 * Keys that belong to the server, not to a person: each is a developer account with the service. They are set in the
 * server's environment. Homewick 0.9.20 and earlier also took them in the app; those keep working until removed.
 */
export const SERVICE_KEYS: Record<SavedKeyId, readonly (keyof HouseholdSettings['integrations'])[]> = {
  ticketmaster: ['ticketmasterApiKey'],
  anthropic: ['anthropicApiKey'],
  'google-calendar': ['googleClientId', 'googleClientSecret'],
  dvla: ['dvlaApiKey'],
};

/**
 * Refuse a new service key, or a new deal feed, sent here (an old page still open, or a script). Removing is always
 * allowed. Deal feeds are added at `PATCH /api/integrations/sources/deal-feeds`, which checks them; and since this
 * route no longer sends the list, a page that adds to what it was sent would lose the rest.
 */
export function refuseNewServiceKeys(patch: SettingsPatch, cloud: boolean, dealFeeds: readonly string[]): void {
  const sent = (patch.integrations ?? {}) as Record<string, unknown>;
  if (Array.isArray(sent.dealFeeds) && sent.dealFeeds.some((url) => !dealFeeds.includes(url as string))) {
    throw httpError(409, 'use_integrations', 'Open Settings → Integrations again to add a feed.');
  }
  for (const field of Object.values(SERVICE_KEYS).flat()) {
    if (typeof sent[field] === 'string' && (sent[field] as string).trim() !== '') {
      throw httpError(409, 'set_on_server', cloud ? 'Homewick Cloud looks after that for you, so there is no key to add.' : 'Service keys are now set where Homewick is installed, not in the app. See “Optional integrations” in the installation guide.');
    }
  }
}

/** Keys and tokens. Once saved they never leave the server again — not even to an admin's browser. */
const SECRET_FIELDS = ['ticketmasterApiKey', 'anthropicApiKey', 'googleClientSecret', 'dvlaApiKey', 'homeAssistantToken'] as const;
/** What a browser gets in place of a saved secret: dots, plus the last four characters of a long one so an admin can tell keys apart. */
export const SECRET_MASK = '••••••••';
export const isMaskedSecret = (value: unknown): boolean => typeof value === 'string' && value.startsWith(SECRET_MASK);

/**
 * What a browser may see: keys, tokens and addresses are always blank. `GET /api/integrations` says what is connected.
 */
export function sanitiseSettings(s: HouseholdSettings, isAdmin: boolean): HouseholdSettings {
  return {
    ...s,
    integrations: { ticketmasterApiKey: '', anthropicApiKey: '', dealFeeds: [], googleClientId: '', googleClientSecret: '', dvlaApiKey: '', homeAssistantUrl: '', homeAssistantToken: '' },
    integrationStatus: isAdmin ? s.integrationStatus : { ...s.integrationStatus, ticketmaster: false, ai: false, dealFeeds: 0 },
  };
}

/**
 * A page from an earlier version, still open, sends back the masks it was given: leave those fields out, which
 * keeps the saved value. An empty string still removes a key.
 */
export function withoutMaskedSecrets(patch: SettingsPatch): SettingsPatch {
  if (!patch.integrations || typeof patch.integrations !== 'object') return patch;
  const integrations = { ...patch.integrations } as Record<string, unknown>;
  for (const field of SECRET_FIELDS) if (isMaskedSecret(integrations[field])) delete integrations[field];
  return { ...patch, integrations: integrations as SettingsPatch['integrations'] };
}
