/**
 * Wall display layouts: saved arrangements of panels ("Morning", "Evening", "Guests"), and working out what a
 * display shows (its own choice, or the household default with its time-of-day changes and its layouts for
 * school days, weekends and holidays).
 *
 * - The household default is not a row: it is `settings.display.panels` and `panelSizes`, exactly as before
 *   layouts existed, so a household that never opens the layout editor looks the same.
 * - A display's `config.layoutId` pins it to one saved layout; null follows the household default (or the
 *   display's own `config.panels`, kept from before layouts).
 * - Panels are always filtered for the areas the viewer may use and for adults-only widgets (none of which
 *   can be on a display), so a layout can never widen what a display sees: the data routes refuse anyway.
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  activeLayout,
  cleanPanelSizes,
  DAY_KINDS,
  dayKind,
  HOUSEHOLD_LAYOUT_ID,
  widgetForPanel,
  type DayKind,
  type DisplayDeviceConfig,
  type DisplayLayout,
  type DisplayLayoutPlan,
  type DisplayLayoutView,
  type DisplayPanel,
  type HouseholdSettings,
  type ID,
  type IsoDate,
  type ModuleKey,
  type PanelSizes,
} from '@homewick/shared';
import { watchDisplayAreas } from './devices.js';
import type { Migration } from './types.js';
import { cleanDayLayouts, cleanDisplayPanels, cleanSchedule } from './settings.js';
export { cleanSchedule, MAX_SCHEDULE } from './settings.js';
import { addDays, forbidden, localDate, localTime, newId, notFound, nowIso, parse } from './util.js';

export const layoutMigrations: Migration[] = [
  {
    id: 'core-display-layouts-001',
    sql: `CREATE TABLE display_layouts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      panels TEXT NOT NULL DEFAULT '[]',
      panel_sizes TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`,
  },
];

/** At most this many saved layouts. */
export const MAX_LAYOUTS = 20;

/** The household default's name wherever a layout is named. */
export const HOUSEHOLD_LAYOUT_NAME = 'Household default';
/** A display's own panel list, kept from before saved layouts. */
export const OWN_LAYOUT_ID = 'own';

type LayoutRow = { id: string; name: string; panels: string; panel_sizes: string; created_at: string; updated_at: string };

const json = (text: string, fallback: unknown): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const toLayout = (r: LayoutRow): DisplayLayout => {
  const panels = cleanDisplayPanels(json(r.panels, []));
  return { id: r.id, name: r.name, panels, panelSizes: onlyFor(panels, cleanPanelSizes(json(r.panel_sizes, {}))), createdAt: r.created_at, updatedAt: r.updated_at };
};

/** Every saved layout, oldest first. */
export function readLayouts(db: Database.Database): DisplayLayout[] {
  return (db.prepare('SELECT * FROM display_layouts ORDER BY created_at, id').all() as LayoutRow[]).map(toLayout);
}

/** Sizes for the panels that are in the layout, nothing else. */
function onlyFor(panels: readonly DisplayPanel[], sizes: PanelSizes): PanelSizes {
  const out: PanelSizes = {};
  for (const p of panels) if (sizes[p]) out[p] = sizes[p];
  return out;
}

/** A layout as a viewer may see it: panels of areas it may not use (and anything adults-only) left out. */
function view(layoutId: ID, name: string, panels: readonly DisplayPanel[], sizes: PanelSizes | undefined, areas: ReadonlySet<ModuleKey>): DisplayLayoutView {
  const kept = cleanDisplayPanels(panels).filter((p) => {
    const w = widgetForPanel(p);
    return Boolean(w && !w.adultOnly && (!w.module || areas.has(w.module)));
  });
  return { layoutId, name, panels: kept, panelSizes: onlyFor(kept, cleanPanelSizes(sizes ?? {})) };
}

/** The dates of each kind of day, as far as a display is told them. A date whose kind is not known is on no list. */
export type DayDates = Partial<Record<DayKind, IsoDate[]>>;
/** How far ahead a display is told what kind of day each date is: it can lose the server for this long and still change at midnight. */
const DAYS_AHEAD = 14;

/** Yesterday (for a screen whose clock is a little slow) and the days ahead, by kind. Empty while no kind of day has a layout. */
export function dayDates(app: FastifyInstance, s: HouseholdSettings, at: Date = new Date()): DayDates {
  const out: DayDates = {};
  if (!Object.keys(s.display.dayLayouts ?? {}).length) return out;
  const from = addDays(localDate(s.timezone, at), -1);
  const to = addDays(from, DAYS_AHEAD + 1);
  // Saved dates only: settings are read far too often to wait for another website.
  const holidays = app.services.holidays;
  const known = holidays?.bankHolidaysKnownTo?.() ?? null;
  const bank = new Set((holidays?.bankHolidaysSaved?.(from, to) ?? []).map((h) => h.date));
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const kind = dayKind(date, s.schoolHolidays, bank.has(date) || (known !== null && date <= known ? false : null));
    if (kind) (out[kind] ??= []).push(date);
  }
  return out;
}

/**
 * What a display (or, with `config` null, the household preview) shows over the day.
 * `areas`: the areas the viewer may use (household areas that are on, narrowed by the display's own choice).
 * `dates`: from `dayDates`. Every layout for a kind of day is in the plan even with no dates, so what a display may
 * see does not depend on today's date.
 */
export function layoutPlan(config: DisplayDeviceConfig | null, s: HouseholdSettings, layouts: readonly DisplayLayout[], areas: readonly ModuleKey[], dates: DayDates = {}): DisplayLayoutPlan {
  const allowed = new Set(areas);
  const household = view(HOUSEHOLD_LAYOUT_ID, HOUSEHOLD_LAYOUT_NAME, s.display.panels, s.display.panelSizes, allowed);
  const byId = (id: ID): DisplayLayoutView | null => {
    if (id === HOUSEHOLD_LAYOUT_ID) return household;
    const l = layouts.find((x) => x.id === id);
    return l ? view(l.id, l.name, l.panels, l.panelSizes, allowed) : null;
  };
  const pinned = config?.layoutId ? byId(config.layoutId) : null;
  if (pinned) return { base: pinned, schedule: [] };
  if (config?.panels) return { base: view(OWN_LAYOUT_ID, 'Its own panels', config.panels, {}, allowed), schedule: [] };
  const schedule = cleanSchedule(s.display.schedule).flatMap((e) => {
    const v = byId(e.layoutId);
    return v ? [{ ...v, from: e.from, to: e.to }] : [];
  });
  const chosen = cleanDayLayouts(s.display.dayLayouts);
  const days = DAY_KINDS.flatMap((kind) => {
    const v = chosen[kind] ? byId(chosen[kind]) : null;
    return v ? [{ ...v, dates: dates[kind] ?? [] }] : [];
  });
  return { base: household, schedule, ...(days.length ? { days } : {}) };
}

/** The layout showing now, in household time. */
export const layoutNow = (plan: DisplayLayoutPlan, s: HouseholdSettings, at: Date = new Date()): DisplayLayoutView => activeLayout(plan, localTime(s.timezone, at), localDate(s.timezone, at));

const layoutInput = z
  .object({
    name: z.string().trim().min(1).max(40),
    panels: z.array(z.string().max(40)).max(30),
    panelSizes: z.record(z.string().max(40), z.string().max(10)).optional(),
  })
  .strict();

export function registerLayouts(app: FastifyInstance): void {
  const db = app.db;
  const one = db.prepare('SELECT * FROM display_layouts WHERE id = ?');

  const membersOnly = (req: { auth?: { role: string } | null }) => {
    // A display gets its own layout through GET /api/settings, never the household's whole collection.
    if (req.auth?.role === 'display') throw forbidden('A wall display gets its layout with its settings');
  };

  app.get('/api/display/layouts', async (req): Promise<DisplayLayout[]> => {
    membersOnly(req);
    return readLayouts(db);
  });

  app.post('/api/display/layouts', { config: { admin: true } }, async (req): Promise<DisplayLayout> => {
    const body = parse(layoutInput, req.body ?? {});
    const count = (db.prepare('SELECT COUNT(*) AS n FROM display_layouts').get() as { n: number }).n;
    if (count >= MAX_LAYOUTS) throw forbidden(`You can keep up to ${MAX_LAYOUTS} layouts. Remove one first.`);
    const panels = cleanDisplayPanels(body.panels);
    const at = nowIso();
    const id = newId();
    db.prepare('INSERT INTO display_layouts (id, name, panels, panel_sizes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      body.name,
      JSON.stringify(panels),
      JSON.stringify(onlyFor(panels, cleanPanelSizes(body.panelSizes ?? {}))),
      at,
      at,
    );
    app.services.activity?.record({ module: 'settings', action: 'display-layout-created', recordType: 'display-layout', recordId: id, summary: `The wall layout "${body.name}" was made`, url: '/settings/display', actor: req, adminOnly: true });
    app.bus.publish('settings');
    return toLayout(one.get(id) as LayoutRow);
  });

  app.patch<{ Params: { id: string } }>('/api/display/layouts/:id', { config: { admin: true } }, async (req): Promise<DisplayLayout> => {
    const row = one.get(req.params.id) as LayoutRow | undefined;
    if (!row) throw notFound('No such layout');
    const body = parse(layoutInput.partial(), req.body ?? {});
    const current = toLayout(row);
    const panels = body.panels ? cleanDisplayPanels(body.panels) : current.panels;
    const sizes = onlyFor(panels, body.panelSizes ? cleanPanelSizes(body.panelSizes) : current.panelSizes);
    const recordAreas = watchDisplayAreas(app, req);
    db.prepare('UPDATE display_layouts SET name = ?, panels = ?, panel_sizes = ?, updated_at = ? WHERE id = ?').run(body.name ?? current.name, JSON.stringify(panels), JSON.stringify(sizes), nowIso(), row.id);
    recordAreas();
    app.bus.publish('settings');
    return toLayout(one.get(row.id) as LayoutRow);
  });

  app.delete<{ Params: { id: string } }>('/api/display/layouts/:id', { config: { admin: true } }, async (req) => {
    const row = one.get(req.params.id) as LayoutRow | undefined;
    if (!row) return { ok: true };
    const recordAreas = watchDisplayAreas(app, req);
    db.transaction(() => {
      db.prepare('DELETE FROM display_layouts WHERE id = ?').run(row.id);
      // Displays that showed it go back to the household default.
      for (const link of db.prepare('SELECT id, config FROM display_links').all() as { id: string; config: string }[]) {
        const config = json(link.config, {}) as Record<string, unknown>;
        if (config.layoutId === row.id) db.prepare('UPDATE display_links SET config = ? WHERE id = ?').run(JSON.stringify({ ...config, layoutId: null }), link.id);
      }
    })();
    const schedule = cleanSchedule(app.settings.get().display.schedule);
    if (schedule.some((e) => e.layoutId === row.id)) app.settings.patch({ display: { schedule: schedule.filter((e) => e.layoutId !== row.id) } });
    const dayLayouts = cleanDayLayouts(app.settings.get().display.dayLayouts);
    if (Object.values(dayLayouts).includes(row.id)) app.settings.patch({ display: { dayLayouts: Object.fromEntries(Object.entries(dayLayouts).filter(([, id]) => id !== row.id)) } });
    recordAreas();
    app.services.activity?.record({ module: 'settings', action: 'display-layout-removed', recordType: 'display-layout', recordId: row.id, summary: `The wall layout "${row.name}" was removed`, url: '/settings/display', actor: req, adminOnly: true });
    app.bus.publish('settings');
    return { ok: true };
  });
}
