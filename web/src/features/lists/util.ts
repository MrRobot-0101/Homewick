import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, differenceInCalendarDays, format, isThisYear, parseISO } from 'date-fns';
import type { ID, IsoDate, List, ListItem, ListType } from '@hearth/shared';

/* ───────── Copy & defaults ───────── */

export const TYPE_LABEL: Record<ListType, string> = { todo: 'To-do', shopping: 'Shopping', custom: 'Custom' };

export const TYPE_DEFAULTS: Record<ListType, { icon: string; color: string }> = {
  shopping: { icon: '🛒', color: '#3E8E5A' },
  todo: { icon: '✅', color: '#4A6FC4' },
  custom: { icon: '📝', color: '#C2912B' },
};

export const LIST_EMOJIS = ['🛒', '✅', '📝', '🏠', '🎒', '🧳', '🎁', '🎄', '🎂', '🍽️', '🥕', '🧺', '🛠️', '🌱', '🐾', '📚', '💊', '🎬', '⚽', '🏕️', '💡', '💷', '🚗', '⭐'];

export const ADD_PLACEHOLDER: Record<ListType, string> = {
  shopping: 'Add milk, 6 eggs, bread…',
  todo: 'Add something to do…',
  custom: 'Add an item…',
};

export { nearDuplicate, splitShoppingText } from './text';

export function countLabel(list: Pick<List, 'itemCount' | 'openCount' | 'type'>): string {
  if (list.itemCount === 0) return 'Nothing on it yet';
  if (list.openCount === 0) return list.type === 'shopping' ? 'All ticked off' : 'All done';
  return `${list.openCount} left of ${list.itemCount}`;
}

export function emptyCopy(type: ListType): { icon: string; title: string; body: string } {
  if (type === 'shopping') return { icon: '🧺', title: 'Nothing to buy', body: 'Enjoy it while it lasts.' };
  if (type === 'todo') return { icon: '🫖', title: 'Nothing to do', body: 'Put the kettle on before someone thinks of something.' };
  return { icon: '📄', title: 'A blank page', body: 'Add the first thing in the box above.' };
}

export function allDoneCopy(type: ListType): { icon: string; title: string; body: string } {
  if (type === 'shopping') return { icon: '🛍️', title: 'All in the trolley', body: 'Nothing left to find. Straight to the tills.' };
  if (type === 'todo') return { icon: '🎉', title: 'All done', body: 'Feet up. You have earned it.' };
  return { icon: '✨', title: 'Everything ticked off', body: 'Nothing left on this one.' };
}

/* ───────── Sorting & grouping ───────── */

export function sortLists(lists: List[]): List[] {
  return [...lists].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function compareItems(a: ListItem, b: ListItem): number {
  return a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/**
 * Aisle order for shopping lists — the server's built-in aisles in the order you walk round a
 * British supermarket, loosely matched so hand-typed aisles ("Veg", "Freezer") fall in line too.
 * Aisles nobody has heard of sort after these, alphabetically; "Other" comes last.
 */
const AISLE_WALK: RegExp[] = [
  /fruit|veg|produce|salad|herb/,
  /baker|bread/,
  /dairy|milk|cheese|egg|chilled|fridge/,
  /meat|fish|poultry|butcher|seafood|deli/,
  /frozen|freezer/,
  /cupboard|pantry|tin|can|pasta|rice|dry|baking|cereal|breakfast|world|condiment|sauce|spice|food/,
  /snack|sweet|confection|crisp|biscuit|treat/,
  /drink|beverage|tea|coffee|juice/,
  /alcohol|beer|wine|spirit/,
  /household|clean|laundry|home|garden/,
  /toiletr|health|beauty|pharmacy|chemist|personal|bathroom/,
  /baby/,
  /pet/,
];

function aisleRank(section: string): number {
  const s = section.toLowerCase();
  if (/^(other|misc|miscellaneous|everything else)$/.test(s)) return AISLE_WALK.length + 1;
  const i = AISLE_WALK.findIndex((re) => re.test(s));
  return i === -1 ? AISLE_WALK.length : i;
}

export interface ItemGroup {
  /** Section name; '' for ungrouped items. */
  section: string;
  /** Heading to show, or null when the list has no sections at all. */
  title: string | null;
  items: ListItem[];
}

/** Groups already-sorted items by section. Shopping lists follow aisle order; others keep first-appearance order. */
export function groupItems(items: ListItem[], type: ListType): ItemGroup[] {
  const map = new Map<string, ListItem[]>();
  for (const it of items) {
    const key = it.section.trim();
    const arr = map.get(key);
    if (arr) arr.push(it);
    else map.set(key, [it]);
  }
  let keys = [...map.keys()];
  if (type === 'shopping') {
    keys.sort((a, b) => {
      if (!a || !b) return a ? -1 : b ? 1 : 0; // ungrouped last
      return aisleRank(a) - aisleRank(b) || a.localeCompare(b);
    });
  } else {
    keys = [...keys.filter((k) => !k), ...keys.filter((k) => k)]; // ungrouped first
  }
  const onlyUngrouped = keys.length === 1 && keys[0] === '';
  return keys.map((section) => ({
    section,
    title: section || (onlyUngrouped ? null : type === 'shopping' ? 'Everything else' : 'No section'),
    items: map.get(section)!,
  }));
}

/* ───────── Dates ───────── */

export const todayIso = (): IsoDate => format(new Date(), 'yyyy-MM-dd');
export const isoPlusDays = (days: number): IsoDate => format(addDays(new Date(), days), 'yyyy-MM-dd');

export interface DueInfo {
  label: string;
  tone: 'overdue' | 'today' | 'soon' | 'later';
}

export function dueInfo(due: IsoDate, done = false): DueInfo {
  const date = parseISO(due);
  const diff = differenceInCalendarDays(date, new Date());
  const pretty = format(date, isThisYear(date) ? 'EEE d MMM' : 'd MMM yyyy');
  if (diff < 0) return { label: done ? pretty : diff === -1 ? 'Due yesterday' : `Overdue · ${format(date, isThisYear(date) ? 'd MMM' : 'd MMM yyyy')}`, tone: done ? 'later' : 'overdue' };
  if (diff === 0) return { label: 'Today', tone: 'today' };
  if (diff === 1) return { label: 'Tomorrow', tone: 'soon' };
  if (diff < 7) return { label: format(date, 'EEEE'), tone: 'soon' };
  return { label: pretty, tone: 'later' };
}

/** "Due soon" = overdue or due within the next week. */
export function isDueSoon(item: ListItem): boolean {
  return Boolean(item.dueDate) && differenceInCalendarDays(parseISO(item.dueDate!), new Date()) <= 7;
}

/* ───────── Small hooks ───────── */

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const withId = (set: ReadonlySet<ID>, id: ID) => (set.has(id) ? set : new Set(set).add(id));
const withoutId = (set: ReadonlySet<ID>, id: ID) => {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
};

/**
 * Keeps a just-ticked row where it is for a moment (so the strike-through can be seen, and a
 * mis-tap undone) before it collapses away into the ticked group.
 * `held` rows stay in place; `leaving` rows (a subset) are playing their exit animation.
 */
export function useLinger(holdMs = 700, leaveMs = 240) {
  const [state, setState] = useState<{ held: ReadonlySet<ID>; leaving: ReadonlySet<ID> }>({ held: new Set(), leaving: new Set() });
  const timers = useRef(new Map<ID, ReturnType<typeof setTimeout>>());

  const release = useCallback((id: ID) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setState((s) => (s.held.has(id) || s.leaving.has(id) ? { held: withoutId(s.held, id), leaving: withoutId(s.leaving, id) } : s));
  }, []);

  const hold = useCallback(
    (id: ID) => {
      clearTimeout(timers.current.get(id));
      setState((s) => ({ held: withId(s.held, id), leaving: withoutId(s.leaving, id) }));
      timers.current.set(
        id,
        setTimeout(() => {
          setState((s) => ({ held: s.held, leaving: withId(s.leaving, id) }));
          timers.current.set(
            id,
            setTimeout(() => release(id), leaveMs),
          );
        }, holdMs),
      );
    },
    [holdMs, leaveMs, release],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => clearTimeout(t));
  }, []);

  return { held: state.held, leaving: state.leaving, hold, release };
}
