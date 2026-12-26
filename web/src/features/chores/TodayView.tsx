import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { parseISO, subDays } from 'date-fns';
import { Clock3, PartyPopper } from 'lucide-react';
import clsx from 'clsx';
import type { ChoreOccurrence, ID, IsoDate, Member } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, LoadingBlock } from '../../ui';
import { useChoreList, useSchedule } from './api';
import { ChoreCard } from './ChoreCard';
import { LoadError } from './LoadError';
import { useChoreTicker } from './ticker';
import { settle, useRecentlyDone } from './settle';
import { iso, pastDayLabel, points } from './util';
import { isRefusal } from '../../lib/api';

/** "yesterday" in lower case, weekday names as they are. */
const fromDay = (date: IsoDate, today: IsoDate) => {
  const label = pastDayLabel(date, today);
  return label === 'Yesterday' ? 'yesterday' : label;
};

const OVERDUE_DAYS = 3;
/** Overdue chores shown before "Show more". */
const OVERDUE_PREVIEW = 3;

/** Progress ring: how much of today's rota is done. */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const r = 32;
  const circumference = 2 * Math.PI * r;
  const fraction = total ? done / total : 0;
  return (
    <div className={clsx('chores-ring', total > 0 && done === total && 'is-complete')} role="img" aria-label={`${done} of ${total} chores done today`}>
      <svg viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">
        <circle className="chores-ring__track" cx="40" cy="40" r={r} />
        {done > 0 && (
          <circle className="chores-ring__value" cx="40" cy="40" r={r} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - fraction)} transform="rotate(-90 40 40)" />
        )}
      </svg>
      <span className="chores-ring__label tabular" aria-hidden="true">
        {done}
        <small>/{total}</small>
      </span>
    </div>
  );
}

export function TodayView({ today }: { today: IsoDate }) {
  const { me, isAdult } = useAuth();
  const navigate = useNavigate();
  const members = useMembers();
  const memberMap = useMemberMap();
  const from = iso(subDays(parseISO(today), OVERDUE_DAYS));
  const schedule = useSchedule(from, today);
  const chores = useChoreList();
  const ticker = useChoreTicker();
  // Overdue chores ticked in this visit stay put (so they can be undone) instead of vanishing mid-celebration.
  const [caughtUp, setCaughtUp] = useState<ReadonlySet<string>>(new Set());
  const [showAllOverdue, setShowAllOverdue] = useState(false);

  const meId = me?.id ?? null;
  const data = schedule.data;
  // A tick keeps its place for a few seconds (with Undo), then moves into the compact "Done" group under the unfinished ones.
  const recent = useRecentlyDone(data);

  const groups = useMemo(() => {
    const all = data ?? [];
    const todays = all.filter((o) => o.date === today);
    const overdue = all
      .filter((o) => o.date < today && (!o.done || caughtUp.has(o.id)))
      // Children only see the overdue chores they can do something about.
      .filter((o) => isAdult || o.assigneeId === null || o.assigneeId === meId)
      .sort((a, b) => Number(b.assigneeId === meId) - Number(a.assigneeId === meId) || b.date.localeCompare(a.date));
    const mine = todays.filter((o) => o.assigneeId !== null && o.assigneeId === meId);
    const grabs = todays.filter((o) => o.assigneeId === null);
    const byPerson = new Map<ID, ChoreOccurrence[]>();
    for (const o of todays) {
      if (o.assigneeId === null || o.assigneeId === meId) continue;
      byPerson.set(o.assigneeId, [...(byPerson.get(o.assigneeId) ?? []), o]);
    }
    const order = new Map(members.map((m, i) => [m.id, i]));
    const others = [...byPerson.entries()]
      .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
      .map(([id, list]) => ({ id, member: memberMap.get(id) ?? null, list }));
    return { todays, overdue, mine, grabs, others };
  }, [data, today, caughtUp, isAdult, meId, members, memberMap]);

  if (schedule.isPending) return <LoadingBlock label="Fetching today's chores…" />;
  if (!data || isRefusal(schedule.error)) return <LoadError error={schedule.error} onRetry={() => schedule.refetch()} />;

  const { todays, overdue, mine, grabs, others } = groups;

  if (!todays.length && !overdue.length) {
    const noneAtAll = chores.data !== undefined && chores.data.length === 0;
    if (noneAtAll) {
      return (
        <EmptyState
          icon="🧹"
          title="No chores yet"
          body={isAdult ? undefined : 'Ask a grown-up to add some.'}
          action={
            isAdult ? (
              <Button variant="primary" onClick={() => navigate('/chores/manage?quick=1')}>
                Quick start
              </Button>
            ) : undefined
          }
        />
      );
    }
    return <EmptyState icon="🛋️" title="Nothing on the rota today" />;
  }

  const openOverdue = settle(overdue, recent).open.length;
  const total = todays.length;
  const done = todays.filter((o) => o.done).length;
  const allDone = total > 0 && done === total;
  const mineDone = mine.filter((o) => o.done).length;
  // Their own chores from earlier days that are still waiting: "all ticked off" would not be true.
  const myLeftFromEarlier = overdue.filter((o) => o.assigneeId === meId && !o.done).length;
  const leftFromEarlier = `${myLeftFromEarlier} left from earlier.`;
  const earned = [...todays, ...overdue].filter((o) => o.done && o.doneBy === meId && (o.date === today || caughtUp.has(o.id))).reduce((sum, o) => sum + o.points, 0);

  const toggle = (occ: ChoreOccurrence) => {
    if (occ.date < today && !occ.done) setCaughtUp((s) => new Set(s).add(occ.id));
    ticker.toggle(occ);
  };

  const card = (occ: ChoreOccurrence, extra?: { assignee?: Member | null; overdue?: boolean }) => (
    <ChoreCard
      key={occ.id}
      occ={occ}
      canTick={ticker.canTick(occ)}
      lockedReason={occ.assigneeId && occ.assigneeId !== meId ? `This is ${memberMap.get(occ.assigneeId)?.name ?? 'someone else'}’s job` : undefined}
      celebrate={ticker.isCelebrating(occ)}
      onToggle={() => toggle(occ)}
      doneBy={occ.doneBy && occ.doneBy !== occ.assigneeId ? memberMap.get(occ.doneBy) : undefined}
      overdue={extra?.overdue}
      assignee={extra?.assignee}
      onUndo={occ.done && recent.has(occ.id) && ticker.canTick(occ) ? () => toggle(occ) : undefined}
      note={
        extra?.overdue ? (
          <>
            <Clock3 size={13} aria-hidden="true" /> From {fromDay(occ.date, today)}
          </>
        ) : undefined
      }
    />
  );

  /** Unfinished chores as cards, then the finished ones in a compact group. `limit` only trims the unfinished ones. */
  const settled = (list: ChoreOccurrence[], extra: (o: ChoreOccurrence) => { assignee?: Member | null; overdue?: boolean } | undefined, limit?: number) => {
    const { open, completed } = settle(list, recent);
    return (
      <>
        {open.length > 0 && <ul className="chores-cards">{open.slice(0, limit).map((o) => card(o, extra(o)))}</ul>}
        {completed.length > 0 && (
          <details className="chores-done">
            <summary>
              Done <span className="tabular">{completed.length}</span>
            </summary>
            <ul className="chores-cards chores-cards--compact">{completed.map((o) => card(o, extra(o)))}</ul>
          </details>
        )}
      </>
    );
  };

  let headline: string;
  let detail: string;
  if (!total) {
    headline = 'Nothing new today';
    detail = 'Just a little catching up to do.';
  } else if (allDone) {
    headline = 'All done for today';
    detail = earned > 0 ? `Lovely work — you earned ${points(earned)}.` : 'Lovely work, everyone.';
    if (myLeftFromEarlier) detail += ` ${leftFromEarlier}`;
  } else {
    headline = `${done} of ${total} done today`;
    if (mine.length && mineDone === mine.length && myLeftFromEarlier) detail = `Today’s are done — ${leftFromEarlier.toLowerCase()}`;
    else if (mine.length && mineDone === mine.length) detail = earned > 0 ? `Yours are all ticked off — ${points(earned)} earned.` : 'Yours are all ticked off.';
    else if (mine.length) detail = `You have ${mine.length - mineDone} left${earned > 0 ? ` · ${points(earned)} earned so far` : ''}.`;
    else if (grabs.some((o) => !o.done)) detail = 'Nothing has your name on it. Grab one for bonus points.';
    else detail = 'Nothing has your name on it today.';
  }

  return (
    <div className="chores-today">
      <section className={clsx('chores-progress', allDone && 'is-complete')} aria-live="polite">
        {total > 0 && <ProgressRing done={done} total={total} />}
        <div className="chores-progress__text">
          <h2>
            {headline}
            {allDone && <PartyPopper size={22} className="chores-progress__party" aria-hidden="true" />}
          </h2>
          <p className="muted">{detail}</p>
        </div>
      </section>

      <div className={clsx('chores-today__cols', others.length > 0 && 'has-others')}>
        <div className="chores-today__col">
          {mine.length > 0 && (
            <section className="chores-group" aria-labelledby="chores-mine-title">
              <header className="chores-group__head">
                <Avatar member={me} size={28} />
                <h3 id="chores-mine-title">Yours</h3>
                <span className="chores-group__count tabular">
                  {mineDone} of {mine.length}
                </span>
              </header>
              {settled(mine, () => undefined)}
            </section>
          )}

          {grabs.length > 0 && (
            <section className="chores-group" aria-labelledby="chores-grabs-title">
              <header className="chores-group__head">
                <Avatar member={null} size={28} />
                <h3 id="chores-grabs-title">Up for grabs</h3>
                <span className="chores-group__count">{isAdult ? 'points to whoever does it' : 'do one for extra points'}</span>
              </header>
              {settled(grabs, () => undefined)}
            </section>
          )}
          {overdue.length > 0 && (
            <section className="chores-group chores-group--overdue" aria-labelledby="chores-overdue-title">
              <header className="chores-group__head">
                <h3 id="chores-overdue-title">Still to do</h3>
                <span className="chores-group__count">from the last {OVERDUE_DAYS} days</span>
              </header>
              {settled(
                overdue,
                (o) => ({ overdue: true, assignee: o.assigneeId === meId ? undefined : o.assigneeId ? (memberMap.get(o.assigneeId) ?? null) : null }),
                showAllOverdue ? undefined : OVERDUE_PREVIEW,
              )}
              {openOverdue > OVERDUE_PREVIEW && (
                <Button variant="ghost" block onClick={() => setShowAllOverdue((v) => !v)} aria-expanded={showAllOverdue}>
                  {showAllOverdue ? 'Show fewer' : `Show ${openOverdue - OVERDUE_PREVIEW} more`}
                </Button>
              )}
            </section>
          )}
        </div>

        {others.length > 0 && (
          <div className="chores-today__col">
            <section className="chores-group" aria-labelledby="chores-others-title">
              <header className="chores-group__head">
                <h3 id="chores-others-title">Everyone else</h3>
              </header>
              {others.map(({ id, member, list }) => (
                <div key={id} className="chores-person">
                  <div className="chores-person__head">
                    <Avatar member={member} size={28} />
                    <strong>{member?.name ?? 'Someone'}</strong>
                    <span className="chores-group__count tabular">
                      {list.filter((o) => o.done).length} of {list.length}
                    </span>
                  </div>
                  {settled(list, () => undefined)}
                </div>
              ))}
            </section>
          </div>
        )}
      </div>

      {ticker.chooser}
    </div>
  );
}
