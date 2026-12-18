import { useEffect, useRef, useState } from 'react';

/** How long a freshly ticked chore stays where it was, so a mistaken tick can be undone before it moves away. */
export const UNDO_WINDOW_MS = 6000;

/**
 * Unfinished chores first. A chore ticked a moment ago keeps its place (it is still "open" so it can be undone);
 * everything else that is done goes into the compact completed group.
 */
export function settle<T extends { id: string; done: boolean }>(list: T[], recent: ReadonlySet<string>): { open: T[]; completed: T[] } {
  const open: T[] = [];
  const completed: T[] = [];
  for (const o of list) (o.done && !recent.has(o.id) ? completed : open).push(o);
  return { open, completed };
}

/**
 * The ids ticked during this visit that are still inside the undo window. Spotted from the data itself (a chore
 * that was not done and now is), so a tick from the chooser or an optimistic update counts without each caller saying so.
 */
export function useRecentlyDone(list: ReadonlyArray<{ id: string; done: boolean }> | undefined, windowMs = UNDO_WINDOW_MS): ReadonlySet<string> {
  const [recent, setRecent] = useState<ReadonlySet<string>>(new Set());
  const was = useRef<Map<string, boolean> | null>(null);
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  useEffect(() => {
    if (!list) return;
    const before = was.current;
    was.current = new Map(list.map((o) => [o.id, o.done]));
    if (!before) return;
    const ticked = list.filter((o) => o.done && before.get(o.id) === false).map((o) => o.id);
    const undone = list.filter((o) => !o.done).map((o) => o.id);
    for (const id of undone) {
      window.clearTimeout(timers.current.get(id));
      timers.current.delete(id);
    }
    for (const id of ticked) {
      window.clearTimeout(timers.current.get(id));
      timers.current.set(
        id,
        window.setTimeout(() => {
          timers.current.delete(id);
          setRecent((s) => {
            const next = new Set(s);
            next.delete(id);
            return next;
          });
        }, windowMs),
      );
    }
    setRecent((s) => {
      if (ticked.length === 0 && !undone.some((id) => s.has(id))) return s;
      const next = new Set(s);
      for (const id of undone) next.delete(id);
      for (const id of ticked) next.add(id);
      return next;
    });
  }, [list, windowMs]);

  return recent;
}
