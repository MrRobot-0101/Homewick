/**
 * Proactive Ember, quietly: at most one suggestion at a time, in the app (Today and Discover). Optional
 * notifications go through the existing notification service, off by default. Every suggestion has a reason and
 * the actions Show me, Cheaper, Another weekend and Stop suggesting this.
 *
 * Respects: the household switch, each member's frequency (weekly by default), quiet hours, muted kinds,
 * a 21-day cooldown per kind, de-duplication (one row per member and key), and dismissal stored on the server so
 * it holds on every device. A suggestion built on learned interests is only made while that member's learning is
 * on. Never shown on a wall display. A child gets none until an admin has turned learning and suggestions on
 * for that child (0.9.1).
 */
import type { FastifyInstance } from 'fastify';
import type { ID, IsoDate, PlanRequest, ProactiveKind, ProactiveSettings, ProactiveSuggestion } from '@homewick/shared';
import { entitled } from '../../../core/licensing/index.js';
import { handleSubject } from '../../../core/notification-subjects.js';
import { addDays, localDate, localTime, newId, nowIso, weekday } from '../../../core/util.js';
import type { EventService } from '../events/service.js';
import { minutesOf } from './hours.js';
import type { Planner } from './service.js';
import { categoriesFor } from './taste.js';

const COOLDOWN_DAYS = 21;
/** How long a suggestion stays on offer. */
const SUGGESTION_DAYS = 7;
const KINDS: ProactiveKind[] = ['weekend', 'dry-spell', 'favourite-announced', 'saved-expiring', 'weather-backup'];

interface Row {
  id: ID;
  member_id: ID;
  kind: ProactiveKind;
  dedupe_key: string;
  title: string;
  reason: string;
  request: string;
  created_at: string;
  dismissed_at: string | null;
}

export function proactiveService(app: FastifyInstance, planner: Planner, events: EventService, locked: (member: ID) => boolean = () => false) {
  const db = app.db;
  const q = {
    prefs: db.prepare('SELECT * FROM planner_proactive_prefs WHERE member_id = ?'),
    putPrefs: db.prepare(`INSERT INTO planner_proactive_prefs (member_id, frequency, quiet_start, quiet_end, muted, notify) VALUES (@member_id, @frequency, @quiet_start, @quiet_end, @muted, @notify)
      ON CONFLICT(member_id) DO UPDATE SET frequency = excluded.frequency, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, muted = excluded.muted, notify = excluded.notify`),
    latest: db.prepare('SELECT * FROM planner_proactive WHERE member_id = ? ORDER BY created_at DESC LIMIT 1'),
    open: db.prepare('SELECT * FROM planner_proactive WHERE member_id = ? AND dismissed_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1'),
    lastOfKind: db.prepare('SELECT created_at FROM planner_proactive WHERE member_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1'),
    get: db.prepare('SELECT * FROM planner_proactive WHERE id = ? AND member_id = ?'),
    insert: db.prepare('INSERT OR IGNORE INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    dismiss: db.prepare('UPDATE planner_proactive SET dismissed_at = ? WHERE id = ?'),
    prune: db.prepare('DELETE FROM planner_proactive WHERE created_at < ?'),
  };
  const tz = () => app.settings.get().timezone || 'Europe/London';

  function prefs(member: ID): ProactiveSettings {
    const r = q.prefs.get(member) as { frequency: ProactiveSettings['frequency']; quiet_start: string; quiet_end: string; muted: string; notify: number } | undefined;
    return {
      enabled: planner.settings().proactive && !locked(member),
      frequency: r?.frequency ?? 'weekly',
      quietStart: r?.quiet_start ?? '21:00',
      quietEnd: r?.quiet_end ?? '08:00',
      muted: r ? (JSON.parse(r.muted) as ProactiveKind[]) : [],
      notify: r?.notify === 1,
    };
  }

  function savePrefs(member: ID, p: Partial<ProactiveSettings>) {
    const cur = prefs(member);
    const next = { ...cur, ...p };
    q.putPrefs.run({ member_id: member, frequency: next.frequency, quiet_start: next.quietStart, quiet_end: next.quietEnd, muted: JSON.stringify(next.muted.filter((k) => KINDS.includes(k))), notify: next.notify ? 1 : 0 });
  }

  /** The day a suggestion is about has gone: there is nothing left to show. */
  const past = (r: Row) => ((JSON.parse(r.request) as Partial<PlanRequest>).date ?? '9999') < localDate(tz());

  /**
   * A notification about a suggestion ends when the suggestion is put away: any answer in the app (Show me, Cheaper,
   * Another weekend, Not now, Stop) sets `dismissed_at`, and a suggestion is only kept for a week. There is no button.
   */
  handleSubject(app, 'planner', {
    topics: ['discover'],
    state(about, memberId) {
      const row = q.get.get(about.id, memberId) as Row | undefined;
      if (!row) return { open: false, how: 'gone' };
      if (row.dismissed_at) return { open: false, how: 'done', by: memberId };
      return past(row) || row.created_at < new Date(Date.now() - SUGGESTION_DAYS * 86_400_000).toISOString() ? { open: false, how: 'expired' } : { open: true };
    },
  });

  function quiet(p: ProactiveSettings, at = new Date()): boolean {
    const now = minutesOf(localTime(tz(), at));
    const a = minutesOf(p.quietStart);
    const b = minutesOf(p.quietEnd);
    return a <= b ? now >= a && now < b : now >= a || now < b;
  }

  const toSuggestion = (r: Row): ProactiveSuggestion => ({ id: r.id, kind: r.kind, title: r.title, reason: r.reason, request: JSON.parse(r.request) as Partial<PlanRequest>, createdAt: r.created_at });

  /** A suggestion named after a listing is shown only while this person may still see that listing. */
  function listingWithheld(r: Row, role: string): boolean {
    const eventId = /^(?:se|fa):(.+)$/.exec(r.dedupe_key)?.[1];
    if (!eventId) return false;
    return !entitled(app, 'discover.localIntegrations') || (role === 'child' && !events.get(eventId, { role: 'child', memberId: r.member_id }));
  }

  /** The public demo shows one fixed sample suggestion (the coming Saturday); nothing is generated from visitors' data. */
  function demoSample(member: ID): ProactiveSuggestion | null {
    const today = localDate(tz());
    const sat = addDays(today, (6 - weekday(today) + 7) % 7 || 7);
    const key = `demo:${sat}`;
    if (db.prepare('SELECT 1 FROM planner_proactive WHERE member_id = ? AND dedupe_key = ?').get(member, key)) return null;
    return { id: `demo-${sat}`, kind: 'weekend', title: 'Saturday looks free', reason: 'Nothing is on your calendar between 10 and 5. Want a plan? (Sample suggestion in the demo.)', request: { date: sat }, createdAt: `${today}T08:00:00.000Z` };
  }

  /** The one suggestion to show now, if any. */
  function current(member: ID, role: string): ProactiveSuggestion | null {
    if (role === 'display') return null;
    if (app.config.demo) return prefs(member).enabled ? demoSample(member) : null;
    const p = prefs(member);
    if (!p.enabled || p.frequency === 'off' || quiet(p)) return null;
    const row = q.open.get(member, new Date(Date.now() - SUGGESTION_DAYS * 86_400_000).toISOString()) as Row | undefined;
    if (!row || p.muted.includes(row.kind) || past(row) || listingWithheld(row, role)) return null;
    return toSuggestion(row);
  }

  function due(member: ID, p: ProactiveSettings): boolean {
    const last = q.latest.get(member) as Row | undefined;
    if (!last) return true;
    const gap = p.frequency === 'fortnightly' ? 14 : 7;
    return Date.now() - Date.parse(last.created_at) >= gap * 86_400_000;
  }

  function coolingDown(member: ID, kind: ProactiveKind): boolean {
    const r = q.lastOfKind.get(member, kind) as { created_at: string } | undefined;
    return !!r && Date.now() - Date.parse(r.created_at) < COOLDOWN_DAYS * 86_400_000;
  }

  /** Look for something worth saying, best first, and keep at most one. */
  async function generate(member: ID): Promise<ProactiveSuggestion | null> {
    const p = prefs(member);
    if (!p.enabled || p.frequency === 'off' || app.config.demo) return null;
    if (!due(member, p)) return null;
    // Everything is read as this person would read it: a child is not offered what Discover keeps from children.
    const role = app.listMembers().find((m) => m.id === member)?.role;
    if (!role) return null;
    const viewer = { role, memberId: member };
    // Listings need the same entitlement as Discover's Events list.
    const listings = entitled(app, 'discover.localIntegrations');
    const today = localDate(tz());
    const candidates: { kind: ProactiveKind; key: string; title: string; reason: string; request: Partial<PlanRequest> }[] = [];

    // A confirmed outdoor plan with rain forecast: offer Plan B.
    for (const s of planner.list(viewer)) {
      if (s.status !== 'confirmed' || s.date < today || s.date > addDays(today, 3)) continue;
      const plan = planner.get(s.id, viewer);
      const chosen = plan.options.find((o) => o.id === plan.chosenOptionId) ?? plan.options[0];
      const outdoor = chosen?.stops.some((x) => x.kind === 'activity' && x.details.indoor === false);
      const fc = await app.services.weather?.forecast().catch(() => null);
      const rain = fc?.daily.find((d) => d.date === s.date)?.precipitationChance ?? 0;
      if (outdoor && rain >= 60) candidates.push({ kind: 'weather-backup', key: `wb:${s.id}:${s.date}`, title: `Rain is likely ${dayName(s.date)}`, reason: `Your plan is mostly outdoors. Here is an indoor Plan B, just in case.`, request: { date: s.date, modes: ['plan-b'] } });
    }

    // Something saved that ends soon.
    try {
      const saved = listings ? events.list({ from: today, to: addDays(today, 3), includeCancelled: false }, viewer).events.filter((e) => e.saved && e.endDate <= addDays(today, 3)) : [];
      for (const e of saved.slice(0, 1)) candidates.push({ kind: 'saved-expiring', key: `se:${e.id}`, title: `Last chance: ${e.title.slice(0, 80)}`, reason: `You saved this and it ends ${dayName(e.endDate)}.`, request: { date: e.startDate > today ? e.startDate : today } });
    } catch { /* Discover listings unavailable */ }

    // A newly announced listing in something they love (only from learned interests while learning is on).
    if (listings && planner.taste.learning(member)) {
      const strong = new Set(planner.taste.profile(member).inferred.filter((t) => t.strength === 'strong').map((t) => t.topic));
      if (strong.size) {
        try {
          const fresh = events.list({ from: today, to: addDays(today, 30), includeCancelled: false }, viewer).events
            .filter((e) => Date.now() - Date.parse(e.firstSeenAt) < 3 * 86_400_000 && categoriesFor(e.title + ' ' + e.categories.join(' ')).some((c) => strong.has(c)));
          const e = fresh[0];
          if (e) candidates.push({ kind: 'favourite-announced', key: `fa:${e.id}`, title: `New: ${e.title.slice(0, 80)}`, reason: 'Just announced, and it matches what you enjoy.', request: { date: e.startDate > today ? e.startDate : today } });
        } catch { /* unavailable */ }
      }
    }

    // A free weekend day, asked on Thursday or Friday. An empty calendar is a hint, not a promise.
    const wd = weekday(today);
    if (wd === 4 || wd === 5) {
      const sat = addDays(today, 6 - wd);
      if (!planner.allDayOn(sat, [member]) && !planner.busy(sat, [member]).some((b) => b.start < 17 * 60 && b.end > 10 * 60)) {
        candidates.push({ kind: 'weekend', key: `wk:${sat}`, title: 'Saturday looks free', reason: 'Nothing is on your calendar between 10 and 5. Want a plan?', request: { date: sat } });
      }
    }

    // A dry spell: no outing confirmed as "we went" for three weeks (only after they have used the planner).
    const mine = planner.list(viewer);
    if (mine.length && !mine.some((s) => s.status === 'done' && s.date >= addDays(today, -21))) {
      const nextSat = addDays(today, (6 - wd + 7) % 7 || 7);
      candidates.push({ kind: 'dry-spell', key: `ds:${today.slice(0, 7)}`, title: 'Time for a day out?', reason: 'It has been a few weeks since your last outing.', request: { date: nextSat } });
    }

    for (const c of candidates) {
      if (p.muted.includes(c.kind) || coolingDown(member, c.kind)) continue;
      const id = newId();
      const res = q.insert.run(id, member, c.kind, c.key, c.title, c.reason, JSON.stringify(c.request), nowIso());
      if (!res.changes) continue; // already suggested once: never twice
      if (p.notify && !quiet(p)) {
        await app.services.notify?.send({ kind: 'digest', title: c.title, body: c.reason, url: '/discover/plan', memberIds: [member], dedupeKey: `planner:${c.key}`, pref: 'dailyDigest', about: { type: 'planner', id } }).catch(() => {});
      }
      app.bus.publish('discover');
      return toSuggestion(q.get.get(id, member) as Row);
    }
    return null;
  }

  function act(member: ID, id: ID, action: 'show' | 'cheaper' | 'another-weekend' | 'dismiss' | 'stop'): { request: Partial<PlanRequest> | null } {
    if (app.config.demo && /^demo-\d{4}-\d{2}-\d{2}$/.test(id)) {
      const sat = id.slice(5);
      // Any answer puts the sample away (for the whole demo household, until the demo resets).
      q.insert.run(newId(), member, 'weekend', `demo:${sat}`, 'Saturday looks free', '', JSON.stringify({ date: sat }), nowIso());
      app.bus.publish('discover');
      if (action === 'dismiss' || action === 'stop') return { request: null };
      if (action === 'cheaper') return { request: { date: sat, modes: ['on-a-budget'] } };
      if (action === 'another-weekend') return { request: { date: addDays(sat, 7) } };
      return { request: { date: sat } };
    }
    const row = q.get.get(id, member) as Row | undefined;
    if (!row) return { request: null };
    const req = JSON.parse(row.request) as Partial<PlanRequest>;
    if (action === 'dismiss' || action === 'stop') {
      q.dismiss.run(nowIso(), row.id);
      if (action === 'stop') savePrefs(member, { muted: [...new Set([...prefs(member).muted, row.kind])] });
      app.bus.publish('discover');
      return { request: null };
    }
    q.dismiss.run(nowIso(), row.id);
    app.bus.publish('discover');
    if (action === 'another-weekend') {
      let date = addDays((req.date as IsoDate) ?? localDate(tz()), 7);
      while (date < localDate(tz())) date = addDays(date, 7);
      return { request: { ...req, date } };
    }
    // Tapped after the day (on a page left open): the suggestion just goes away.
    if (past(row)) return { request: null };
    if (action === 'cheaper') return { request: { ...req, modes: [...(req.modes ?? []), 'on-a-budget'] } };
    return { request: req };
  }

  async function job() {
    q.prune.run(new Date(Date.now() - 400 * 86_400_000).toISOString());
    if (!planner.settings().proactive) return;
    for (const m of app.listMembers()) await generate(m.id).catch((err) => app.log.warn({ err: (err as Error).message }, 'planner: proactive suggestion failed'));
  }

  return { prefs, savePrefs, current, generate, act, job, quiet };
}

function dayName(date: string): string {
  return 'on ' + new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}
