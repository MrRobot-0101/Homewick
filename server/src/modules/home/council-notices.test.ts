/**
 * Bank holiday cautions and official council notices (collection changes).
 * Nothing here contacts a council: the notice page is the saved fixture, handed over by a scripted fetch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BinCollection, UpcomingReminder } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { councilState } from './council/index.js';
import { evaluateNotice, parseWyreNotice, readDayText, tablesOf, WYRE_NOTICE_URL, type StoredNotice } from './council/notices.js';
import { runTool, type ToolContext } from '../assistant/tools.js';

const FIXTURE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'council/fixtures/wyre-festive-notice.html'), 'utf8');
const TODAY = '2026-12-20';
const NOW = '2026-12-20T12:00:00.000Z';

const stored = (rows: [string, string][], over: Partial<StoredNotice> = {}): StoredNotice => ({
  councilId: 'WyreCouncil',
  status: 'ok',
  rows: rows.map(([normal, scheduled]) => ({ normal, scheduled })),
  periodFrom: '2026-12-19',
  periodTo: '2027-01-04',
  url: WYRE_NOTICE_URL,
  readAt: NOW,
  ...over,
});

describe('reading the Wyre festive table', () => {
  it('reads the real structure: good rows kept, the typo row dropped and counted', () => {
    const parsed = parseWyreNotice(FIXTURE, TODAY);
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    expect(parsed.unreadable).toBe(1); // "Thursday 31st Jan"
    expect(parsed.rows).toContainEqual({ normal: '2026-12-25', scheduled: '2026-12-24' });
    expect(parsed.rows).toContainEqual({ normal: '2027-01-01', scheduled: '2027-01-02' });
    expect(parsed.rows).toContainEqual({ normal: '2026-12-28', scheduled: '2026-12-28' });
    expect(parsed.rows.find((r) => r.normal.includes('-01-31'))).toBeUndefined();
    expect([parsed.periodFrom, parsed.periodTo]).toEqual(['2026-12-19', '2027-01-04']);
  });

  it('puts the year right across 31 December / 1 January', () => {
    expect(readDayText('Friday 1st Jan', '2026-12-20')).toEqual({ kind: 'date', date: '2027-01-01' });
    expect(readDayText('Thursday 31st Dec', '2026-12-20')).toEqual({ kind: 'date', date: '2026-12-31' });
    expect(readDayText('Friday 1st Jan', '2027-01-03')).toEqual({ kind: 'date', date: '2027-01-01' });
    expect(readDayText('Thursday 31st Jan', '2026-12-20')).toEqual({ kind: 'bad' }); // 31 January is never a Thursday nearby
    expect(readDayText('Tuesday 25th Dec', '2026-12-20')).toEqual({ kind: 'bad' }); // wrong weekday for 25 December
    expect(readDayText('Friday 25th Dec', '2026-06-20')).toEqual({ kind: 'outside' }); // right weekday, but not about now
  });

  it('refuses an unexpected header, a missing table, a table about another time, and a mostly unreadable one', () => {
    expect(parseWyreNotice(FIXTURE.replace('Scheduled Day', 'New Day'), TODAY).status).toBe('unclear');
    expect(parseWyreNotice('<html><body><p>No table here</p></body></html>', TODAY).status).toBe('none');
    expect(parseWyreNotice(FIXTURE, '2026-06-20').status).toBe('none');
    const mostlyBroken = FIXTURE.replace(/Tuesday 22nd Dec/g, 'Tuesday 23rd Dec').replace(/Wednesday 23rd Dec/g, 'Wednesday 24th Dec').replace(/Thursday 24th Dec/g, 'Thursday 25th Dec').replace(/Friday 25th Dec/g, 'Friday 26th Dec').replace(/Monday 28th Dec/g, 'Monday 29th Dec');
    const parsed = parseWyreNotice(mostlyBroken, TODAY);
    expect(parsed.status).toBe('unclear');
  });

  it('does not trust a row whose third column disagrees', () => {
    const odd = FIXTURE.replace('Change to Thursday 24th Dec', 'Change to Wednesday 23rd Dec');
    const parsed = parseWyreNotice(odd, TODAY);
    expect(parsed.status === 'ok' && parsed.unreadable).toBe(2);
  });
});

describe('reading a page that is not put together properly', () => {
  it('reads tables, rows and cells as written', () => {
    expect(tablesOf('<TABLE class="x"><tr><th>A <b>day</b></th><td>2 &lt; 3</td></tr></TABLE><p><table><tr><td>B</td></tr></table>')).toEqual([[['A day', '2 < 3']], [['B']]]);
  });

  it.each([
    ['tables that never close', '<table '.repeat(100_000)],
    ['rows that never close', `<table>${'<tr '.repeat(100_000)}</table>`],
    ['cells that never close', `<table><tr>${'<td '.repeat(100_000)}</tr></table>`],
  ])('takes no time over %s', (_what, html) => {
    const started = performance.now();
    tablesOf(html);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('what a notice means for a collection', () => {
  const rows: [string, string][] = [
    ['2026-12-23', '2026-12-22'],
    ['2026-12-24', '2026-12-23'],
    ['2026-12-25', '2026-12-24'],
    ['2026-12-28', '2026-12-28'],
    ['2027-01-01', '2027-01-02'],
  ];
  it('moves a date that clearly moves', () => expect(evaluateNotice(stored(rows), '2026-12-25')).toEqual({ kind: 'moved', to: '2026-12-24' }));
  it('warns when a date both moves and is where another moves to', () => expect(evaluateNotice(stored(rows), '2026-12-24')).toEqual({ kind: 'unclear' }));
  it('leaves a date that is only a scheduled day alone', () => expect(evaluateNotice(stored(rows), '2027-01-02')).toBeNull());
  it('leaves unchanged and unmentioned days alone', () => {
    expect(evaluateNotice(stored(rows), '2026-12-28')).toBeNull();
    expect(evaluateNotice(stored(rows), '2026-12-10')).toBeNull();
  });
  it('warns, without moving, when the notice is unclear and the date is inside its period', () => {
    const unclear = stored([], { status: 'unclear' });
    expect(evaluateNotice(unclear, '2026-12-25')).toEqual({ kind: 'unclear' });
    expect(evaluateNotice(unclear, '2027-02-25')).toBeNull();
    expect(evaluateNotice(stored([], { status: 'unclear', periodFrom: null, periodTo: null }), '2026-12-25')).toBeNull();
  });
});

/* ───────────────────────────────── Integration ───────────────────────────────── */

let t: TestApp;
let urls: string[] = [];

async function setUp(opts: { page?: string | Error; connect?: boolean; bankHolidays?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  t = await createTestApp();
  urls = [];
  const page = opts.page ?? FIXTURE;
  councilState(t.app).fetch = async (input) => {
    urls.push(String(input));
    if (page instanceof Error) throw page;
    return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const db = t.app.db;
  const bin = (id: string, name: string, linked: number, dates: string[]) => {
    db.prepare(`INSERT INTO home_bins (id, name, color, icon, rrule, start_date, notes, active, created_at, council_linked) VALUES (?, ?, '#2E7D32', 'x', '', '2026-12-01', '', 1, '2026-12-01T00:00:00Z', ?)`).run(id, name, linked);
    for (const d of dates) db.prepare('INSERT INTO home_bin_dates (bin_id, date) VALUES (?, ?)').run(id, d);
  };
  bin('b-blue', 'Blue bin', 1, ['2026-12-25']);
  bin('b-food', 'Food caddy', 1, ['2026-12-25']);
  bin('b-brown', 'Brown bin', 1, ['2026-12-24']);
  bin('b-grey', 'Grey bin', 1, ['2027-01-02']);
  bin('b-green', 'Green bin', 1, ['2026-12-28']);
  bin('b-hand', 'Hand bin', 0, ['2026-12-28']);
  if (opts.connect !== false) {
    db.prepare(`INSERT INTO home_council (id, council_id, council_name, provider, uprn, created_at) VALUES (1, 'WyreCouncil', 'Wyre Council', 'helper', '100000000001', '2026-12-01T00:00:00Z')`).run();
  }
  if (opts.bankHolidays !== false) {
    for (const [d, n] of [['2026-12-25', 'Christmas Day'], ['2026-12-28', 'Boxing Day (substitute day)'], ['2027-01-01', "New Year's Day"]]) {
      db.prepare("INSERT INTO home_bank_holidays (division, date, title) VALUES ('england-and-wales', ?, ?)").run(d, n);
    }
  }
}
const readNotice = () => councilState(t.app).tick(); // a due refresh: the council helper is absent here (that failure is irrelevant); the notice is read alongside
const upcoming = async (days = 20) => (await t.api<BinCollection[]>('GET', `/api/bins/upcoming?days=${days}`)).body;
const names = (c: BinCollection | undefined) => (c?.bins ?? []).map((b) => b.name);

afterEach(async () => {
  await t?.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('official notices on the upcoming collections', () => {
  it('moves a clearly overridden collection, keeps the original date, explains, and cautions about the bank holiday only on the day it falls', async () => {
    await setUp();
    await readNotice();
    const list = await upcoming();
    const byDate = new Map(list.map((c) => [c.date, c]));

    expect(byDate.get('2026-12-25')).toBeUndefined(); // Friday's collection is now Thursday's
    const thursday = byDate.get('2026-12-24')!;
    expect(names(thursday).sort()).toEqual(['Blue bin', 'Brown bin', 'Food caddy']);
    const moved = thursday.notes!.find((n) => n.kind === 'council_moved')!;
    expect(moved.originalDate).toBe('2026-12-25');
    expect(moved.binNames!.sort()).toEqual(['Blue bin', 'Food caddy']);
    expect(moved.text).toBe(
      "Wyre's notice of changed collection days says collections due on Friday 25 December will be made on Thursday 24 December. Wyre's page for your address still shows the 25th.",
    );
    expect(moved.url).toBe(WYRE_NOTICE_URL);

    // The brown bin's Thursday is both a day that moves and a day another moves to: not moved, warned.
    const warn = thursday.notes!.find((n) => n.kind === 'council_unclear')!;
    expect(warn.binNames).toEqual(['Brown bin']);
    expect(warn.text).toContain("Homewick can't tell which applies to you");
    expect(warn.url).toBe(WYRE_NOTICE_URL);

    // A date that is only a scheduled day (already adjusted) has nothing said about it.
    expect(byDate.get('2027-01-02')!.notes).toBeUndefined();
  });

  it('never moves a collection because of a bank holiday: it adds a caution, with the council link for council bins only', async () => {
    await setUp({ page: new Error('offline') });
    await readNotice();
    const list = await upcoming();
    const christmas = list.find((c) => c.date === '2026-12-25')!;
    expect(names(christmas).sort()).toEqual(['Blue bin', 'Food caddy']); // still on the bank holiday, unmoved
    const note = christmas.notes!.find((n) => n.kind === 'bank_holiday')!;
    expect(note.text).toContain('Christmas Day is a bank holiday');
    expect(note.text).toContain('check');
    expect(note.url).toBe(WYRE_NOTICE_URL); // Wyre's own bin page
    expect(christmas.notes!.some((n) => n.kind === 'council_moved' || n.kind === 'council_unclear')).toBe(false);

    // The same Monday for a hand-entered bin and a council bin: the council bin gets the link, a hand-entered bin alone would not.
    const monday = list.find((c) => c.date === '2026-12-28')!;
    expect(monday.bins.map((b) => b.name).sort()).toEqual(['Green bin', 'Hand bin']);
    t.app.db.prepare("UPDATE home_bins SET active = 0 WHERE council_linked = 1").run();
    const handOnly = (await upcoming()).find((c) => c.date === '2026-12-28')!;
    expect(handOnly.notes).toHaveLength(1);
    expect(handOnly.notes![0].kind).toBe('bank_holiday');
    expect(handOnly.notes![0].url).toBeNull();
    expect(handOnly.notes![0].text).toContain("your council's website");
  });

  it('says nothing about bank holidays when there is no saved data', async () => {
    await setUp({ bankHolidays: false, page: new Error('offline') });
    const list = await upcoming();
    expect(list.every((c) => !c.notes)).toBe(true);
  });

  it('uses the household region for the caution', async () => {
    await setUp({ bankHolidays: false, page: new Error('offline'), connect: false });
    const db = t.app.db;
    db.prepare("INSERT INTO home_bank_holidays (division, date, title) VALUES ('scotland', '2026-12-28', 'Boxing Day (Scotland)')").run();
    db.prepare("INSERT INTO home_bank_holidays (division, date, title) VALUES ('northern-ireland', '2026-12-28', 'Boxing Day (NI)')").run();
    db.prepare("INSERT INTO home_bank_holidays (division, date, title) VALUES ('england-and-wales', '2026-12-28', 'Boxing Day (E&W)')").run();
    const textFor = async () => (await upcoming()).find((c) => c.date === '2026-12-28')?.notes?.[0]?.text ?? '';
    expect(await textFor()).toContain('Boxing Day (E&W)');
    await t.api('PATCH', '/api/settings', { bankHolidayRegion: 'scotland' });
    expect(await textFor()).toContain('Boxing Day (Scotland)');
    await t.api('PATCH', '/api/settings', { bankHolidayRegion: 'northern-ireland' });
    expect(await textFor()).toContain('Boxing Day (NI)');
    await t.api('PATCH', '/api/settings', { country: 'US' });
    expect(await textFor()).toBe('');
  });

  it('a notice that cannot be fetched changes nothing and warns about nothing, and logs only the kind of failure', async () => {
    await setUp({ page: new TypeError('fetch failed for https://www.wyre.gov.uk/bincollectionsearch?uprn=100000000001') });
    const warn = vi.spyOn(t.app.log, 'warn');
    await readNotice();
    const list = await upcoming();
    expect(names(list.find((c) => c.date === '2026-12-25'))).toEqual(['Blue bin', 'Food caddy']);
    expect(list.flatMap((c) => c.notes ?? []).filter((n) => n.kind !== 'bank_holiday')).toEqual([]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('council notice could not be read');
    expect(logged).not.toMatch(/wyre\.gov\.uk|100000000001|uprn/i);
  });

  it('keeps the last good notice when a later read fails or is unclear', async () => {
    await setUp();
    await readNotice();
    councilState(t.app).fetch = async () => new Response(FIXTURE.replace('Scheduled Day', 'New Day'), { status: 200 });
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
    await readNotice();
    const list = await upcoming(15);
    expect(names(list.find((c) => c.date === '2026-12-24'))).toContain('Blue bin');
  });

  it('warns about every collection in the period when the notice is unclear and nothing good is held', async () => {
    await setUp({ page: FIXTURE.replace(/Monday 21st Dec/g, 'Monday 22nd Dec').replace(/Tuesday 22nd Dec/g, 'Tuesday 23rd Dec').replace(/Wednesday 23rd Dec/g, 'Wednesday 24th Dec').replace(/Thursday 24th Dec/g, 'Thursday 25th Dec') });
    await readNotice();
    const christmas = (await upcoming()).filter((c) => c.date === '2026-12-25' || c.date === '2026-12-24');
    expect(christmas.flatMap((c) => c.notes ?? []).some((n) => n.kind === 'council_unclear')).toBe(true);
    expect(christmas.flatMap((c) => c.notes ?? []).some((n) => n.kind === 'council_moved')).toBe(false);
    expect(christmas.find((c) => c.date === '2026-12-25')!.bins.map((b) => b.name).sort()).toEqual(['Blue bin', 'Food caddy']);
  });

  it('a family override of a collection wins over the notice', async () => {
    await setUp();
    await readNotice();
    await t.api('POST', '/api/bins/overrides', { binId: 'b-blue', originalDate: '2026-12-25', newDate: '2026-12-29' });
    const list = await upcoming();
    expect(names(list.find((c) => c.date === '2026-12-29'))).toEqual(['Blue bin']);
    expect(list.find((c) => c.date === '2026-12-29')!.notes?.some((n) => n.kind !== 'bank_holiday')).toBeFalsy();
  });

  it('asks only for the fixed notice page, once a day, and not for another council or after disconnecting', async () => {
    await setUp();
    await readNotice();
    await readNotice();
    expect(urls).toEqual([WYRE_NOTICE_URL]);
    expect(urls.every((u) => !/\?|uprn|postcode/i.test(u))).toBe(true);
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
    councilState(t.app).now = () => new Date();
    await readNotice();
    expect(urls).toEqual([WYRE_NOTICE_URL, WYRE_NOTICE_URL]);

    t.app.db.prepare("UPDATE home_council SET council_id = 'AberdeenCityCouncil'").run();
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'));
    await readNotice();
    expect(urls).toHaveLength(2);
    // And the Wyre notice no longer applies to a household of another council.
    expect((await upcoming(10)).flatMap((c) => c.notes ?? []).filter((n) => n.kind === 'council_moved')).toEqual([]);
  });

  it('follows the shown date in reminders, and Ember passes the explanation on', async () => {
    await setUp();
    await readNotice();
    const reminders = (await t.api<UpcomingReminder[]>('GET', `/api/notifications/upcoming?hours=${14 * 24}`)).body.filter((r) => r.kind === 'bin');
    const ids = reminders.map((r) => r.id);
    expect(ids).not.toContain('bin:2026-12-25');
    expect(ids).toContain('bin:2026-12-24');
    const thursday = reminders.find((r) => r.id === 'bin:2026-12-24')!;
    expect(thursday.body).toContain("Wyre's notice of changed collection days says collections due on Friday 25 December will be made on Thursday 24 December");
    expect(thursday.fireAt).toBe('2026-12-23T19:00:00.000Z'); // the evening before the SHOWN date

    const owner = await t.api<{ id: string }>('GET', '/api/members/me').catch(() => null);
    const ctx: ToolContext = {
      app: t.app,
      inject: async (o) => {
        const res = await t.app.inject(o);
        return { statusCode: res.statusCode, body: res.body };
      },
      headers: { cookie: t.cookie },
      memberId: owner?.body?.id ?? 'x',
      role: 'admin',
      tz: 'UTC',
      timeFormat: '24h',
      today: TODAY,
      cache: new Map(),
    };
    const out = await runTool('get_bins', { days: 20 }, ctx);
    expect(out.isError).toBe(false);
    const data = JSON.parse(out.content) as { collections: { date: string; notes?: { kind: string; text: string; councilPageStillShows?: string }[] }[] };
    const day = data.collections.find((c) => c.date === '2026-12-24')!;
    expect(day.notes!.find((n) => n.kind === 'council_moved')!.text).toContain('will be made on Thursday 24 December');
    expect(day.notes!.find((n) => n.kind === 'council_moved')!.councilPageStillShows).toBe('2026-12-25');
    expect(data.collections.find((c) => c.date === '2026-12-25')).toBeUndefined();
  });

  it('children and displays may see the dates and the short explanation', async () => {
    await setUp();
    await readNotice();
    const display = await t.pairDisplay('Hall');
    const res = await t.app.inject({ method: 'GET', url: '/api/bins/upcoming?days=20', headers: { cookie: display.cookie } });
    expect(res.statusCode).toBe(200);
    const list = res.json() as BinCollection[];
    expect(list.find((c) => c.date === '2026-12-24')!.notes!.some((n) => n.kind === 'council_moved')).toBe(true);
  });
});
