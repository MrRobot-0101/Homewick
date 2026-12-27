/**
 * Guided setup after first-run setup: one short, skippable step at a time, resumable, with progress kept
 * in `onboarding_state`. The steps reuse each area's own screens (the web links to them and comes back);
 * this only remembers which steps are done or skipped and offers hints from the household's data.
 *
 * `GET /api/onboarding` and `PUT /api/onboarding` (admins): setting up the household is admin work, so
 * the "Finish setting up" card on Today is only for admins.
 *
 * A household that was already in use before this guide existed starts with the card dismissed, so an
 * upgrade doesn't greet a settled family with a to-do list (the guide stays in Settings).
 *
 * A new household sees a short checklist on Today instead of that card: what to do first, ticked off from what is
 * really there rather than from what somebody pressed. It is one list for all the admins, closes for good when
 * everything on it is done or skipped (or it is hidden), and is never offered to a household that was set up
 * before it existed: the migration below marks those as the data is updated.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { OnboardingState, OnboardingStep, OnboardingStepId, SetupItem, SetupItemId } from '@homewick/shared';
import type { Migration } from './types.js';
import { nowIso, parse } from './util.js';

export const onboardingMigrations: Migration[] = [
  {
    id: 'onboarding-001-init',
    sql: `CREATE TABLE onboarding_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);`,
  },
  {
    // Adds one row, and only to a household that has already been set up: no checklist for it.
    id: 'first-run-001-settled-households',
    sql: `INSERT OR IGNORE INTO onboarding_state (key, value, updated_at)
            SELECT 'checklist', '{"offered":false}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE EXISTS (SELECT 1 FROM members);`,
  },
];

// "Which parts to use" comes second, so a family switches off what it won't use before being asked to fill it in.
export const ONBOARDING_STEPS: readonly OnboardingStepId[] = ['household', 'areas', 'family', 'permissions', 'property', 'vehicles', 'pets', 'dietary', 'ember', 'integrations'];

/** Steps that belong to a switchable area: hidden while that area is off. */
const STEP_MODULE: Partial<Record<OnboardingStepId, string>> = { property: 'house', vehicles: 'vehicles', pets: 'pets', dietary: 'meals' };

export const SETUP_ITEMS: readonly SetupItemId[] = ['home', 'bins', 'family', 'https', 'install', 'notifications', 'display'];

/** What a phone can only do at an https address, so skipping https settles these too. */
const NEEDS_HTTPS: readonly SetupItemId[] = ['install', 'notifications'];

/** A household older than this when the guide first looks at it is treated as already set up. */
const SETTLED_AFTER_DAYS = 7;

interface Stored {
  steps: Partial<Record<OnboardingStepId, 'todo' | 'done' | 'skipped'>>;
  dismissed: boolean;
}

interface Checklist {
  offered: boolean;
  skipped: SetupItemId[];
  /** Admins who have opened Homewick as an installed app on a phone. */
  installedBy: string[];
}

const updateSchema = z
  .object({
    step: z.enum(ONBOARDING_STEPS as unknown as [OnboardingStepId, ...OnboardingStepId[]]).optional(),
    state: z.enum(['todo', 'done', 'skipped']).optional(),
    dismissed: z.boolean().optional(),
    item: z.enum(SETUP_ITEMS as unknown as [SetupItemId, ...SetupItemId[]]).optional(),
    itemState: z.enum(['todo', 'skipped']).optional(),
    installed: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => (v.item === undefined) === (v.itemState === undefined), { message: 'item and itemState go together' })
  .refine((v) => (v.step === undefined) === (v.state === undefined), { message: 'step and state go together' });

export function registerOnboarding(app: FastifyInstance): void {
  const read = app.db.prepare('SELECT value, updated_at FROM onboarding_state WHERE key = ?');
  const write = app.db.prepare(
    'INSERT INTO onboarding_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );

  const has = (table: string, where = '1'): boolean => {
    try {
      if (!app.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table)) return false;
      return !!app.db.prepare(`SELECT 1 FROM "${table}" WHERE ${where} LIMIT 1`).get();
    } catch {
      return false;
    }
  };

  function hasData(step: OnboardingStepId): boolean {
    const s = app.settings.get();
    switch (step) {
      case 'household':
        return !!s.locationName && s.latitude != null;
      case 'family':
        return app.listMembers().length > 1;
      case 'property':
        return has('house_items') || has('house_utilities') || has('house_jobs') || has('house_meters');
      case 'vehicles':
        return has('vehicles');
      case 'pets':
        return has('pets');
      case 'dietary':
        return has('meals_prefs');
      case 'integrations': {
        // Something a person connected, not a key the server was given.
        return !!s.integrations.homeAssistantUrl || has('gcal_accounts') || has('home_council') || has('smarthome_kv', "key = 'token' AND value NOT IN ('\"\"', '')");
      }
      case 'areas':
        return s.disabledModules.length > 0;
      case 'ember':
        // Optional, and off unless an admin agrees: "has data" once someone has read the note and agreed.
        try {
          return !!app.db.prepare("SELECT 1 FROM ember_settings WHERE key = 'consent'").get();
        } catch {
          return false;
        }
      default:
        return false;
    }
  }

  /** The stored progress; created on first look (settled households start dismissed). */
  function load(): { stored: Stored; updatedAt: string | null } {
    const row = read.get('household') as { value: string; updated_at: string } | undefined;
    if (row) {
      try {
        const v = JSON.parse(row.value) as Partial<Stored>;
        return { stored: { steps: v.steps ?? {}, dismissed: !!v.dismissed }, updatedAt: row.updated_at };
      } catch {
        /* start again */
      }
    }
    const oldest = app.listMembers().reduce<string | null>((min, m) => (!min || m.createdAt < min ? m.createdAt : min), null);
    const settled = !!oldest && Date.now() - Date.parse(oldest) > SETTLED_AFTER_DAYS * 86_400_000;
    const stored: Stored = { steps: {}, dismissed: settled };
    const at = nowIso();
    write.run('household', JSON.stringify(stored), at);
    return { stored, updatedAt: at };
  }

  /** The checklist's own row: absent for a new household until something on it is skipped or recorded. */
  function loadChecklist(): Checklist {
    const row = read.get('checklist') as { value: string } | undefined;
    let v: Partial<Checklist> = {};
    try {
      v = row ? (JSON.parse(row.value) as Partial<Checklist>) : {};
    } catch {
      /* start again */
    }
    return { offered: v.offered !== false, skipped: v.skipped ?? [], installedBy: v.installedBy ?? [] };
  }

  /** Is this really done? Asked of the household's data each time, for the admin who is looking. */
  function itemDone(id: SetupItemId, list: Checklist, memberId: string): boolean {
    switch (id) {
      case 'home':
        return hasData('household');
      case 'bins':
        return has('home_bins');
      case 'family':
        // Somebody else can sign in, or has been sent an invitation that still works. A link this admin made for a phone of their own is neither.
        return (
          !!app.db.prepare('SELECT 1 FROM members WHERE id <> ? AND pin_hash IS NOT NULL LIMIT 1').get(memberId) ||
          !!app.db.prepare("SELECT 1 FROM invites WHERE kind = 'invite' AND (member_id IS NULL OR member_id <> ?) AND (used_at IS NOT NULL OR expires_at > ?) LIMIT 1").get(memberId, nowIso())
        );
      case 'install':
        return list.installedBy.includes(memberId);
      case 'notifications':
        return !!app.db.prepare('SELECT 1 FROM push_subscriptions WHERE member_id = ? LIMIT 1').get(memberId);
      case 'display':
        // A screen that has been paired, not just display settings made ready for one.
        return has('sessions', 'display_link_id IS NOT NULL');
      case 'https':
        return false;
    }
  }

  /** The checklist for this admin, or null when there is none to show. Closes it for good once everything is settled. */
  function checklist(stored: Stored, memberId: string | null): SetupItem[] | null {
    if (stored.dismissed || !memberId) return null;
    const list = loadChecklist();
    if (!list.offered) return null;
    const items = SETUP_ITEMS.map((id): SetupItem => ({ id, state: itemDone(id, list, memberId) ? 'done' : list.skipped.includes(id) ? 'skipped' : 'todo' }));
    const settled = (x: SetupItem) => x.state !== 'todo' || (NEEDS_HTTPS.includes(x.id) && list.skipped.includes('https'));
    // https is left out of this: at a secure address there is nothing to do, and at any other Today has a card of its own about it.
    if (!items.every((x) => x.id === 'https' || settled(x))) return items;
    stored.dismissed = true;
    write.run('household', JSON.stringify(stored), nowIso());
    return null;
  }

  function view(memberId: string | null): OnboardingState {
    const { stored, updatedAt } = load();
    const items = checklist(stored, memberId);
    const steps: OnboardingStep[] = ONBOARDING_STEPS.filter((id) => !STEP_MODULE[id] || app.moduleEnabled(STEP_MODULE[id]!)).map((id) => ({
      id,
      state: stored.steps[id] ?? 'todo',
      hasData: hasData(id),
    }));
    const current = steps.find((s) => s.state === 'todo')?.id ?? null;
    return { steps, current, finished: stored.dismissed || current === null, dismissed: stored.dismissed, checklist: items, updatedAt };
  }

  app.get('/api/onboarding', { config: { admin: true } }, async (req): Promise<OnboardingState> => view(req.auth?.memberId ?? null));

  app.put('/api/onboarding', { config: { admin: true } }, async (req): Promise<OnboardingState> => {
    const body = parse(updateSchema, req.body ?? {});
    const { stored } = load();
    if (body.step && body.state) stored.steps[body.step] = body.state;
    if (body.dismissed !== undefined) stored.dismissed = body.dismissed;
    write.run('household', JSON.stringify(stored), nowIso());
    const memberId = req.auth?.memberId ?? null;
    if (body.item || body.installed) {
      const list = loadChecklist();
      if (body.item) list.skipped = [...list.skipped.filter((id) => id !== body.item), ...(body.itemState === 'skipped' ? [body.item] : [])];
      if (body.installed && memberId && !list.installedBy.includes(memberId)) list.installedBy.push(memberId);
      write.run('checklist', JSON.stringify(list), nowIso());
    }
    app.bus.publish('settings');
    return view(memberId);
  });
}
