/**
 * Which day Plan my day assumes when nobody said: opened late in the evening, today's "09:30–18:00" has gone, so it
 * plans tomorrow and says why; in the morning it plans today; a day someone chose is never changed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Plan } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { assumedDay } from './service.js';

const W = { start: '09:30', end: '18:00' };
const at = (hh: number, mm = 0) => hh * 60 + mm;

describe('the assumed day', () => {
  it('late in the evening, today has passed: tomorrow', () => {
    expect(assumedDay({ date: '2026-12-16', today: '2026-12-16', chosen: false, window: W, nowMinutes: at(23, 40) })).toEqual({ date: '2026-12-17', rolled: true });
  });
  it('too little of today left for anything to fit (17:00 for a window ending 18:00): tomorrow', () => {
    expect(assumedDay({ date: '2026-12-16', today: '2026-12-16', chosen: false, window: W, nowMinutes: at(17) })).toEqual({ date: '2026-12-17', rolled: true });
  });
  it('in the morning (or early afternoon): today', () => {
    expect(assumedDay({ date: '2026-12-16', today: '2026-12-16', chosen: false, window: W, nowMinutes: at(8) })).toEqual({ date: '2026-12-16', rolled: false });
    expect(assumedDay({ date: '2026-12-16', today: '2026-12-16', chosen: false, window: W, nowMinutes: at(15, 30) })).toEqual({ date: '2026-12-16', rolled: false });
  });
  it('a day someone chose is never changed, even today at 23:40', () => {
    expect(assumedDay({ date: '2026-12-16', today: '2026-12-16', chosen: true, window: W, nowMinutes: at(23, 40) })).toEqual({ date: '2026-12-16', rolled: false });
    expect(assumedDay({ date: '2026-12-19', today: '2026-12-16', chosen: false, window: W, nowMinutes: at(23, 40) })).toEqual({ date: '2026-12-19', rolled: false });
  });
});

describe('Plan my day opened at 23:40', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
    // Only the clock is faked (timers stay real): Wednesday 16 December 2026, 23:40 in London (GMT).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T23:40:00Z'));
  });
  afterAll(async () => {
    vi.useRealTimers();
    await t.close();
  });
  const day = (p: Plan) => p.assumptions.find((a) => a.key === 'date')!;

  it('assumes tomorrow and says so', async () => {
    const r = await t.api('POST', '/api/discover/plans/preview', {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as Plan).request.date).toBe('2026-12-17');
    expect(day(r.body)).toMatchObject({ value: "Thursday 17/12 (assumed: today's time has passed)", source: 'default' });
  });

  it('keeps today when someone chose it', async () => {
    const r = await t.api('POST', '/api/discover/plans/preview', { request: { date: '2026-12-16' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as Plan).request.date).toBe('2026-12-16');
    expect(day(r.body)).toMatchObject({ value: 'Wednesday 16/12', source: 'you' });
  });
});
