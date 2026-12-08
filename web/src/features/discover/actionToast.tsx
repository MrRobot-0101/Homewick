import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * A toast with one action button ("View", "Undo"). The UI kit's `toast()` only
 * takes a message, so Discover keeps this small local one for the two places
 * that need an action. Plain messages still go through the kit.
 */
export interface ActionToastOptions {
  message: string;
  actionLabel: string;
  onAction: () => void;
  /** Milliseconds on screen. */
  duration?: number;
}

interface Current extends ActionToastOptions {
  id: number;
}

let nextId = 1;
let setCurrent: ((t: Current | null) => void) | null = null;

/** Show an action toast (replaces any one already showing). Returns a function that hides it. */
export function showActionToast(options: ActionToastOptions): () => void {
  const id = nextId++;
  setCurrent?.({ ...options, id });
  return () => hide(id);
}

let currentId = 0;
function hide(id: number) {
  if (currentId === id) setCurrent?.(null);
}

/** Mount once inside the Discover page. */
export function ActionToastHost() {
  const [item, setItem] = useState<Current | null>(null);

  useEffect(() => {
    setCurrent = (t) => {
      currentId = t?.id ?? 0;
      setItem(t);
    };
    return () => {
      setCurrent = null;
      currentId = 0;
    };
  }, []);

  useEffect(() => {
    if (!item) return;
    const timer = window.setTimeout(() => hide(item.id), item.duration ?? 5000);
    return () => window.clearTimeout(timer);
  }, [item]);

  if (!item) return null;
  return createPortal(
    <div className="dsc-toasts" role="status" aria-live="polite">
      <div className="dsc-toast" key={item.id}>
        <span className="dsc-toast__msg">{item.message}</span>
        <button
          type="button"
          className="dsc-toast__action"
          onClick={() => {
            hide(item.id);
            item.onAction();
          }}
        >
          {item.actionLabel}
        </button>
      </div>
    </div>,
    document.body,
  );
}
