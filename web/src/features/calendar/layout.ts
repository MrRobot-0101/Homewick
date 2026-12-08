/** Pure layout maths: lanes for bars across a row of days, and side-by-side columns for overlapping timed events. */
import { addDays } from 'date-fns';
import { dayKey, minutesOfDay, parseDay, type Occ } from './dates';

/* ───────── Lanes across a row of days (month weeks, the week view's all-day strip) ───────── */

export interface LaneSegment {
  occ: Occ;
  /** Zero-based column of the first day covered within this row. */
  col: number;
  span: number;
  lane: number;
  /** The event started before this row / carries on after it. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

export interface LaneLayout {
  segments: LaneSegment[];
  laneCount: number;
}

/**
 * Place occurrences on a row of consecutive days. Banners (all-day and multi-day events) span
 * the days they cover; timed events sit on their start day. Each takes the highest free lane.
 */
export function layoutLanes(days: string[], occs: Occ[], bannersOnly = false): LaneLayout {
  const first = days[0];
  const last = days[days.length - 1];
  const index = new Map(days.map((d, i) => [d, i]));
  const items: Omit<LaneSegment, 'lane'>[] = [];
  for (const occ of occs) {
    if (bannersOnly && !occ.banner) continue;
    const from = occ.startDay;
    const to = occ.banner ? occ.endDay : occ.startDay;
    if (to < first || from > last) continue;
    const col = index.get(from < first ? first : from);
    const endCol = index.get(to > last ? last : to);
    if (col === undefined || endCol === undefined) continue;
    items.push({ occ, col, span: endCol - col + 1, continuesBefore: from < first, continuesAfter: to > last });
  }
  items.sort(
    (a, b) =>
      Number(b.occ.banner) - Number(a.occ.banner) ||
      a.col - b.col ||
      b.span - a.span ||
      a.occ.s.getTime() - b.occ.s.getTime() ||
      a.occ.title.localeCompare(b.occ.title),
  );
  const used: boolean[][] = [];
  const segments: LaneSegment[] = items.map((item) => {
    let lane = 0;
    for (; ; lane++) {
      const row = (used[lane] ??= new Array<boolean>(days.length).fill(false));
      let free = true;
      for (let c = item.col; c < item.col + item.span; c++) if (row[c]) free = false;
      if (free) {
        for (let c = item.col; c < item.col + item.span; c++) row[c] = true;
        break;
      }
    }
    return { ...item, lane };
  });
  return { segments, laneCount: used.length };
}

/* ───────── Columns for overlapping timed events within one day ───────── */

export interface TimedBlock {
  occ: Occ;
  /** Minutes from midnight within this day. */
  startMin: number;
  endMin: number;
  col: number;
  cols: number;
  /**
   * True when the block may stretch to the right edge, tucked under later columns: every block
   * beside it starts late enough for its title to stay readable.
   */
  wide: boolean;
  /** Which run of overlapping events (within the day) the block belongs to. */
  cluster: number;
  /** The event began on an earlier day / runs past midnight. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** Shortest height (in minutes) an event is drawn at, so that even a 5-minute event can be read and tapped. */
export const MIN_BLOCK_MINUTES = 30;

/**
 * How much later a neighbouring block must start for the one beside it to stretch underneath it. The strip left
 * clear (35 minutes is 28px at the phone's 48px hour) keeps the title readable and is a big enough tap target
 * (WCAG 2.2 target size: 24px).
 */
const TITLE_CLEARANCE_MINUTES = 35;

/** Narrowest an event is drawn side by side with others (CSS px): a 24px tap target plus its padding. */
export const MIN_EVENT_WIDTH_PX = 28;

/** The timed (non-banner) occurrences that touch `day`, clipped to that day and arranged into columns. */
export function layoutDayColumns(day: string, occs: Occ[]): TimedBlock[] {
  const dayStart = parseDay(day);
  const dayEnd = addDays(dayStart, 1);
  const blocks: TimedBlock[] = [];
  for (const occ of occs) {
    if (occ.banner) continue;
    if (occ.s >= dayEnd) continue;
    const zero = occ.e.getTime() === occ.s.getTime();
    if (zero ? occ.s < dayStart : occ.e <= dayStart) continue;
    const continuesBefore = occ.s < dayStart;
    const continuesAfter = occ.e > dayEnd;
    const startMin = continuesBefore ? 0 : minutesOfDay(occ.s);
    const endMin = occ.e >= dayEnd ? 1440 : minutesOfDay(occ.e);
    blocks.push({ occ, startMin, endMin: Math.max(endMin, startMin), col: 0, cols: 1, wide: true, cluster: 0, continuesBefore, continuesAfter });
  }
  blocks.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.occ.title.localeCompare(b.occ.title));

  const visualEnd = (b: TimedBlock) => Math.min(1440, Math.max(b.endMin, b.startMin + MIN_BLOCK_MINUTES));
  let cluster: TimedBlock[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -1;
  let clusterNo = 0;
  const flush = () => {
    for (const b of cluster) {
      b.cols = columnEnds.length;
      b.cluster = clusterNo;
      b.wide = cluster.every((other) => other.col <= b.col || other.startMin >= visualEnd(b) || visualEnd(other) <= b.startMin || other.startMin >= b.startMin + TITLE_CLEARANCE_MINUTES);
    }
    cluster = [];
    columnEnds = [];
    clusterNo += 1;
  };
  for (const b of blocks) {
    if (cluster.length && b.startMin >= clusterEnd) flush();
    let col = columnEnds.findIndex((end) => end <= b.startMin);
    if (col === -1) {
      col = columnEnds.length;
      columnEnds.push(0);
    }
    columnEnds[col] = visualEnd(b);
    b.col = col;
    cluster.push(b);
    clusterEnd = Math.max(clusterEnd, visualEnd(b));
  }
  flush();
  return blocks;
}

/** A "+N" chip standing in for events that would be too narrow to tap side by side. */
export interface MoreChip {
  startMin: number;
  col: number;
  cols: number;
  count: number;
}

/**
 * Keep side-by-side events tappable in a narrow day column: a run of overlapping events that needs more than
 * `maxCols` columns shows its first `maxCols - 1` and one "+N" chip (at the time of the first one left out)
 * that opens the whole day.
 */
export function capColumns(blocks: TimedBlock[], maxCols: number): { blocks: TimedBlock[]; more: MoreChip[] } {
  const limit = Math.max(1, Math.floor(maxCols));
  if (blocks.every((b) => b.cols <= limit)) return { blocks, more: [] };
  const shown: TimedBlock[] = [];
  const more: MoreChip[] = [];
  const byCluster = new Map<number, TimedBlock[]>();
  for (const b of blocks) byCluster.set(b.cluster, [...(byCluster.get(b.cluster) ?? []), b]);
  for (const group of byCluster.values()) {
    if (group[0].cols <= limit) {
      shown.push(...group);
      continue;
    }
    const keep = limit - 1;
    const left = group.filter((b) => b.col >= keep);
    for (const b of group) if (b.col < keep) shown.push({ ...b, cols: limit, wide: false });
    more.push({ startMin: Math.min(...left.map((b) => b.startMin)), col: keep, cols: limit, count: left.length });
  }
  return { blocks: shown, more };
}

/** Split days into rows of seven. */
export function weeksOf(days: Date[]): Date[][] {
  const weeks: Date[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

export const dayKeys = (days: Date[]): string[] => days.map(dayKey);
