import clsx from 'clsx';
import { Check } from 'lucide-react';
import type { ID } from '@homewick/shared';
import { useMemberMap } from '../../lib/hooks';
import { canPutOut, putOutText, useBinPutOut, type Collection } from './binsOut';

/**
 * "Put out" on the bin card for today's or tomorrow's collection; once someone has, "Put out by Sam" with Undo.
 * Shared by Today (`variant="home"`) and the wall display (`variant="wall"`, where `by` is null). Renders nothing
 * for a collection further away. `readOnly` (a display that is only for looking at) says who did it, with no button.
 */
export function PutOutControl({ collection, now, by, variant, readOnly = false, onError }: { collection: Collection; now: Date; by: ID | null; variant: 'home' | 'wall'; readOnly?: boolean; onError: (err: unknown, out: boolean) => void }) {
  const members = useMemberMap();
  const mutation = useBinPutOut(by);
  if (!canPutOut(collection.date, now) || (readOnly && !collection.putOut)) return null;

  const send = (out: boolean) => mutation.mutate({ date: collection.date, out }, { onError: (err) => onError(err, out) });
  const cls = variant === 'home' ? 'home-bins__out' : 'wd-bins__out';
  const putOut = collection.putOut;

  // One button that changes what it does, so keyboard and screen-reader users keep their place when it is pressed.
  const waiting = mutation.isPending;
  return (
    <p className={clsx(cls, putOut && 'is-done')}>
      {putOut && <Check key="tick" aria-hidden strokeWidth={3} />}
      <span key="who" role="status">
        {putOut ? putOutText(putOut, (id) => members.get(id)?.name) : ''}
      </span>
      {!readOnly && (
        <button
          key="press"
          type="button"
          className={putOut ? `${cls}-undo` : `${cls}-btn`}
          aria-label={putOut ? 'Undo: bins put out' : 'Mark the bins as put out'}
          aria-disabled={waiting}
          onClick={() => {
            if (!waiting) send(!putOut);
          }}
        >
          {putOut ? 'Undo' : 'Put out'}
        </button>
      )}
    </p>
  );
}
