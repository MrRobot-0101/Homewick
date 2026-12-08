/**
 * A list people can put in order three ways: drag the handle (mouse or finger), press the arrow keys on the
 * handle (Home and End go to the top and bottom), or use the "Move up" and "Move down" buttons. Every move is
 * read out to screen readers. Used by the Today card editor and the wall layout editor.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { IconButton } from '../../ui';
import './dashboards.css';

export interface ReorderItem {
  id: string;
  /** Plain name, for the buttons and announcements ("Move Bins up"). */
  label: string;
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

export function ReorderList<T extends ReorderItem>({
  items,
  onReorder,
  renderItem,
  label,
  numbered = true,
}: {
  items: T[];
  /** The whole list in its new order. */
  onReorder: (next: T[]) => void;
  /** The rest of the row: switches, size choices and so on. */
  renderItem: (item: T, index: number) => ReactNode;
  /** What the list is, for screen readers ("Cards on your Today page"). */
  label: string;
  numbered?: boolean;
}) {
  const hintId = useId();
  const [announcement, setAnnouncement] = useState('');
  const [dragging, setDragging] = useState<{ id: string; order: T[] } | null>(null);
  /*
   * The order just chosen, until the list we are given catches up (saving takes a moment, and someone pressing
   * an arrow key several times in a row must move from where the item is now, not from where it was).
   */
  const [pending, setPending] = useState<{ ids: string[]; at: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const focusAfter = useRef<string | null>(null);
  const itemsKey = items.map((x) => x.id).join('\n');
  const byId = new Map(items.map((x) => [x.id, x]));
  const current: T[] = pending ? [...pending.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])), ...items.filter((x) => !pending.ids.includes(x.id))] : items;
  const shown = dragging?.order ?? current;

  useEffect(() => {
    // Caught up (or nothing has been moved here for a while, so take what we are given).
    setPending((p) => (p && (p.ids.join('\n') === itemsKey || Date.now() - p.at > 1500) ? null : p));
  }, [itemsKey]);

  // Keep focus on the handle that was moved (React re-creates nothing, but the row changes place).
  useEffect(() => {
    if (!focusAfter.current) return;
    const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-handle="${CSS.escape(focusAfter.current)}"]`);
    el?.focus();
    focusAfter.current = null;
  });

  const commit = (from: number, to: number, keepFocus: boolean) => {
    if (to < 0 || to >= current.length || from === to || from < 0) return;
    const item = current[from]!;
    if (keepFocus) focusAfter.current = item.id;
    const next = moveItem(current, from, to);
    setPending({ ids: next.map((x) => x.id), at: Date.now() });
    onReorder(next);
    setAnnouncement(`${item.label} moved to position ${to + 1} of ${current.length}`);
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const to = e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowDown' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? current.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    commit(index, to, true);
  };

  /* Dragging: the row takes the place among the other rows that the pointer is over; the order is saved on release. */
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, item: T) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging({ id: item.id, order: current });
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!dragging || !listRef.current) return;
    const others = [...listRef.current.querySelectorAll<HTMLElement>(':scope > li')].filter((row) => row.dataset.id !== dragging.id);
    // Its new place: after every other row whose middle is above the pointer.
    const to = others.filter((row) => {
      const r = row.getBoundingClientRect();
      return r.top + r.height / 2 < e.clientY;
    }).length;
    const from = dragging.order.findIndex((x) => x.id === dragging.id);
    if (to !== from) setDragging({ id: dragging.id, order: moveItem(dragging.order, from, to) });
  };
  const onPointerUp = () => {
    if (!dragging) return;
    const from = current.findIndex((x) => x.id === dragging.id);
    const to = dragging.order.findIndex((x) => x.id === dragging.id);
    setDragging(null);
    commit(from, to, false);
  };

  return (
    <>
      <ol ref={listRef} className="dash-list" aria-label={label}>
        {shown.map((item, i) => (
          <li key={item.id} data-id={item.id} className={clsx('dash-row', dragging?.id === item.id && 'is-dragging')}>
            <button
              type="button"
              className="dash-row__handle"
              data-handle={item.id}
              aria-label={`Reorder ${item.label}, position ${i + 1} of ${shown.length}`}
              aria-describedby={hintId}
              onKeyDown={(e) => onKey(e, i)}
              onPointerDown={(e) => onPointerDown(e, item)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => setDragging(null)}
            >
              <GripVertical size={18} aria-hidden />
              {numbered && <span className="dash-row__pos tabular">{i + 1}</span>}
            </button>
            <div className="dash-row__body">{renderItem(item, i)}</div>
            <div className="dash-row__move">
              <IconButton label={`Move ${item.label} up`} disabled={i === 0 || Boolean(dragging)} onClick={() => commit(i, i - 1, false)}>
                <ArrowUp size={18} />
              </IconButton>
              <IconButton label={`Move ${item.label} down`} disabled={i === shown.length - 1 || Boolean(dragging)} onClick={() => commit(i, i + 1, false)}>
                <ArrowDown size={18} />
              </IconButton>
            </div>
          </li>
        ))}
      </ol>
      <span id={hintId} className="sr-only">
        Drag, or press the up and down arrow keys, to move it.
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}

/** A small choice of sizes, as a row of buttons (a radio group). */
export function SizePicker<S extends string>({ value, options, onChange, label }: { value: S; options: { value: S; label: string }[]; onChange: (v: S) => void; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = options.findIndex((o) => o.value === value);
  const pick = (i: number) => {
    const o = options[(i + options.length) % options.length]!;
    onChange(o.value);
    refs.current[(i + options.length) % options.length]?.focus();
  };
  return (
    <div className="dash-size" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value || (index === -1 && i === 0) ? 0 : -1}
          className={clsx('dash-size__opt', o.value === value && 'is-on')}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              pick(i + 1);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              pick(i - 1);
            }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
