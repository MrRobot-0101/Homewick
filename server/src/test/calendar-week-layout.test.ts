/**
 * The week view's timed-event layout (web/src/features/calendar/layout.ts): side-by-side events stay big enough
 * to tap (WCAG 2.2 target size), and crowded times collapse into a "+N" chip rather than slivers.
 */
import { describe, expect, it } from 'vitest';
import { capColumns, layoutDayColumns } from '../../../web/src/features/calendar/layout';
import type { Occ } from '../../../web/src/features/calendar/dates';

const DAY = '2026-12-12';
const at = (hm: string) => new Date(`${DAY}T${hm}:00`);
function occ(title: string, from: string, to: string): Occ {
  return { title, occurrenceId: title, s: at(from), e: at(to), startDay: DAY, endDay: DAY, banner: false, color: '#888' } as unknown as Occ;
}

describe('week view layout', () => {
  it('lets an event stretch under a neighbour only when a 35-minute strip stays clear for its title and tap', () => {
    const tucked = layoutDayColumns(DAY, [occ('A', '09:00', '11:00'), occ('B', '09:35', '10:30')]);
    expect(tucked.find((b) => b.occ.title === 'A')!.wide).toBe(true);
    const beside = layoutDayColumns(DAY, [occ('A', '09:00', '11:00'), occ('B', '09:30', '10:30')]);
    expect(beside.find((b) => b.occ.title === 'A')!.wide).toBe(false);
  });

  it('leaves the layout alone when every event fits', () => {
    const blocks = layoutDayColumns(DAY, [occ('A', '09:00', '10:00'), occ('B', '09:00', '10:00'), occ('C', '09:00', '10:00')]);
    const { blocks: shown, more } = capColumns(blocks, 3);
    expect(shown).toBe(blocks);
    expect(more).toEqual([]);
  });

  it('collapses the events that would be too narrow into one "+N" chip for that time', () => {
    const blocks = layoutDayColumns(DAY, [
      occ('A', '09:00', '10:00'), occ('B', '09:00', '10:00'), occ('C', '09:15', '10:00'), occ('D', '09:30', '10:00'), occ('E', '09:45', '10:30'),
      occ('Later', '14:00', '15:00'),
    ]);
    const { blocks: shown, more } = capColumns(blocks, 3);
    expect(shown.map((b) => b.occ.title).sort()).toEqual(['A', 'B', 'Later']);
    expect(shown.filter((b) => b.occ.title !== 'Later').every((b) => b.cols === 3 && !b.wide && b.col < 2)).toBe(true);
    expect(shown.find((b) => b.occ.title === 'Later')).toMatchObject({ col: 0, cols: 1 });
    expect(more).toEqual([{ startMin: 9 * 60 + 15, col: 2, cols: 3, count: 3 }]);
  });

  it('shows only the chip when a single column is all there is room for', () => {
    const blocks = layoutDayColumns(DAY, [occ('A', '09:00', '10:00'), occ('B', '09:00', '10:00')]);
    const { blocks: shown, more } = capColumns(blocks, 1);
    expect(shown).toEqual([]);
    expect(more).toEqual([{ startMin: 9 * 60, col: 0, cols: 1, count: 2 }]);
  });
});
