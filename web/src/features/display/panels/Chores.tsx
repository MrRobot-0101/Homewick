import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, Users } from 'lucide-react';
import clsx from 'clsx';
import type { ChoreOccurrence, ID, IsoDate, Member } from '@homewick/shared';
import { useMembers, useSettings } from '../../../lib/hooks';
import { useChoreToggle } from '../data';
import { useFitSteps } from '../fit';
import { showNotice, useDisplay } from '../kiosk';
import { Face, Panel } from './Panel';

const ANYONE = '__anyone__';

/** How long a chore that was just ticked (or un-ticked) is guaranteed to stay on screen. */
const LINGER_MS = 8000;

interface Group {
  key: string;
  member: Member | null;
  chores: ChoreOccurrence[];
}

/** Stable identity for an occurrence: a fixed chore shared by several people has one per assignee. */
const occKey = (o: ChoreOccurrence): string => `${o.id}|${o.assigneeId ?? ''}`;

/** Full-screen "who did it?" for chores that belong to anyone — big faces, easy to hit from a step away. */
function WhoChooser({ occ, members, onPick, onClose }: { occ: ChoreOccurrence; members: Member[]; onPick: (id: ID) => void; onClose: () => void }) {
  const { host } = useDisplay();
  useEffect(() => {
    const timer = window.setTimeout(onClose, 25_000);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  if (!host) return null;
  return createPortal(
    <div className="wd-who" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wd-who__card" role="dialog" aria-modal="true" aria-label="Who did it?">
        <p className="wd-who__chore">
          <span aria-hidden>{occ.icon}</span> {occ.title}
        </p>
        <h2 className="wd-who__title">Who did it?</h2>
        <div className="wd-who__people">
          {members.map((m) => (
            <button type="button" key={m.id} className="wd-who__person" style={{ '--m': m.color } as CSSProperties} onClick={() => onPick(m.id)}>
              <Face member={m} size={12} />
              <span>{m.name}</span>
            </button>
          ))}
        </div>
        <button type="button" className="wd-who__cancel" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>,
    host,
  );
}

/** Today's chores by person. Tap to tick; tap again to undo. */
export function ChoresPanel({ day, chores }: { day: IsoDate; chores: ChoreOccurrence[] }) {
  const members = useMembers();
  const toggle = useChoreToggle(day);
  const lookOnly = useSettings()?.display.lookOnly === true;
  const [asking, setAsking] = useState<ChoreOccurrence | null>(null);

  const memberMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  // Flatten in a stable order (people in family order, "anyone" last) so rows never jump about under a finger.
  const ordered = useMemo(() => {
    const rank = new Map(members.map((m, i) => [m.id, i]));
    const pos = (o: ChoreOccurrence) => (o.assigneeId && rank.has(o.assigneeId) ? rank.get(o.assigneeId)! : members.length);
    return [...chores].sort((a, b) => pos(a) - pos(b) || a.title.localeCompare(b.title) || occKey(a).localeCompare(occKey(b)));
  }, [chores, members]);

  // Chores ticked a moment ago stay put for a while (so a slip of the finger can be undone) before they may fold away.
  const [recent, setRecent] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Map<string, number>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);
  const hold = (key: string) => {
    setRecent((prev) => new Set(prev).add(key));
    window.clearTimeout(timers.current.get(key));
    timers.current.set(
      key,
      window.setTimeout(() => {
        timers.current.delete(key);
        setRecent((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }, LINGER_MS),
    );
  };

  /*
   * Fitting: show everything if it fits. When it doesn't, finished chores fold
   * away first (the header still counts them), and only then are outstanding
   * ones cut, with "+N more".
   */
  const doneCount = chores.filter((c) => c.done).length;
  const maxStep = Math.min(30, Math.max(0, ordered.length - 1));
  const { ref, step } = useFitSteps<HTMLDivElement>(maxStep, `${day}|${ordered.length}|${doneCount}|${recent.size}`);
  const { visible, hiddenOpen } = useMemo(() => {
    const foldable: number[] = [];
    const rest: number[] = [];
    ordered.forEach((o, i) => (o.done && !recent.has(occKey(o)) ? foldable : rest).push(i));
    const hideOrder = [...foldable.reverse(), ...rest.reverse()];
    const hide = new Set(hideOrder.slice(0, step));
    return {
      visible: ordered.filter((_, i) => !hide.has(i)),
      hiddenOpen: ordered.filter((o, i) => hide.has(i) && !o.done).length,
    };
  }, [ordered, recent, step]);

  const groups = useMemo(() => {
    const out: Group[] = [];
    for (const occ of visible) {
      const member = occ.assigneeId ? (memberMap.get(occ.assigneeId) ?? null) : null;
      const key = member ? member.id : ANYONE;
      const last = out[out.length - 1];
      if (last && last.key === key) last.chores.push(occ);
      else out.push({ key, member, chores: [occ] });
    }
    return out;
  }, [visible, memberMap]);

  const allDone = chores.length > 0 && doneCount === chores.length;

  const send = (occ: ChoreOccurrence, done: boolean, memberId: ID | null) => {
    hold(occKey(occ));
    toggle.mutate({ occ, done, memberId }, { onError: () => showNotice(done ? 'Couldn’t tick that off — try again in a moment' : 'Couldn’t undo that — try again in a moment') });
  };

  const onTap = (occ: ChoreOccurrence) => {
    if (occ.done) send(occ, false, null);
    else if (occ.assigneeId) send(occ, true, occ.assigneeId);
    else if (members.length === 1) send(occ, true, members[0]!.id);
    else setAsking(occ);
  };

  return (
    <Panel
      name="chores"
      title="Chores"
      meta={
        allDone ? (
          <span className="wd-chores__alldone">
            <Check aria-hidden /> All done
          </span>
        ) : (
          `${doneCount} of ${chores.length} done`
        )
      }
    >
      <div className="wd-chores" ref={ref}>
        {groups.map((g) => (
          <div className="wd-chores__person" key={g.key} style={{ '--m': g.member?.color ?? 'var(--text-3)' } as CSSProperties}>
            <div className="wd-chores__who">
              {g.member ? (
                <Face member={g.member} size={4.6} />
              ) : (
                <span className="wd-chores__anyone">
                  <Users aria-hidden />
                </span>
              )}
              <span className="wd-chores__name">{g.member?.name ?? 'Anyone'}</span>
            </div>
            <ul className="wd-chores__list">
              {g.chores.map((occ) => {
                const doer = !g.member && occ.done && occ.doneBy ? memberMap.get(occ.doneBy) : undefined;
                const content = (
                  <>
                    <span className="wd-chore__tick">{occ.done && <Check aria-hidden strokeWidth={3} />}</span>
                    <span className="wd-chore__icon" aria-hidden>
                      {occ.icon}
                    </span>
                    <span className="wd-chore__title">{occ.title}</span>
                    {doer && <Face member={doer} size={3.2} />}
                  </>
                );
                return (
                  <li key={occKey(occ)}>
                    {lookOnly ? (
                      <span className={clsx('wd-chore', 'is-static', occ.done && 'is-done')}>{content}</span>
                    ) : (
                      <button type="button" className={clsx('wd-chore', occ.done && 'is-done')} aria-pressed={occ.done} onClick={() => onTap(occ)}>
                        {content}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {hiddenOpen > 0 && <p className="wd-more wd-chores__more">+{hiddenOpen} more</p>}
      </div>
      {asking && (
        <WhoChooser
          occ={asking}
          members={members}
          onClose={() => setAsking(null)}
          onPick={(id) => {
            send(asking, true, id);
            setAsking(null);
          }}
        />
      )}
    </Panel>
  );
}
