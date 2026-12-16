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
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { OnboardingState, OnboardingStep, OnboardingStepId } from '@homewick/shared';
import type { Migration } from './types.js';
import { nowIso, parse } from './util.js';

export const onboardingMigrations: Migration[] = [
  {
    id: 'onboarding-001-init',
    sql: `CREATE TABLE onboarding_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);`,
  },
];

// "Which parts to use" comes second, so a family switches off what it won't use before being asked to fill it in.
export const ONBOARDING_STEPS: readonly OnboardingStepId[] = ['household', 'areas', 'family', 'permissions', 'property', 'vehicles', 'pets', 'dietary', 'ember', 'integrations'];

/** Steps that belong to a switchable area: hidden while that area is off. */
const STEP_MODULE: Partial<Record<OnboardingStepId, string>> = { property: 'house', vehicles: 'vehicles', pets: 'pets', dietary: 'meals' };

/** A household older than this when the guide first looks at it is treated as already set up. */
const SETTLED_AFTER_DAYS = 7;

interface Stored {
  steps: Partial<Record<OnboardingStepId, 'todo' | 'done' | 'skipped'>>;
  dismissed: boolean;
}

const updateSchema = z
  .object({
    step: z.enum(ONBOARDING_STEPS as unknown as [OnboardingStepId, ...OnboardingStepId[]]).optional(),
    state: z.enum(['todo', 'done', 'skipped']).optional(),
    dismissed: z.boolean().optional(),
  })
  .strict()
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
        const i = s.integrations;
        return !!(i.anthropicApiKey || i.googleClientId || i.homeAssistantUrl || i.dvlaApiKey || i.ticketmasterApiKey) || has('home_council');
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

  function view(): OnboardingState {
    const { stored, updatedAt } = load();
    const steps: OnboardingStep[] = ONBOARDING_STEPS.filter((id) => !STEP_MODULE[id] || app.moduleEnabled(STEP_MODULE[id]!)).map((id) => ({
      id,
      state: stored.steps[id] ?? 'todo',
      hasData: hasData(id),
    }));
    const current = steps.find((s) => s.state === 'todo')?.id ?? null;
    return { steps, current, finished: stored.dismissed || current === null, dismissed: stored.dismissed, updatedAt };
  }

  app.get('/api/onboarding', { config: { admin: true } }, async (): Promise<OnboardingState> => view());

  app.put('/api/onboarding', { config: { admin: true } }, async (req): Promise<OnboardingState> => {
    const body = parse(updateSchema, req.body ?? {});
    const { stored } = load();
    if (body.step && body.state) stored.steps[body.step] = body.state;
    if (body.dismissed !== undefined) stored.dismissed = body.dismissed;
    write.run('household', JSON.stringify(stored), nowIso());
    app.bus.publish('settings');
    return view();
  });
}
