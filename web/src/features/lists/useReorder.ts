import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * Drag-to-reorder within one group of rows, using pointer events only (mouse, pen and touch).
 *
 * Markup contract: every sortable row is an element with `data-reorder-id`, all rows of a group
 * share the same parent, and the drag handle (which must have `touch-action: none`) sits inside the row.
 * While dragging, rows are moved with transforms only; the real order changes once, on drop, through
 * `onMove`. The transforms are cleared in a layout effect when `orderSignature` changes, so the new
 * order paints without a flicker.
 */
export interface ReorderHandlers {
  onPointerDown(e: ReactPointerEvent<HTMLElement>): void;
  onKeyDown(e: ReactKeyboardEvent<HTMLElement>): void;
}

interface DragState {
  pointerId: number;
  handle: HTMLElement;
  row: HTMLElement;
  group: HTMLElement;
  rows: HTMLElement[];
  tops: number[];
  heights: number[];
  index: number;
  target: number;
  startY: number;
  startScroll: number;
  lastY: number;
  raf: number;
  cleanup(): void;
}

const EDGE = 72; // px from the top/bottom of the viewport where auto-scroll kicks in

export function useReorder(orderSignature: string, onMove: (id: string, groupIds: string[], from: number, to: number) => void): { handlers: ReorderHandlers; cancel(): void } {
  const drag = useRef<DragState | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>();
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  /** A finished drag whose transforms stay in place until React has committed the new order. */
  const pendingClear = useRef<DragState | null>(null);

  // Rows only transition while their group is `.is-reordering`, so removing it makes this instant.
  const clearStyles = useCallback((d: DragState) => {
    d.group.classList.remove('is-reordering');
    d.row.classList.remove('is-dragging');
    for (const r of d.rows) r.style.transform = '';
  }, []);

  const finish = useCallback(
    (commit: boolean) => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      cancelAnimationFrame(d.raf);
      d.cleanup();
      document.documentElement.classList.remove('lists-dragging');
      if (commit && d.target !== d.index) {
        const ids = d.rows.map((r) => r.dataset.reorderId!);
        pendingClear.current = d;
        onMoveRef.current(ids[d.index], ids, d.index, d.target);
        // Normally the layout effect below clears the transforms as the new order commits; this is the safety net.
        settleTimer.current = setTimeout(() => {
          if (pendingClear.current === d) {
            pendingClear.current = null;
            clearStyles(d);
          }
        }, 400);
      } else {
        clearStyles(d);
      }
    },
    [clearStyles],
  );

  useLayoutEffect(() => {
    // The rendered order changed: drop any transforms left from a finished drag, and abandon a live one
    // (its measurements are stale — someone else just changed the list).
    if (pendingClear.current) {
      clearTimeout(settleTimer.current);
      clearStyles(pendingClear.current);
      pendingClear.current = null;
    }
    if (drag.current) finish(false);
  }, [orderSignature, clearStyles, finish]);

  useEffect(
    () => () => {
      clearTimeout(settleTimer.current);
      if (drag.current) finish(false);
    },
    [finish],
  );

  const update = useCallback(() => {
    const d = drag.current;
    if (!d) return;
    const last = d.rows.length - 1;
    let dy = d.lastY - d.startY + (window.scrollY - d.startScroll);
    dy = Math.max(d.tops[0] - d.tops[d.index], Math.min(dy, d.tops[last] + d.heights[last] - (d.tops[d.index] + d.heights[d.index])));
    // A row changes places once the dragged row's leading edge passes its midpoint — reachable
    // even at the ends of the group, whatever the row heights.
    const top = d.tops[d.index] + dy;
    const bottom = top + d.heights[d.index];
    let target = d.index;
    for (let j = 0; j < d.index; j++) {
      if (top < d.tops[j] + d.heights[j] / 2) {
        target = j;
        break;
      }
    }
    for (let j = last; j > d.index; j--) {
      if (bottom > d.tops[j] + d.heights[j] / 2) {
        target = j;
        break;
      }
    }
    d.target = target;
    const h = d.heights[d.index];
    d.rows.forEach((r, j) => {
      if (j === d.index) r.style.transform = `translate3d(0, ${dy}px, 0)`;
      else if (j >= target && j < d.index) r.style.transform = `translate3d(0, ${h}px, 0)`;
      else if (j <= target && j > d.index) r.style.transform = `translate3d(0, ${-h}px, 0)`;
      else r.style.transform = '';
    });
  }, []);

  const tick = useCallback(() => {
    const d = drag.current;
    if (!d) return;
    const y = d.lastY;
    const speed = y < EDGE ? -Math.ceil((EDGE - y) / 5) : y > window.innerHeight - EDGE ? Math.ceil((y - (window.innerHeight - EDGE)) / 5) : 0;
    if (speed) {
      window.scrollBy(0, speed);
      update();
    }
    d.raf = requestAnimationFrame(tick);
  }, [update]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (drag.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const handle = e.currentTarget;
      const row = handle.closest<HTMLElement>('[data-reorder-id]');
      const group = row?.parentElement;
      if (!row || !group) return;
      const rows = Array.from(group.children).filter((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.reorderId !== undefined);
      const index = rows.indexOf(row);
      if (index < 0 || rows.length < 2) return;
      e.preventDefault();
      if (pendingClear.current) {
        clearTimeout(settleTimer.current);
        clearStyles(pendingClear.current);
        pendingClear.current = null;
      }
      const rects = rows.map((r) => r.getBoundingClientRect());
      const onMovePtr = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId || !drag.current) return;
        drag.current.lastY = ev.clientY;
        update();
      };
      const onUp = (ev: PointerEvent) => ev.pointerId === e.pointerId && finish(true);
      const onCancel = (ev: PointerEvent) => ev.pointerId === e.pointerId && finish(false);
      const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && finish(false);
      handle.addEventListener('pointermove', onMovePtr);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onCancel);
      handle.addEventListener('lostpointercapture', onCancel);
      document.addEventListener('keydown', onKey);
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best-effort */
      }
      drag.current = {
        pointerId: e.pointerId,
        handle,
        row,
        group,
        rows,
        tops: rects.map((r) => r.top + window.scrollY),
        heights: rects.map((r) => r.height),
        index,
        target: index,
        startY: e.clientY,
        startScroll: window.scrollY,
        lastY: e.clientY,
        raf: 0,
        cleanup() {
          handle.removeEventListener('pointermove', onMovePtr);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onCancel);
          handle.removeEventListener('lostpointercapture', onCancel);
          document.removeEventListener('keydown', onKey);
          try {
            handle.releasePointerCapture(e.pointerId);
          } catch {
            /* already released */
          }
        },
      };
      row.classList.add('is-dragging');
      group.classList.add('is-reordering');
      document.documentElement.classList.add('lists-dragging');
      drag.current.raf = requestAnimationFrame(tick);
    },
    [clearStyles, finish, tick, update],
  );

  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const row = e.currentTarget.closest<HTMLElement>('[data-reorder-id]');
    const group = row?.parentElement;
    if (!row || !group) return;
    const rows = Array.from(group.children).filter((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.reorderId !== undefined);
    const from = rows.indexOf(row);
    const to = from + (e.key === 'ArrowUp' ? -1 : 1);
    if (from < 0 || to < 0 || to >= rows.length) return;
    e.preventDefault();
    const ids = rows.map((r) => r.dataset.reorderId!);
    const handle = e.currentTarget;
    onMoveRef.current(ids[from], ids, from, to);
    // Moving the row in the DOM can drop focus; hand it back so the arrow keys keep working.
    setTimeout(() => handle.isConnected && handle.focus(), 80);
  }, []);

  const handlers = useMemo(() => ({ onPointerDown, onKeyDown }), [onPointerDown, onKeyDown]);
  return { handlers, cancel: () => finish(false) };
}
