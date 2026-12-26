/**
 * What Ember knows about me: one place for a member's explicit preferences and what has been learned.
 *
 * Weighting (strongest first): things the member told us (explicit, pinned), feedback after an outing, saves,
 * confirmed plans, drafts, then opens (Discover taps) and matching calendar activities. Weak signals fade over
 * 180 days, repeats are capped, and doing nothing is never read as a dislike. "Too expensive" changes price fit,
 * not the topic. Learning off (the member's or the household's) means nothing is recorded and nothing learned is
 * used, everywhere: plans, Discover, Ember tools, proactive suggestions and background jobs.
 *
 * Children (0.9.1): learning is off for a child until an admin turns it on for that child, and only an admin can.
 * The child can still turn it off, pause it, and clear or forget things. See preferences.ts (`locked`).
 *
 * Forgetting a topic or clearing everything leaves a marker, so the same old taps, calendar entries and feedback
 * cannot rebuild it straight away. Only newer activity counts after that.
 *
 * Sensitive needs (access, memberships) are only ever what the member chose. Nothing medical, relational or about
 * eligibility is inferred from private data, and no membership numbers or log-ins are stored.
 */
import type { EventOccurrence, ID, InferredTopic, IsoDate, TasteAction, TasteExplicit, TasteProfile } from '@homewick/shared';
import { addDays, forbidden } from '../../../core/util.js';
import { CATALOGUE } from '../catalogue.js';
import { preferences } from '../preferences.js';
import type { GroupTaste } from './engine.js';
import { CATEGORY_LABEL } from './model.js';
import { EMPTY_EXPLICIT, type PlannerStore } from './store.js';

/** Words people and the catalogue use → the planner's category vocabulary. */
const WORD_CATEGORY: [RegExp, string][] = [
  [/\b(wildlife|animals?|zoos?|birds?|aquariums?|falconry|owls?)\b/, 'animals'],
  [/\b(walk(?:s|ing)?|hik(?:e|es|ing)|rambl\w*)\b/, 'walk'],
  [/\b(beach(?:es)?|seaside|coast\w*)\b/, 'beach'],
  [/\b(views?|scenic|sunsets?|lookouts?)\b/, 'scenic'],
  [/\b(woods?|woodland|forests?|nature|trees)\b/, 'woodland'],
  [/\b(parks?|gardens?|playgrounds?)\b/, 'park'],
  [/\b(picnics?)\b/, 'picnic'],
  [/\b(stars?|stargazing|astronomy)\b/, 'stargazing'],
  [/\b(history|heritage|castles?|historic|trams?|steam)\b/, 'heritage'],
  [/\b(museums?)\b/, 'museum'],
  [/\b(galler(?:y|ies)|art|painting|drawing)\b/, 'gallery'],
  [/\b(farms?)\b/, 'farm'],
  [/\b(markets?|shopping|vintage|bargains)\b/, 'market'],
  [/\b(caf[eé]s?|coffee|cake|cakes|baking|brunch|food|cooking|dinner|lunch|restaurants?)\b/, 'food'],
  [/\b(crafts?|pottery|workshops?|making|models|building)\b/, 'workshop'],
  [/\b(sports?|climbing|bowling|football|fitness|yoga)\b/, 'sport'],
  [/\b(swim(?:ming)?|pools?)\b/, 'swimming'],
  [/\b(community|clubs?|groups?)\b/, 'community'],
  [/\b(volunteer\w*)\b/, 'volunteering'],
  [/\b(theatre|shows?|comedy|musicals?|panto)\b/, 'theatre'],
  [/\b(cinema|films?|movies?)\b/, 'cinema'],
];

export function categoriesFor(text: string): string[] {
  const t = text.toLowerCase();
  return [...new Set(WORD_CATEGORY.filter(([re]) => re.test(t)).map(([, c]) => c))];
}

const IDEA_CATEGORIES = new Map(CATALOGUE.map((t) => [t.key, categoriesFor([t.title, ...t.keywords].join(' '))]));

const SIGNAL_WEIGHT: Record<string, number> = {
  went: 5, liked: 6, return: 8, save: 4, plan: 3, draft: 2, never: -10, 'not-for-us': -6,
};
const FADE_DAYS = 180;
const PER_KIND_CAP = 3;

export interface TasteDeps {
  store: PlannerStore;
  today(): IsoDate;
  /** The day, in the household's time zone, that a stored time falls on. */
  dayOf(at: string): IsoDate;
  householdLearning(): boolean;
  /** The patch's per-member switch (discover_opt_out) and taps. */
  history: { enabled(member: ID): boolean; locked(member: ID): boolean; taps(member: ID): { idea: string; days: number; last: IsoDate }[]; setEnabled(member: ID, on: boolean): void };
  /** Calendar occurrences 45 days back through six weeks ahead (null when the calendar is unavailable). */
  calendar(): EventOccurrence[] | null;
  deleteTaps(member: ID): void;
  now(): Date;
  /** The public demo: show fixed sample topics, learn nothing. */
  demo?: () => boolean;
}

/** What the demo shows under "What Ember picked up": fixed samples, the same for every visitor. */
const DEMO_TOPICS: InferredTopic[] = [
  { topic: 'animals', label: 'wildlife', strength: 'strong', from: ['feedback', 'plans'], pinned: true, lastSeen: null },
  { topic: 'walk', label: 'walks', strength: 'some', from: ['calendar', 'saved'], pinned: false, lastSeen: null },
  { topic: 'museum', label: 'museums', strength: 'light', from: ['opened'], pinned: false, lastSeen: null },
];

export function tasteService(d: TasteDeps) {
  const { store } = d;
  const q = store.q;

  function explicitOf(member: ID): TasteExplicit {
    const row = store.tasteRow(member);
    return { ...EMPTY_EXPLICIT, ...store.json<Partial<TasteExplicit>>(row?.explicit, {}) };
  }

  /** May we record and use learned signals for this member? */
  function learning(member: ID): boolean {
    const row = store.tasteRow(member);
    return d.householdLearning() && d.history.enabled(member) && (row ? row.learning === 1 : true);
  }

  function recording(member: ID): boolean {
    if (!learning(member)) return false;
    const paused = store.tasteRow(member)?.paused_until;
    return !paused || paused < d.today();
  }

  /** Record a signal (a save, a draft, a confirmed plan, feedback). Dropped when learning is off or paused. */
  function signal(member: ID, categories: string[], kind: keyof typeof SIGNAL_WEIGHT | 'price'): void {
    if (!recording(member)) return;
    const day = d.today();
    for (const c of new Set(categories)) q.signal.run(member, c, kind, day);
  }

  function topicRows(member: ID) {
    return q.topics.all(member) as { topic: string; pinned: number; forgotten_at: string | null; strength: string | null }[];
  }

  /** Learned weights per category, with where they came from. Empty when learning is off. */
  function inferred(member: ID): Map<string, { weight: number; from: Set<InferredTopic['from'][number]>; lastSeen: IsoDate | null }> {
    const out = new Map<string, { weight: number; from: Set<InferredTopic['from'][number]>; lastSeen: IsoDate | null }>();
    if (!learning(member)) return out;
    const row = store.tasteRow(member);
    const resetDay = row?.reset_at?.slice(0, 10) ?? null;
    const topics = new Map(topicRows(member).map((t) => [t.topic, t]));
    const forgottenDay = (c: string) => {
      const at = topics.get(c)?.forgotten_at;
      return at ? d.dayOf(at) : null;
    };
    const add = (c: string, w: number, from: InferredTopic['from'][number], day: IsoDate | null) => {
      const f = forgottenDay(c);
      if (f && (!day || day <= f)) return;
      const cur = out.get(c) ?? { weight: 0, from: new Set(), lastSeen: null };
      cur.weight += w;
      cur.from.add(from);
      if (day && (!cur.lastSeen || day > cur.lastSeen)) cur.lastSeen = day;
      out.set(c, cur);
    };

    // Saves, plans and feedback, fading over 180 days, at most three of a kind per topic.
    const since = addDays(d.today(), -FADE_DAYS);
    const counts = new Map<string, number>();
    for (const s of q.signals.all(member, since) as { topic: string; kind: string; day: string }[]) {
      if (s.kind === 'price' || (resetDay && s.day <= resetDay)) continue;
      const key = `${s.topic}|${s.kind}`;
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (n > PER_KIND_CAP) continue;
      const age = Math.max(0, (Date.parse(d.today()) - Date.parse(s.day)) / 86_400_000);
      const fade = 1 - age / FADE_DAYS;
      const from = s.kind === 'save' ? 'saved' : s.kind === 'plan' || s.kind === 'draft' ? 'plans' : 'feedback';
      add(s.topic, (SIGNAL_WEIGHT[s.kind] ?? 0) * fade, from, s.day);
    }

    // Discover taps and calendar activities (the planning patch's own rules), as categories.
    const events = (d.calendar() ?? []).filter((e) => e.source === 'local' && (!e.memberIds.length || e.memberIds.includes(member)) && (!resetDay || e.updatedAt.slice(0, 10) > resetDay));
    // A forgotten topic is learned only from entries added after that day: editing an older one does not bring it back.
    const calendarSince = (after: IsoDate | null) => {
      const list = after ? events.filter((e) => d.dayOf(e.createdAt) > after) : events;
      return { scores: preferences(member, list, []), day: list[0] ? d.dayOf(list[0].updatedAt) : null };
    };
    const all = calendarSince(null);
    for (const idea of Object.keys(all.scores)) {
      for (const c of IDEA_CATEGORIES.get(idea) ?? []) {
        const f = forgottenDay(c);
        const { scores, day } = f ? calendarSince(f) : all;
        if (scores[idea]) add(c, Math.min(4, scores[idea] / 3), 'calendar', day);
      }
    }
    // An idea opened counts as of the last day it was opened.
    const taps = resetDay ? [] : d.history.taps(member);
    for (const t of taps) for (const c of IDEA_CATEGORIES.get(t.idea) ?? []) add(c, Math.min(6, 2 + t.days), 'opened', t.last);

    // Corrections and pins.
    for (const [c, t] of topics) {
      if (t.forgotten_at && !out.has(c)) continue;
      if (t.strength === 'none') out.delete(c);
      else if (t.strength) {
        const cur = out.get(c) ?? { weight: 0, from: new Set(), lastSeen: null };
        cur.weight = t.strength === 'strong' ? 14 : t.strength === 'some' ? 8 : 3;
        out.set(c, cur);
      }
      if (t.pinned) {
        const cur = out.get(c) ?? { weight: 0, from: new Set(), lastSeen: null };
        cur.weight = Math.max(cur.weight, 12);
        out.set(c, cur);
      }
    }
    return out;
  }

  const strength = (w: number): InferredTopic['strength'] => (w >= 12 ? 'strong' : w >= 6 ? 'some' : 'light');

  function priceSensitivity(member: ID): number {
    if (!learning(member)) return 0;
    const since = addDays(d.today(), -FADE_DAYS);
    const n = (q.signals.all(member, since) as { kind: string }[]).filter((s) => s.kind === 'price').length;
    return Math.min(1, n * 0.25);
  }

  function profile(member: ID): TasteProfile {
    const row = store.tasteRow(member);
    const topics = topicRows(member);
    const learned = inferred(member);
    const inferredTopics: InferredTopic[] = [...learned.entries()]
      .filter(([, v]) => v.weight > 0.5)
      .sort((a, b) => b[1].weight - a[1].weight)
      .map(([topic, v]) => ({
        topic,
        label: CATEGORY_LABEL[topic] ?? topic,
        strength: strength(v.weight),
        from: [...v.from],
        pinned: topics.some((t) => t.topic === topic && t.pinned === 1),
        lastSeen: v.lastSeen,
      }));
    return {
      memberId: member,
      learning: learning(member),
      householdLearning: d.householdLearning(),
      pausedUntil: row?.paused_until ?? null,
      explicit: explicitOf(member),
      inferred: inferredTopics,
      forgotten: topics.filter((t) => t.forgotten_at).map((t) => t.topic),
      temporary: store.json<{ label: string; until: IsoDate }[]>(row?.temporary, []).filter((t) => t.until >= d.today()),
      resetAt: row?.reset_at ?? null,
      retention:
        'Opens are kept 30 days; saves, plans and feedback count for 180 days and fade. Clearing removes them from Homewick now. ' +
        'Backups made before you cleared them keep their copy until those backups are replaced (7 days for daily backups, longer for any you keep yourself).',
      onboarded: row?.onboarded === 1,
      ...(d.history.locked(member) ? { needsParent: true } : {}),
      ...(d.demo?.() ? { inferred: DEMO_TOPICS.map((t) => ({ ...t, lastSeen: addDays(d.today(), t.strength === 'strong' ? -9 : -16) })), sample: true } : {}),
    };
  }

  function saveRow(member: ID, patch: Partial<{ explicit: TasteExplicit; learning: number; paused_until: string | null; reset_at: string | null; onboarded: number }>) {
    const row = store.tasteRow(member);
    q.putTaste.run({
      member_id: member,
      explicit: JSON.stringify(patch.explicit ?? explicitOf(member)),
      learning: patch.learning ?? row?.learning ?? 1,
      paused_until: patch.paused_until !== undefined ? patch.paused_until : (row?.paused_until ?? null),
      reset_at: patch.reset_at !== undefined ? patch.reset_at : (row?.reset_at ?? null),
      onboarded: patch.onboarded ?? row?.onboarded ?? 0,
      temporary: row?.temporary ?? '[]',
      updated_at: d.now().toISOString(),
    });
  }

  function setExplicit(member: ID, patch: Partial<TasteExplicit>, onboarded = false) {
    const next = { ...explicitOf(member), ...patch };
    // Membership names only: anything that looks like a number or log-in is refused upstream (routes); trimmed here too.
    next.memberships = next.memberships.map((m) => m.replace(/[0-9]{4,}/g, '').trim()).filter(Boolean).slice(0, 12);
    saveRow(member, { explicit: next, ...(onboarded ? { onboarded: 1 } : {}) });
  }

  function act(member: ID, a: TasteAction) {
    const topic = a.topic;
    const existing = topic ? topicRows(member).find((t) => t.topic === topic) : undefined;
    const put = (fields: Partial<{ pinned: number; forgotten_at: string | null; strength: string | null }>) =>
      q.putTopic.run({ member_id: member, topic, pinned: existing?.pinned ?? 0, forgotten_at: existing?.forgotten_at ?? null, strength: existing?.strength ?? null, ...fields });
    switch (a.action) {
      case 'pin': put({ pinned: 1, forgotten_at: null }); break;
      case 'unpin': put({ pinned: 0 }); break;
      case 'forget':
        put({ pinned: 0, strength: null, forgotten_at: d.now().toISOString() });
        q.clearTopicSignals.run(member, topic);
        break;
      case 'correct': put({ strength: a.strength ?? null, forgotten_at: a.strength === 'none' ? d.now().toISOString() : null }); break;
      case 'pause': saveRow(member, { paused_until: a.until ?? addDays(d.today(), 30) }); break;
      case 'resume': saveRow(member, { paused_until: null }); break;
      case 'reset': reset(member); break;
      case 'learning-off':
        saveRow(member, { learning: 0 });
        d.history.setEnabled(member, false); // also clears Discover taps (the planning patch)
        q.clearSignals.run(member);
        break;
      case 'learning-on':
        if (d.history.locked(member)) throw forbidden('A parent or guardian can turn this on for you');
        saveRow(member, { learning: 1 });
        d.history.setEnabled(member, true);
        break;
    }
  }

  /** Clear everything learned. A marker stops the same history being used again. Explicit choices stay. */
  function reset(member: ID) {
    q.clearSignals.run(member);
    q.clearTopics.run(member);
    d.deleteTaps(member);
    for (const row of store.q.marks.all(member) as { place_id: string; mark: string }[]) {
      if (row.mark !== 'never') store.q.dropMark.run(member, row.place_id); // "Never suggest again" stays: it is a choice, not a guess.
    }
    store.q.dropBeforeHidden.run(member);
    saveRow(member, { reset_at: d.now().toISOString() });
  }

  /**
   * The party's combined taste. Only each member's authorised preferences; vetoes kept without saying whose.
   * The person asking (`viewer`) counts in full. For everyone else only what they told Ember counts, plus their
   * "never suggest again" places: what was learned about them, the places they marked and how price-sensitive
   * they are stay private to them. `beenThere`: the asker wants places they have been, so their own marks are used
   * whether or not learning is on.
   */
  function group(memberIds: ID[], rotateSeed: number, viewer: ID | null, beenThere = false): GroupTaste {
    const weights: Record<string, number> = {};
    const per: Record<string, number>[] = [];
    const vetoes = new Set<string>();
    const vetoCategories = new Set<string>();
    const beenBefore = new Set<string>();
    const wouldReturn = new Set<string>();
    const foodDislikes = new Set<string>();
    let price = 0;
    for (const m of memberIds) {
      const w: Record<string, number> = {};
      const explicit = explicitOf(m);
      for (const c of categoriesFor(explicit.interests.join(' '))) w[c] = Math.max(w[c] ?? 0, 15);
      if (m === viewer) for (const [c, v] of inferred(m)) w[c] = Math.max(w[c] ?? 0, 0) + Math.max(-15, Math.min(14, v.weight));
      for (const [c, v] of Object.entries(w)) if (v <= -8) vetoCategories.add(c);
      per.push(w);
      for (const f of explicit.foodDislikes) foodDislikes.add(f);
      if (m === viewer) price = Math.max(price, priceSensitivity(m));
      // "Been" and "would go back": only the asker's, and only while their learning is on unless they asked for them.
      const marked = m === viewer && (beenThere || learning(m));
      for (const mark of store.q.marks.all(m) as { place_id: string; mark: string }[]) {
        if (mark.mark === 'never') vetoes.add(mark.place_id);
        else if (!marked) continue;
        else if (mark.mark === 'return') wouldReturn.add(mark.place_id);
        if (marked && (mark.mark === 'been' || mark.mark === 'return')) beenBefore.add(mark.place_id);
      }
    }
    const all = new Set(per.flatMap((w) => Object.keys(w)));
    for (const c of all) {
      const values = per.map((w) => w[c] ?? 0);
      weights[c] = Math.max(0, values.reduce((a, b) => a + b, 0) / Math.max(1, per.length));
    }
    // Take turns: one person's top interest gets a nudge, rotating day by day.
    if (per.length > 1) {
      const lead = per[rotateSeed % per.length]!;
      const top = Object.entries(lead).sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] > 0) weights[top[0]] = (weights[top[0]] ?? 0) + 4;
    }
    // "You enjoy …" is said to the person asking, so only when they are one of those going.
    const shared = viewer && memberIds.includes(viewer) ? [...all].filter((c) => per.every((w) => (w[c] ?? 0) >= 6)) : [];
    return { weights, shared, vetoes, vetoCategories, beenBefore, wouldReturn, priceSensitivity: price, foodDislikes: [...foodDislikes] };
  }

  return { profile, setExplicit, act, signal, learning, recording, group, inferred, explicitOf, priceSensitivity };
}

export type TasteService = ReturnType<typeof tasteService>;
