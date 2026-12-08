import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { ChoreOccurrence, ID } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Modal } from '../../ui';
import { useToggleComplete } from './api';

export interface ChoreTicker {
  /** Whether the signed-in person may tick (or un-tick) this occurrence. */
  canTick(occ: ChoreOccurrence): boolean;
  /** Tick if undone, un-tick if done. Adults are asked who did an up-for-grabs chore. */
  toggle(occ: ChoreOccurrence): void;
  /** True for a moment after an occurrence is ticked, to play the celebration. */
  isCelebrating(occ: ChoreOccurrence): boolean;
  /** Render this once in the view: the "Who did it?" chooser. */
  chooser: ReactNode;
}

const CELEBRATE_MS = 1100;

/**
 * The one place the ticking rules live:
 * children tick their own and up-for-grabs chores (and undo only what they did);
 * adults tick for anyone, crediting the assignee, or whoever they pick for an up-for-grabs chore.
 */
export function useChoreTicker(): ChoreTicker {
  const { me, isAdult } = useAuth();
  const members = useMembers();
  const toggleComplete = useToggleComplete();
  const [asking, setAsking] = useState<ChoreOccurrence | null>(null);
  const [celebrating, setCelebrating] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  const meId = me?.id ?? null;

  const canTick = useCallback(
    (occ: ChoreOccurrence) => {
      if (isAdult) return true;
      if (!meId) return false;
      // Children can only undo what they ticked themselves (the server enforces this too).
      if (occ.done) return occ.doneBy === meId;
      return occ.assigneeId === null || occ.assigneeId === meId;
    },
    [isAdult, meId],
  );

  const celebrate = useCallback((id: string) => {
    setCelebrating((s) => new Set(s).add(id));
    window.clearTimeout(timers.current.get(id));
    timers.current.set(
      id,
      window.setTimeout(() => {
        timers.current.delete(id);
        setCelebrating((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        });
      }, CELEBRATE_MS),
    );
  }, []);

  const complete = useCallback(
    (occ: ChoreOccurrence, doer: ID | null) => {
      celebrate(occ.id);
      toggleComplete.mutate({ occ, done: true, memberId: doer && doer !== meId ? doer : undefined, actorId: meId });
    },
    [celebrate, toggleComplete, meId],
  );

  const toggle = useCallback(
    (occ: ChoreOccurrence) => {
      if (!canTick(occ)) return;
      if (occ.done) {
        toggleComplete.mutate({ occ, done: false, actorId: meId });
        return;
      }
      if (occ.assigneeId === null && isAdult && members.length > 1) {
        setAsking(occ);
        return;
      }
      complete(occ, occ.assigneeId);
    },
    [canTick, toggleComplete, meId, isAdult, members.length, complete],
  );

  const closeChooser = useCallback(() => setAsking(null), []);
  const ordered = meId ? [...members.filter((m) => m.id === meId), ...members.filter((m) => m.id !== meId)] : members;

  const chooser = (
    <Modal open={asking !== null} onClose={closeChooser} title="Who did it?" size="sm">
      {asking && (
        <>
          <p className="muted">
            {asking.icon} {asking.title} — the points go to whoever did it.
          </p>
          <div className="chores-who">
            {ordered.map((m) => (
              <button
                key={m.id}
                type="button"
                className="chores-who__item"
                style={{ '--member-color': m.color } as CSSProperties}
                onClick={() => {
                  setAsking(null);
                  complete(asking, m.id);
                }}
              >
                <Avatar member={m} size={48} />
                <span>{m.id === meId ? 'Me' : m.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  );

  const isCelebrating = useCallback((occ: ChoreOccurrence) => celebrating.has(occ.id), [celebrating]);

  return { canTick, toggle, isCelebrating, chooser };
}
