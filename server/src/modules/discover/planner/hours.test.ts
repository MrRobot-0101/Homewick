/**
 * Opening hours (0.9.4): the formats OpenStreetMap uses most that 0.9.3 could not read (a live catalogue had 33 of
 * 342 places' hours unread, Blackpool Zoo's "10:00+" among them), and the daytime-only rule for hours not listed.
 */
import { describe, expect, it } from 'vitest';
import { clock, daytimeEnd, hoursNote, hoursOn, openAt, planningHours } from './hours.js';

const SAT = '2026-12-19';
const FRI = '2026-12-18';
const spans = (spec: string, date = SAT, ph = false) => hoursOn(spec, date, ph).intervals.map(([a, b]) => `${clock(a)}-${b >= 1440 ? '24:00' : clock(b)}`);

describe('hoursOn: formats from the live catalogue', () => {
  it('reads the common ones', () => {
    expect(spans('Mo-Su 10:00-17:00')).toEqual(['10:00-17:00']);
    expect(spans('Dec 10:00-16:00')).toEqual(['10:00-16:00']);
    expect(spans('Mar-Oct 10:00-17:00')).toEqual([]);
    expect(spans('Mo-Su 10:00-17:00; PH off', '2026-12-28', true)).toEqual([]);
    expect(hoursOn('Mo-Su 10:00-17:00; PH off', '2026-12-28', true).known).toBe(true);
  });
  it('reads rules joined by commas, each adding to the day', () => {
    expect(spans('Mo-Fr 09:00-17:00, Sa-Su 09:00-18:00')).toEqual(['09:00-18:00']);
    expect(spans('Mo-Fr 09:00-17:00, Sa-Su 09:00-18:00', FRI)).toEqual(['09:00-17:00']);
    expect(spans('Su-Th 16:30-21:00, Fr,Sa 12:00-14:00, Fr,Sa 16:00-21:00', FRI)).toEqual(['12:00-14:00', '16:00-21:00']);
    expect(spans('Mo, We-Su 16:30-22:30')).toEqual(['16:30-22:30']);
    expect(spans('Mo, Tu, We, Fr 08:30-17:00; Th, Sa 08:30-16:00')).toEqual(['08:30-16:00']);
  });
  it('reads a colon after the months and a closing time past midnight', () => {
    expect(spans('Apr-Sep: Tu,Th,Sa,Su,PH 09:00-17:00; Oct-Mar: Tu,Th,Sa,Su 09:00-16:30')).toEqual(['09:00-16:30']);
    expect(spans('Mo-Th,Su 17:30-23:30; Fr-Sa 17:30-24:30')).toEqual(['17:30-24:00']);
  });
  it('an open-ended time ("10:00+") is known to open, closing time not listed', () => {
    const h = hoursOn('10:00+', SAT);
    expect(h).toMatchObject({ known: true, closeUnknown: true });
    expect(hoursNote(h, 'Saturday')).toMatch(/Opens 10:00 on Saturday \(closing time not listed/);
    expect(openAt('10:00+', SAT, 9 * 60)).toBe(false);
    expect(openAt('10:00+', SAT, 11 * 60)).toBe(true);
    expect(openAt('10:00+', SAT, 20 * 60)).toBeNull(); // the evening: not known
    expect(hoursOn('Tu-Sa 17:30+', SAT)).toMatchObject({ known: true, closeUnknown: true });
  });
  it('still refuses what it cannot read (never "always open")', () => {
    for (const spec of ['"by appointment"', 'Mo-Th', 'Mo-Su 12:00', 'Apr 1-Oct 28 09:30-18:00']) expect(hoursOn(spec, SAT).known, spec).toBe(false);
  });
});

describe('planningHours: hours not listed are daytime only', () => {
  it('plans unknown hours from 09:30 to the end of the day, never the evening', () => {
    const h = planningHours(hoursOn(null, SAT), SAT, true);
    expect(h).toMatchObject({ known: true, assumed: true, intervals: [[570, daytimeEnd(SAT, true)]] });
    expect(daytimeEnd(SAT, true)).toBe(16 * 60); // December daylight
    expect(daytimeEnd('2026-07-04', true)).toBe(17 * 60);
    expect(daytimeEnd(SAT, false)).toBe(17 * 60);
  });
  it('an open-ended time keeps its opening and stops at the end of the day; a restaurant may run to the evening', () => {
    expect(planningHours(hoursOn('10:00+', SAT), SAT, true).intervals).toEqual([[600, 960]]);
    expect(planningHours(hoursOn(null, SAT), SAT, false, 21 * 60 + 30).intervals).toEqual([[570, 1290]]);
  });
  it('full hours are used as they are', () => {
    expect(planningHours(hoursOn('Mo-Su 10:00-23:00', SAT), SAT, true)).toMatchObject({ assumed: false, intervals: [[600, 1380]] });
  });
});

it('keeps winter closures when the time range contains spaces', () => {
  const spec = 'Mo-Sa 10:00 - 16:30; Su 12:00 - 16:30; Nov-Mar Mo off; Nov-Mar We-Sa off';
  expect(hoursOn(spec, '2027-01-09')).toMatchObject({ known: true, intervals: [] });
  expect(spans(spec, '2027-01-10')).toEqual(['12:00-16:30']);
  expect(spans(spec, '2027-06-12')).toEqual(['10:00-16:30']);
});
