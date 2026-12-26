/**
 * Keeping queued changes on screen. Every answer the app reads from the server (or, offline, from the
 * service worker's copy of the last answer) is passed through `overlayResponse`, which lays the changes
 * still waiting in the outbox on top. So a tick made offline stays ticked after a refresh, a reload or
 * a restart of the app, on every screen that shows it, until the server has it.
 *
 * Pure functions: no browser, no React (tested in server/src/test/outbox.test.ts).
 */
import type { ChoreOccurrence, List, ListWithItems, PetFeed, PetProfile, PetsToday } from '@homewick/shared';
import { isTempId, type OutboxEntry } from './model';

const live = (entries: OutboxEntry[]) => entries.filter((e) => e.state === 'waiting' || e.state === 'sending').sort((a, b) => a.seq - b.seq);
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One list with its items, with queued adds and edits applied in order. */
export function overlayList(list: ListWithItems, entries: OutboxEntry[]): ListWithItems {
  let items = list.items;
  let touched = false;
  for (const e of live(entries)) {
    const fx = e.effect;
    if ((fx.type !== 'list.add' && fx.type !== 'list.patch' && fx.type !== 'list.remove') || fx.listId !== list.id || e.takenBack) continue;
    if (fx.type === 'list.remove') {
      if (!items.some((i) => i.id === fx.itemId)) continue;
      items = items.filter((i) => i.id !== fx.itemId);
    } else if (fx.type === 'list.add') {
      if (items.some((i) => i.id === fx.item.id)) continue;
      // On its way: the server may already have it (the answer is still in the air). Don't show it twice.
      if (e.state === 'sending' && items.some((i) => !isTempId(i.id) && !i.done && i.createdBy === fx.item.createdBy && sameText(i.text, fx.item.text))) continue;
      items = [...items, fx.item];
    } else {
      items = items.map((i) => (i.id === fx.itemId ? { ...i, ...fx.patch } : i));
    }
    touched = true;
  }
  if (!touched) return list;
  return { ...list, items, itemCount: items.length, openCount: items.reduce((n, i) => n + (i.done ? 0 : 1), 0) };
}

/** The lists overview: counts follow queued adds and ticks. */
export function overlayLists(lists: List[], entries: OutboxEntry[]): List[] {
  const pending = live(entries);
  if (!pending.length) return lists;
  return lists.map((l) => {
    let { itemCount, openCount } = l;
    for (const e of pending) {
      const fx = e.effect;
      if (e.takenBack) continue;
      if (fx.type === 'list.remove' && fx.listId === l.id) {
        itemCount = Math.max(0, itemCount - 1);
        if (!fx.done) openCount--;
      } else if (fx.type === 'list.add' && fx.listId === l.id) {
        itemCount++;
        if (!fx.item.done) openCount++;
      } else if (fx.type === 'list.patch' && fx.listId === l.id && fx.patch.done !== undefined && fx.prev.done !== undefined && fx.patch.done !== fx.prev.done) {
        openCount += fx.patch.done ? -1 : 1;
      }
    }
    return itemCount === l.itemCount && openCount === l.openCount ? l : { ...l, itemCount, openCount: Math.max(0, Math.min(itemCount, openCount)) };
  });
}

/** Chore schedules: queued ticks and un-ticks. */
export function overlaySchedule(occs: ChoreOccurrence[], entries: OutboxEntry[]): ChoreOccurrence[] {
  let out = occs;
  for (const e of live(entries)) {
    const fx = e.effect;
    if (fx.type !== 'chore.tick') continue;
    out = out.map((o) =>
      o.choreId === fx.choreId && o.date === fx.date && o.assigneeId === fx.assigneeId
        ? { ...o, done: fx.done, doneBy: fx.done ? fx.doneBy : null, doneAt: fx.done ? (o.done ? o.doneAt : e.createdAt) : null }
        : o,
    );
  }
  return out;
}

/** Pet feeds: queued "fed" ticks and undos. */
export function overlayFeeds(feeds: PetFeed[], entries: OutboxEntry[]): PetFeed[] {
  let out = feeds;
  for (const e of live(entries)) {
    const fx = e.effect;
    if (fx.type !== 'pet.fed') continue;
    out = out.map((f) =>
      f.mealId === fx.mealId && f.date === fx.date
        ? fx.fed
          ? { ...f, state: 'fed', fedBy: f.state === 'fed' ? f.fedBy : fx.fedBy, fedAt: f.state === 'fed' ? f.fedAt : e.createdAt }
          : { ...f, state: f.state === 'fed' ? 'due' : f.state, fedBy: null, fedAt: null }
        : f,
    );
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Lay the queued changes over one answer from the server. `path` is the address that was read
 * (query string allowed). Answers nothing is queued for come back untouched (the same object).
 */
export function overlayResponse(path: string, data: unknown, entries: OutboxEntry[]): unknown {
  if (!entries.length || data === null || data === undefined) return data;
  const p = path.split('?')[0] ?? '';
  if (p === '/api/lists') return Array.isArray(data) ? overlayLists(data as List[], entries) : data;
  if (/^\/api\/lists\/[^/]+$/.test(p)) return isObject(data) && Array.isArray(data.items) ? overlayList(data as unknown as ListWithItems, entries) : data;
  if (p === '/api/chores/schedule') return Array.isArray(data) ? overlaySchedule(data as ChoreOccurrence[], entries) : data;
  if (p === '/api/pets/feeding') return Array.isArray(data) ? overlayFeeds(data as PetFeed[], entries) : data;
  if (p === '/api/pets/today') {
    if (!isObject(data) || !Array.isArray(data.feeds)) return data;
    const today = data as unknown as PetsToday;
    const feeds = overlayFeeds(today.feeds, entries);
    return feeds === today.feeds ? data : { ...today, feeds };
  }
  if (/^\/api\/pets\/[^/]+$/.test(p) && isObject(data) && Array.isArray(data.feedsToday)) {
    const profile = data as unknown as PetProfile;
    const feedsToday = overlayFeeds(profile.feedsToday, entries);
    return feedsToday === profile.feedsToday ? data : { ...profile, feedsToday };
  }
  return data;
}
