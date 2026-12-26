/**
 * Switchable areas and per-member layout preferences.
 *
 * An area the household has switched off (settings.disabledModules):
 *   - answers 404 on its API routes (the hook below),
 *   - is skipped by the household registry (no agenda items, costs or reminders),
 *   - sends no notifications (the notifications service asks `moduleForKind`),
 *   - keeps its data, so switching it back on loses nothing.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cleanCardSizes, isPaletteId, isSchemeChoice, type AppearanceChoice, type AppNotification, type ID, type MemberPrefs, type ModuleKey } from '@homewick/shared';
import type { Migration } from './types.js';
import { HttpError } from './util.js';

export const MODULE_KEYS: readonly ModuleKey[] = ['lists', 'chores', 'meals', 'photos', 'discover', 'occasions', 'trips', 'pets', 'medicines', 'house', 'smarthome', 'vehicles', 'money', 'renewals'];

/** API path prefixes owned by each switchable area. */
const ROUTES: Record<ModuleKey, string[]> = {
  lists: ['/api/lists'],
  chores: ['/api/chores'],
  meals: ['/api/meals'],
  photos: ['/api/photos', '/api/albums'],
  discover: ['/api/discover'],
  occasions: ['/api/occasions'],
  trips: ['/api/trips'],
  pets: ['/api/pets'],
  medicines: ['/api/medicines'],
  house: ['/api/house'],
  smarthome: ['/api/smarthome'],
  vehicles: ['/api/vehicles'],
  money: ['/api/money'],
  renewals: ['/api/renewals', '/api/energy'],
};

const KIND_MODULE: Partial<Record<AppNotification['kind'], ModuleKey>> = {
  list: 'lists',
  chore: 'chores',
  renewal: 'renewals',
  occasion: 'occasions',
  pet: 'pets',
  medicine: 'medicines',
  trip: 'trips',
  house: 'house',
  money: 'money',
  vehicle: 'vehicles',
  meal: 'meals',
  smarthome: 'smarthome',
};

/** The switchable area a notification kind belongs to, if any. */
export const moduleForKind = (kind: AppNotification['kind']): ModuleKey | null => KIND_MODULE[kind] ?? null;

export const isModuleKey = (value: unknown): value is ModuleKey => typeof value === 'string' && (MODULE_KEYS as readonly string[]).includes(value);

/** Keep only real, distinct module keys (used when settings are patched). */
export const cleanModuleKeys = (value: unknown): ModuleKey[] => (Array.isArray(value) ? [...new Set(value.filter(isModuleKey))] : []);

/** The switchable area that owns an API path, if any. */
export function moduleForPath(path: string): ModuleKey | null {
  for (const key of MODULE_KEYS) {
    if (ROUTES[key].some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return key;
  }
  return null;
}

export const prefsMigrations: Migration[] = [
  {
    id: 'core-004-member-prefs',
    sql: `CREATE TABLE member_prefs (
      member_id TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`,
  },
];

/** The switchable area a background job belongs to, from its name ("vehicles-prices" → vehicles), if any. */
export function jobModule(jobName: string): ModuleKey | null {
  const prefix = jobName.split('-')[0] ?? '';
  return isModuleKey(prefix) ? prefix : null;
}

export const DEFAULT_PREFS: MemberPrefs = { favourites: ['lists', 'chores'], todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {}, appearance: { palette: null, scheme: null } };

/** A member's own look, cleaned: an unknown palette or scheme (say, from a newer version) means "use the household's". */
export function cleanMemberAppearance(value: unknown, base: AppearanceChoice = DEFAULT_PREFS.appearance): AppearanceChoice {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(v, k);
  return {
    palette: has('palette') ? (isPaletteId(v.palette) ? v.palette : null) : base.palette,
    scheme: has('scheme') ? (isSchemeChoice(v.scheme) ? v.scheme : null) : base.scheme,
  };
}

const cardId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const prefsSchema = z
  .object({
    favourites: z.array(z.string()).max(12),
    todayHidden: z.array(cardId).max(60),
    todayShown: z.array(cardId).max(60),
    todayOrder: z.array(cardId).max(60),
    // Card id → small | medium | large. Unknown cards and sizes a card does not offer are dropped (cleanCardSizes).
    todaySizes: z.record(cardId, z.string().max(10)).refine((v) => Object.keys(v).length <= 60, 'todaySizes: too many cards'),
    // Unknown palette ids are cleaned to null (cleanMemberAppearance), not refused, so an older app never breaks.
    appearance: z.object({ palette: z.string().max(40).nullable(), scheme: z.string().max(10).nullable() }).partial().strict(),
  })
  .partial()
  .strict();

export function registerModules(app: FastifyInstance): void {
  app.decorate('moduleEnabled', (key: string): boolean => !app.settings.get().disabledModules.includes(key as ModuleKey));

  app.addHook('onRequest', async (req) => {
    const key = moduleForPath(req.url.split('?')[0] ?? '');
    if (key && !app.moduleEnabled(key) && !req.routeOptions.config?.whileOff) throw new HttpError(404, 'module_off', 'This part of Homewick is switched off');
  });

  const read = app.db.prepare('SELECT value FROM member_prefs WHERE member_id = ?');
  const write = app.db.prepare(
    'INSERT INTO member_prefs (member_id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );

  function prefsFor(memberId: ID | null): MemberPrefs {
    if (!memberId) return DEFAULT_PREFS;
    const row = read.get(memberId) as { value: string } | undefined;
    if (!row) return DEFAULT_PREFS;
    try {
      const stored = JSON.parse(row.value) as Partial<MemberPrefs>;
      return {
        favourites: cleanModuleKeys(stored.favourites ?? DEFAULT_PREFS.favourites).slice(0, 4),
        todayHidden: Array.isArray(stored.todayHidden) ? stored.todayHidden : [],
        todayShown: Array.isArray(stored.todayShown) ? stored.todayShown : [],
        todayOrder: Array.isArray(stored.todayOrder) ? stored.todayOrder : [],
        // Prefs saved before cards had sizes have none: every card keeps its usual size.
        todaySizes: cleanCardSizes(stored.todaySizes),
        appearance: cleanMemberAppearance(stored.appearance),
      };
    } catch {
      return DEFAULT_PREFS;
    }
  }

  app.get('/api/me/prefs', async (req): Promise<MemberPrefs> => prefsFor(req.auth!.memberId));

  app.put('/api/me/prefs', async (req): Promise<MemberPrefs> => {
    const memberId = req.auth!.memberId;
    if (!memberId) throw new HttpError(403, 'forbidden', 'A wall display has no personal layout');
    const patch = prefsSchema.parse(req.body ?? {});
    const current = prefsFor(memberId);
    const next: MemberPrefs = {
      favourites: patch.favourites ? cleanModuleKeys(patch.favourites).slice(0, 4) : current.favourites,
      todayHidden: patch.todayHidden ? [...new Set(patch.todayHidden)] : current.todayHidden,
      todayShown: patch.todayShown ? [...new Set(patch.todayShown)] : current.todayShown,
      todayOrder: patch.todayOrder ? [...new Set(patch.todayOrder)] : current.todayOrder,
      todaySizes: patch.todaySizes ? cleanCardSizes(patch.todaySizes) : current.todaySizes,
      appearance: patch.appearance ? cleanMemberAppearance(patch.appearance, current.appearance) : current.appearance,
    };
    write.run(memberId, JSON.stringify(next), new Date().toISOString());
    app.bus.publish('settings');
    return next;
  });
}
