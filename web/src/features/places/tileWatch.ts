/**
 * Notices when a map's tiles are not arriving, so the map can say so instead of staying blank.
 *
 * One tile that fails to load is normal and is ignored. The map counts as unavailable only when several tiles in a
 * row have failed and none loaded during the short settling time after a failure. As soon as any tile loads again,
 * the map is available again. It only listens to what the map already requests; it sends nothing itself.
 */
export interface TileWatchOptions {
  /** Called with true when the tiles look unavailable, and false when they are back. */
  onChange: (unavailable: boolean) => void;
  /** How long to wait after the first failure before deciding. */
  settleMs?: number;
  /** How many failed tiles, with none loaded, make the map unavailable. */
  failures?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface TileWatch {
  loaded(): void;
  failed(): void;
  unavailable(): boolean;
  stop(): void;
}

export const TILE_SETTLE_MS = 4000;
export const TILE_FAILURES = 3;

export function createTileWatch(options: TileWatchOptions): TileWatch {
  const settleMs = options.settleMs ?? TILE_SETTLE_MS;
  const failures = options.failures ?? TILE_FAILURES;
  const setTimer = options.setTimer ?? ((fn, ms) => window.setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => window.clearTimeout(id as number));
  let timer: unknown = null;
  /** Tiles that loaded during the settling time now running. */
  let okInWindow = 0;
  /** Failed tiles in a row, since the last one that loaded. Kept from one settling time to the next. */
  let streak = 0;
  let down = false;

  const set = (next: boolean) => {
    if (next === down) return;
    down = next;
    options.onChange(next);
  };

  return {
    loaded() {
      okInWindow++;
      streak = 0;
      set(false);
    },
    failed() {
      // A new settling time starts at the first failure. Tiles that loaded before it say nothing about the service
      // now, so only what loads from here on counts.
      if (timer === null && !down) okInWindow = 0;
      streak++;
      if (timer !== null || down) return;
      timer = setTimer(() => {
        timer = null;
        // Failures can arrive a few at a time, well apart, when the map service is slow to give up. So the run of
        // failures is carried over: it only starts again when a tile loads.
        if (okInWindow === 0 && streak >= failures) set(true);
      }, settleMs);
    },
    unavailable: () => down,
    stop() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      okInWindow = 0;
      streak = 0;
    },
  };
}
