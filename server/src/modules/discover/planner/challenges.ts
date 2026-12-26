/**
 * Challenges: editable goals the household (or one person, privately) works towards, such as 12 dates, exploring
 * the county, ten free family outings, a seasonal adventure each season, or a milestone list. Progress comes only
 * from outings someone confirmed with "We went" and from manual ticks: a calendar entry alone never counts.
 * Nothing is shared or published automatically. Dismissing hides a challenge; undoing brings it back.
 */
import { isPrivateKind, MODES } from './modes.js';
import type { FastifyInstance } from 'fastify';
import type { Challenge, ChallengeInput, ChallengeTemplate, ID, IsoDate, PlanOption, PlanRequest } from '@homewick/shared';
import { addDays, badRequest, forbidden, httpError, localDate, newId, notFound, nowIso } from '../../../core/util.js';

export const TEMPLATES: Record<Exclude<ChallengeTemplate, 'custom'>, { title: string; target: number; rule: string; scope: 'household' | 'personal'; days: number | null }> = {
  'twelve-dates': { title: '12 dates this year', target: 12, rule: 'Date nights and outings for two grown-ups, marked "We went".', scope: 'household', days: 365 },
  'explore-your-county': { title: 'Explore your county', target: 10, rule: 'Outings to 10 different towns, marked "We went".', scope: 'household', days: 365 },
  'ten-free-outings': { title: 'Ten free family outings', target: 10, rule: 'Outings with no entry costs, marked "We went".', scope: 'household', days: 365 },
  'seasonal-adventures': { title: 'An adventure every season', target: 4, rule: 'One outing in each season, marked "We went".', scope: 'household', days: 365 },
  milestones: { title: 'Our milestone list', target: 5, rule: 'Tick off each milestone yourselves.', scope: 'household', days: null },
};

/** Far more than a family uses; they keep the list quick to read. */
const MOST_TICKS = 300;
const MOST_CHALLENGES = 100;

interface Row {
  id: ID; template: ChallengeTemplate; title: string; scope: 'household' | 'personal'; owner_id: ID; target: number; start_date: string; end_date: string | null; dismissed: number; completed_at: string | null; created_at: string;
}

const season = (d: IsoDate): string => ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'][Number(d.slice(5, 7)) - 1]!;

export function challengeService(app: FastifyInstance) {
  const db = app.db;
  const tz = () => app.settings.get().timezone || 'Europe/London';
  const q = {
    visibleEntries: db.prepare(`SELECT e.id, e.title, e.date, e.source, p.owner_id, p.shared_with, p.private, p.request
      FROM planner_challenge_entries e LEFT JOIN planner_plans p ON p.id = e.plan_id
      WHERE e.challenge_id = ? ORDER BY e.date`),
    all: db.prepare('SELECT * FROM planner_challenges ORDER BY created_at'),
    get: db.prepare('SELECT * FROM planner_challenges WHERE id = ?'),
    insert: db.prepare('INSERT INTO planner_challenges (id, template, title, scope, owner_id, target, start_date, end_date, dismissed, completed_at, created_at) VALUES (@id, @template, @title, @scope, @owner_id, @target, @start_date, @end_date, 0, NULL, @created_at)'),
    update: db.prepare('UPDATE planner_challenges SET title = @title, target = @target, end_date = @end_date, dismissed = @dismissed, completed_at = @completed_at WHERE id = @id'),
    remove: db.prepare('DELETE FROM planner_challenges WHERE id = ?'),
    entries: db.prepare('SELECT * FROM planner_challenge_entries WHERE challenge_id = ? ORDER BY date'),
    ticks: db.prepare("SELECT COUNT(*) AS n FROM planner_challenge_entries WHERE challenge_id = ? AND source = 'manual'"),
    owned: db.prepare('SELECT COUNT(*) AS n FROM planner_challenges WHERE owner_id = ?'),
    planStops: db.prepare('SELECT confirmed_option, body FROM planner_plans WHERE id = ?'),
    addEntry: db.prepare('INSERT OR IGNORE INTO planner_challenge_entries (id, challenge_id, title, date, source, plan_id, town, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    removeEntry: db.prepare('DELETE FROM planner_challenge_entries WHERE id = ? AND challenge_id = ?'),
    removeOutingEntry: db.prepare("DELETE FROM planner_challenge_entries WHERE challenge_id = ? AND plan_id = ? AND source = 'outing'"),
  };

  // The date-night challenge is for grown-ups: a child neither sees it nor its entries (even if one was set up before this rule).
  const adultsOnly = (r: Row) => r.template === 'twelve-dates';
  const canSee = (r: Row, member: ID, role?: string) => !(role === 'child' && adultsOnly(r)) && (r.scope === 'household' || r.owner_id === member);
  const canChange = (r: Row, member: ID, role: string) => r.owner_id === member || (r.scope === 'household' && (role === 'admin' || role === 'adult'));

  function present(r: Row, member?: ID, role?: string): Challenge & { canManage?: boolean } {
    // Sharing, membership and roles can all change after the outing was counted.
    // The same rule applies to titles saved by older versions of Homewick.
    const entries = q.visibleEntries.all(r.id) as {
      id: ID; title: string; date: string; source: 'outing' | 'manual';
      owner_id: ID | null; shared_with: string | null; private: number | null; request: string | null;
    }[];
    const audience = app.listMembers().filter((m) => canSee(r, m.id, m.role));
    function titleFor(e: typeof entries[number]): string {
      if (e.source === 'manual') return e.title;
      if (!e.owner_id || !e.shared_with || !e.request || !audience.length || (r.scope === 'household' && e.private !== 0)) return 'An outing';
      try {
        const ids: unknown = JSON.parse(e.shared_with);
        const modes: unknown = JSON.parse(e.request).modes;
        if (!Array.isArray(ids) || !Array.isArray(modes)) return 'An outing';
        if (r.scope === 'household' && isPrivateKind(modes)) return 'An outing';
        const restricted = modes.some((mode) => MODES.find((m) => m.mode === mode)?.adultsOnly !== false);
        return audience.every((m) => (m.id === e.owner_id || ids.includes(m.id)) && !(restricted && m.role === 'child')) ? e.title : 'An outing';
      } catch {
        return 'An outing';
      }
    }
    return {
      id: r.id, template: r.template, title: r.title, scope: r.scope, ownerId: r.owner_id, target: r.target, progress: entries.length,
      rule: r.template === 'custom' ? 'Tick it off yourselves, or count outings you mark "We went".' : TEMPLATES[r.template].rule,
      startDate: r.start_date, endDate: r.end_date, dismissed: r.dismissed === 1, completedAt: r.completed_at,
      entries: entries.map((e) => ({ id: e.id, title: titleFor(e), date: e.date, source: e.source })),
      canManage: member === undefined ? undefined : canChange(r, member, role ?? ''),
    };
  }

  function row(id: ID, member: ID, role?: string): Row {
    const r = q.get.get(id) as Row | undefined;
    if (!r || !canSee(r, member, role)) throw notFound('No such challenge');
    return r;
  }

  function list(member: ID, role?: string): (Challenge & { canManage?: boolean })[] {
    return (q.all.all() as Row[]).filter((r) => canSee(r, member, role)).map((r) => present(r, member, role));
  }

  function create(input: ChallengeInput, member: ID, role: string): Challenge {
    const t = input.template === 'custom' ? null : TEMPLATES[input.template];
    const scope = input.scope ?? t?.scope ?? 'personal';
    if (scope === 'household' && role === 'child') throw forbidden('A grown-up sets household challenges');
    if (input.template === 'twelve-dates' && role === 'child') throw forbidden('That challenge is for grown-ups');
    const start = input.startDate ?? localDate(tz());
    const r: Row = {
      id: newId(), template: input.template, title: (input.title ?? t?.title ?? 'Our challenge').trim().slice(0, 120), scope, owner_id: member,
      target: Math.max(1, Math.min(100, input.target ?? t?.target ?? 5)), start_date: start,
      end_date: input.endDate !== undefined ? input.endDate : t?.days ? addDays(start, t.days - 1) : null, dismissed: 0, completed_at: null, created_at: nowIso(),
    };
    if (!r.title) throw badRequest('title: give it a name');
    if ((q.owned.get(member) as { n: number }).n >= MOST_CHALLENGES) throw httpError(409, 'too_many', 'You have as many challenges as there is room for. Remove one first.');
    q.insert.run(r);
    app.bus.publish('discover');
    return present(r, member, role);
  }

  function patch(id: ID, p: { title?: string; target?: number; endDate?: IsoDate | null; dismissed?: boolean }, member: ID, role: string): Challenge {
    const r = row(id, member, role);
    if (!canChange(r, member, role)) throw forbidden('Only a grown-up or whoever set it can change this');
    const next: Row = { ...r, title: p.title?.trim().slice(0, 120) || r.title, target: p.target ? Math.max(1, Math.min(100, p.target)) : r.target, end_date: p.endDate !== undefined ? p.endDate : r.end_date, dismissed: p.dismissed === undefined ? r.dismissed : p.dismissed ? 1 : 0 };
    next.completed_at = present(next).progress >= next.target ? (r.completed_at ?? localDate(tz())) : null;
    q.update.run(next);
    app.bus.publish('discover');
    return present(next, member, role);
  }

  function remove(id: ID, member: ID, role: string) {
    const r = row(id, member, role);
    if (!canChange(r, member, role)) throw forbidden('Only a grown-up or whoever set it can remove this');
    q.remove.run(r.id);
    app.bus.publish('discover');
  }

  function tick(id: ID, entry: { title: string; date?: IsoDate }, member: ID, role: string): Challenge {
    const r = row(id, member, role);
    if (!canChange(r, member, role) && !(r.scope === 'household')) throw forbidden('Not yours to tick');
    const date = entry.date ?? localDate(tz());
    if (date > localDate(tz())) throw badRequest('date: that has not happened yet');
    if ((q.ticks.get(r.id) as { n: number }).n >= MOST_TICKS) throw httpError(409, 'too_many', 'This challenge has no room for more ticks.');
    q.addEntry.run(newId(), r.id, entry.title.trim().slice(0, 120) || 'Done', date, 'manual', null, null, nowIso());
    return settle(r, member, role);
  }

  function untick(id: ID, entryId: ID, member: ID, role: string): Challenge {
    const r = row(id, member, role);
    if (!canChange(r, member, role)) throw forbidden('Not yours to change');
    q.removeEntry.run(entryId, r.id);
    return settle(r, member, role);
  }

  function settle(r: Row, member?: ID, role?: string): Challenge & { canManage?: boolean } {
    const c = present(r);
    const completed = c.progress >= r.target ? (r.completed_at ?? localDate(tz())) : null;
    if (completed !== r.completed_at) q.update.run({ ...r, completed_at: completed });
    app.bus.publish('discover');
    return present({ ...r, completed_at: completed }, member, role);
  }

  /**
   * The town of a counted outing. An entry holds it only when everyone who sees the challenge can see the plan, so
   * otherwise it is read from the plan itself, and nothing more is kept.
   */
  function townOf(e: { town: string | null; plan_id: string | null }): string | null {
    if (e.town || !e.plan_id) return e.town;
    const plan = q.planStops.get(e.plan_id) as { confirmed_option: string | null; body: string } | undefined;
    if (!plan) return null;
    const option = (plan.confirmed_option ? JSON.parse(plan.confirmed_option) : (JSON.parse(plan.body) as { options: PlanOption[] }).options[0]) as PlanOption | undefined;
    return option?.stops.find((s) => s.kind === 'activity')?.town ?? null;
  }

  /**
   * Bring every matching challenge in line with how people said the outing went. Called after each "We went" or
   * "We didn't go", so changing your mind, or two people marking the same trip, leaves one entry (or none) per plan:
   * the outing counts while anyone it counts for said "We went", and stops counting when nobody does.
   * Privacy: a household challenge is seen by people who may not be able to see the plan, so its entry carries the
   * outing's title only when the plan is not private and every person who can see that challenge can also see the plan;
   * otherwise it is recorded as "An outing" with its date (it still counts, so a family can work towards its goal, but
   * nothing about what or where leaks). Personal challenges are seen only by their owner, who can see the plan.
   */
  function countOuting(plan: { id: ID; request: PlanRequest; date: IsoDate; ownerId: ID; sharedWith: ID[]; private: boolean; adultsOnly: boolean }, option: PlanOption, outcomes: { memberId: ID; went: boolean }[], adults: number, children: number) {
    const members = app.listMembers();
    const sees = (m: { id: ID; role: string }) => (m.id === plan.ownerId || plan.sharedWith.includes(m.id)) && !(m.role === 'child' && plan.adultsOnly);
    for (const r of q.all.all() as Row[]) {
      if (r.dismissed || plan.date < r.start_date || (r.end_date && plan.date > r.end_date)) continue;
      const went = outcomes.some((o) => o.went && (r.scope === 'household' ? canSee(r, o.memberId, members.find((m) => m.id === o.memberId)?.role) : o.memberId === r.owner_id));
      const all = q.entries.all(r.id) as { town: string | null; date: string; plan_id: string | null; source: string }[];
      const mine = all.find((e) => e.plan_id === plan.id);
      if (!went) {
        if (mine) q.removeOutingEntry.run(r.id, plan.id);
        settle(r);
        continue;
      }
      if (mine) continue;
      const existing = all.filter((e) => e.plan_id !== plan.id);
      const town = option.stops.find((s) => s.kind === 'activity')?.town ?? null;
      // "Free" means no entry fees: lunch, parking and travel are not part of it.
      const activities = new Set(option.stops.filter((x) => x.kind === 'activity').map((x) => x.id));
      const entryLines = option.money.lines.filter((l) => l.stopId !== null && activities.has(l.stopId) && !l.label.startsWith('Parking at '));
      const entryCost = entryLines.reduce((a, l) => a + (l.amountMinor ?? 1), 0);
      let counts = false;
      switch (r.template) {
        case 'twelve-dates': counts = plan.request.modes.includes('date-night') || (adults === 2 && children === 0); break;
        case 'explore-your-county': counts = !!town && !existing.some((e) => townOf(e) === town); break;
        case 'ten-free-outings': counts = entryLines.length > 0 && entryCost === 0; break;
        case 'seasonal-adventures': counts = !existing.some((e) => season(e.date) === season(plan.date)); break;
        case 'custom': counts = true; break;
        case 'milestones': counts = false; break;
      }
      if (counts) {
        const audience = members.filter((m) => canSee(r, m.id, m.role));
        const open = !plan.private && audience.every(sees);
        q.addEntry.run(newId(), r.id, open ? option.title : 'An outing', plan.date, 'outing', plan.id, open ? town : null, nowIso());
      }
      settle(r);
    }
  }

  return { list, create, patch, remove, tick, untick, countOuting };
}
