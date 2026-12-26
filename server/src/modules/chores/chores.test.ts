import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chore, ChoreOccurrence, LeaderboardEntry, Member } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { localDate } from '../../core/util.js';
import { dueDates, dueOn, isRealDate, normaliseRRule } from './recurrence.js';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

/** Pretend it is this moment (the clock only): ticks are only accepted for today and a short while back. */
const clock = (iso: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });

/** Inject as someone other than the admin. */
async function as<T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

/** A signed-in wall display session. */
async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

async function createChore(input: Record<string, unknown>): Promise<Chore> {
  const res = await t.api<Chore>('POST', '/api/chores', input);
  expect(res.status).toBe(200);
  return res.body;
}

const schedule = async (from: string, to: string) => {
  const res = await t.api<ChoreOccurrence[]>('GET', `/api/chores/schedule?from=${from}&to=${to}`);
  expect(res.status).toBe(200);
  return res.body;
};

const leaderboard = async (from?: string, to?: string) => {
  const qs = from && to ? `?from=${from}&to=${to}` : '';
  const res = await t.api<LeaderboardEntry[]>('GET', `/api/chores/leaderboard${qs}`);
  expect(res.status).toBe(200);
  return res.body;
};

describe('recurrence helpers', () => {
  it('validates real calendar dates', () => {
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2026-02-30')).toBe(false);
    expect(isRealDate('2026-2-3')).toBe(false);
    expect(isRealDate(20260203)).toBe(false);
  });

  it('normalises and rejects RRULE values', () => {
    const start = '2026-01-05';
    expect(normaliseRRule('RRULE:freq=weekly;byday=mo', start)).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(normaliseRRule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', start)).toBe('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29');
    expect(() => normaliseRRule('nonsense', start)).toThrow();
    expect(() => normaliseRRule('FREQ=HOURLY', start)).toThrow(/daily/i);
    expect(() => normaliseRRule('DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY', start)).toThrow();
    expect(() => normaliseRRule('INTERVAL=2', start)).toThrow(/FREQ/);
    expect(() => normaliseRRule('FREQ=WEEKLY;BYDAY=XX', start)).toThrow();
    expect(() => normaliseRRule('FREQ=WEEKLY;INTERVAL=0', start)).toThrow();
    // Rules that can never produce a day are refused up front.
    expect(() => normaliseRRule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', start)).toThrow(/never/);
    // A daily rule that never lands is looked for over a few years only.
    const began = performance.now();
    for (let i = 0; i < 10; i++) expect(() => normaliseRRule('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', start)).toThrow(/never/);
    expect(performance.now() - began).toBeLessThan(3000);
    expect(() => normaliseRRule('FREQ=DAILY;UNTIL=20251231', start)).toThrow(/never/);
  });

  it('keeps daily chores on consecutive days across both DST changes', () => {
    // Europe/London: clocks go forward 2026-03-29 and back 2026-10-25.
    expect(dueDates('FREQ=DAILY', '2026-01-01', '2026-03-27', '2026-03-31').map((d) => d.date)).toEqual([
      '2026-03-27',
      '2026-03-28',
      '2026-03-29',
      '2026-03-30',
      '2026-03-31',
    ]);
    expect(dueDates('FREQ=DAILY', '2026-01-01', '2026-10-24', '2026-10-27').map((d) => d.date)).toEqual([
      '2026-10-24',
      '2026-10-25',
      '2026-10-26',
      '2026-10-27',
    ]);
  });

  it('counts the occurrence index from the start date, whatever range is asked for', () => {
    expect(dueDates('FREQ=WEEKLY', '2026-01-05', '2026-01-01', '2026-01-20')).toEqual([
      { date: '2026-01-05', index: 0 },
      { date: '2026-01-12', index: 1 },
      { date: '2026-01-19', index: 2 },
    ]);
    expect(dueOn('FREQ=WEEKLY', '2026-01-05', '2026-03-30')).toEqual({ date: '2026-03-30', index: 12 });
    expect(dueOn('FREQ=WEEKLY', '2026-01-05', '2026-03-31')).toBeNull();
    expect(dueOn(null, '2026-01-05', '2026-01-05')).toEqual({ date: '2026-01-05', index: 0 });
    expect(dueOn(null, '2026-01-05', '2026-01-06')).toBeNull();
  });

  it('honours COUNT and UNTIL', () => {
    expect(dueDates('FREQ=DAILY;COUNT=3', '2026-01-05', '2026-01-01', '2026-01-31').map((d) => d.date)).toEqual([
      '2026-01-05',
      '2026-01-06',
      '2026-01-07',
    ]);
    expect(dueDates('FREQ=WEEKLY;UNTIL=20260119', '2026-01-05', '2026-01-01', '2026-02-28').map((d) => d.date)).toEqual([
      '2026-01-05',
      '2026-01-12',
      '2026-01-19',
    ]);
  });
});


describe('a rule with a time of day in it', () => {
  it('is checked the way it is read, without the time, so a date it can never give is turned down at once', () => {
    const started = performance.now();
    expect(() => normaliseRRule('FREQ=DAILY;BYHOUR=1,2;BYSETPOS=2', '2026-02-01')).toThrow(/never falls on a day/);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(normaliseRRule('FREQ=DAILY;BYHOUR=9,17', '2026-02-01')).toBe('FREQ=DAILY;BYHOUR=9,17');
  });
});

describe('reading a chore that began long ago', () => {
  it('does not walk every day since it began', () => {
    const began = performance.now();
    for (let day = 1; day <= 28; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      expect(dueDates('FREQ=DAILY', '0100-01-01', date, date)).toHaveLength(1);
      expect(dueDates('FREQ=WEEKLY;BYDAY=MO,TH', '0100-01-01', date, date).length).toBeLessThan(2);
      expect(dueDates('FREQ=DAILY;COUNT=99999999', '0100-01-01', date, date)).toHaveLength(1);
    }
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('numbers the turns as a reading from the start would', () => {
    const rules = [
      'FREQ=DAILY',
      'FREQ=DAILY;INTERVAL=3;BYDAY=MO,WE,FR',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SA;WKST=SU',
      'FREQ=WEEKLY;BYDAY=TU,SU;BYSETPOS=1',
      'FREQ=DAILY;BYMONTH=6,7',
      'FREQ=MONTHLY;BYDAY=-1FR',
      'FREQ=YEARLY',
      'FREQ=DAILY;COUNT=900',
      'FREQ=WEEKLY;UNTIL=20281120T120000Z',
      'FREQ=DAILY;BYHOUR=9,17',
    ];
    // A Wednesday, so that the first week is a part week.
    const start = '2023-03-15';
    for (const rule of rules) {
      const whole = dueDates(rule, start, start, '2029-12-31');
      expect(whole.map((d) => d.index), rule).toEqual(whole.map((_, i) => i));
      for (const [from, to] of [['2023-03-20', '2023-04-20'], ['2025-06-01', '2025-07-15'], ['2028-11-01', '2029-02-01']] as const) {
        expect(dueDates(rule, start, from, to), `${rule} from ${from}`).toEqual(whole.filter((d) => d.date >= from && d.date <= to));
      }
    }
  });
});
describe('chores CRUD', () => {
  it('creates with defaults, lists, updates and deletes', async () => {
    const created = await t.api<Chore>('POST', '/api/chores', { title: '  Hoover the lounge  ' });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      title: 'Hoover the lounge',
      icon: '🧹',
      points: 1,
      assigneeIds: [],
      rotation: 'anyone',
      rrule: null,
      startDate: localDate('Europe/London'),
      active: true,
    });
    expect(created.body.id).toBeTruthy();
    expect(created.body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const list = await t.api<Chore[]>('GET', '/api/chores');
    expect(list.body).toEqual([created.body]);

    const patched = await t.api<Chore>('PATCH', `/api/chores/${created.body.id}`, {
      title: 'Hoover downstairs',
      icon: '🧽',
      points: 5,
      assigneeIds: [t.admin.id],
      rotation: 'fixed',
      rrule: 'RRULE:FREQ=WEEKLY;BYDAY=SA',
      startDate: '2026-01-03',
      active: false,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id: created.body.id,
      title: 'Hoover downstairs',
      icon: '🧽',
      points: 5,
      assigneeIds: [t.admin.id],
      rotation: 'fixed',
      rrule: 'FREQ=WEEKLY;BYDAY=SA',
      startDate: '2026-01-03',
      active: false,
      createdAt: created.body.createdAt,
    });

    // A partial patch leaves everything else alone; rrule null makes it a one-off again.
    const partial = await t.api<Chore>('PATCH', `/api/chores/${created.body.id}`, { rrule: null });
    expect(partial.body).toMatchObject({ title: 'Hoover downstairs', points: 5, rrule: null, active: false });

    // The rule is re-checked against a moved start date.
    await t.api('PATCH', `/api/chores/${created.body.id}`, { rrule: 'FREQ=DAILY;UNTIL=20260131' });
    const tooLate = await t.api('PATCH', `/api/chores/${created.body.id}`, { startDate: '2026-03-01' });
    expect(tooLate.status).toBe(400);
    expect((await t.api<Chore[]>('GET', '/api/chores')).body[0]).toMatchObject({ startDate: '2026-01-03', rrule: 'FREQ=DAILY;UNTIL=20260131' });

    const del = await t.api('DELETE', `/api/chores/${created.body.id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expect((await t.api<Chore[]>('GET', '/api/chores')).body).toEqual([]);
    expect((await t.api('DELETE', `/api/chores/${created.body.id}`)).status).toBe(404);
    expect((await t.api('PATCH', `/api/chores/${created.body.id}`, { title: 'x' })).status).toBe(404);
  });

  it('defaults rotation to fixed when assignees are given and de-duplicates them', async () => {
    const chore = await createChore({ title: 'Feed the cat', assigneeIds: [t.admin.id, t.admin.id] });
    expect(chore.rotation).toBe('fixed');
    expect(chore.assigneeIds).toEqual([t.admin.id]);
  });

  it('rejects bad input', async () => {
    const bad = async (body: unknown) => {
      const res = await t.api('POST', '/api/chores', body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('validation');
    };
    await bad({});
    await bad({ title: '   ' });
    await bad({ title: 'x', points: 101 });
    await bad({ title: 'x', points: -1 });
    await bad({ title: 'x', points: 1.5 });
    await bad({ title: 'x', rotation: 'sometimes' });
    await bad({ title: 'x', startDate: '2026-02-30' });
    await bad({ title: 'x', rrule: 'every tuesday' });
    await bad({ title: 'x', rrule: 'FREQ=MINUTELY' });
    await bad({ title: 'x', rrule: 'FREQ=DAILY;UNTIL=20260101', startDate: '2026-06-01' });
    await bad({ title: 'x', assigneeIds: ['nobody'] });
    expect((await t.api('GET', '/api/chores')).body).toEqual([]);
  });

  it('only lets grown-ups create, edit and delete', async () => {
    const chore = await createChore({ title: 'Bins out' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const display = await displayCookie();

    for (const cookie of [child.cookie, display]) {
      expect((await as(cookie, 'POST', '/api/chores', { title: 'Sneaky' })).status).toBe(403);
      expect((await as(cookie, 'PATCH', `/api/chores/${chore.id}`, { points: 100 })).status).toBe(403);
      expect((await as(cookie, 'DELETE', `/api/chores/${chore.id}`)).status).toBe(403);
      // Reading is fine for everyone signed in.
      expect((await as(cookie, 'GET', '/api/chores')).status).toBe(200);
      expect((await as(cookie, 'GET', '/api/chores/schedule?from=2026-01-01&to=2026-01-07')).status).toBe(200);
      expect((await as(cookie, 'GET', '/api/chores/leaderboard')).status).toBe(200);
    }
    expect((await as(adult.cookie, 'POST', '/api/chores', { title: 'Allowed' })).status).toBe(200);
    expect((await as(adult.cookie, 'PATCH', `/api/chores/${chore.id}`, { points: 3 })).body.points).toBe(3);
    expect((await as(adult.cookie, 'DELETE', `/api/chores/${chore.id}`)).status).toBe(200);

    const anon = await t.app.inject({ method: 'GET', url: '/api/chores' });
    expect(anon.statusCode).toBe(401);
  });

  it('drops assignees who have left the household', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const chore = await createChore({ title: 'Dishes', assigneeIds: [jo.member.id, t.admin.id], rotation: 'rotate' });
    expect((await t.api('DELETE', `/api/members/${jo.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const list = await t.api<Chore[]>('GET', '/api/chores');
    expect(list.body.find((c) => c.id === chore.id)!.assigneeIds).toEqual([t.admin.id]);
  });
});

describe('schedule', () => {
  it('expands weekly, fortnightly and daily chores as plain dates', async () => {
    const weekly = await createChore({ title: 'Weekly wash', rrule: 'FREQ=WEEKLY;BYDAY=MO', startDate: '2026-03-02' });
    const fortnightly = await createChore({ title: 'Fortnightly mow', rrule: 'FREQ=WEEKLY;INTERVAL=2', startDate: '2026-03-04' });
    const daily = await createChore({ title: 'Daily dishes', rrule: 'FREQ=DAILY', startDate: '2026-03-27', points: 2, icon: '🍽️' });

    const occ = await schedule('2026-03-01', '2026-04-15');
    const datesOf = (id: string) => occ.filter((o) => o.choreId === id).map((o) => o.date);

    expect(datesOf(weekly.id)).toEqual(['2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23', '2026-03-30', '2026-04-06', '2026-04-13']);
    // Wednesdays every other week, straight through the clocks changing on 29 March.
    expect(datesOf(fortnightly.id)).toEqual(['2026-03-04', '2026-03-18', '2026-04-01', '2026-04-15']);
    const dailyDates = datesOf(daily.id);
    expect(dailyDates).toHaveLength(20);
    expect(dailyDates.slice(0, 5)).toEqual(['2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31']);
    expect(new Set(dailyDates).size).toBe(20);

    const first = occ.find((o) => o.choreId === daily.id)!;
    expect(first).toEqual({
      id: `${daily.id}:2026-03-27`,
      choreId: daily.id,
      title: 'Daily dishes',
      icon: '🍽️',
      points: 2,
      date: '2026-03-27',
      assigneeId: null,
      done: false,
      doneBy: null,
      doneAt: null,
    });
  });

  it('sorts by date then title and never shows anything before the start date', async () => {
    await createChore({ title: 'banana', rrule: 'FREQ=DAILY', startDate: '2026-05-02' });
    await createChore({ title: 'Apple', rrule: 'FREQ=DAILY', startDate: '2026-05-01' });
    await createChore({ title: 'cherry', rrule: 'FREQ=DAILY', startDate: '2026-05-01' });
    const occ = await schedule('2026-04-28', '2026-05-02');
    expect(occ.map((o) => `${o.date} ${o.title}`)).toEqual([
      '2026-05-01 Apple',
      '2026-05-01 cherry',
      '2026-05-02 Apple',
      '2026-05-02 banana',
      '2026-05-02 cherry',
    ]);
  });

  it('shows a one-off chore only on its start date', async () => {
    const chore = await createChore({ title: 'Clear the gutters', startDate: '2026-06-10', assigneeIds: [t.admin.id] });
    expect(await schedule('2026-06-01', '2026-06-09')).toEqual([]);
    expect(await schedule('2026-06-11', '2026-06-30')).toEqual([]);
    const occ = await schedule('2026-06-01', '2026-06-30');
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ id: `${chore.id}:2026-06-10`, date: '2026-06-10', assigneeId: t.admin.id, done: false });
  });

  it('leaves out paused chores', async () => {
    const chore = await createChore({ title: 'Water plants', rrule: 'FREQ=DAILY', startDate: '2026-06-01' });
    expect(await schedule('2026-06-01', '2026-06-03')).toHaveLength(3);
    await t.api('PATCH', `/api/chores/${chore.id}`, { active: false });
    expect(await schedule('2026-06-01', '2026-06-03')).toEqual([]);
    const res = await t.api('POST', `/api/chores/${chore.id}/complete`, { date: '2026-06-01' });
    expect(res.status).toBe(400);
  });

  it('rotates assignees by occurrence index, identically for any queried range', async () => {
    const b = await t.addMember({ name: 'Bea', role: 'adult' });
    const c = await t.addMember({ name: 'Cal', role: 'child' });
    const ids = [t.admin.id, b.member.id, c.member.id];
    const chore = await createChore({ title: 'Bins out', rrule: 'FREQ=WEEKLY', startDate: '2026-01-05', assigneeIds: ids, rotation: 'rotate' });

    const january = await schedule('2026-01-01', '2026-01-31');
    expect(january.map((o) => [o.date, o.assigneeId])).toEqual([
      ['2026-01-05', ids[0]],
      ['2026-01-12', ids[1]],
      ['2026-01-19', ids[2]],
      ['2026-01-26', ids[0]],
    ]);
    expect(january.every((o) => o.id === `${chore.id}:${o.date}`)).toBe(true);

    // A window starting mid-series gives the very same people on the very same dates.
    const overlap = await schedule('2026-01-19', '2026-02-09');
    expect(overlap.map((o) => [o.date, o.assigneeId])).toEqual([
      ['2026-01-19', ids[2]],
      ['2026-01-26', ids[0]],
      ['2026-02-02', ids[1]],
      ['2026-02-09', ids[2]],
    ]);

    // Far from the start, single-day windows still agree with a long window.
    const long = await schedule('2026-09-01', '2026-12-20');
    for (const o of long) {
      const single = await schedule(o.date, o.date);
      expect(single).toHaveLength(1);
      expect(single[0].assigneeId).toBe(o.assigneeId);
    }
    // 2026-12-14 is the 50th occurrence (index 49) → 49 % 3 = 1.
    expect(long.find((o) => o.date === '2026-12-14')!.assigneeId).toBe(ids[1]);
  });

  it('gives every assignee of a fixed chore their own occurrence', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const single = await createChore({ title: 'Feed the cat', startDate: '2026-07-01', assigneeIds: [sam.member.id], rotation: 'fixed' });
    const multi = await createChore({ title: 'Tidy your room', startDate: '2026-07-01', assigneeIds: [sam.member.id, t.admin.id], rotation: 'fixed' });
    const anyone = await createChore({ title: 'Unload dishwasher', startDate: '2026-07-01', assigneeIds: [sam.member.id], rotation: 'anyone' });

    const occ = await schedule('2026-07-01', '2026-07-01');
    expect(occ.map((o) => [o.id, o.assigneeId])).toEqual([
      [`${single.id}:2026-07-01`, sam.member.id],
      [`${multi.id}:2026-07-01:${sam.member.id}`, sam.member.id],
      [`${multi.id}:2026-07-01:${t.admin.id}`, t.admin.id],
      [`${anyone.id}:2026-07-01`, null],
    ]);
  });

  it('validates the range', async () => {
    expect((await t.api('GET', '/api/chores/schedule?from=2026-01-10&to=2026-01-01')).status).toBe(400);
    expect((await t.api('GET', '/api/chores/schedule?from=nope&to=2026-01-01')).status).toBe(400);
    expect((await t.api('GET', '/api/chores/schedule?from=2026-01-01&to=2026-05-01')).status).toBe(200); // exactly 120 days
    expect((await t.api('GET', '/api/chores/schedule?from=2026-01-01&to=2026-05-02')).status).toBe(400);
    // Dates far from today are turned down.
    await createChore({ title: 'Bins', rrule: 'FREQ=DAILY', startDate: '2026-01-01' });
    const began = performance.now();
    for (const range of ['from=9998-01-01', 'from=9998-01-01&to=9998-01-07', 'from=1901-01-01&to=1901-01-07']) {
      expect((await t.api('GET', `/api/chores/schedule?${range}`)).status, range).toBe(400);
    }
    const [bins] = (await t.api<Chore[]>('GET', '/api/chores')).body;
    expect((await t.api('DELETE', `/api/chores/${bins!.id}/complete?date=9998-01-01`)).status).toBe(400);
    expect(performance.now() - began).toBeLessThan(2000);
    expect((await t.api('POST', '/api/chores', { title: 'Old', startDate: '0001-01-01' })).status).toBe(400);
    await t.api('DELETE', `/api/chores/${bins!.id}`);
    // With no bounds: the week starting today.
    await createChore({ title: 'Daily', rrule: 'FREQ=DAILY' });
    const week = await t.api<ChoreOccurrence[]>('GET', '/api/chores/schedule');
    expect(week.status).toBe(200);
    expect(week.body).toHaveLength(7);
    expect(week.body[0].date).toBe(localDate('Europe/London'));
  });

  it('exposes the schedule as a service', async () => {
    const chore = await createChore({ title: 'Daily', rrule: 'FREQ=DAILY', startDate: '2026-01-01' });
    const svc = t.app.services.chores!;
    expect(svc.schedule('2026-01-01', '2026-01-03').map((o) => o.id)).toEqual([
      `${chore.id}:2026-01-01`,
      `${chore.id}:2026-01-02`,
      `${chore.id}:2026-01-03`,
    ]);
    expect(svc.schedule('2026-01-03', '2026-01-01')).toEqual([]);
    expect(svc.schedule('rubbish', '2026-01-01')).toEqual([]);
  });
});

describe('completing chores', () => {
  it('completes, is idempotent, and can be undone', async () => {
    clock('2026-02-03T12:00:00Z');
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 3 });
    const publish = vi.spyOn(t.app.bus, 'publish');

    const done = await t.api<ChoreOccurrence>('POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-03' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      id: `${chore.id}:2026-02-03`,
      choreId: chore.id,
      date: '2026-02-03',
      points: 3,
      done: true,
      doneBy: t.admin.id,
    });
    expect(done.body.doneAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(publish).toHaveBeenCalledWith('chores');

    // Again — by someone else, even — changes nothing.
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const again = await as<ChoreOccurrence>(jo.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-03' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(done.body);
    expect((await leaderboard('2026-02-01', '2026-02-28')).find((e) => e.memberId === t.admin.id)).toMatchObject({ points: 3, completed: 1 });
    expect((await leaderboard('2026-02-01', '2026-02-28')).find((e) => e.memberId === jo.member.id)).toMatchObject({ points: 0, completed: 0 });

    const occ = await schedule('2026-02-02', '2026-02-04');
    expect(occ.map((o) => o.done)).toEqual([false, true, false]);
    expect(occ[1]).toEqual(done.body);

    const undone = await t.api<ChoreOccurrence>('DELETE', `/api/chores/${chore.id}/complete?date=2026-02-03`);
    expect(undone.status).toBe(200);
    expect(undone.body).toMatchObject({ id: `${chore.id}:2026-02-03`, done: false, doneBy: null, doneAt: null, points: 3 });
    expect((await schedule('2026-02-03', '2026-02-03'))[0].done).toBe(false);
    expect((await leaderboard('2026-02-01', '2026-02-28')).every((e) => e.points === 0 && e.completed === 0)).toBe(true);

    // Undoing twice is harmless too.
    const undoneAgain = await t.api<ChoreOccurrence>('DELETE', `/api/chores/${chore.id}/complete?date=2026-02-03`);
    expect(undoneAgain.status).toBe(200);
    expect(undoneAgain.body.done).toBe(false);
  });

  it('rejects dates the chore is not due on, bad input and unknown chores', async () => {
    clock('2026-04-13T12:00:00Z');
    const weekly = await createChore({ title: 'Mow', rrule: 'FREQ=WEEKLY', startDate: '2026-04-06' });
    const oneOff = await createChore({ title: 'Gutters', startDate: '2026-04-10' });

    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, { date: '2026-04-07' })).status).toBe(400);
    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, { date: '2026-03-30' })).status).toBe(400); // before it starts
    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, { date: '2026-04-13' })).status).toBe(200);
    expect((await t.api('POST', `/api/chores/${oneOff.id}/complete`, { date: '2026-04-11' })).status).toBe(400);
    expect((await t.api('POST', `/api/chores/${oneOff.id}/complete`, { date: '2026-04-10' })).status).toBe(200);

    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, {})).status).toBe(400);
    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, { date: 'tomorrow' })).status).toBe(400);
    expect((await t.api('POST', `/api/chores/${weekly.id}/complete`, { date: '2026-04-20', memberId: 'ghost' })).status).toBe(400);
    expect((await t.api('POST', '/api/chores/nope/complete', { date: '2026-04-13' })).status).toBe(404);

    expect((await t.api('DELETE', `/api/chores/${weekly.id}/complete?date=2026-04-07`)).status).toBe(400);
    expect((await t.api('DELETE', `/api/chores/${weekly.id}/complete`)).status).toBe(400);
    expect((await t.api('DELETE', '/api/chores/nope/complete?date=2026-04-13')).status).toBe(404);
  });

  it('lets an adult say who did it, but a child only ever ticks as themselves', async () => {
    clock('2026-02-03T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });

    const byAdult = await t.api<ChoreOccurrence>('POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-01', memberId: sam.member.id });
    expect(byAdult.status).toBe(200);
    expect(byAdult.body.doneBy).toBe(sam.member.id);

    const cheat = await as(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-02', memberId: kit.member.id });
    expect(cheat.status).toBe(403);
    expect(cheat.body.error).toBe('forbidden');
    expect((await schedule('2026-02-02', '2026-02-02'))[0].done).toBe(false);

    const own = await as<ChoreOccurrence>(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-02' });
    expect(own.status).toBe(200);
    expect(own.body.doneBy).toBe(sam.member.id);
    const explicit = await as<ChoreOccurrence>(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-03', memberId: sam.member.id });
    expect(explicit.status).toBe(200);
    expect(explicit.body.doneBy).toBe(sam.member.id);

    // A child cannot wipe out a sibling's tick, but can undo their own.
    expect((await as(kit.cookie, 'DELETE', `/api/chores/${chore.id}/complete?date=2026-02-02`)).status).toBe(403);
    expect((await schedule('2026-02-02', '2026-02-02'))[0].done).toBe(true);
    expect((await as(sam.cookie, 'DELETE', `/api/chores/${chore.id}/complete?date=2026-02-02`)).status).toBe(200);
    expect((await schedule('2026-02-02', '2026-02-02'))[0].done).toBe(false);
  });

  it('lets a wall display tick chores off for a named member', async () => {
    clock('2026-02-03T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie();
    const anyone = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });
    const assigned = await createChore({ title: 'Feed the cat', rrule: 'FREQ=DAILY', startDate: '2026-02-01', assigneeIds: [sam.member.id] });

    const named = await as<ChoreOccurrence>(display, 'POST', `/api/chores/${anyone.id}/complete`, { date: '2026-02-01', memberId: sam.member.id });
    expect(named.status).toBe(200);
    expect(named.body).toMatchObject({ done: true, doneBy: sam.member.id });

    expect((await as(display, 'POST', `/api/chores/${anyone.id}/complete`, { date: '2026-02-02', memberId: 'ghost' })).status).toBe(400);

    // No name given: nobody is credited for an "anyone" chore…
    const nameless = await as<ChoreOccurrence>(display, 'POST', `/api/chores/${anyone.id}/complete`, { date: '2026-02-02' });
    expect(nameless.status).toBe(200);
    expect(nameless.body).toMatchObject({ done: true, doneBy: null });
    // …and the assignee is credited for an assigned one.
    const credited = await as<ChoreOccurrence>(display, 'POST', `/api/chores/${assigned.id}/complete`, { date: '2026-02-02' });
    expect(credited.body).toMatchObject({ done: true, doneBy: sam.member.id, assigneeId: sam.member.id });

    // A mis-tap on the display can be undone there.
    const undone = await as<ChoreOccurrence>(display, 'DELETE', `/api/chores/${anyone.id}/complete?date=2026-02-01`);
    expect(undone.status).toBe(200);
    expect(undone.body.done).toBe(false);

    const board = await leaderboard('2026-02-01', '2026-02-28');
    expect(board.find((e) => e.memberId === sam.member.id)).toEqual({ memberId: sam.member.id, points: 1, completed: 1 });
  });

  it('tracks each assignee of a multi-assignee fixed chore separately', async () => {
    clock('2026-08-02T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const chore = await createChore({
      title: 'Tidy your room',
      rrule: 'FREQ=DAILY',
      startDate: '2026-08-01',
      assigneeIds: [sam.member.id, kit.member.id, t.admin.id],
      rotation: 'fixed',
    });
    const url = `/api/chores/${chore.id}/complete`;
    const state = async (date: string) => (await schedule(date, date)).map((o) => [o.assigneeId, o.done, o.doneBy]);

    // An assignee ticking without saying more ticks their own.
    const own = await as<ChoreOccurrence>(sam.cookie, 'POST', url, { date: '2026-08-01' });
    expect(own.body).toMatchObject({ id: `${chore.id}:2026-08-01:${sam.member.id}`, assigneeId: sam.member.id, done: true, doneBy: sam.member.id });
    expect(await state('2026-08-01')).toEqual([
      [sam.member.id, true, sam.member.id],
      [kit.member.id, false, null],
      [t.admin.id, false, null],
    ]);

    // A non-assignee has to say whose it is while more than one is outstanding.
    expect((await as(jo.cookie, 'POST', url, { date: '2026-08-01' })).status).toBe(400);
    expect((await as(jo.cookie, 'POST', url, { date: '2026-08-01', assigneeId: jo.member.id })).status).toBe(400);
    const forKit = await as<ChoreOccurrence>(jo.cookie, 'POST', url, { date: '2026-08-01', assigneeId: kit.member.id, memberId: kit.member.id });
    expect(forKit.body).toMatchObject({ id: `${chore.id}:2026-08-01:${kit.member.id}`, done: true, doneBy: kit.member.id });
    // Only one left, so it is unambiguous.
    const last = await as<ChoreOccurrence>(jo.cookie, 'POST', url, { date: '2026-08-01' });
    expect(last.body).toMatchObject({ id: `${chore.id}:2026-08-01:${t.admin.id}`, done: true, doneBy: jo.member.id });

    // Undo one precisely.
    const undone = await t.api<ChoreOccurrence>('DELETE', `${url}?date=2026-08-01&assigneeId=${kit.member.id}`);
    expect(undone.body).toMatchObject({ id: `${chore.id}:2026-08-01:${kit.member.id}`, done: false });
    expect(await state('2026-08-01')).toEqual([
      [sam.member.id, true, sam.member.id],
      [kit.member.id, false, null],
      [t.admin.id, true, jo.member.id],
    ]);
    // Without assigneeId an assignee undoes their own tick; others must say which when several are ticked.
    expect((await as(jo.cookie, 'DELETE', `${url}?date=2026-08-01`)).status).toBe(400);
    const samUndo = await as<ChoreOccurrence>(sam.cookie, 'DELETE', `${url}?date=2026-08-01`);
    expect(samUndo.body).toMatchObject({ id: `${chore.id}:2026-08-01:${sam.member.id}`, done: false });

    // A display ticking a named person's row credits that person.
    const display = await displayCookie();
    const viaDisplay = await as<ChoreOccurrence>(display, 'POST', url, { date: '2026-08-02', assigneeId: kit.member.id });
    expect(viaDisplay.body).toMatchObject({ assigneeId: kit.member.id, done: true, doneBy: kit.member.id });
  });

  it('lets a child tick off their own turn only', async () => {
    clock('2026-08-02T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const own = await createChore({ title: 'Tidy your room', rrule: 'FREQ=DAILY', startDate: '2026-08-01', assigneeIds: [sam.member.id, kit.member.id], rotation: 'fixed', points: 5 });
    const kits = await createChore({ title: 'Feed the cat', rrule: 'FREQ=DAILY', startDate: '2026-08-01', assigneeIds: [kit.member.id], points: 3 });

    const named = await as(sam.cookie, 'POST', `/api/chores/${own.id}/complete`, { date: '2026-08-01', assigneeId: kit.member.id });
    expect(named.status).toBe(403);
    expect((await as(sam.cookie, 'POST', `/api/chores/${kits.id}/complete`, { date: '2026-08-01' })).status).toBe(403);
    expect((await schedule('2026-08-01', '2026-08-01')).map((o) => o.done)).toEqual([false, false, false]);
    // Their own turn is theirs to tick, and a grown-up may still tick anyone's.
    expect((await as(sam.cookie, 'POST', `/api/chores/${own.id}/complete`, { date: '2026-08-01' })).status).toBe(200);
    expect((await t.api('POST', `/api/chores/${own.id}/complete`, { date: '2026-08-01', assigneeId: kit.member.id })).status).toBe(200);
  });

  it('tells grown-ups when a child finishes a chore, and survives a broken notifier', async () => {
    clock('2026-02-04T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });
    const send = vi.fn(async (_input: unknown) => {});
    t.app.services.notify = { send };

    await as(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-01' });
    await as(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-01' }); // idempotent: no second ping
    await t.api('POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-02' }); // an adult: no ping
    await new Promise((r) => setTimeout(r, 10));

    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0][0] as { kind: string; title: string; body: string; memberIds: string[]; exceptMemberId: string; url: string };
    expect(sent.kind).toBe('chore');
    expect(sent.title).toContain('Sam');
    expect(sent.body).toContain('Dishes');
    expect(sent.url).toBe('/chores');
    expect(sent.exceptMemberId).toBe(sam.member.id);
    expect([...sent.memberIds].sort()).toEqual([t.admin.id, jo.member.id].sort());

    t.app.services.notify = {
      send: async () => {
        throw new Error('push is down');
      },
    };
    const res = await as(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-03' });
    expect(res.status).toBe(200);

    t.app.services.notify = undefined;
    expect((await as(sam.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-04' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
  });
});

describe('leaderboard', () => {
  let bea: { member: Member; cookie: string };
  let cal: { member: Member; cookie: string };

  beforeEach(async () => {
    clock('2026-02-03T12:00:00Z');
    bea = await t.addMember({ name: 'Bea', role: 'adult' });
    cal = await t.addMember({ name: 'Cal', role: 'child' });
  });

  it('lists every member, zero rows included, by points then name', async () => {
    const empty = await leaderboard('2026-02-01', '2026-02-28');
    // Nobody has points: alphabetical (Alex, Bea, Cal).
    expect(empty).toEqual([
      { memberId: t.admin.id, points: 0, completed: 0 },
      { memberId: bea.member.id, points: 0, completed: 0 },
      { memberId: cal.member.id, points: 0, completed: 0 },
    ]);

    const small = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });
    const big = await createChore({ title: 'Mow', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 5 });
    await as(cal.cookie, 'POST', `/api/chores/${small.id}/complete`, { date: '2026-02-01' });
    await as(cal.cookie, 'POST', `/api/chores/${small.id}/complete`, { date: '2026-02-02' });
    await as(cal.cookie, 'POST', `/api/chores/${small.id}/complete`, { date: '2026-02-03' });
    await as(bea.cookie, 'POST', `/api/chores/${big.id}/complete`, { date: '2026-02-02' });

    expect(await leaderboard('2026-02-01', '2026-02-28')).toEqual([
      { memberId: cal.member.id, points: 6, completed: 3 },
      { memberId: bea.member.id, points: 5, completed: 1 },
      { memberId: t.admin.id, points: 0, completed: 0 },
    ]);
    // The range is matched on the day the chore was for.
    expect(await leaderboard('2026-02-02', '2026-02-02')).toEqual([
      { memberId: bea.member.id, points: 5, completed: 1 },
      { memberId: cal.member.id, points: 2, completed: 1 },
      { memberId: t.admin.id, points: 0, completed: 0 },
    ]);
    expect((await leaderboard('2026-03-01', '2026-03-31')).every((e) => e.points === 0 && e.completed === 0)).toBe(true);
    // No bounds = all time.
    expect((await leaderboard())[0]).toEqual({ memberId: cal.member.id, points: 6, completed: 3 });

    expect((await t.api('GET', '/api/chores/leaderboard?from=2026-02-10&to=2026-02-01')).status).toBe(400);
    expect((await t.api('GET', '/api/chores/leaderboard?from=bad')).status).toBe(400);
  });

  it('snapshots points at completion, and keeps history when a chore changes or is deleted', async () => {
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });
    await as(cal.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-01' });

    await t.api('PATCH', `/api/chores/${chore.id}`, { points: 10 });
    const occ = await schedule('2026-02-01', '2026-02-02');
    expect(occ.map((o) => [o.date, o.done, o.points])).toEqual([
      ['2026-02-01', true, 2], // what was actually earned
      ['2026-02-02', false, 10], // what is on offer now
    ]);
    const entry = async () => (await leaderboard('2026-02-01', '2026-02-28')).find((e) => e.memberId === cal.member.id);
    expect(await entry()).toEqual({ memberId: cal.member.id, points: 2, completed: 1 });

    await as(cal.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-02' });
    expect(await entry()).toEqual({ memberId: cal.member.id, points: 12, completed: 2 });

    // Moving the schedule so old ticks no longer line up does not take points away.
    await t.api('PATCH', `/api/chores/${chore.id}`, { startDate: '2026-02-10' });
    expect(await schedule('2026-02-01', '2026-02-09')).toEqual([]);
    expect(await entry()).toEqual({ memberId: cal.member.id, points: 12, completed: 2 });

    // Deleting the chore removes it from the schedule but the points stay earned.
    expect((await t.api('DELETE', `/api/chores/${chore.id}`)).status).toBe(200);
    expect(await schedule('2026-02-01', '2026-02-28')).toEqual([]);
    expect(await entry()).toEqual({ memberId: cal.member.id, points: 12, completed: 2 });
  });

  it('forgets the points of a member who leaves but keeps the tick', async () => {
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-02-01', points: 2 });
    await as(bea.cookie, 'POST', `/api/chores/${chore.id}/complete`, { date: '2026-02-01' });
    expect((await t.api('DELETE', `/api/members/${bea.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    const board = await leaderboard('2026-02-01', '2026-02-28');
    expect(board.map((e) => e.memberId).sort()).toEqual([t.admin.id, cal.member.id].sort());
    expect(board.every((e) => e.points === 0)).toBe(true);
    expect((await schedule('2026-02-01', '2026-02-01'))[0]).toMatchObject({ done: true, doneBy: null });
  });
});

describe('ticking for a day', () => {
  const url = (id: string) => `/api/chores/${id}/complete`;

  it('takes a tick for today and a short while back, never for a day to come', async () => {
    clock('2026-06-10T12:00:00Z');
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-01-01', points: 100 });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const display = await displayCookie();

    for (const [who, cookie] of [['child', sam.cookie], ['display', display]] as const) {
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-06-10' })).status, `${who} today`).toBe(200);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-06-03' })).status, `${who} a week ago`).toBe(200);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-06-02' })).status, `${who} eight days ago`).toBe(400);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2020-01-01' })).status, `${who} years ago`).toBe(400);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-06-11' })).status, `${who} tomorrow`).toBe(400);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2035-05-05' })).status, `${who} far ahead`).toBe(400);
    }
    // Grown-ups can put right the last month, no further, and not the future.
    for (const [who, cookie] of [['admin', t.cookie], ['adult', jo.cookie]] as const) {
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-05-12' })).status, `${who} a month ago`).toBe(200);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-05-01' })).status, `${who} too long ago`).toBe(400);
      expect((await as(cookie, 'POST', url(chore.id), { date: '2026-06-11' })).status, `${who} tomorrow`).toBe(400);
    }
    const board = await leaderboard('2000-01-01', '2100-01-01');
    expect(board.find((e) => e.memberId === sam.member.id)).toMatchObject({ completed: 2, points: 200 });
  });

  it('undoes a tick only as far back as that person could have made it', async () => {
    clock('2026-02-01T12:00:00Z');
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie();
    const chore = await createChore({ title: 'Dishes', rrule: 'FREQ=DAILY', startDate: '2026-01-01', points: 2 });
    const url = `/api/chores/${chore.id}/complete`;
    expect((await t.api('POST', url, { date: '2026-02-01', memberId: sam.member.id })).status).toBe(200);

    clock('2026-02-09T12:00:00Z'); // eight days on
    for (const cookie of [display, sam.cookie]) expect((await as(cookie, 'DELETE', `${url}?date=2026-02-01`)).status).toBe(400);
    expect((await schedule('2026-02-01', '2026-02-01'))[0].done).toBe(true);

    clock('2026-03-05T12:00:00Z'); // thirty-two days on: not even a grown-up
    expect((await t.api('DELETE', `${url}?date=2026-02-01`)).status).toBe(400);
    clock('2026-03-04T12:00:00Z');
    expect((await t.api('DELETE', `${url}?date=2026-02-01`)).status).toBe(200);
    expect((await schedule('2026-02-01', '2026-02-01'))[0].done).toBe(false);
  });

  it('puts a deleted chore back using only the columns the table has', async () => {
    const chore = await createChore({ title: 'Mow', rrule: 'FREQ=WEEKLY', startDate: '2026-04-06', points: 4 });
    expect((await t.api('DELETE', `/api/chores/${chore.id}`)).status).toBe(200);
    const row = t.app.db.prepare("SELECT id, snapshot FROM platform_trash WHERE record_type = 'chores.chore'").get() as { id: string; snapshot: string };
    const snapshot = JSON.parse(row.snapshot);
    snapshot.chore['no_such_column'] = 1;
    snapshot.chore['title) SELECT 1; --'] = 'x';
    t.app.db.prepare('UPDATE platform_trash SET snapshot = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    expect((await t.api('POST', `/api/trash/${row.id}/restore`)).status).toBe(200);
    expect((await t.api<Chore[]>('GET', '/api/chores')).body.map((c) => [c.id, c.title, c.points])).toEqual([[chore.id, 'Mow', 4]]);
  });
});
