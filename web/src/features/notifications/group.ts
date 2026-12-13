import type { AppNotification, ID } from '@homewick/shared';

/**
 * The bell's rows. Repeated news of the same sort on the same day ("Finn finished a chore" five times,
 * "New event: …" for a whole imported term) becomes one row — "Maya and Finn finished 6 chores" — so the
 * bell isn't flooded. Everything else stays one row per notification, newest first.
 */
export interface BellRow {
  key: string;
  /** Every notification in the row (one, or the whole group). */
  ids: ID[];
  kind: AppNotification['kind'];
  title: string;
  body: string;
  url: string;
  /** The newest one's time. */
  createdAt: string;
  /** True once every notification in it has been read. */
  read: boolean;
  count: number;
}

interface Pattern {
  key: string;
  /** Who it was about ("Finn"), when the title names someone. */
  who?: string;
  /** What it was about, for the preview line. */
  what: string;
  /** How many things this one notification counts for ("added 3 things"). */
  n: number;
}

const CHORE = /^(.+) finished a chore$/;
const NEW_EVENT = /^New event: (.+)$/;
const MOVED_EVENT = /^Event moved: (.+)$/;
const LIST_ADD = /^(.+) added (?:1 thing|(\d+) things) to (.+)$/;

function patternOf(n: AppNotification): Pattern | null {
  let m: RegExpExecArray | null;
  if (n.kind === 'chore' && (m = CHORE.exec(n.title))) return { key: 'chore-done', who: m[1], what: n.body.split(' · ')[0] ?? '', n: 1 };
  if (n.kind === 'event' && (m = NEW_EVENT.exec(n.title))) return { key: 'event-new', what: m[1], n: 1 };
  if (n.kind === 'event' && (m = MOVED_EVENT.exec(n.title))) return { key: 'event-moved', what: m[1], n: 1 };
  if (n.kind === 'list' && (m = LIST_ADD.exec(n.title))) return { key: `list-add:${m[3]}`, who: m[1], what: n.body, n: m[2] ? Number(m[2]) : 1 };
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Maya", "Maya and Finn", "Maya, Finn and Jess". */
export function names(list: string[]): string {
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** "Tidy room, Feed Biscuit and 4 more". */
function preview(list: string[]): string {
  const unique = [...new Set(list.map((s) => s.trim()).filter(Boolean))];
  if (unique.length <= 3) return names(unique);
  return `${unique.slice(0, 3).join(', ')} and ${unique.length - 3} more`;
}

const localDay = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

export function groupNotifications(items: AppNotification[]): BellRow[] {
  const groups = new Map<string, { first: AppNotification; members: { n: AppNotification; p: Pattern }[] }>();
  const order: (string | AppNotification)[] = [];
  for (const n of items) {
    const p = patternOf(n);
    if (!p) {
      order.push(n);
      continue;
    }
    const key = `${p.key}|${localDay(n.createdAt)}`;
    const g = groups.get(key);
    if (g) g.members.push({ n, p });
    else {
      groups.set(key, { first: n, members: [{ n, p }] });
      order.push(key);
    }
  }
  const single = (n: AppNotification): BellRow => ({ key: n.id, ids: [n.id], kind: n.kind, title: n.title, body: n.body, url: n.url, createdAt: n.createdAt, read: n.read, count: 1 });
  return order.map((entry) => {
    if (typeof entry !== 'string') return single(entry);
    const g = groups.get(entry)!;
    if (g.members.length === 1) return single(g.first);
    const all = g.members.map((x) => x.n);
    const who = names([...new Set(g.members.map((x) => x.p.who).filter((w): w is string => Boolean(w)))].reverse());
    const total = g.members.reduce((sum, x) => sum + x.p.n, 0);
    const what = preview(g.members.map((x) => x.p.what));
    const key = g.members[0].p.key;
    let title: string;
    let url = g.first.url;
    if (key === 'chore-done') {
      title = `${who} finished ${plural(total, 'chore')}`;
      url = '/chores';
    } else if (key === 'event-new') {
      title = `${plural(total, 'new event')} on the calendar`;
      url = '/calendar';
    } else if (key === 'event-moved') {
      title = `${plural(total, 'event')} moved`;
      url = '/calendar';
    } else {
      title = `${who} added ${plural(total, 'thing')} to ${key.slice('list-add:'.length)}`;
    }
    return { key: `group:${entry}:${g.first.id}`, ids: all.map((n) => n.id), kind: g.first.kind, title, body: what, url, createdAt: g.first.createdAt, read: all.every((n) => n.read), count: all.length };
  });
}
