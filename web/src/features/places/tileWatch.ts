/**
 * Notices when a map's tiles are not arriving, so the map can say so instead of staying blank.
 *
 * One tile that fails to load is normal and is ignored. The map counts as unavailable only when, over a short
 * settling time after the first failure, several tiles failed and none loaded in that time. As soon as any tile loads
 * again, the map is available again. It only listens to what the map already requests; it sends nothing itself.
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
  let ok = 0;
  let bad = 0;
  let down = false;

  const set = (next: boolean) => {
    if (next === down) return;
    down = next;
    options.onChange(next);
  };
  const reset = () => {
    ok = 0;
    bad = 0;
    timer = null;
  };

  return {
    loaded() {
      ok++;
      set(false);
    },
    failed() {
      if (timer === null && !down) {
        // A new settling window starts here. Tiles that loaded before it say nothing about the service now, so only
        // what happens inside the window is counted.
        ok = 0;
        bad = 0;
      }
      bad++;
      if (timer !== null || down) return;
      timer = setTimer(() => {
        if (ok === 0 && bad >= failures) set(true);
        reset();
      }, settleMs);
    },
    unavailable: () => down,
    stop() {
      if (timer !== null) clearTimer(timer);
      reset();
    },
  };
}
