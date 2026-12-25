import { describe, expect, it } from 'vitest';
import type { BinCollection, DisplayPanel } from '@homewick/shared';
import { nextBins } from './bins';
import { calendarOverdue, checkEvery, NIGHT_CHECK_MS, panelsForNow } from './night';

const MIN = 60_000;

describe('how often the wall display checks the server', () => {
  it('checks every 5 minutes at most by day, and every 30 at night, while changes arrive by themselves', () => {
    expect(checkEvery(MIN, { live: true, night: false })).toBe(5 * MIN);
    expect(checkEvery(MIN, { live: true, night: true })).toBe(30 * MIN);
    expect(checkEvery(15 * MIN, { live: true, night: false })).toBe(15 * MIN);
  });

  it('keeps checking as often as each panel needs, day and night, without the live connection', () => {
    expect(checkEvery(MIN, { live: false, night: false })).toBe(MIN);
    expect(checkEvery(MIN, { live: false, night: true })).toBe(MIN);
  });

  it('does not leave a read that went wrong until the next night check', () => {
    expect(checkEvery(2 * MIN, { live: true, night: true, retry: true })).toBe(2 * MIN);
  });

  it('marks an unread calendar after 10 minutes by day, and not for the length of a night check alone', () => {
    expect([calendarOverdue(9 * MIN, false), calendarOverdue(10 * MIN, false)]).toEqual([false, true]);
    expect([calendarOverdue(NIGHT_CHECK_MS + 9 * MIN, true), calendarOverdue(NIGHT_CHECK_MS + 10 * MIN, true)]).toEqual([false, true]);
  });

  it('rarely checks what is not on screen', () => {
    expect(checkEvery(5 * MIN, { live: false, night: true, unseen: true })).toBe(30 * MIN);
  });
});

describe('what stays up at night', () => {
  const panels: DisplayPanel[] = ['clock', 'weather', 'today', 'bins', 'photos', 'suggestions'];
  const day = { quiet: false, resting: false, binsUrgent: false };

  it('changes nothing by day', () => {
    expect(panelsForNow(panels, day)).toEqual(panels);
  });

  it('takes down the slideshow and the ideas, and keeps the rest of the board', () => {
    expect(panelsForNow(panels, { ...day, quiet: true })).toEqual(['clock', 'weather', 'today', 'bins']);
    // A photo frame with no clock of its own still shows something.
    expect(panelsForNow(['photos'], { ...day, quiet: true })).toEqual(['clock']);
  });

  it('shows only the night clock when that is chosen, and the bins only while they need putting out', () => {
    expect(panelsForNow(panels, { quiet: true, resting: true, binsUrgent: false })).toEqual(['clock']);
    expect(panelsForNow(panels, { quiet: true, resting: true, binsUrgent: true })).toEqual(['clock', 'bins']);
    expect(panelsForNow(['today'], { quiet: true, resting: true, binsUrgent: true })).toEqual(['clock']);
  });
});

describe('when the bins are urgent', () => {
  const on = (date: string) => ({ date, bins: [{ id: 'b', name: 'Recycling', color: '#123456' }] }) as unknown as BinCollection;
  const week = [on('2026-06-16'), on('2026-06-23')];

  it('from 4pm the day before until noon on the day', () => {
    expect(nextBins(week, '2026-06-15', 15)?.urgent).toBe(false);
    expect(nextBins(week, '2026-06-15', 16)).toMatchObject({ urgent: true, tonight: true, inDays: 1 });
    expect(nextBins(week, '2026-06-16', 3)).toMatchObject({ urgent: true, tonight: false, inDays: 0 });
    // By noon the lorry has been: the next collection takes over.
    expect(nextBins(week, '2026-06-16', 12)).toMatchObject({ urgent: false, next: { date: '2026-06-23' } });
    expect(nextBins([], '2026-06-15', 18)).toBeNull();
  });

  it('not once someone has put them out, the evening before or on the day', () => {
    const out = [{ ...on('2026-06-16'), putOut: { by: null, at: '2026-06-15T17:00:00.000Z' } }, on('2026-06-23')];
    expect(nextBins(out, '2026-06-15', 18)).toMatchObject({ urgent: false, tonight: false, inDays: 1, next: { date: '2026-06-16' } });
    expect(nextBins(out, '2026-06-16', 7)).toMatchObject({ urgent: false, inDays: 0 });
    // Taken back with Undo: there to do again.
    expect(nextBins([{ ...on('2026-06-16'), putOut: null }], '2026-06-15', 18)).toMatchObject({ urgent: true, tonight: true });
  });
});
