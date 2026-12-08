/** The wall display's planner (web/src/features/display/layout.ts): strip columns, crowded boards and what to leave out. */
import { describe, expect, it } from 'vitest';
import { buildPlan, panelToDrop } from '../../../web/src/features/display/layout';

const ids = (rows: { cells: { id: string }[] }[]) => rows.flatMap((r) => r.cells.map((c) => c.id));

describe('wall display layout', () => {
  it('spreads a clock-and-weather column beside the photo frame and gives the slideshow more width', () => {
    const plan = buildPlan('landscape', ['clock', 'weather', 'photos'], { listCount: 0 });
    const strips = plan.columns.find((c) => ids(c.rows).includes('clock'))!;
    const photos = plan.columns.find((c) => ids(c.rows).includes('photos'))!;
    expect(strips.strips).toBe(true);
    expect(strips.width).toBeLessThan(photos.width * 0.85);
  });

  it('keeps the full width for a strip column with text in it (the smart home)', () => {
    const plan = buildPlan('landscape', ['clock', 'weather', 'home', 'today', 'pets'], { listCount: 0 });
    const strips = plan.columns.find((c) => ids(c.rows).includes('home'))!;
    expect(strips.strips).toBe(true);
    expect(strips.width).toBe(1);
  });

  it('borrows a stretchy panel for a strips-only column, but not once the board is crowded', () => {
    const panels = ['clock', 'weather', 'today', 'upcoming'] as const;
    const roomy = buildPlan('landscape', [...panels], { listCount: 0 });
    expect(ids(roomy.columns[0]!.rows)).toContain('upcoming');
    const crowded = buildPlan('landscape', [...panels], { listCount: 0, crowded: true });
    expect(ids(crowded.columns[0]!.rows)).not.toContain('upcoming');
    expect(crowded.columns[0]!.strips).toBe(true);
  });

  it('leaves out the panel that comes last in the household’s order within the overflowing column, never the clock', () => {
    const order = ['clock', 'weather', 'dinner', 'today', 'bins', 'home', 'suggestions'] as const;
    expect(panelToDrop([...order], ['clock', 'weather', 'bins', 'home', 'suggestions'])).toBe('suggestions');
    expect(panelToDrop([...order], ['clock', 'weather', 'bins', 'home'])).toBe('home');
    expect(panelToDrop([...order], ['hero'])).toBe('weather');
    expect(panelToDrop([...order], ['clock'])).toBeNull();
  });
});
