/**
 * The wall display's layout engine.
 *
 * Input: the panels that are switched on AND currently have something to
 * show, in the household's chosen order. Output: columns of rows of cells.
 *
 * - Portrait (the primary 1080×1920 panel): one column. Clock and weather
 *   merge into a hero band when they are neighbours; slim things (bins,
 *   tonight's dinner, the smart home) get a strip — dinner and the smart home
 *   share one when they are neighbours; the content panels are paired side by
 *   side, two to a row, in order.
 * - Landscape: three columns by affinity (glance / agenda / home), each a
 *   stack. Columns that would be empty disappear; a column with nothing
 *   stretchy borrows a panel from the busiest one.
 * - Compact (a phone previewing the display): one scrolling column.
 *
 * Rows are either `auto` (as tall as their content: clock, weather, bins) or
 * `flex` (share the remaining height by weight, and truncate to fit).
 *
 * Sizes (chosen per panel in a wall layout; medium when not chosen, which is
 * exactly the layout from before sizes existed): a large panel gets a row of its
 * own in portrait and more of the height everywhere; a small one gets less height
 * and, beside another panel, less width. Strips come in one size.
 */
import type { DisplayPanel, PanelSizes, WidgetSize } from '@homewick/shared';
/** How the screen is held. Defined here, not in kiosk.ts, so this file stays free of browser code (the server's tests import it). */
export type DisplayMode = 'portrait' | 'landscape' | 'compact';

export type CellId = DisplayPanel | 'hero' | 'briefing' | 'locations';

export interface Cell {
  id: CellId;
  /** Relative width within its row. */
  width: number;
}

export interface Row {
  key: string;
  kind: 'auto' | 'flex';
  /** Share of the leftover height (flex rows only). */
  weight: number;
  cells: Cell[];
}

export interface Column {
  key: string;
  width: number;
  rows: Row[];
  /** Only content-sized strips (e.g. the clock and weather beside a photo slideshow): spread them over the height. */
  strips?: boolean;
}

export interface Plan {
  mode: DisplayMode;
  columns: Column[];
}

export interface PlanOptions {
  /** How many lists the lists panel is showing (two lists want more width). */
  listCount: number;
  /**
   * The board has already had to leave panels out for lack of height: a column of strips no longer borrows a
   * stretchy panel from another column (it would only overflow again and lose that panel too).
   */
  crowded?: boolean;
  /** Sizes chosen in the layout; panels not listed are medium. */
  sizes?: PanelSizes;
}

export const ALL_PANELS: DisplayPanel[] = ['clock', 'weather', 'dinner', 'today', 'upcoming', 'bins', 'home', 'chores', 'pets', 'lists', 'photos', 'suggestions', 'nearby'];

/** Panels that are a fixed, content-sized strip rather than a stretchy card. */
const STRIPS = new Set<DisplayPanel>(['clock', 'weather', 'bins', 'dinner', 'home']);

/** Strips that are happy at half width, so two of them can share a row in portrait. */
const HALF_STRIPS = new Set<DisplayPanel>(['dinner', 'home']);

/** How much of the leftover height a panel wants. Photos and Today get the most room. */
const HEIGHT: Record<DisplayPanel, number> = {
  clock: 0,
  weather: 0,
  bins: 0,
  dinner: 0,
  home: 0,
  today: 3.3,
  upcoming: 3.2,
  photos: 3,
  chores: 2.75,
  pets: 2.6,
  lists: 2.75,
  suggestions: 2,
  nearby: 2.2,
};

/** Relative width when sharing a row. */
const WIDTH: Record<DisplayPanel, number> = {
  clock: 1,
  weather: 1,
  bins: 1,
  dinner: 1,
  home: 1,
  today: 1.3,
  upcoming: 1,
  photos: 1.5,
  chores: 1,
  pets: 1,
  lists: 1.3,
  suggestions: 1,
  nearby: 1,
};

/** How a size changes a panel's share of the height, and its width beside another panel. */
const SIZE_HEIGHT: Record<WidgetSize, number> = { small: 0.65, medium: 1, large: 1.45 };
const SIZE_WIDTH: Record<WidgetSize, number> = { small: 0.75, medium: 1, large: 1 };

const sizeOf = (p: DisplayPanel, o: PlanOptions): WidgetSize => (STRIPS.has(p) ? 'medium' : (o.sizes?.[p] ?? 'medium'));
const heightOf = (p: DisplayPanel, o: PlanOptions): number => HEIGHT[p] * SIZE_HEIGHT[sizeOf(p, o)];

/** Drop unknown names and duplicates from whatever is stored in settings. */
export function sanitizePanels(panels: readonly string[] | undefined): DisplayPanel[] {
  const out: DisplayPanel[] = [];
  for (const p of panels ?? []) {
    if ((ALL_PANELS as string[]).includes(p) && !out.includes(p as DisplayPanel)) out.push(p as DisplayPanel);
  }
  return out;
}

const AUX: Row[] = [
  { key: 'briefing', kind: 'auto', weight: 0, cells: [{ id: 'briefing', width: 1 }] },
  { key: 'locations', kind: 'auto', weight: 0, cells: [{ id: 'locations', width: 1 }] },
];

const strip = (id: CellId): Row => ({ key: id, kind: 'auto', weight: 0, cells: [{ id, width: 1 }] });

function cellWidth(p: DisplayPanel, o: PlanOptions): number {
  return (p === 'lists' && o.listCount > 1 ? 1.6 : WIDTH[p]) * SIZE_WIDTH[sizeOf(p, o)];
}

/** Ember's briefing and "where is everyone" sit just under the clock (or first, when there is no clock). */
function withAux(rows: Row[], aux: Row[] = AUX): Row[] {
  const first = rows[0]?.cells[0]?.id;
  const at = first === 'hero' || first === 'clock' ? 1 : 0;
  return [...rows.slice(0, at), ...aux, ...rows.slice(at)];
}

function portraitRows(panels: DisplayPanel[], o: PlanOptions): Row[] {
  const rows: Row[] = [];
  let i = 0;
  while (i < panels.length) {
    const p = panels[i]!;
    const next = panels[i + 1];

    if ((p === 'clock' && next === 'weather') || (p === 'weather' && next === 'clock')) {
      rows.push(strip('hero'));
      i += 2;
      continue;
    }
    if (HALF_STRIPS.has(p) && next && HALF_STRIPS.has(next)) {
      rows.push({ key: `${p}+${next}`, kind: 'auto', weight: 0, cells: [{ id: p, width: 1 }, { id: next, width: 1 }] });
      i += 2;
      continue;
    }
    if (STRIPS.has(p)) {
      rows.push(strip(p));
      i += 1;
      continue;
    }
    // A large panel has its row to itself.
    if (next && !STRIPS.has(next) && sizeOf(p, o) !== 'large' && sizeOf(next, o) !== 'large') {
      rows.push({
        key: `${p}+${next}`,
        kind: 'flex',
        weight: Math.max(heightOf(p, o), heightOf(next, o)),
        cells: [
          { id: p, width: cellWidth(p, o) },
          { id: next, width: cellWidth(next, o) },
        ],
      });
      i += 2;
      continue;
    }
    // A content panel on its own spans the full width; a lone suggestion card becomes a slim banner.
    const banner = p === 'suggestions' && sizeOf(p, o) !== 'large';
    rows.push({ key: p, kind: 'flex', weight: banner ? 1.1 * SIZE_HEIGHT[sizeOf(p, o)] : heightOf(p, o), cells: [{ id: p, width: 1 }] });
    i += 1;
  }
  return rows;
}

const LANDSCAPE_COLUMN: Record<DisplayPanel, 0 | 1 | 2> = {
  clock: 0,
  weather: 0,
  bins: 0,
  home: 0,
  suggestions: 0,
  dinner: 1,
  today: 1,
  upcoming: 1,
  nearby: 1,
  photos: 2,
  chores: 2,
  pets: 2,
  lists: 2,
};

function singleRow(p: DisplayPanel, o: PlanOptions): Row {
  return STRIPS.has(p) ? strip(p) : { key: p, kind: 'flex', weight: heightOf(p, o), cells: [{ id: p, width: 1 }] };
}

function landscapeColumns(panels: DisplayPanel[], o: PlanOptions): Column[] {
  const crowded = o.crowded ?? false;
  const stacks: Row[][] = [[], [], []];
  for (const p of panels) stacks[LANDSCAPE_COLUMN[p]]!.push(singleRow(p, o));

  const flexCount = (rows: Row[]) => rows.filter((r) => r.kind === 'flex').length;
  // A column made only of strips would leave a hole beneath them: borrow a stretchy panel from the busiest column.
  for (const stack of stacks) {
    if (crowded || stack.length === 0 || flexCount(stack) > 0) continue;
    const donor = [...stacks].sort((a, b) => flexCount(b) - flexCount(a))[0]!;
    if (donor === stack || flexCount(donor) < 2) continue;
    let at = -1;
    donor.forEach((r, idx) => {
      if (r.kind === 'flex') at = idx;
    });
    stack.push(...donor.splice(at, 1));
  }
  const columns: Column[] = [];
  const widths = [1, 1.08, 1.04];
  stacks.forEach((rows, idx) => {
    if (rows.length) columns.push({ key: `col-${idx}`, width: widths[idx]!, rows });
  });
  if (columns.length === 0) columns.push({ key: 'col-0', width: 1, rows: [] });
  // Beside stretchy panels, a column of nothing but strips would leave a hole under them: it spreads its strips
  // from the top to the bottom edge, and a clock-and-weather column gives up some width (the photo frame's
  // slideshow grows).
  if (columns.some((c) => flexCount(c.rows) > 0)) {
    for (const c of columns) {
      if (c.rows.length && flexCount(c.rows) === 0) {
        // Only the clock and weather give up width: other strips (bins, the smart home) have text to fit.
        if (c.rows.every((r) => r.cells.every((cell) => cell.id === 'clock' || cell.id === 'weather'))) c.width *= 0.82;
        c.strips = true;
      }
    }
  }
  /*
   * Ember's briefing and "where is everyone" take the height they need, so they
   * go where stretchy panels can make room for them: the briefing at the head
   * of the column that holds today's plans (else the column with the most give)…
   */
  const give = (c: Column) => c.rows.reduce((n, r) => n + (r.kind === 'flex' ? r.weight : 0), 0);
  const roomiest = (cols: Column[]) => cols.reduce((best, c) => (give(c) > give(best) ? c : best), cols[0]!);
  const briefingHost = columns.find((c) => c.rows.some((r) => r.cells.some((cell) => cell.id === 'today'))) ?? roomiest(columns);
  // …and the two don't share a column if another one has room to spare.
  const others = columns.filter((c) => c !== briefingHost && give(c) > 0);
  const locationsHost = others.length ? roomiest(others) : briefingHost;
  locationsHost.rows = withAux(locationsHost.rows, [AUX[1]!]);
  briefingHost.rows = withAux(briefingHost.rows, [AUX[0]!]);
  return columns;
}

/**
 * Which panel to leave out when a column still runs off the screen with everything at its most compact: the one
 * that comes last in the household's own order, among the panels in that column. The clock always stays.
 */
export function panelToDrop(order: readonly DisplayPanel[], inColumn: readonly CellId[]): DisplayPanel | null {
  for (let i = order.length - 1; i >= 0; i--) {
    const p = order[i]!;
    if (p !== 'clock' && (inColumn.includes(p) || (inColumn.includes('hero') && p === 'weather'))) return p;
  }
  return null;
}

export function buildPlan(mode: DisplayMode, panels: DisplayPanel[], options: PlanOptions): Plan {
  if (mode === 'landscape') return { mode, columns: landscapeColumns(panels, options) };
  if (mode === 'compact') {
    // Phone preview: no pairing, natural reading order, scrolls.
    const rows = panels.map((p) => singleRow(p, options));
    return { mode, columns: [{ key: 'col-0', width: 1, rows: withAux(rows) }] };
  }
  return { mode, columns: [{ key: 'col-0', width: 1, rows: withAux(portraitRows(panels, options)) }] };
}
