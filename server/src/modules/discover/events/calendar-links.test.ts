/** An event from a community calendar that has no link of its own opens the calendar's website, wherever it is kept or shown. */
import { afterEach, expect, it } from 'vitest';
import { addDays, localDate, weekday } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { displayCookie } from '../../../test/scenario-kit.js';
import { icsToEvents } from '../sources/events/icsfeeds.js';
import type { SourcedEvent } from '../sources/types.js';
import { tidyCalendarLinks } from './calendar-links.js';
import { localEventsOf } from './setup.js';

const ADDRESS = 'https://school.example.org/cal/private-SECRET/basic.ics';
const SITE = 'https://school.example.org/';
const today = localDate('Europe/London');
const saturday = addDays(today, (6 - weekday(today) + 7) % 7 || 7);

let t: TestApp;
afterEach(() => t.close());

/** A household with the calendar read; `link` stands in for what each event without a link was given. */
async function household(link?: string): Promise<void> {
  t = await createTestApp();
  await t.api('PATCH', '/api/settings', { latitude: 53.82, longitude: -3.04, locationName: 'Blackpool' });
  t.app.db.prepare("INSERT INTO discover_sources (id, config) VALUES ('icsfeeds', ?) ON CONFLICT (id) DO UPDATE SET config = excluded.config").run(JSON.stringify([ADDRESS.replace('https', 'webcal')]));
  const day = saturday.replaceAll('-', '');
  const event = (i: number, text = '') => `BEGIN:VEVENT\r\nUID:a${i}\r\nSUMMARY:School fair ${i}\r\nLOCATION:School hall\r\n${text}DTSTART:${day}T1${i}0000Z\r\nDTEND:${day}T1${i}3000Z\r\nEND:VEVENT\r\n`;
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\n${event(1)}${event(2)}${event(3, 'DESCRIPTION:Tickets https://tickets.example.org/fair\r\n')}END:VCALENDAR\r\n`;
  const read = icsToEvents(ics, ADDRESS, { timezone: 'Europe/London', window: { from: today, to: addDays(today, 60), fromUtc: new Date(), toUtc: new Date(Date.now() + 60 * 86_400_000) } } as never);
  const items: SourcedEvent[] = read.map((e) => ({ ...e, latitude: 53.82, longitude: -3.04, ...(link && e.url === SITE ? { url: link } : {}) }));
  localEventsOf(t.app)!.ingest(items, { sourceId: 'icsfeeds', label: 'Community calendars (ICS)', priority: 0, complete: true, window: { from: today, to: addDays(today, 60) }, at: new Date() } as never);
}
const listed = async (cookie = t.cookie) => (await t.app.inject({ method: 'GET', url: `/api/discover/local?from=${today}&to=${addDays(today, 14)}`, headers: { cookie } })).body;
/** Tables that hold the address, apart from the setting it belongs in. */
const holding = () =>
  (t.app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => name !== 'discover_sources' && JSON.stringify(t.app.db.prepare(`SELECT * FROM "${name}"`).all()).includes('SECRET'));

it('is what everyone is shown: a grown-up, a child, a wall display and a calendar entry made from it', async () => {
  await household();
  const child = (await t.addMember({ name: 'Kid', role: 'child' })).cookie;
  for (const cookie of [t.cookie, child, await displayCookie(t)]) {
    const body = await listed(cookie);
    expect(body).toContain('School fair 1');
    expect(body).toContain(SITE);
    expect(body).toContain('https://tickets.example.org/fair');
    expect(body).not.toContain('SECRET');
  }
  const first = (JSON.parse(await listed()) as { events: { id: string }[] }).events[0]!;
  expect((await t.api('POST', `/api/discover/local/${first.id}/calendar`, {})).status).toBe(200);
  expect(holding()).toEqual([]);
});

/** A plan as an earlier version kept it, with the event's link in it: now, as confirmed, and in its history. */
async function planWith(address: string): Promise<{ id: string; canUndo: boolean }> {
  const plan = (await t.api<{ id: string; canUndo: boolean }>('POST', '/api/discover/plans', { text: 'next saturday, something free' })).body;
  const row = t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(plan.id) as { body: string };
  const body = JSON.stringify({ ...(JSON.parse(row.body) as object), kept: { website: address, evidenceUrl: address, bookingUrl: 'https://tickets.example.org/fair' } });
  t.app.db.prepare('UPDATE planner_plans SET body = ?, confirmed_option = ?, confirmed_version = version WHERE id = ?').run(body, JSON.stringify({ id: 'x', stops: [{ details: { website: address } }] }), plan.id);
  t.app.db.prepare('UPDATE planner_plan_history SET body = ? WHERE plan_id = ?').run(body, plan.id);
  // The household's own words with a calendar file in them are left alone.
  await t.api('POST', '/api/events', { title: 'Our own', allDay: true, start: saturday, end: saturday, description: 'Event page: https://club.example.org/ours.ics' });
  return plan;
}
const plannerText = () => JSON.stringify([t.app.db.prepare('SELECT body, confirmed_option FROM planner_plans').all(), t.app.db.prepare('SELECT body FROM planner_plan_history').all()]);
const sameEverywhere = () => t.app.db.prepare('SELECT COUNT(*) AS n FROM planner_plans p JOIN planner_plan_history h ON h.plan_id = p.id AND h.body = p.body').get();

it.each(['still in the list', 'since removed'])('also for what was kept before, when Homewick starts: a calendar %s', async (now) => {
  await household(ADDRESS);
  const [first, second] = (JSON.parse(await listed()) as { events: { id: string }[] }).events;
  for (const e of [first!, second!]) expect((await t.api('POST', `/api/discover/local/${e.id}/calendar`, {})).status).toBe(200);
  const gone = t.app.db.prepare("SELECT id FROM calendar_events WHERE title = 'School fair 2'").get() as { id: string };
  expect((await t.api('DELETE', `/api/events/${gone.id}`)).status).toBe(200);
  await planWith(ADDRESS);
  const same = sameEverywhere();
  if (now === 'since removed') await t.api('PATCH', '/api/integrations/sources/community-calendars', { addresses: [] });
  const before = ['calendar_events', 'planner_plans', 'planner_plan_history', 'platform_trash', ...(now === 'since removed' ? [] : ['discover_events', 'discover_event_links'])];
  expect(holding().sort()).toEqual(before.sort());

  tidyCalendarLinks(t.app.db);
  expect(holding()).toEqual([]);
  expect(plannerText()).toContain(SITE);
  expect(plannerText()).toContain('https://tickets.example.org/fair');
  expect(sameEverywhere()).toEqual(same);
  expect(JSON.stringify(t.app.db.prepare('SELECT description FROM calendar_events').all())).toContain('https://club.example.org/ours.ics');
  if (now === 'still in the list') expect(await listed()).toContain(SITE);
  // Nothing left to do the next time.
  const changes = () => (t.app.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const after = changes();
  tidyCalendarLinks(t.app.db);
  expect(changes()).toBe(after);
});
