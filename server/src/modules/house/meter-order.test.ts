import { expect, it } from 'vitest';
import { inPlace, withUsage } from './utilities.js';

it('keeps the original place through repeated corrections when both meters were saved in the same millisecond', () => {
  const at = { date: '2026-12-01', createdAt: '2026-12-01T12:00:00.000Z' };
  const rows = inPlace([
    { ...at, id: 'start', date: '2026-11-01', value: 9000 },
    { ...at, id: 'z', value: 9310, correctedAt: at.createdAt },
    { ...at, id: 'a', value: 15, kind: 'meter-change' },
    { ...at, id: 'y', value: 9350, corrects: 'z', correctedAt: at.createdAt },
    { ...at, id: 'x', value: 9340, corrects: 'y' },
  ]);
  const active = withUsage(rows.filter((row) => !row.correctedAt));
  expect(active.map((row) => [row.value, row.usage])).toEqual([[15, null], [9340, 340], [9000, null]]);
  expect(active[1]).not.toHaveProperty('saveOrder');
});
