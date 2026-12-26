import type { LocalEventStatus } from '@homewick/shared';
import { addDays } from '../../../core/util.js';
import { hash } from '../text.js';
import type { IngestMeta, IngestResult, SourcedEvent } from '../sources/types.js';
import { categorise, DUPLICATE_THRESHOLD, samePlace, titleSimilarity, titleTokens } from './model.js';
import { normaliseEvent, type NormalEvent } from './normalise.js';
import type { EventRow, EventStore, LinkRow } from './store.js';

/**
 * Events ingest (registered with the sources runner for kind 'events'). Deterministic throughout:
 *   1. normalise each sourced event (UTC + Europe/London dates; unusable items are skipped, never guessed);
 *   2. link it to a canonical event: the same source listing as before, else an existing event from another
 *      listing with a similar normalised title (Dice ≥ 0.8), the same venue/postcode/town and overlapping dates
 *      (counted as a duplicate removed), else a new event with a stable id and UID `<hash>@hearth`;
 *   3. rebuild the canonical event from all its listings (highest-priority source first, gaps filled from the
 *      rest), re-categorise, and bump SEQUENCE when anything a calendar shows has changed;
 *   4. on a COMPLETE run, a listing that was upcoming but is missing counts one strike; two consecutive strikes
 *      and, if no other source still lists it, the event is marked cancelled ("No longer listed by …").
 */

/** Consecutive complete runs an upcoming listing must be missing from before it counts as gone. */
export const MISSING_RUNS_TO_DROP = 2;
/** More than this share of a source's upcoming listings vanishing in one run is treated as a fault, not cancellations. */
export const MAX_MISSING_SHARE = 0.3;
/** Listings handled between the pauses that let the server answer other requests during a long run. */
export const INGEST_BATCH = 200;

const STATUS_RANK: Record<LocalEventStatus, number> = { cancelled: 3, postponed: 2, rescheduled: 1, scheduled: 0 };

function filled(n: NormalEvent): number {
  return [n.description, n.address, n.postcode, n.latitude, n.priceMin, n.bookingUrl, n.imageUrl, n.startTime].filter((v) => v !== null && v !== '').length;
}

/** Fields a calendar subscriber sees: a change to any of them bumps SEQUENCE. */
function contentHash(e: Omit<EventRow, 'contentHash' | 'sequence' | 'updatedAt' | 'firstSeenAt'>): string {
  return hash(
    JSON.stringify([e.title, e.description, e.allDay, e.startUtc, e.endUtc, e.venue, e.address, e.categories, e.priceMin, e.priceMax, e.priceText, e.url, e.bookingUrl, e.status, e.statusNote]),
    24,
  );
}

/**
 * The canonical fields of an event built from these (active) listings: highest-priority source first, gaps filled
 * from the rest. Used by the ingest, and at read time to show a mixed event from only the listings whose provider
 * may be shown here (core/providers).
 */
export function canonicalFromLinks(eventId: string, uid: string, active: LinkRow[]): Omit<EventRow, 'contentHash' | 'sequence' | 'updatedAt' | 'firstSeenAt'> {
  const ranked = [...active].sort((a, b) => b.priority - a.priority || filled(b.data) - filled(a.data) || a.firstSeenAt.localeCompare(b.firstSeenAt));
  const p = ranked[0].data;
  const pick = <K extends keyof NormalEvent>(k: K): NormalEvent[K] => {
    for (const l of ranked) {
      const v = l.data[k];
      if (v !== null && v !== '' && v !== undefined) return v;
    }
    return p[k];
  };
  const status = active.map((l) => l.data.status).sort((a, b) => STATUS_RANK[b] - STATUS_RANK[a])[0];
  const statusSource = active.find((l) => l.data.status === status);
  const tags = [...new Set(active.flatMap((l) => l.data.tags))];
  const priceMins = active.map((l) => l.data.priceMin).filter((n): n is number => n !== null);
  const priceMaxs = active.map((l) => l.data.priceMax).filter((n): n is number => n !== null);
  const priceMin = p.priceMin ?? (priceMins.length ? Math.min(...priceMins) : null);
  const priceMax = p.priceMax ?? (priceMaxs.length ? Math.max(...priceMaxs) : null);
  const free = active.some((l) => l.data.free === true) ? true : active.every((l) => l.data.free === false) ? false : null;
  const cat = categorise({
    title: p.title,
    description: pick('description'),
    tags,
    venue: pick('venue'),
    free,
    priceMin,
    priceMax,
    allDay: p.allDay,
    startTime: p.startTime,
  });
  const base: Omit<EventRow, 'contentHash' | 'sequence' | 'updatedAt' | 'firstSeenAt'> = {
    id: eventId,
    uid,
    title: p.title,
    description: pick('description'),
    allDay: p.allDay,
    startUtc: p.startUtc,
    endUtc: p.endUtc,
    startDate: p.startDate,
    endDate: p.endDate,
    startTime: p.startTime,
    endTime: p.endTime,
    venue: pick('venue'),
    address: pick('address'),
    town: pick('town'),
    postcode: pick('postcode'),
    latitude: p.latitude ?? ranked.find((l) => l.data.latitude !== null)?.data.latitude ?? null,
    longitude: p.latitude !== null ? p.longitude : (ranked.find((l) => l.data.latitude !== null)?.data.longitude ?? null),
    categories: cat.categories,
    free: cat.free,
    dateNight: cat.dateNight,
    priceMin,
    priceMax,
    currency: p.currency,
    priceText: pick('priceText'),
    url: p.url,
    bookingUrl: pick('bookingUrl'),
    imageUrl: pick('imageUrl'),
    status,
    statusNote: status === 'scheduled' ? null : `${statusSource?.label ?? 'The source'} lists it as ${status}.`,
  };
  return base;
}

/**
 * What one stored event looks like when only `visible` listings may be shown: null when none may be, the event
 * itself when all may be, and otherwise a copy rebuilt from the visible listings alone (nothing is saved).
 */
export function eventFromVisibleLinks(e: EventRow, all: LinkRow[], visible: LinkRow[]): EventRow | null {
  if (!visible.length) return null;
  if (visible.length === all.length) return e;
  const active = visible.filter((l) => l.missingRuns < MISSING_RUNS_TO_DROP);
  if (!active.length) {
    const labels = [...new Set(visible.map((l) => l.label))].join(', ');
    return { ...e, status: 'cancelled', statusNote: `No longer listed by ${labels} (checked twice). It may have been cancelled.` };
  }
  return { ...e, ...canonicalFromLinks(e.id, e.uid, active) };
}

export interface EventIngestDeps {
  store: EventStore;
  timezone: () => string;
  now?: () => Date;
}

export function createEventIngest(deps: EventIngestDeps) {
  const { store } = deps;
  const now = () => (deps.now ? deps.now() : new Date());

  /** Rebuild one canonical event from its listings. Returns its status before and after. */
  function rebuild(eventId: string, existing: EventRow | null): { before: LocalEventStatus | null; after: LocalEventStatus | null; changed: boolean } {
    const links = store.links(eventId);
    const before = existing?.status ?? null;
    if (!links.length) {
      if (existing) store.delete(eventId);
      return { before, after: null, changed: Boolean(existing) };
    }
    const active = links.filter((l) => l.missingRuns < MISSING_RUNS_TO_DROP);
    const at = now().toISOString();
    if (!active.length) {
      if (!existing || existing.status === 'cancelled') return { before, after: existing?.status ?? null, changed: false };
      const labels = [...new Set(links.map((l) => l.label))].join(', ');
      const next = { ...existing, status: 'cancelled' as const, statusNote: `No longer listed by ${labels} (checked twice). It may have been cancelled.` };
      const contentHashNext = contentHash(next);
      store.save({ ...next, contentHash: contentHashNext, sequence: existing.sequence + 1, updatedAt: at });
      return { before, after: 'cancelled', changed: true };
    }
    const base = canonicalFromLinks(eventId, existing?.uid ?? `${eventId}@homewick`, active);
    const status = base.status;
    const ch = contentHash(base);
    if (existing && existing.contentHash === ch) return { before, after: status, changed: false };
    store.save({
      ...base,
      contentHash: ch,
      sequence: existing ? existing.sequence + 1 : 0,
      firstSeenAt: existing?.firstSeenAt ?? at,
      updatedAt: at,
    });
    return { before, after: status, changed: true };
  }

  /**
   * Finds the event a new listing from this source is another copy of. The other sources' events are read once a
   * run and looked up by title word, so the work does not grow with every pair of listings. Two different listings
   * from the same source are never merged (the source knows they are different), so an event it lists is left out,
   * and one that gains a listing here is dropped. `forget` has them read again, after other changes to the events.
   */
  function duplicateFinder(sourceId: string): { find: (n: NormalEvent) => EventRow | null; forget: () => void } {
    type Candidate = { e: EventRow; tokens: string[]; order: number; taken: boolean };
    let byWord: Map<string, Candidate[]> | null = null;
    const load = () => {
      const index = new Map<string, Candidate[]>();
      store.notListedBy(sourceId).forEach((e, order) => {
        const c: Candidate = { e, tokens: titleTokens(e.title, e.venue), order, taken: false };
        for (const w of new Set(c.tokens)) {
          const list = index.get(w);
          if (list) list.push(c);
          else index.set(w, [c]);
        }
      });
      return index;
    };
    const find = (n: NormalEvent): EventRow | null => {
      byWord ??= load();
      const tokens = titleTokens(n.title, n.venue);
      // Titles with no word in common are never alike, so only events sharing a word are compared.
      const near = new Set<Candidate>();
      for (const w of new Set(tokens)) {
        for (const c of byWord.get(w) ?? []) if (!c.taken && c.e.startDate <= n.endDate && c.e.endDate >= n.startDate) near.add(c);
      }
      let best: { c: Candidate; score: number } | null = null;
      for (const c of near) {
        const score = titleSimilarity(tokens, c.tokens);
        if (score < DUPLICATE_THRESHOLD) continue;
        // The best match wins; between equals, the earliest event.
        if (best && (score < best.score || (score === best.score && c.order > best.c.order))) continue;
        if (!samePlace(n, c.e)) continue;
        best = { c, score };
      }
      if (!best) return null;
      best.c.taken = true;
      return best.c.e;
    };
    return {
      find,
      forget: () => {
        byWord = null;
      },
    };
  }

  type Outcome = IngestResult & { suspicious?: boolean };
  const nothingYet = (found: number): Outcome => ({ found, added: 0, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 });

  /** One run's work, counted into `out`. It yields between batches, where the caller may commit and pause. */
  function* steps(items: SourcedEvent[], meta: IngestMeta, out: Outcome): Generator<void, void> {
    const tz = deps.timezone();
    const seen = new Set<string>();
    const at = meta.at.toISOString();
    const duplicates = duplicateFinder(meta.sourceId);
    let handled = 0;
    /** Before each listing: pause after every full batch. */
    function* pause(): Generator<void, void> {
      if (handled++ % INGEST_BATCH !== 0 || handled === 1) return;
      const revision = store.revision;
      yield;
      // Something else changed the events during the pause: look for copies among them as they are now.
      if (store.revision !== revision) duplicates.forget();
    }
    for (const item of items) {
      yield* pause();
      const { event: n } = normaliseEvent(item, tz);
      if (!n) continue;
      if (n.endDate < meta.window.from || n.startDate > meta.window.to) continue;
      if (seen.has(n.sourceEventId)) continue;
      seen.add(n.sourceEventId);
      const dataHash = hash(JSON.stringify(n), 24);
      const link = store.link(meta.sourceId, n.sourceEventId);
      if (link) {
        const same = link.dataHash === dataHash && link.missingRuns === 0 && link.label === meta.label && link.priority === meta.priority;
        store.saveLink({ ...link, data: n, dataHash, label: meta.label, priority: meta.priority, lastSeenAt: at, missingRuns: 0 });
        if (same) {
          out.unchanged += 1;
          continue;
        }
        const r = rebuild(link.eventId, store.get(link.eventId));
        if (r.changed) out.updated += 1;
        else out.unchanged += 1;
        if (r.after && r.after !== 'scheduled' && r.after !== r.before) out.cancelled += 1;
        continue;
      }
      const dup = duplicates.find(n);
      const eventId = dup?.id ?? hash(`${meta.sourceId}:${n.sourceEventId}`, 20);
      store.saveLink({
        sourceId: meta.sourceId,
        sourceEventId: n.sourceEventId,
        eventId,
        label: meta.label,
        priority: meta.priority,
        data: n,
        dataHash,
        firstSeenAt: at,
        lastSeenAt: at,
        missingRuns: 0,
      });
      const existing = store.get(eventId);
      const r = rebuild(eventId, existing);
      if (dup) out.duplicatesRemoved += 1;
      else if (existing) out.updated += 1;
      else out.added += 1;
      if (r.after && r.after !== 'scheduled' && r.after !== r.before && existing) out.cancelled += 1;
    }

    if (meta.exact) {
      // Nothing of this source outlives its own answer (the catalogue's rights: only what it may still show).
      for (const l of store.linksForSource(meta.sourceId)) {
        if (seen.has(l.sourceEventId)) continue;
        yield* pause();
        store.deleteLink(l.sourceId, l.sourceEventId);
        const r = rebuild(l.eventId, store.get(l.eventId));
        if (r.changed) out.updated += 1;
      }
    } else if (meta.complete) {
      // Only listings that should still have been there: upcoming and inside the window.
      const expected = store
        .linksForSource(meta.sourceId)
        .filter((l) => !(l.data.endDate < meta.window.from || l.data.startDate > meta.window.to) && l.missingRuns < MISSING_RUNS_TO_DROP);
      const missing = expected.filter((l) => !seen.has(l.sourceEventId));
      // A listing that suddenly lost most of its events is more likely a site hiccup than mass cancellation.
      const suspicious = expected.length >= 10 && missing.length > expected.length * MAX_MISSING_SHARE;
      if (suspicious) out.suspicious = true;
      for (const l of suspicious ? [] : missing) {
        yield* pause();
        store.setMissing(l.sourceId, l.sourceEventId, l.missingRuns + 1);
        const before = store.get(l.eventId);
        const r = rebuild(l.eventId, before);
        if (r.after === 'cancelled' && r.before !== 'cancelled') out.cancelled += 1;
      }
    }
  }

  /** The whole run in one go and one transaction, for a short list that must be in place on return. */
  const ingest = (items: SourcedEvent[], meta: IngestMeta): Outcome => {
    const out = nothingYet(items.length);
    store.db.transaction(() => {
      for (const _ of steps(items, meta, out));
    })();
    return out;
  };

  /**
   * The same run, each batch in its own transaction, letting the server answer other requests in between. The
   * sources runner runs one source at a time and never one twice at once, so no two runs of a source overlap.
   */
  const ingestInBatches = async (items: SourcedEvent[], meta: IngestMeta): Promise<Outcome> => {
    const out = nothingYet(items.length);
    const run = steps(items, meta, out);
    const batch = store.db.transaction(() => run.next().done);
    while (!batch()) await new Promise<void>((resolve) => setImmediate(resolve));
    return out;
  };

  /** Expired clean-up: events that ended more than `graceDays` ago go, with their listings and marks. */
  function cleanUp(today: string, graceDays = 1): number {
    return store.deleteEndedBefore(addDays(today, -graceDays));
  }

  return { ingest, ingestInBatches, rebuild, cleanUp };
}

export type LinkSummary = Pick<LinkRow, 'sourceId' | 'label'> & { url: string };
