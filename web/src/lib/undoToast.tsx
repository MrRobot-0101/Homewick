import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { queryClient } from './queryClient';
import './undoToast.css';
import { pathId } from './apiPath';

/**
 * "Event deleted · Undo": a short message with one Undo button, for deletes that went to Recently deleted.
 * Undo puts the thing back through Recently deleted (`trashId` from the delete's answer). The UI kit's
 * `toast()` takes only a message, so this small one lives here; mount `<UndoToastHost />` once on a page.
 */
interface Current {
  id: number;
  message: string;
  trashId: string;
  /** Query keys to refresh once it is back. */
  refresh: ReadonlyArray<readonly unknown[]>;
}

let nextId = 1;
let show: ((t: Current | null) => void) | null = null;

export function showUndoToast(message: string, trashId: string | null | undefined, refresh: ReadonlyArray<readonly unknown[]>): void {
  if (!trashId || !show) return;
  show({ id: nextId++, message, trashId, refresh });
}

export function UndoToastHost() {
  const [item, setItem] = useState<Current | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  useEffect(() => {
    show = (t) => {
      setState('idle');
      setItem(t);
    };
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (!item || state === 'busy') return;
    const timer = window.setTimeout(() => setItem((cur) => (cur?.id === item.id ? null : cur)), state === 'failed' ? 6000 : 8000);
    return () => window.clearTimeout(timer);
  }, [item, state]);

  if (!item) return null;
  const undo = async () => {
    setState('busy');
    try {
      await api.post(`/api/trash/${pathId(item.trashId)}/restore`);
      for (const key of [...item.refresh, ['trash']]) void queryClient.invalidateQueries({ queryKey: key });
      setItem(null);
    } catch {
      setState('failed');
    }
  };
  return createPortal(
    <div className="undo-toast" role="status" aria-live="polite">
      <span className="undo-toast__msg">{state === 'failed' ? 'Couldn’t put it back. Try Settings → Recently deleted.' : item.message}</span>
      {state !== 'failed' && (
        <button type="button" className="undo-toast__action" disabled={state === 'busy'} onClick={() => void undo()}>
          Undo
        </button>
      )}
    </div>,
    document.body,
  );
}
