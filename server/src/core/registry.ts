/**
 * The household registry: one place where modules report what they cost and what is coming up,
 * so that the money module, Today, the wall display, Ember and reminders do not need to know
 * about every module individually.
 *
 *   app.registry.costs('vehicles', () => CostItem[])
 *   app.registry.agenda('pets', (from, to) => AgendaItem[])
 *
 * Providers are called lazily, on each read, and must be cheap and synchronous (a query or two, never one per record).
 * A provider that throws is logged and skipped; it never breaks the others.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AgendaItem, CostItem, ID, IsoDate, NotificationActionId, SessionRole, Topic } from '@homewick/shared';
import { handleSubject, type NotificationAbout } from './notification-subjects.js';
import { displayMayUse } from './devices.js';
import { entitled, requirementFor } from './licensing/index.js';
import { isModuleKey } from './modules.js';
import { LAST_CALENDAR_DAY, addDays, badRequest, isCalendarDay, isIsoDate, localDate, localTime, notFound } from './util.js';

export interface AgendaViewer {
  role: SessionRole;
  memberId: ID | null;
}

export interface Registry {
  /** Register (or replace) a module's cost provider. */
  costs(module: string, list: () => CostItem[]): void;
  /** Register (or replace) a module's agenda provider. `from`/`to` are inclusive local dates. */
  agenda(module: string, list: (from: IsoDate, to: IsoDate) => AgendaItem[]): void;
  /** Every module's costs. */
  allCosts(): CostItem[];
  /**
   * Every module's agenda items overlapping [from, to], soonest first; filtered for `viewer` when given. Areas in
   * `without` are left out, and a bill another area also has is then told by that area.
   */
  allAgenda(from: IsoDate, to: IsoDate, viewer?: AgendaViewer, without?: ReadonlySet<string>): AgendaItem[];
  /**
   * What a button on this module's agenda reminders can do. The reminder itself goes away on its own once the module
   * stops listing the item on that date; only the button needs this. `item` is always freshly read, never remembered.
   */
  agendaActions(module: string, actions: AgendaActions): void;
  /** Send any agenda reminders that are due today. Returns how many were sent. Idempotent per day. */
  sendDueReminders(now?: Date): Promise<number>;
}

export interface AgendaActions {
  /** What this member may do about it with one tap, today. Empty for nothing. */
  actions(item: AgendaItem, memberId: ID): NotificationActionId[];
  /**
   * The app's own route this button stands in for (any id will do: `/api/house/jobs/x/done`). The button needs whatever that
   * route needs, so records that are read-only on Free cannot be changed from a notification either.
   */
  route(item: AgendaItem): string;
  /** Do it, through the module's own code and rules, as the person making `req`. Never read `req.body`. */
  act(req: FastifyRequest, item: AgendaItem, action: NotificationActionId): unknown;
}

/** Everything an agenda item can come from says so on one of these when it changes. */
const AGENDA_TOPICS: readonly Topic[] = ['agenda', 'lists', 'pets', 'medicines', 'trips', 'occasions', 'vehicles', 'house', 'money', 'renewals', 'meals'];

/** How a reminder about this item is remembered. A merged item keeps one name whichever area's copy is kept. */
const aboutItem = (item: AgendaItem): NotificationAbout => ({
  type: 'agenda',
  id: item.alsoIn?.length ? `subject:${item.subject}` : `${item.module}:${item.id}`,
  date: item.date,
});

/** Local time of day from which the day's agenda reminders go out. */
const REMIND_FROM = '08:30';
/** How far ahead reminders can be asked for. */
const MAX_REMIND_DAYS = 120;

const dayDiff = (from: IsoDate, to: IsoDate): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

function whenText(days: number): string {
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30)} months`;
}

/** Areas that collect bills from everywhere; an item from the area the thing belongs to is kept in preference. */
const GENERAL_AREAS = new Set(['renewals', 'money']);

/**
 * The same bill or deadline reported by two areas on the same day (the car's MOT in Vehicles and in
 * Renewals) becomes one item: one line on Today and the wall, one set of reminders. The item kept is
 * the one on the calendar, else the one from the area it belongs to. Privacy only ever tightens: the
 * merged item is grown-ups only if either was, and hidden from everyone either was hidden from.
 * An area in `without` is one the caller does not want: it is only kept when no other area has the thing.
 */
export function mergeSameThing(items: AgendaItem[], without: ReadonlySet<string> = new Set()): AgendaItem[] {
  const groups = new Map<string, AgendaItem[]>();
  const out: AgendaItem[] = [];
  for (const item of items) {
    if (!item.subject) {
      out.push(item);
      continue;
    }
    const key = `${item.subject}|${item.date}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const rank = (i: AgendaItem) => (without.has(i.module) ? 4 : 0) + (i.eventId ? 0 : 2) + (GENERAL_AREAS.has(i.module) ? 1 : 0);
  for (const group of groups.values()) {
    const modules = new Set(group.map((i) => i.module));
    if (group.length === 1 || modules.size === 1) {
      // Two cars' MOTs on one day are two things: only different areas reporting one thing merge.
      out.push(...group);
      continue;
    }
    const sorted = [...group].sort((a, b) => rank(a) - rank(b) || a.module.localeCompare(b.module) || a.id.localeCompare(b.id));
    const keep = { ...sorted[0]! };
    const others = sorted.slice(1).filter((i) => i.module !== keep.module);
    const same = sorted.slice(1).filter((i) => i.module === keep.module);
    keep.adultOnly = group.some((i) => i.adultOnly);
    keep.hiddenFrom = [...new Set(group.flatMap((i) => i.hiddenFrom))];
    keep.remindDaysBefore = [...new Set([keep, ...others].flatMap((i) => i.remindDaysBefore))].sort((a, b) => b - a);
    keep.onCalendar = group.some((i) => i.onCalendar);
    keep.alsoIn = [...new Set(others.map((i) => i.module))];
    out.push(keep, ...same);
  }
  return out;
}

export function createRegistry(app: FastifyInstance): Registry {
  const costProviders = new Map<string, () => CostItem[]>();
  const agendaProviders = new Map<string, (from: IsoDate, to: IsoDate) => AgendaItem[]>();
  const agendaActions = new Map<string, AgendaActions>();

  /**
   * Every item (`items`: a bill two areas both keep is one of them; `each`: as every area reported it), and the areas that
   * could not be read, so nobody takes silence from them for "nothing there".
   */
  function collect(from: IsoDate, to: IsoDate, without?: ReadonlySet<string>): { items: AgendaItem[]; each: AgendaItem[]; failed: Set<string> } {
    const out: AgendaItem[] = [];
    const failed = new Set<string>();
    for (const [module, list] of agendaProviders) {
      if (!app.moduleEnabled(module)) continue;
      try {
        for (const item of list(from, to)) {
          const end = item.endDate ?? item.date;
          if (!isIsoDate(item.date) || end < from || item.date > to) continue;
          const full: AgendaItem = { ...item, module };
          // A link to a calendar event only counts while that event is still there.
          const live = full.eventId ? (app.services.calendar?.eventExists(full.eventId) ?? false) : false;
          full.eventId = live ? full.eventId : null;
          full.onCalendar = live || full.onCalendar === true;
          out.push(full);
        }
      } catch (err) {
        failed.add(module);
        app.log.error({ err, module }, 'registry: agenda provider failed');
      }
    }
    return { items: mergeSameThing(out, without), each: out, failed };
  }

  /** Who a reminder about this goes to. */
  function audience(item: AgendaItem): ID[] {
    const members = app.listMembers();
    const pool = (item.adultOnly ? members.filter((m) => m.role === 'admin' || m.role === 'adult') : members).map((m) => m.id);
    const named = item.memberIds.filter((id) => pool.includes(id));
    return (named.length ? named : pool).filter((id) => !item.hiddenFrom.includes(id));
  }

  /**
   * What a stored reminder was about, as things are now. A bill two areas both keep is looked up merged, as it was sent, so
   * that who it is for comes out the same; anything else as its own area lists it.
   */
  function find(about: NotificationAbout, now: { items: AgendaItem[]; each: AgendaItem[] }): AgendaItem[] {
    if (about.id.startsWith('subject:')) return now.items.filter((i) => i.date === about.date && i.subject === about.id.slice('subject:'.length));
    return now.each.filter((i) => i.date === about.date && `${i.module}:${i.id}` === about.id);
  }
  /** The area's button, unless this edition of Homewick does not include making that change. */
  const allowed = (item: AgendaItem): AgendaActions | undefined => {
    const handler = agendaActions.get(item.module);
    const need = handler && requirementFor('POST', handler.route(item));
    return need && !entitled(app, need.feature) ? undefined : handler;
  };
  /**
   * The area whose button applies. A bill two areas both keep has none: dealing with it in one may not settle the
   * other. Nor does a reminder sent for one, even if only one area keeps it now: by its subject alone it could be another car's.
   */
  const actionsOf = (about: NotificationAbout, item: AgendaItem, all: AgendaItem[]) =>
    about.id.startsWith('subject:') || (item.subject && all.some((i) => i.subject === item.subject && i.date === item.date && i.module !== item.module)) ? undefined : allowed(item);
  const window = () => {
    const today = localDate(app.settings.get().timezone);
    return { today, ...collect(today, addDays(today, MAX_REMIND_DAYS)) };
  };

  handleSubject(app, 'agenda', {
    topics: AGENDA_TOPICS,
    state(about, memberId, cache) {
      const key = 'agenda';
      const now = (cache.get(key) as ReturnType<typeof window> | undefined) ?? window();
      cache.set(key, now);
      const found = find(about, now);
      if (!found.length) {
        // An area that could not be read, or two areas sharing a bill when either could not: no news is not good news.
        const area = about.id.split(':', 1)[0]!;
        if (area === 'subject' ? now.failed.size > 0 : now.failed.has(area)) return { open: true };
        // The list only looks forward. A day that has gone by is out of date; one still to come has been dealt with.
        if (!about.date || about.date < now.today) return { open: false, how: 'expired' };
        return { open: false, how: 'gone' };
      }
      const item = found.find((i) => audience(i).includes(memberId));
      if (!item) return { open: false, how: 'gone' };
      return { open: true, actions: actionsOf(about, item, now.each)?.actions(item, memberId) ?? [] };
    },
    act(req, about, action) {
      const now = window();
      const [item] = find(about, now);
      const handler = item && actionsOf(about, item, now.each);
      if (!item || !handler) throw notFound('That is no longer waiting');
      return handler.act(req, item, action);
    },
  });

  function visible(item: AgendaItem, viewer: AgendaViewer): boolean {
    if (viewer.memberId && item.hiddenFrom.includes(viewer.memberId)) return false;
    // A wall display is seen by everyone, so anything hidden from someone stays off it.
    if (viewer.role === 'display' && item.hiddenFrom.length) return false;
    if (item.adultOnly && viewer.role !== 'admin' && viewer.role !== 'adult') return false;
    return true;
  }

  const registry: Registry = {
    costs(module, list) {
      costProviders.set(module, list);
    },
    agenda(module, list) {
      agendaProviders.set(module, list);
    },
    allCosts() {
      const out: CostItem[] = [];
      for (const [module, list] of costProviders) {
        if (!app.moduleEnabled(module)) continue;
        try {
          for (const item of list()) {
            if (!Number.isFinite(item.amount) || item.amount <= 0) continue;
            const kind = item.kind ?? (item.estimated ? 'estimated' : 'committed');
            out.push({ ...item, module, kind, estimated: item.estimated || kind === 'estimated', subject: item.subject ?? null, partOf: item.partOf ?? null });
          }
        } catch (err) {
          app.log.error({ err, module }, 'registry: cost provider failed');
        }
      }
      // "Part of" only holds while the cost it is part of is really being reported.
      const refs = new Set(out.map((c) => `${c.module}:${c.id}`));
      for (const c of out) if (c.partOf && (!refs.has(c.partOf) || c.partOf === `${c.module}:${c.id}`)) c.partOf = null;
      return out;
    },
    agendaActions(module, actions) {
      agendaActions.set(module, actions);
    },
    allAgenda(from, to, viewer, without) {
      return collect(from, to, without)
        .items.filter((item) => !without?.has(item.module) && (!viewer || visible(item, viewer)))
        .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
    },
    async sendDueReminders(now = new Date()) {
      const notify = app.services.notify;
      if (!notify) return 0;
      const tz = app.settings.get().timezone;
      if (localTime(tz, now) < REMIND_FROM) return 0;
      const today = localDate(tz, now);
      let sent = 0;
      for (const item of registry.allAgenda(today, addDays(today, MAX_REMIND_DAYS))) {
        const days = dayDiff(today, item.date);
        if (days < 0 || !item.remindDaysBefore.includes(days)) continue;
        const to = audience(item);
        if (!to.length) continue;
        try {
          await notify.send({
            kind: item.notifyKind,
            title: `${item.icon} ${item.title}`.trim(),
            body: [whenText(days), item.detail].filter(Boolean).join(' · '),
            url: item.url,
            memberIds: to,
            // A merged item keeps one key whichever area's copy is kept, so nobody is reminded twice.
            dedupeKey: item.alsoIn?.length ? `agenda:subject:${item.subject}:${item.date}:${days}` : `agenda:${item.module}:${item.id}:${item.date}:${days}`,
            about: aboutItem(item),
          });
          sent++;
        } catch (err) {
          app.log.error({ err, module: item.module }, 'registry: reminder failed');
        }
      }
      return sent;
    },
  };

  return registry;
}

/** Routes and the reminder job. Call after auth is registered. */
export function registerRegistry(app: FastifyInstance): void {
  app.get('/api/agenda', async (req): Promise<AgendaItem[]> => {
    const q = req.query as { from?: string; to?: string; without?: string };
    const from = q.from ?? localDate(app.settings.get().timezone);
    const refused = () => badRequest('from and to must be dates (YYYY-MM-DD), with to on or after from');
    if (!isCalendarDay(from)) throw refused();
    const month = addDays(from, 30);
    const to = q.to ?? (month < LAST_CALENDAR_DAY ? month : LAST_CALENDAR_DAY);
    if (!isCalendarDay(to) || to < from) throw refused();
    if (dayDiff(from, to) > 800) throw badRequest('That range is too long');
    const without = new Set(typeof q.without === 'string' ? q.without.split(',').filter(Boolean) : []);
    const items = app.registry.allAgenda(from, to, { role: req.auth!.role, memberId: req.auth!.memberId }, without);
    // A wall display set up to show only some areas gets nothing from the others (their routes already refuse it).
    if (req.auth!.role !== 'display') return items;
    return items.filter((item) => !isModuleKey(item.module) || displayMayUse(req, item.module));
  });

  app.get('/api/costs', { config: { adult: true } }, async (req): Promise<CostItem[]> => costsFor(app.registry.allCosts(), req.auth?.memberId ?? null));

  app.scheduler.every('agenda-reminders', 20 * 60_000, () => app.registry.sendDueReminders(), { runAtStart: true });
}

/** Whether `viewer` may see a private cost on its own line (`CostItem.privateTo`). */
function canSeeCost(item: CostItem, viewer: ID | null): boolean {
  const p = item.privateTo;
  if (!p) return true;
  if (!viewer) return false;
  if (p.hiddenFrom?.includes(viewer)) return false;
  return !p.memberIds?.length || p.memberIds.includes(viewer);
}

/**
 * Costs as one viewer may see them. A private cost (a present someone is keeping to themselves) still counts:
 *  - for another grown-up, inside one "Presents" figure per category, frequency and kind: no label, no
 *    recipient, no single price, and only the month of the earliest payment;
 *  - for the person it is a surprise for (`hiddenFrom`), a plan or allowance is left out altogether (it is not
 *    money spent, and even a pooled "Presents" figure would give the surprise away), while money actually
 *    committed is pooled under a neutral "Private spending" line, so their household totals still add up.
 */
export function costsFor(items: CostItem[], viewer: ID | null): CostItem[] {
  const shown: CostItem[] = [];
  const pooled = new Map<string, CostItem & { pence: number }>();
  for (const item of items) {
    if (canSeeCost(item, viewer)) {
      shown.push(item);
      continue;
    }
    // A breakdown of another cost is already counted there: nothing to add to the pool.
    if (item.partOf) continue;
    const kind = item.kind ?? (item.estimated ? 'estimated' : 'committed');
    const forMe = !!viewer && !!item.privateTo?.hiddenFrom?.includes(viewer);
    if (forMe && (kind === 'planned' || kind === 'allowance')) continue;
    const category = forMe ? 'other' : item.category;
    const key = `${category}|${item.frequency}|${kind}`;
    const month = item.nextDue ? (`${item.nextDue.slice(0, 7)}-01` as IsoDate) : null;
    const pence = Math.round(item.amount * 100);
    const pool = pooled.get(key);
    if (pool) {
      pool.pence += pence;
      if (month && (!pool.nextDue || month < pool.nextDue)) pool.nextDue = month;
      continue;
    }
    pooled.set(key, {
      id: `private-${category}-${item.frequency}-${kind}`,
      module: 'money',
      label: category === 'gifts' ? 'Presents' : 'Private spending',
      category,
      amount: 0,
      pence,
      frequency: item.frequency,
      nextDue: month,
      endsOn: null,
      url: '/money',
      estimated: item.estimated,
      kind,
      subject: null,
      partOf: null,
      privateTo: null,
    });
  }
  for (const { pence, ...pool } of pooled.values()) shown.push({ ...pool, amount: pence / 100 });
  return shown;
}
