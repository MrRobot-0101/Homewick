import type { FastifyInstance } from 'fastify';
import type { EventOccurrence } from '@homewick/shared';
import { addDays, badRequest, localDate } from '../../core/util.js';
import { CATALOGUE } from './catalogue.js';
import { wordsOf } from './suggestions.js';

const topics = new Map(CATALOGUE.map((t) => [t.key, new Set(t.keywords.flatMap(wordsOf))]));
const vocabulary = new Set([...topics.values()].flatMap((words) => [...words]));
type CalendarItem = Pick<EventOccurrence, 'source' | 'memberIds' | 'id' | 'title'>;

/** Derive scores locally. Never return calendar text or expand a recurring series into multiple votes. */
export function preferences(member: string, events: CalendarItem[], taps: { idea: string; days: number }[]) {
  const calendar = new Map<string, number>();
  const seen = new Set<string>();
  for (const event of events) {
    if (event.source !== 'local' || seen.has(event.id) || (event.memberIds.length && !event.memberIds.includes(member))) continue;
    seen.add(event.id);
    for (const word of new Set(wordsOf(event.title))) {
      if (vocabulary.has(word)) calendar.set(word, (calendar.get(word) ?? 0) + 1);
    }
  }
  const scores: Record<string, number> = {};
  for (const [idea, words] of topics) {
    const matches = Math.max(0, ...[...words].map((word) => calendar.get(word) ?? 0));
    let score = matches ? 5 + Math.min(matches, 3) * 2 : 0;
    for (const tap of taps) {
      if (tap.idea === idea) score += 6 + Math.min(tap.days, 3) * 2;
      else if ([...words].some((w) => topics.get(tap.idea)?.has(w))) score += 3;
    }
    if (score) scores[idea] = Math.min(16, score);
  }
  return scores;
}

export function ideaHistory(app: FastifyInstance) {
  const db = app.db;
  const today = () => localDate(app.settings.get().timezone);
  const cutoff = () => addDays(today(), -29);
  // 0.9.0: the household's learning switch and the member's own planner setting (What Ember knows about me)
  // are stricter controls that also apply here.
  const householdOff = () => {
    const row = db.prepare("SELECT value FROM planner_settings WHERE key = 'settings'").get() as { value: string } | undefined;
    try {
      return row ? (JSON.parse(row.value) as { learning?: boolean }).learning === false : false;
    } catch {
      return false;
    }
  };
  /**
   * 0.9.1: nothing is learned about a child unless an admin has turned learning on for that child
   * (discover_child_learning). True for a child nobody has done that for. Grown-ups are never locked.
   */
  function locked(member: string) {
    const role = (db.prepare('SELECT role FROM members WHERE id = ?').get(member) as { role: string } | undefined)?.role;
    return role === 'child' && !db.prepare('SELECT 1 FROM discover_child_learning WHERE member_id = ?').get(member);
  }
  /**
   * Everything learned about one person, removed now: taps, signals, topics and place marks (never "never suggest
   * again"). What was recorded while they were a grown-up stays. Topics carry no date, so they stay only for someone
   * who was a grown-up from the start.
   */
  const forget = db.transaction((member: string) => {
    const until = (db.prepare('SELECT until FROM discover_kept_private WHERE member_id = ?').get(member) as { until: string } | undefined)?.until;
    const times = [...(app.services.members?.grownUpTimes?.(member) ?? []), ...(until ? [{ since: '', until }] : [])];
    const day = (at: string) => localDate(app.settings.get().timezone, new Date(at));
    // By day, for someone who was a child first, only the days wholly inside a grown-up time: not the two it changed on.
    const days = times.map((t) => (t.since ? [day(t.since), day(t.until)] : ['', addDays(day(t.until), 1)]));
    const keptDays = days.map(() => ' AND NOT (day > ? AND day < ?)').join('');
    const keptTimes = times.map(() => ' AND NOT (created_at >= ? AND created_at <= ?)').join('');
    const moments = times.flatMap((t) => [t.since, t.until]);
    db.prepare(`DELETE FROM discover_idea_taps WHERE member_id = ?${keptDays}`).run(member, ...days.flat());
    db.prepare(`DELETE FROM planner_signals WHERE member_id = ?${keptDays}`).run(member, ...days.flat());
    if (!times.some((t) => t.since === '')) db.prepare('DELETE FROM planner_taste_topics WHERE member_id = ?').run(member);
    db.prepare(`DELETE FROM planner_place_marks WHERE member_id = ? AND mark <> 'never'${keptTimes}`).run(member, ...moments);
    db.prepare('UPDATE planner_place_marks SET before_hidden = NULL WHERE member_id = ?').run(member);
    db.prepare(`DELETE FROM planner_proactive WHERE member_id = ?${keptTimes}`).run(member, ...moments);
  });
  function enabled(member: string) {
    if (app.config.demo || householdOff() || locked(member)) return false;
    const taste = db.prepare('SELECT learning FROM planner_taste WHERE member_id = ?').get(member) as { learning: number } | undefined;
    return taste?.learning !== 0 && !db.prepare('SELECT 1 FROM discover_opt_out WHERE member_id = ?').get(member);
  }
  /** Calendar history from before a "clear what Ember learned" is never used again; nor anything about a forgotten topic. */
  function usable(member: string) {
    const reset = (db.prepare('SELECT reset_at FROM planner_taste WHERE member_id = ?').get(member) as { reset_at: string | null } | undefined)?.reset_at ?? null;
    const forgotten = new Map((db.prepare('SELECT topic, forgotten_at FROM planner_taste_topics WHERE member_id = ? AND forgotten_at IS NOT NULL').all(member) as { topic: string; forgotten_at: string }[]).map((r) => [r.topic, r.forgotten_at]));
    return { reset, forgotten };
  }
  return {
    enabled,
    locked,
    roleChanged(member: string, from: string, to: string) {
      // Everything learned so far is from a grown-up time only for someone who was a grown-up from the start.
      if (from !== 'child' && to === 'child' && app.services.members?.grownUpTimes?.(member).some((t) => t.since === '')) db.prepare('INSERT OR REPLACE INTO discover_kept_private (member_id, until) VALUES (?, ?)').run(member, new Date().toISOString());
    },
    /** An admin's switch for one child. Off (the default) also removes what was learned about them (see `forget`). */
    setChildLearning(child: string, on: boolean, by: string | null) {
      if (app.config.demo) return;
      if (on) db.prepare('INSERT OR IGNORE INTO discover_child_learning (member_id, enabled_by, enabled_at) VALUES (?, ?, ?)').run(child, by, new Date().toISOString());
      else {
        db.prepare('DELETE FROM discover_child_learning WHERE member_id = ?').run(child);
        forget(child);
      }
    },
    usable,
    setEnabled: db.transaction((member: string, on: boolean) => {
      if (app.config.demo) return;
      if (on) db.prepare('DELETE FROM discover_opt_out WHERE member_id = ?').run(member);
      else {
        db.prepare('INSERT OR IGNORE INTO discover_opt_out VALUES (?)').run(member);
        db.prepare('DELETE FROM discover_idea_taps WHERE member_id = ?').run(member);
      }
    }),
    open(member: string, idea: string) {
      if (!topics.has(idea)) throw badRequest('Unknown idea');
      if (enabled(member)) db.prepare('INSERT OR IGNORE INTO discover_idea_taps VALUES (?, ?, ?)').run(member, idea, today());
    },
    taps(member: string) {
      return db.prepare('SELECT idea, COUNT(*) AS days, MAX(day) AS last FROM discover_idea_taps WHERE member_id = ? AND day >= ? GROUP BY idea')
        .all(member, cutoff()) as { idea: string; days: number; last: string }[];
    },
    prune() {
      db.prepare('DELETE FROM discover_idea_taps WHERE day < ?').run(cutoff());
    },
  };
}
