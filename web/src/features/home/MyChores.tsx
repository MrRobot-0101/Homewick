import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PartyPopper, Star } from 'lucide-react';
import clsx from 'clsx';
import type { ChoreOccurrence, IsoDate } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { isHeld, outbox } from '../../lib/outbox';
import { Avatar, Checkbox, toast, toastError } from '../../ui';
import { choreTickChange, lostRace } from '../chores/api';
import { settle, useRecentlyDone } from '../chores/settle';
import { HomeCard, SkeletonCard } from './parts';

/** Today's chores that are mine (or up for grabs), tick-off-able in place. */
export function MyChores({ today }: { today: IsoDate }) {
  const { me } = useAuth();
  const members = useMemberMap();
  const qc = useQueryClient();
  const key = ['chores', 'home', 'schedule', today];

  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<ChoreOccurrence[]>(`/api/chores/schedule${qs({ from: today, to: today })}`),
  });

  const toggle = useMutation({
    // Always says whose occurrence this is (a fixed chore shared by several people has one tick per person);
    // with no signal the tick is kept on the phone and sent later.
    mutationFn: ({ occ, done }: { occ: ChoreOccurrence; done: boolean }) => outbox.send<ChoreOccurrence>(choreTickChange(occ, done, { doneBy: me?.id ?? null })),
    onMutate: async ({ occ, done }) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ChoreOccurrence[]>(key);
      qc.setQueryData<ChoreOccurrence[]>(key, (list) =>
        list?.map((o) => (o.id === occ.id ? { ...o, done, doneBy: done ? (me?.id ?? null) : null, doneAt: done ? new Date().toISOString() : null } : o)),
      );
      return { previous };
    },
    onSuccess: (result, { done }) => {
      const lost = lostRace(result, done, me?.id ?? null, members);
      if (lost) toast(lost);
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      if (!isHeld(err)) toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });

  const mine = useMemo(() => (Array.isArray(q.data) ? q.data.filter((o) => o.date === today && (o.assigneeId === null || o.assigneeId === me?.id)) : []), [q.data, today, me?.id]);
  // A tick stays where it was for a few seconds (with Undo), then moves into the compact "Done" group below the open ones.
  const recent = useRecentlyDone(mine);

  if (q.isPending) return <SkeletonCard rows={2} titleWidth={110} />;
  // Chores unavailable: say nothing rather than alarm anyone.
  if (!Array.isArray(q.data)) return null;

  const { open, completed } = settle(mine, recent);
  const doneCount = mine.filter((o) => o.done).length;
  const earned = mine.filter((o) => o.done && o.doneBy === me?.id).reduce((sum, o) => sum + o.points, 0);
  const allDone = mine.length > 0 && doneCount === mine.length;
  // Only praise the person whose Today this is when they did some of it ("Finn did it" is not their win).
  const didSome = mine.some((o) => o.done && o.doneBy === me?.id);

  const row = (occ: ChoreOccurrence) => {
    const doer = occ.done && occ.doneBy && occ.doneBy !== me?.id ? members.get(occ.doneBy) : undefined;
    return (
      <li key={occ.id} className={clsx('home-chore', occ.done && 'is-done', doer && 'is-locked')}>
        <Checkbox
          checked={occ.done}
          // Someone else's tick is theirs to undo (from the Chores page).
          onChange={(done) => !doer && toggle.mutate({ occ, done })}
          label={
            <span className="home-chore__label">
              <span className="home-chore__icon" aria-hidden>
                {occ.icon}
              </span>
              <span className="home-chore__title">{occ.title}</span>
            </span>
          }
        />
        <span className="home-chore__aside">
          {doer ? (
            <span className="home-chore__doer">
              <Avatar member={doer} size={22} />
              <span>{doer.name} did it</span>
            </span>
          ) : (
            occ.assigneeId === null && !occ.done && <span className="home-chore__tag">Anyone</span>
          )}
          {occ.done && !doer && recent.has(occ.id) && (
            <button type="button" className="home-chore__undo" onClick={() => toggle.mutate({ occ, done: false })}>
              Undo
            </button>
          )}
          {occ.points > 0 && (
            <span className="home-chore__points tabular" title={`${occ.points} ${occ.points === 1 ? 'point' : 'points'}`}>
              <Star size={12} aria-hidden />
              {occ.points}
              <span className="sr-only"> {occ.points === 1 ? 'point' : 'points'}</span>
            </span>
          )}
        </span>
      </li>
    );
  };

  return (
    <HomeCard title="My chores" meta={mine.length > 0 ? `${doneCount} of ${mine.length} done` : undefined} link={{ to: '/chores', label: 'All chores' }} className="home-chores">
      {mine.length === 0 ? (
        <p className="home-quiet">
          <PartyPopper size={18} aria-hidden />
          <span>No chores for you today.</span>
        </p>
      ) : (
        <>
          <div className="home-chores__progress" role="progressbar" aria-label="Chores done today" aria-valuemin={0} aria-valuemax={mine.length} aria-valuenow={doneCount}>
            <span style={{ width: `${(doneCount / mine.length) * 100}%` }} />
          </div>
          {open.length > 0 && <ul className="home-chores__list">{open.map((occ) => row(occ))}</ul>}
          {completed.length > 0 && (
            <details className="home-chores__done">
              <summary>
                Done <span className="tabular">{completed.length}</span>
              </summary>
              <ul className="home-chores__list">{completed.map((occ) => row(occ))}</ul>
            </details>
          )}
          {(allDone || earned > 0) && (
            <p className={clsx('home-chores__cheer', allDone && 'is-complete')} aria-live="polite">
              {allDone && <PartyPopper size={16} aria-hidden />}
              <span>
                {allDone ? (didSome ? 'All done. Nice work' : 'All done for today') : 'Good going'}
                {earned > 0 && ` · ${earned} ${earned === 1 ? 'point' : 'points'} earned today`}
              </span>
            </p>
          )}
        </>
      )}
    </HomeCard>
  );
}
