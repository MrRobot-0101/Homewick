/** Community calendar events that have no link of their own open the calendar's website. This keeps saved copies the same. */
import type Database from 'better-sqlite3';
import { feedAddress, siteOf } from '../sources/events/icsfeeds.js';

const parsed = <T>(text: string | null | undefined, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};
/** Run when Homewick starts: only rows that still hold a calendar's own address are changed. */
export function tidyCalendarLinks(db: Database.Database): void {
  const row = db.prepare("SELECT config, cursor FROM discover_sources WHERE id = 'icsfeeds'").get() as { config: string | null; cursor: string | null } | undefined;
  const addresses = new Set<string>();
  for (const line of [...parsed<string[]>(row?.config, []), ...Object.keys(parsed<{ feeds?: object }>(row?.cursor, {}).feeds ?? {})]) {
    try {
      const url = feedAddress(line);
      addresses.add(url).add(new URL(url).toString());
    } catch {
      /* not an address: nothing was read from it */
    }
  }
  // Also a calendar no longer in the list, which can only be told by its address.
  const link = (url: string): string => {
    try {
      return addresses.has(url) || /\.ics$/i.test(new URL(url).pathname) ? siteOf(url) : url;
    } catch {
      return url;
    }
  };
  /** The lines Homewick writes under an event it puts on the calendar. Anything else in the text is the family's. */
  const text = (description: string): string =>
    description
      .split('\n')
      .map((line) => (/^(Event page|Booking|Source): /.test(line) ? line.replace(/https?:\/\/[^\s)]+/g, link) : line))
      .join('\n');
  const value = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes('Found by Homewick Discover') ? text(v) : /^https?:\/\/\S+$/.test(v) ? link(v) : v;
    if (Array.isArray(v)) return v.map(value);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) : v;
  };
  const json = (stored: string): string => {
    const v = parsed<unknown>(stored, null);
    return v === null ? stored : JSON.stringify(value(v));
  };
  const each = (table: string, column: string, where: string, change: (stored: string) => string): void => {
    const save = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    for (const r of db.prepare(`SELECT rowid AS at, ${column} AS stored FROM ${table} WHERE ${where}`).all() as { at: number; stored: string }[]) {
      const next = change(r.stored);
      if (next !== r.stored) save.run(next, r.at);
    }
  };
  db.transaction(() => {
    for (const url of addresses) {
      if (url === siteOf(url)) continue;
      db.prepare('UPDATE discover_events SET url = ? WHERE url = ?').run(siteOf(url), url);
      db.prepare('UPDATE discover_events SET booking_url = ? WHERE booking_url = ?').run(siteOf(url), url);
    }
    each('discover_event_links', 'data', "source_id = 'icsfeeds'", json);
    // A plan is kept as it is now, as it was confirmed, and in each earlier version: all three the same way, so Undo still works.
    for (const [table, column] of [['planner_plans', 'body'], ['planner_plans', 'confirmed_option'], ['planner_plan_history', 'body']] as const) each(table, column, `${column} LIKE '%http%'`, json);
    // Entries put on the family calendar from Discover, and any of them in Recently deleted.
    each('calendar_events', 'description', "description LIKE '%Found by Homewick Discover%'", text);
    each('platform_trash', 'snapshot', "module = 'calendar' AND snapshot LIKE '%Found by Homewick Discover%'", json);
  })();
}
