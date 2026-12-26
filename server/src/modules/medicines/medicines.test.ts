import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityPage, DeletedItem, Medicine, MedicinePerson, MedicinesExport, MedicinesOverview, MedicinesToday, Member, SearchResults } from '@homewick/shared';
import { buildApp } from '../../app.js';
import { loadConfig } from '../../core/config.js';
import { openDb, runMigrations } from '../../core/db.js';
import { cookieFrom, createTestApp, type TestApp, TEST_PIN, downloadExport } from '../../test/helpers.js';
import { medicinesRuntime } from './index.js';
import { doseState, possessive, scheduledOn } from './logic.js';
import { medicineMigrations } from './schema.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026 in London (GMT, so local time = UTC).
const TODAY = '2026-12-07';
const at = (time: string, date = TODAY) => `${date}T${time}:00.000Z`;

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  medicinesRuntime(t.app).store.clock.now = () => new Date(iso);
};
const runJobs = (t: TestApp) => medicinesRuntime(t.app).runJobs();

interface Household {
  t: TestApp;
  alex: Member; // the admin
  admin: string;
  jamie: Member;
  jamieCookie: string;
  pat: Member;
  patCookie: string;
  sam: Member; // a child
  samCookie: string;
  mia: Member; // another child
  miaCookie: string;
}

let h: Household;
let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  setClock(t, at('07:00'));
  const jamie = await t.addMember({ name: 'Jamie', role: 'adult' });
  const pat = await t.addMember({ name: 'Pat', role: 'adult' });
  const sam = await t.addMember({ name: 'Sam', role: 'child' });
  const mia = await t.addMember({ name: 'Mia', role: 'child' });
  h = { t, alex: t.admin, admin: t.cookie, jamie: jamie.member, jamieCookie: jamie.cookie, pat: pat.member, patCookie: pat.cookie, sam: sam.member, samCookie: sam.cookie, mia: mia.member, miaCookie: mia.cookie };
});
afterEach(async () => {
  await t.close();
});

const addMedicine = async (cookie: string, memberId: string, input: Record<string, unknown>) => {
  const res = await as<Medicine>(t, cookie, 'POST', `/api/medicines/people/${memberId}/medicines`, input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const sertraline = () => addMedicine(h.jamieCookie, h.jamie.id, { name: 'Sertraline', strength: '50 mg tablet', dose: '1 tablet', schedule: 'daily', times: ['08:00'], stock: 10, lowStockAt: 3 });
const log = (cookie: string, id: string, body: Record<string, unknown> = {}) => as<Medicine & { error?: string; message?: string; nextAllowedAt?: string }>(t, cookie, 'POST', `/api/medicines/${id}/log`, body);
const settings = (cookie: string, memberId: string, body: Record<string, unknown>) => as<MedicinePerson>(t, cookie, 'PUT', `/api/medicines/people/${memberId}/settings`, body);
const doseRows = (id: string) => t.app.db.prepare('SELECT * FROM medicines_doses WHERE medicine_id = ? ORDER BY logged_at, rowid').all(id) as { status: string; override: number; override_reason: string; took_stock: number }[];
const stockOf = (id: string) => (t.app.db.prepare('SELECT stock FROM medicines WHERE id = ?').get(id) as { stock: number | null }).stock;

/* ──────────────────────────────────── Logic ─────────────────────────────────── */

describe('medicines: helpers', () => {
  it('knows which days a daily medicine is taken', () => {
    const m = { start_date: '2026-12-01', end_date: '2026-12-20', weekdays: [] as number[] };
    expect(scheduledOn(m, TODAY)).toBe(true);
    expect(scheduledOn(m, '2026-11-30')).toBe(false);
    expect(scheduledOn(m, '2026-12-21')).toBe(false);
    expect(scheduledOn({ ...m, weekdays: [1, 3] }, TODAY)).toBe(true); // a Monday
    expect(scheduledOn({ ...m, weekdays: [2] }, TODAY)).toBe(false);
  });

  it('says where a scheduled dose stands', () => {
    expect(doseState(null, '08:00', '07:59', 30)).toBe('upcoming');
    expect(doseState(null, '08:00', '08:10', 30)).toBe('due');
    expect(doseState(null, '08:00', '08:30', 30)).toBe('late');
    expect(doseState('taken', '08:00', '09:30', 30)).toBe('taken');
    expect(doseState('skipped', '08:00', '09:30', 30)).toBe('skipped');
  });

  it('writes possessives the way people do', () => {
    expect(possessive('Sam')).toBe("Sam's");
    expect(possessive('James')).toBe("James'");
  });
});

/* ──────────────────────────────────── Privacy ─────────────────────────────────── */

describe('medicines: privacy', () => {
  it("another grown-up — the admin included — can't list, read, log, edit or delete a grown-up's medicine (404)", async () => {
    const med = await sertraline();
    for (const cookie of [h.admin, h.patCookie]) {
      const list = await as<MedicinesOverview>(t, cookie, 'GET', '/api/medicines');
      expect(list.status).toBe(200);
      expect(list.body.people.map((p) => p.memberId)).not.toContain(h.jamie.id);
      expect(JSON.stringify(list.body)).not.toContain('Sertraline');
      expect((await as(t, cookie, 'GET', `/api/medicines/${med.id}`)).status).toBe(404);
      expect((await as(t, cookie, 'GET', `/api/medicines/people/${h.jamie.id}`)).status).toBe(404);
      expect((await log(cookie, med.id)).status).toBe(404);
      expect((await as(t, cookie, 'PATCH', `/api/medicines/${med.id}`, { name: 'Changed' })).status).toBe(404);
      expect((await as(t, cookie, 'POST', `/api/medicines/${med.id}/refill`, { add: 5 })).status).toBe(404);
      expect((await as(t, cookie, 'DELETE', `/api/medicines/${med.id}`)).status).toBe(404);
      expect((await as(t, cookie, 'POST', `/api/medicines/people/${h.jamie.id}/medicines`, { name: 'Sneaky' })).status).toBe(404);
      expect((await settings(cookie, h.jamie.id, { carerIds: [] })).status).toBe(404);
      expect((await as(t, cookie, 'GET', `/api/medicines/export?memberId=${h.jamie.id}`)).status).toBe(404);
      const today = await as<MedicinesToday>(t, cookie, 'GET', '/api/medicines/today');
      expect(JSON.stringify(today.body)).not.toContain('Sertraline');
    }
    expect(doseRows(med.id)).toHaveLength(0);
    expect(stockOf(med.id)).toBe(10);
  });

  it('a carer the grown-up chose can see, log and edit; the admin still cannot until chosen; only the grown-up picks carers', async () => {
    const med = await sertraline();
    expect((await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] })).status).toBe(200);
    expect((await as<Medicine>(t, h.patCookie, 'GET', `/api/medicines/${med.id}`)).body.name).toBe('Sertraline');
    setClock(t, at('08:05'));
    expect((await log(h.patCookie, med.id)).status).toBe(200);
    expect((await as(t, h.patCookie, 'PATCH', `/api/medicines/${med.id}`, { instructions: 'With breakfast' })).status).toBe(200);
    // A carer cannot hand the medicines on to anyone else.
    expect((await settings(h.patCookie, h.jamie.id, { carerIds: [h.pat.id, h.alex.id] })).status).toBe(403);
    expect((await as(t, h.admin, 'GET', `/api/medicines/${med.id}`)).status).toBe(404);
    // Children can't be carers.
    expect((await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.sam.id] })).status).toBe(400);
    // Jamie chooses the admin too; then takes Pat off again.
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.alex.id] });
    expect((await as(t, h.admin, 'GET', `/api/medicines/${med.id}`)).status).toBe(200);
    expect((await as(t, h.patCookie, 'GET', `/api/medicines/${med.id}`)).status).toBe(404);
  });

  it('adds or removes one carer at a time, so an older list never brings someone back', async () => {
    const med = await sertraline();
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id, h.alex.id] });
    // Two ticks in a row, the second from a page still showing both.
    expect((await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.pat.id, on: false } })).status).toBe(200);
    expect((await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.alex.id, on: false } })).status).toBe(200);
    for (const cookie of [h.patCookie, h.admin]) expect((await as(t, cookie, 'GET', `/api/medicines/${med.id}`)).status).toBe(404);
    expect((await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.pat.id, on: true } })).status).toBe(200);
    expect((await as(t, h.patCookie, 'GET', `/api/medicines/${med.id}`)).status).toBe(200);
    // The same rules as for a whole list.
    expect((await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.sam.id, on: true } })).status).toBe(400);
    expect((await settings(h.patCookie, h.jamie.id, { carer: { id: h.alex.id, on: true } })).status).toBe(403);
  });

  it("a child's medicines: every grown-up and the child see them; the child logs only when allowed, never past the limits", async () => {
    const calpol = await addMedicine(h.jamieCookie, h.sam.id, { name: 'Calpol', schedule: 'as-needed', minHoursBetween: 4, maxPer24h: 4, stock: 20 });
    for (const cookie of [h.admin, h.jamieCookie, h.patCookie, h.samCookie]) {
      expect((await as<Medicine>(t, cookie, 'GET', `/api/medicines/${calpol.id}`)).body.name).toBe('Calpol');
    }
    // Another child sees nothing of it; the child sees nothing of a grown-up's.
    expect((await as(t, h.miaCookie, 'GET', `/api/medicines/${calpol.id}`)).status).toBe(404);
    const jamies = await sertraline();
    expect((await as(t, h.samCookie, 'GET', `/api/medicines/${jamies.id}`)).status).toBe(404);
    expect(JSON.stringify((await as(t, h.samCookie, 'GET', '/api/medicines')).body)).not.toContain('Sertraline');

    // Logging: not until a grown-up allows it.
    const refused = await log(h.samCookie, calpol.id);
    expect(refused.status).toBe(403);
    expect((await settings(h.samCookie, h.sam.id, { childMayLog: true })).status).toBe(403); // not the child's to change
    expect((await settings(h.patCookie, h.sam.id, { childMayLog: true })).status).toBe(200);
    expect((await log(h.samCookie, calpol.id)).status).toBe(200);
    // A child never overrides the limits, and is told plainly when, in 12-hour time.
    setClock(t, at('08:00'));
    expect((await log(h.samCookie, calpol.id, { override: true, reason: 'still hurts' })).status).toBe(403);
    setClock(t, at('15:53'));
    expect((await log(h.samCookie, calpol.id)).status).toBe(200);
    setClock(t, at('16:10'));
    const early = await log(h.samCookie, calpol.id);
    expect(early.status).toBe(409);
    expect(early.body.message).toBe('Not yet. You can have more at 7.53pm. Tell a grown-up if you feel poorly.');
    // A grown-up still gets the label's reasoning.
    expect((await log(h.jamieCookie, calpol.id)).body.message).toMatch(/^The label says 4 hours between doses\. The next dose is allowed at 19:53/);
    // Children don't change medicines.
    expect((await as(t, h.samCookie, 'PATCH', `/api/medicines/${calpol.id}`, { name: 'x' })).status).toBe(403);
    expect((await as(t, h.samCookie, 'POST', `/api/medicines/people/${h.sam.id}/medicines`, { name: 'x' })).status).toBe(403);
  });

  it('a wall display gets nothing', async () => {
    await sertraline();
    await addMedicine(h.admin, h.sam.id, { name: 'Calpol', schedule: 'as-needed' });
    const display = (await t.pairDisplay('Kitchen', { areas: null })).cookie;
    for (const url of ['/api/medicines', '/api/medicines/today', `/api/medicines/people/${h.sam.id}`, '/api/medicines/export']) {
      const res = await as(t, display, 'GET', url);
      expect(res.status, url).toBe(403);
      expect(JSON.stringify(res.body)).not.toMatch(/Calpol|Sertraline/);
    }
    expect((await as(t, display, 'GET', '/api/search?q=Calpol')).status).toBe(403);
  });

  it('search finds a medicine only for people who can see it', async () => {
    await sertraline();
    const find = async (cookie: string) => (await as<SearchResults>(t, cookie, 'GET', '/api/search?q=sertra')).body.hits.filter((x) => x.module === 'medicines').map((x) => x.title);
    expect(await find(h.jamieCookie)).toEqual(['Sertraline']);
    expect(await find(h.admin)).toEqual([]);
    expect(await find(h.patCookie)).toEqual([]);
    expect(await find(h.samCookie)).toEqual([]);
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    expect(await find(h.patCookie)).toEqual(['Sertraline']);
  });

  it('Ember has no medicine tools, and nothing reaches the agenda or a briefing', async () => {
    await sertraline();
    await addMedicine(h.admin, h.sam.id, { name: 'Calpol', schedule: 'daily', times: ['08:00'] });
    const { TOOL_POLICY } = await import('../assistant/tool-policy.js');
    expect(Object.keys(TOOL_POLICY).filter((n) => /medic|dose|prescri/i.test(n))).toEqual([]);
    const { toolsFor } = await import('../assistant/tools.js');
    expect(JSON.stringify(toolsFor({ app: t.app, role: 'admin' } as never))).not.toMatch(/\/api\/medicines/);
    expect(t.app.registry.allAgenda(TODAY, '2027-01-31').filter((i) => i.module === 'medicines')).toEqual([]);
    const { gatherFacts } = await import('../assistant/briefing.js');
    for (const memberId of [null, h.alex.id, h.jamie.id, h.sam.id]) {
      const facts = await gatherFacts(t.app, { kind: 'morning', memberId, now: new Date(at('07:00')) });
      expect(JSON.stringify(facts)).not.toMatch(/Sertraline|Calpol/);
    }
  });

  it('activity lines never name the medicine, and only its people see them', async () => {
    const med = await sertraline();
    setClock(t, at('08:01'));
    await log(h.jamieCookie, med.id);
    const lines = async (cookie: string) => (await as<ActivityPage>(t, cookie, 'GET', '/api/activity?limit=100')).body.entries.filter((e) => e.module === 'medicines');
    const mine = await lines(h.jamieCookie);
    expect(mine.map((e) => e.summary)).toEqual(['Jamie logged a dose for themself', 'Jamie added a medicine for themself']);
    expect(JSON.stringify(mine)).not.toMatch(/Sertraline|50 mg/);
    expect(await lines(h.admin)).toEqual([]);
    expect(await lines(h.patCookie)).toEqual([]);
    expect(await lines(h.samCookie)).toEqual([]);
  });
});

/* ──────────────────────────────────── Logging ─────────────────────────────────── */

describe('medicines: logging a dose', () => {
  it('two taps at once on the same scheduled dose record one dose and take one from stock', async () => {
    const med = await sertraline();
    setClock(t, at('08:02'));
    const [a, b] = await Promise.all([log(h.jamieCookie, med.id), log(h.jamieCookie, med.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const second = a.status === 409 ? a : b;
    expect(second.body.error).toBe('already_logged');
    expect(second.body.message).toMatch(/08:00 dose was already taken at 08:02, logged by Jamie/);
    expect(doseRows(med.id).filter((d) => d.status === 'taken')).toHaveLength(1);
    expect(stockOf(med.id)).toBe(9);
    // And again later, from someone else's phone.
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    expect((await log(h.patCookie, med.id)).status).toBe(409);
    expect(stockOf(med.id)).toBe(9);
  });

  it('a skip can be logged, then taken after all; a taken dose cannot be skipped', async () => {
    const med = await sertraline();
    setClock(t, at('08:10'));
    expect((await log(h.jamieCookie, med.id, { status: 'skipped', note: 'felt sick' })).status).toBe(200);
    expect(stockOf(med.id)).toBe(10);
    setClock(t, at('09:00'));
    const taken = await log(h.jamieCookie, med.id, { at: at('08:50') });
    expect(taken.status).toBe(200);
    expect(taken.body.recentLogs.map((l) => l.status)).toEqual(['taken', 'undone']);
    expect(taken.body.recentLogs[0]!.at).toBe(at('08:50'));
    expect(stockOf(med.id)).toBe(9);
    expect((await log(h.jamieCookie, med.id, { status: 'skipped' })).status).toBe(409);
  });

  it('refuses a dose sent from a list made on an earlier day', async () => {
    const med = await sertraline();
    setClock(t, at('09:00', '2026-12-08'));
    const late = await log(h.jamieCookie, med.id, { time: '08:00', date: TODAY });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('out_of_date');
    expect(doseRows(med.id)).toHaveLength(0);
    expect((await log(h.jamieCookie, med.id, { time: '08:00', date: '2026-12-08' })).status).toBe(200);
  });

  it('only today, never in the future, and the right time when there is more than one', async () => {
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Metformin', schedule: 'daily', times: ['08:00', '18:00'] });
    setClock(t, at('09:00'));
    expect((await log(h.jamieCookie, med.id)).status).toBe(400); // which one?
    expect((await log(h.jamieCookie, med.id, { time: '12:00' })).status).toBe(400);
    expect((await log(h.jamieCookie, med.id, { time: '08:00', at: at('10:00') })).status).toBe(400);
    expect((await log(h.jamieCookie, med.id, { time: '08:00', at: at('20:00', '2026-12-06') })).status).toBe(400);
    expect((await log(h.jamieCookie, med.id, { time: '08:00', at: at('08:15') })).status).toBe(200);
    const today = (await as<MedicinesToday>(t, h.jamieCookie, 'GET', '/api/medicines/today')).body;
    expect(today.people[0]!.doses.map((d) => [d.time, d.state])).toEqual([
      ['08:00', 'taken'],
      ['18:00', 'upcoming'],
    ]);
  });

  it('as needed: refused inside the gap and past the 24-hour most, with when the next is allowed; an override with a reason is recorded', async () => {
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Ibuprofen', strength: '200 mg', schedule: 'as-needed', minHoursBetween: 4, maxPer24h: 3, stock: 16 });
    setClock(t, at('08:00'));
    expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    setClock(t, at('10:00'));
    const soon = await log(h.jamieCookie, med.id);
    expect(soon.status).toBe(409);
    expect(soon.body.error).toBe('too_soon');
    expect(soon.body.nextAllowedAt).toBe(at('12:00'));
    expect(soon.body.message).toMatch(/next dose is allowed at 12:00/);
    expect((await as<Medicine>(t, h.jamieCookie, 'GET', `/api/medicines/${med.id}`)).body.nextAllowedAt).toBe(at('12:00'));
    // Override: a reason is required, then it is recorded.
    expect((await log(h.jamieCookie, med.id, { override: true })).status).toBe(400);
    const over = await log(h.jamieCookie, med.id, { override: true, reason: 'Doctor said a second one is fine today' });
    expect(over.status).toBe(200);
    expect(over.body.recentLogs[0]).toMatchObject({ override: true, overrideReason: 'Doctor said a second one is fine today' });
    expect(stockOf(med.id)).toBe(14);
    // Three in 24 hours: a fourth (with the gap kept) is refused, saying when.
    setClock(t, at('14:00'));
    expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    setClock(t, at('18:30'));
    const many = await log(h.jamieCookie, med.id);
    expect(many.status).toBe(409);
    expect(many.body.error).toBe('too_many');
    expect(many.body.nextAllowedAt).toBe(at('08:00', '2026-12-08'));
    const today = (await as<MedicinesToday>(t, h.jamieCookie, 'GET', '/api/medicines/today')).body;
    expect(today.people[0]!.asNeeded[0]).toMatchObject({ takenLast24h: 3, maxPer24h: 3, nextAllowedAt: at('08:00', '2026-12-08') });
    // Another grown-up who isn't a carer can't override (they can't even see it).
    expect((await log(h.patCookie, med.id, { override: true, reason: 'x' })).status).toBe(404);
  });

  it('undo: the most recent log only, within the window; it gives the stock back once', async () => {
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Ibuprofen', schedule: 'as-needed', stock: 5 });
    setClock(t, at('08:00'));
    const first = (await log(h.jamieCookie, med.id)).body.recentLogs[0]!;
    setClock(t, at('11:00'));
    const second = (await log(h.jamieCookie, med.id)).body.recentLogs[0]!;
    expect(stockOf(med.id)).toBe(3);
    expect((await as(t, h.jamieCookie, 'POST', `/api/medicines/logs/${first.id}/undo`)).body.error).toBe('not_latest');
    const undone = await as<Medicine>(t, h.jamieCookie, 'POST', `/api/medicines/logs/${second.id}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.recentLogs[0]!.status).toBe('undone');
    expect(stockOf(med.id)).toBe(4);
    expect((await as(t, h.jamieCookie, 'POST', `/api/medicines/logs/${second.id}/undo`)).body.error).toBe('already_undone');
    expect(stockOf(med.id)).toBe(4);
    // Now the first is the latest, but its window has long gone.
    expect((await as(t, h.jamieCookie, 'POST', `/api/medicines/logs/${first.id}/undo`)).body.error).toBe('undo_expired');
    // Someone who can't see it hears nothing about it.
    expect((await as(t, h.patCookie, 'POST', `/api/medicines/logs/${second.id}/undo`)).status).toBe(404);
  });

  it('a scheduled dose that was undone can be logged again', async () => {
    const med = await sertraline();
    setClock(t, at('08:00'));
    const logged = (await log(h.jamieCookie, med.id)).body.recentLogs[0]!;
    expect(logged.canUndo).toBe(true);
    await as(t, h.jamieCookie, 'POST', `/api/medicines/logs/${logged.id}/undo`);
    expect(stockOf(med.id)).toBe(10);
    expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    expect(stockOf(med.id)).toBe(9);
  });
});

/* ──────────────────────────────── Stock and reminders ─────────────────────────────── */

describe('medicines: stock and reminders', () => {
  it('"running low" goes once, to the grown-ups who look after it, then stays quiet until a refill', async () => {
    const send = stubNotify(t);
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Inhaler', schedule: 'as-needed', stock: 4, lowStockAt: 2 });
    const take = async (time: string) => {
      setClock(t, at(time));
      expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    };
    await take('08:00'); // 3 left
    expect(send).not.toHaveBeenCalled();
    await take('09:00'); // 2 left: the line
    await take('10:00'); // 1 left
    await take('11:00'); // none left
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ kind: 'medicine', title: 'A medicine is running low', memberIds: [h.jamie.id, h.pat.id] });
    expect(JSON.stringify(send.mock.calls[0]![0])).not.toContain('Inhaler');
    expect(send.mock.calls[0]![0].body).toBe("Jamie's medicine: only 2 left. Time to get a refill. Open Medicines to see which one.");
    // A refill: "I picked up a refill: +N". Then the next time it runs low is news again (once).
    const refilled = await as<Medicine>(t, h.jamieCookie, 'POST', `/api/medicines/${med.id}/refill`, { add: 3 });
    expect(refilled.body.stock).toBe(3);
    await take('12:00');
    await take('13:00');
    expect(send).toHaveBeenCalledTimes(2);
    // With taking a dose from an empty box: no stock below zero.
    await take('14:00');
    await take('15:00');
    expect(stockOf(med.id)).toBe(0);
  });

  it('a dose taken back puts the stock above the line again, so running low is said again when it is', async () => {
    const send = stubNotify(t);
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Inhaler', schedule: 'as-needed', stock: 6, lowStockAt: 5 });
    setClock(t, at('08:00'));
    const wrong = (await log(h.jamieCookie, med.id)).body.recentLogs[0]!;
    expect(send).toHaveBeenCalledTimes(1);
    expect((await as(t, h.jamieCookie, 'POST', `/api/medicines/logs/${wrong.id}/undo`)).status).toBe(200);
    setClock(t, at('09:00', '2026-12-08'));
    expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('a time changed after today’s dose was logged takes the log with it, so it is not asked for again', async () => {
    const send = stubNotify(t);
    const med = await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Sertraline', schedule: 'daily', times: ['08:00', '20:00'] });
    setClock(t, at('08:05'));
    expect((await log(h.jamieCookie, med.id, { time: '08:00' })).status).toBe(200);
    setClock(t, at('08:30'));
    expect((await as(t, h.jamieCookie, 'PATCH', `/api/medicines/${med.id}`, { times: ['09:00', '20:00'] })).status).toBe(200);
    const doses = async () => (await as<MedicinesToday>(t, h.jamieCookie, 'GET', '/api/medicines/today')).body.people.find((p) => p.memberId === h.jamie.id)!.doses.map((d) => [d.time, d.log !== null]);
    expect(await doses()).toEqual([['09:00', true], ['20:00', false]]);
    for (const time of ['09:00', '09:30']) {
      setClock(t, at(time));
      expect(await runJobs(t), time).toBe(0);
    }
    expect((await log(h.jamieCookie, med.id, { time: '09:00' })).body.error).toBe('already_logged');
    // Taking a time away moves nothing: the other dose is still to be taken.
    expect((await as(t, h.jamieCookie, 'PATCH', `/api/medicines/${med.id}`, { times: ['20:00'] })).status).toBe(200);
    expect(await doses()).toEqual([['20:00', false]]);
    expect(send).not.toHaveBeenCalled();
  });

  it('the follow-up for a late-evening dose goes just before midnight', async () => {
    const send = stubNotify(t);
    await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Sertraline', schedule: 'daily', times: ['23:45'] });
    setClock(t, at('23:45'));
    expect(await runJobs(t)).toBe(1);
    setClock(t, at('23:54'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('23:55'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[1]![0].title).toBe("A medicine hasn't been logged yet");
  });

  it('at the time: one reminder to the person and their carers, without the name; one follow-up, then quiet', async () => {
    const send = stubNotify(t);
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    await sertraline();
    await addMedicine(h.jamieCookie, h.jamie.id, { name: 'Vitamin D', schedule: 'daily', times: ['08:00'] });
    setClock(t, at('07:59'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('08:00'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ kind: 'medicine', title: "Time for Jamie's medicine", memberIds: [h.jamie.id, h.pat.id] });
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/Sertraline|Vitamin/);
    setClock(t, at('08:10'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('08:30'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[1]![0]).toMatchObject({ title: "A medicine hasn't been logged yet", memberIds: [h.jamie.id, h.pat.id] });
    expect(send.mock.calls[1]![0].body).toContain("Jamie's medicine, due at 08:00");
    for (const time of ['08:31', '09:00', '10:00', '12:00']) {
      setClock(t, at(time));
      expect(await runJobs(t), time).toBe(0);
    }
    expect(send).toHaveBeenCalledTimes(2);
    // The admin is never told: not a carer.
    expect(send.mock.calls.flatMap((c) => c[0].memberIds ?? [])).not.toContain(h.alex.id);
  });

  it('names the medicine only when the person opted in; a logged dose gets no follow-up; a child’s go to the child and every grown-up', async () => {
    const send = stubNotify(t);
    await sertraline();
    await settings(h.jamieCookie, h.jamie.id, { showNamesInNotifications: true, followUpMinutes: 15 });
    setClock(t, at('08:00'));
    await runJobs(t);
    expect(send.mock.calls[0]![0].body).toContain('Sertraline');
    await log(h.jamieCookie, (await as<MedicinesOverview>(t, h.jamieCookie, 'GET', '/api/medicines')).body.people[0]!.medicines[0]!.id);
    setClock(t, at('08:20'));
    expect(await runJobs(t)).toBe(0);

    send.mockClear();
    await addMedicine(h.jamieCookie, h.sam.id, { name: 'Montelukast', schedule: 'daily', times: ['19:00'] });
    setClock(t, at('19:00'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0]![0].title).toBe("Time for Sam's medicine");
    expect(new Set(send.mock.calls[0]![0].memberIds)).toEqual(new Set([h.sam.id, h.alex.id, h.jamie.id, h.pat.id]));
    expect(JSON.stringify(send.mock.calls)).not.toContain('Montelukast');
  });

  it('the notifications module gates them with their own switch and keeps the name out of what is stored', async () => {
    await sertraline();
    setClock(t, at('08:00'));
    await runJobs(t);
    const stored = t.app.db.prepare(`SELECT * FROM notifications WHERE kind = 'medicine'`).all() as { member_id: string; title: string; body: string }[];
    expect(stored.map((n) => n.member_id)).toEqual([h.jamie.id]);
    // To Jamie alone, it says what the setting promises.
    expect(stored[0]!.title).toBe('Time for your medicine');
    expect(JSON.stringify(stored)).not.toContain('Sertraline');
  });
});

/* ──────────────────────────── Recently deleted, export, backup ─────────────────────────── */

describe('medicines: recently deleted and export', () => {
  it('a deleted medicine can be put back, with its logs, only by the people who could see it', async () => {
    const med = await sertraline();
    setClock(t, at('08:00'));
    await log(h.jamieCookie, med.id);
    expect((await as(t, h.jamieCookie, 'DELETE', `/api/medicines/${med.id}`)).status).toBe(200);
    expect((await as(t, h.jamieCookie, 'GET', `/api/medicines/${med.id}`)).status).toBe(404);
    const bin = async (cookie: string) => (await as<DeletedItem[]>(t, cookie, 'GET', '/api/trash')).body.filter((i) => i.module === 'medicines');
    expect(await bin(h.admin)).toEqual([]);
    expect(await bin(h.patCookie)).toEqual([]);
    const [item] = await bin(h.jamieCookie);
    expect(item!.title).toBe("Jamie's Sertraline");
    expect((await as(t, h.admin, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
    expect((await as(t, h.jamieCookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    const back = (await as<Medicine>(t, h.jamieCookie, 'GET', `/api/medicines/${med.id}`)).body;
    expect(back.name).toBe('Sertraline');
    expect(back.recentLogs.map((l) => l.status)).toEqual(['taken']);
    expect(back.stock).toBe(9);
  });

  it('a carer who is taken off no longer sees a deleted medicine, and cannot remove it for good', async () => {
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    const med = await sertraline();
    expect((await as(t, h.jamieCookie, 'DELETE', `/api/medicines/${med.id}`)).status).toBe(200);
    const bin = async (cookie: string) => (await as<DeletedItem[]>(t, cookie, 'GET', '/api/trash')).body.filter((i) => i.module === 'medicines');
    const [item] = await bin(h.patCookie);
    expect(item!.title).toBe("Jamie's Sertraline");

    await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.pat.id, on: false } });
    expect(await bin(h.patCookie)).toEqual([]);
    expect((await as(t, h.patCookie, 'DELETE', `/api/trash/${item!.id}`)).status).toBe(404);
    expect((await as(t, h.patCookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);

    // Still there for its owner; the log says it came back without saying what it is.
    expect((await as(t, h.jamieCookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    const feed = async (cookie: string) => JSON.stringify((await as<ActivityPage>(t, cookie, 'GET', '/api/activity')).body);
    expect(await feed(h.jamieCookie)).toContain('put back a medicine for Jamie');
    expect(await feed(h.jamieCookie)).not.toContain('Sertraline');
    expect(await feed(h.patCookie)).not.toContain('put back');
  });

  it('shows a deleted medicine to whoever may see it now, a carer added since included', async () => {
    const med = await sertraline();
    expect((await as(t, h.jamieCookie, 'DELETE', `/api/medicines/${med.id}`)).status).toBe(200);
    const bin = async (cookie: string) => (await as<DeletedItem[]>(t, cookie, 'GET', '/api/trash')).body.filter((i) => i.module === 'medicines');
    expect(await bin(h.patCookie)).toEqual([]);
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    const [item] = await bin(h.patCookie);
    expect(item!.title).toBe("Jamie's Sertraline");
    // Still nobody else.
    expect(await bin(h.admin)).toEqual([]);
    expect((await as(t, h.patCookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    const feed = async (cookie: string) => JSON.stringify((await as<ActivityPage>(t, cookie, 'GET', '/api/activity')).body);
    expect(await feed(h.jamieCookie)).toContain('put back a medicine for Jamie');
    expect(await feed(h.admin)).not.toContain('put back');
  });

  it('a carer who was taken off does not see the last deleted medicine again when its owner is made a child', async () => {
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    const med = await sertraline();
    expect((await as(t, h.jamieCookie, 'DELETE', `/api/medicines/${med.id}`)).status).toBe(200);
    const bin = async () => (await as<DeletedItem[]>(t, h.patCookie, 'GET', '/api/trash')).body.filter((i) => i.module === 'medicines');
    const [item] = await bin();
    await settings(h.jamieCookie, h.jamie.id, { carer: { id: h.pat.id, on: false } });
    expect((await t.api('PATCH', `/api/members/${h.jamie.id}`, { role: 'child', parentPin: '482613' })).status).toBe(200);
    expect(await bin()).toEqual([]);
    expect((await as(t, h.patCookie, 'DELETE', `/api/trash/${item!.id}`)).status).toBe(404);
  });

  it("the person's own export has their medicines and every log; the admin's household export leaves them out", async () => {
    const med = await sertraline();
    setClock(t, at('08:00'));
    await log(h.jamieCookie, med.id, { note: 'with toast' });
    const res = await t.app.inject({ method: 'GET', url: '/api/medicines/export', headers: { cookie: h.jamieCookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="homewick-medicines-2026-12-07.json"/);
    const out = res.json() as MedicinesExport;
    expect(out.memberName).toBe('Jamie');
    expect(out.medicines.map((m) => [m.name, m.strength, m.logs.length, m.logs[0]!.note])).toEqual([['Sertraline', '50 mg tablet', 1, 'with toast']]);

    const household = await downloadExport(t.app, h.admin);
    expect(household.statusCode).toBe(200);
    const tar = zlib.gunzipSync(household.rawPayload).toString('utf8');
    expect(tar).toContain('Jamie');
    expect(tar).not.toContain('Sertraline');
    expect(tar).toContain('medicines, which are private to each person');
  });

  it('is switched off and on like every area, keeping its data', async () => {
    const med = await sertraline();
    await t.api('PATCH', '/api/settings', { disabledModules: ['medicines'] });
    expect((await as(t, h.jamieCookie, 'GET', '/api/medicines')).body.error).toBe('module_off');
    const send = stubNotify(t);
    setClock(t, at('08:00'));
    expect(await runJobs(t)).toBe(0);
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    expect((await as<Medicine>(t, h.jamieCookie, 'GET', `/api/medicines/${med.id}`)).body.name).toBe('Sertraline');
    expect(send).not.toHaveBeenCalled();
    expect(await runJobs(t)).toBe(1);
  });

  it('someone leaving takes their medicines with them and comes off every carer list', async () => {
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    await addMedicine(h.patCookie, h.pat.id, { name: 'Atorvastatin', schedule: 'daily', times: ['21:00'] });
    expect((await t.api('DELETE', `/api/members/${h.pat.id}`, { parentPin: '482613' })).status).toBeLessThan(300);
    expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM medicines WHERE name = 'Atorvastatin'`).get()).toEqual({ n: 0 });
    expect((await as<MedicinePerson>(t, h.jamieCookie, 'GET', `/api/medicines/people/${h.jamie.id}`)).body.settings.carerIds).toEqual([]);
  });

  it('someone leaving takes their deleted medicines out of Recently deleted too', async () => {
    await settings(h.patCookie, h.pat.id, { carerIds: [h.jamie.id] });
    const theirs = await addMedicine(h.patCookie, h.pat.id, { name: 'Atorvastatin', schedule: 'daily', times: ['21:00'] });
    const mine = await sertraline();
    for (const [cookie, id] of [[h.patCookie, theirs.id], [h.jamieCookie, mine.id]] as const) expect((await as(t, cookie, 'DELETE', `/api/medicines/${id}`)).status).toBe(200);
    expect((await t.api('DELETE', `/api/members/${h.pat.id}`, { parentPin: '482613' })).status).toBeLessThan(300);
    expect(t.app.db.prepare(`SELECT record_id FROM platform_trash WHERE module = 'medicines'`).all()).toEqual([{ record_id: mine.id }]);
  });
});

/* ──────────────────────────────────── Migration ─────────────────────────────────── */

describe('medicines: a grown-up made a child', () => {
  const setRole = async (id: string, role: 'adult' | 'child') => {
    const res = await as(t, h.admin, 'PATCH', `/api/members/${id}`, { role, parentPin: TEST_PIN });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const seenBy = async (cookie: string) => (await as<MedicinesOverview>(t, cookie, 'GET', '/api/medicines')).body.people.map((p) => p.memberId);

  it('keeps the medicines they had to themself and the carers they chose, until they choose otherwise', async () => {
    const send = stubNotify(t);
    const med = await sertraline();
    await settings(h.jamieCookie, h.jamie.id, { carerIds: [h.pat.id] });
    await setRole(h.jamie.id, 'child');

    expect(await seenBy(h.admin)).not.toContain(h.jamie.id);
    for (const [method, url, body] of [
      ['GET', `/api/medicines/${med.id}`],
      ['GET', `/api/medicines/export?memberId=${h.jamie.id}`],
      ['PUT', `/api/medicines/people/${h.jamie.id}/settings`, { carerIds: [h.alex.id] }],
      ['DELETE', `/api/medicines/${med.id}`],
    ] as const) {
      expect((await as(t, h.admin, method, url, body)).status, `${method} ${url}`).toBe(404);
    }
    expect(await seenBy(h.patCookie)).toContain(h.jamie.id);
    // Only they choose who sees them; they can still tick off their own, and their reminders stay with them and their carer.
    expect((await settings(h.patCookie, h.jamie.id, { carerIds: [h.pat.id, h.alex.id] })).status).toBe(403);
    const mine = async () => (await as<MedicinePerson>(t, h.jamieCookie, 'GET', `/api/medicines/people/${h.jamie.id}`)).body;
    expect(await mine()).toMatchObject({ canLog: true, canChangeSettings: true, canManage: false, settings: { keptPrivate: true, carerIds: [h.pat.id] } });
    setClock(t, at('08:00'));
    await runJobs(t);
    expect(send.mock.calls.map((c) => c[0].memberIds?.slice().sort())).toEqual([[h.jamie.id, h.pat.id].sort()]);
    expect((await log(h.jamieCookie, med.id)).status).toBe(200);
    // Letting a child log their own doses is for a grown-up to say, also while the medicines are private to them.
    expect((await settings(h.jamieCookie, h.jamie.id, { childMayLog: true, keptPrivate: false })).status).toBe(403);
    expect((await settings(h.jamieCookie, h.jamie.id, { childMayLog: true })).status).toBe(403);
    expect((await mine()).settings).toMatchObject({ keptPrivate: true, childMayLog: false });

    // Their own choice opens them to every grown-up.
    expect((await settings(h.jamieCookie, h.jamie.id, { keptPrivate: false })).status).toBe(200);
    expect(await seenBy(h.admin)).toContain(h.jamie.id);
  });

  it('goes back to the grown-up rule, and marks nothing for someone who had no medicines', async () => {
    await sertraline();
    await setRole(h.jamie.id, 'child');
    await setRole(h.jamie.id, 'adult');
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM medicines_people WHERE kept_private = 1').get()).toEqual({ n: 0 });
    expect(await seenBy(h.admin)).not.toContain(h.jamie.id);

    await setRole(h.pat.id, 'child');
    expect(await seenBy(h.admin)).toContain(h.pat.id);
    await addMedicine(h.admin, h.pat.id, { name: 'Antihistamine', schedule: 'daily', times: ['08:00'] });
    expect(await seenBy(h.jamieCookie)).toContain(h.pat.id);
  });
});

describe('medicines: a child who was made a grown-up and changed back', () => {
  // With a PIN from the start, so their sign-in stays when they are made a grown-up.
  beforeEach(async () => {
    const robin = await t.addMember({ name: 'Robin', role: 'child', pin: '739164' });
    h = { ...h, sam: robin.member, samCookie: robin.cookie };
  });
  const setRole = async (id: string, role: 'adult' | 'child') => {
    // So that what was added just before is clearly before the change.
    await new Promise((r) => setTimeout(r, 5));
    const res = await as(t, h.admin, 'PATCH', `/api/members/${id}`, { role, parentPin: TEST_PIN });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const namesSeen = async (cookie: string) => ((await as<MedicinesOverview>(t, cookie, 'GET', '/api/medicines')).body.people.find((p) => p.memberId === h.sam.id)?.medicines ?? []).map((m) => m.name).sort();
  const mine = async (cookie: string) => (await as<MedicinePerson>(t, cookie, 'GET', `/api/medicines/people/${h.sam.id}`)).body;
  // Sam has a PIN, so stays signed in through the changes of role.
  beforeEach(async () => {
    expect((await as(t, h.admin, 'PATCH', `/api/members/${h.sam.id}`, { pin: '739164', parentPin: TEST_PIN })).status).toBe(200);
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: h.sam.id, pin: '739164' } });
    h.samCookie = cookieFrom(login, t.deviceCookie);
  });

  it('keeps every medicine the parents had added in front of them', async () => {
    const send = stubNotify(t);
    const med = await addMedicine(h.admin, h.sam.id, { name: 'Inhaler', schedule: 'daily', times: ['08:00'] });
    await setRole(h.sam.id, 'adult');
    await setRole(h.sam.id, 'child');
    expect(await namesSeen(h.admin)).toEqual(['Inhaler']);
    expect((await mine(h.samCookie)).settings).toEqual({ carerIds: [], childMayLog: false, showNamesInNotifications: false, followUpMinutes: 30 });
    expect((await log(h.admin, med.id)).status).toBe(200);
    setClock(t, at('08:00'));
    await runJobs(t);
    expect(send).not.toHaveBeenCalled();
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM medicines_people WHERE kept_private = 1').get()).toEqual({ n: 0 });
  });

  it('keeps what they added as a grown-up between them and the carers they chose then', async () => {
    const send = stubNotify(t);
    await addMedicine(h.admin, h.sam.id, { name: 'Inhaler', schedule: 'daily', times: ['08:00'] });
    await setRole(h.sam.id, 'adult');
    // As a grown-up, Sam confirms their PIN and uses Medicines for themself.
    expect((await as(t, h.samCookie, 'POST', '/api/auth/pin-upgrade', { currentPin: '739164' })).status).toBe(200);
    expect((await settings(h.samCookie, h.sam.id, { carerIds: [h.pat.id] })).status).toBe(200);
    const own = await addMedicine(h.samCookie, h.sam.id, { name: 'Sertraline', schedule: 'daily', times: ['08:00'] });
    await setRole(h.sam.id, 'child');

    for (const [cookie, names] of [
      [h.admin, ['Inhaler']],
      [h.jamieCookie, ['Inhaler']],
      [h.patCookie, ['Inhaler', 'Sertraline']],
      [h.samCookie, ['Inhaler', 'Sertraline']],
    ] as const) {
      expect(await namesSeen(cookie)).toEqual(names);
    }
    for (const url of [`/api/medicines/${own.id}`, `/api/medicines/export?memberId=${h.sam.id}`, '/api/medicines/today', '/api/activity?limit=200']) {
      expect(JSON.stringify((await as(t, h.admin, 'GET', url)).body), url).not.toContain('Sertraline');
    }
    expect((await as<SearchResults>(t, h.admin, 'GET', '/api/search?q=Sertraline')).body.hits).toEqual([]);
    expect((await log(h.admin, own.id)).status).toBe(404);
    expect((await as(t, h.admin, 'DELETE', `/api/medicines/${own.id}`)).status).toBe(404);
    // A parent is told nothing of it, and cannot let others see it.
    expect((await mine(h.admin)).settings.somePrivate).toBeUndefined();
    expect((await settings(h.admin, h.sam.id, { keptPrivate: false })).status).toBe(200);
    expect(await namesSeen(h.admin)).toEqual(['Inhaler']);

    // Each reminder goes only to the people who may see what it is about.
    setClock(t, at('08:00'));
    await runJobs(t);
    expect(send.mock.calls.map((c) => c[0].memberIds!.slice().sort()).sort()).toEqual([[h.alex.id, h.jamie.id, h.pat.id, h.sam.id].sort(), [h.pat.id, h.sam.id].sort()].sort());
    expect(new Set(send.mock.calls.map((c) => c[0].dedupeKey)).size).toBe(2);

    // Sam can tick off the private one, and may choose to let every grown-up see it.
    expect((await log(h.samCookie, own.id)).status).toBe(200);
    expect((await mine(h.samCookie)).settings.somePrivate).toBe(true);
    expect((await settings(h.samCookie, h.sam.id, { childMayLog: true })).status).toBe(403);
    expect((await settings(h.samCookie, h.sam.id, { keptPrivate: false })).status).toBe(200);
    expect(await namesSeen(h.admin)).toEqual(['Inhaler', 'Sertraline']);
    expect((await mine(h.samCookie)).settings.somePrivate).toBeUndefined();
  });
});

describe('medicines: upgrading an existing household', () => {
  it('adds its tables to a database from before medicines, keeping everything that was there', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-medicines-up-'));
    try {
      const dbFile = path.join(dir, 'hearth.db');
      // The household as the previous release left it: every migration but this module's.
      const older = await buildApp({ dataDir: dir, dbFile, disableJobs: true, upgradeCheck: false, webDist: path.join(dir, 'no-web') });
      const setup = await older.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Old Family', member: { name: 'Robin', pin: '482613' }, locationName: 'Leeds', latitude: 53.8, longitude: -1.55, timezone: 'Europe/London' } });
      expect(setup.statusCode).toBe(200);
      await older.close();
      const raw = new Database(dbFile);
      raw.exec(`DROP TABLE medicines_doses; DROP TABLE medicines; DROP TABLE medicines_people; DELETE FROM _migrations WHERE id LIKE 'medicines-%';`);
      expect(raw.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'medicines%'`).all()).toEqual([]);
      raw.close();

      const app = await buildApp({ dataDir: dir, dbFile, disableJobs: true, upgradeCheck: false, webDist: path.join(dir, 'no-web') });
      try {
        const tables = (app.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'medicines%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
        expect(tables).toEqual(['medicines', 'medicines_doses', 'medicines_people']);
        expect(app.db.prepare(`SELECT id FROM _migrations WHERE id = 'medicines-001-init'`).get()).toBeTruthy();
        expect(app.listMembers().map((m) => m.name)).toEqual(['Robin']);
        expect(app.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        await app.close();
      }
      // Running the migrations again changes nothing.
      const db = openDb(loadConfig({ dataDir: dir, dbFile }));
      expect(() => runMigrations(db, medicineMigrations)).not.toThrow();
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
