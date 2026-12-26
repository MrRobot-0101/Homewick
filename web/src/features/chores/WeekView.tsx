import { useMemo, useState, type CSSProperties } from 'react';
import { addDays, addWeeks, format, isSameMonth, isSameYear, parseISO, startOfWeek, subDays } from 'date-fns';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import clsx from 'clsx';
import { CHORE_ADULT_LOOKBACK_DAYS, CHORE_CHILD_LOOKBACK_DAYS, type ChoreOccurrence, type ID, type IsoDate, type Member } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers, useSettings } from '../../lib/hooks';
import { Avatar, Button, IconButton, LoadingBlock } from '../../ui';
import { useSchedule } from './api';
import { Burst, PointsPill, TickButton } from './ChoreCard';
import { LoadError } from './LoadError';
import { useChoreTicker, type ChoreTicker } from './ticker';
import { iso, useMediaQuery } from './util';
import { isRefusal } from '../../lib/api';

function rangeLabel(start: Date, end: Date): string {
  if (!isSameYear(start, end)) return `${format(start, 'd MMM yyyy')} – ${format(end, 'd MMM yyyy')}`;
  if (!isSameMonth(start, end)) return `${format(start, 'd MMM')} – ${format(end, 'd MMM yyyy')}`;
  return `${format(start, 'd')} – ${format(end, 'd MMMM yyyy')}`;
}

/** One chore in a rota cell. A button when it can be ticked from here (today or a little earlier), plain otherwise. */
function RotaChip({ occ, today, oldest, ticker }: { occ: ChoreOccurrence; today: IsoDate; oldest: IsoDate; ticker: ChoreTicker }) {
  const tickable = occ.date <= today && occ.date >= oldest && ticker.canTick(occ);
  const celebrate = ticker.isCelebrating(occ);
  const content = (
    <>
      <span className="chores-chip__icon" aria-hidden="true">
        {occ.icon}
      </span>
      <span className="chores-chip__title">{occ.title}</span>
      {occ.done && (
        <span className="chores-chip__check" aria-hidden="true">
          <Check size={11} strokeWidth={4} />
        </span>
      )}
      {celebrate && <Burst points={occ.points} />}
    </>
  );
  const className = clsx('chores-chip', occ.done && 'is-done', occ.date < today && !occ.done && 'is-missed', celebrate && 'is-celebrating');
  if (!tickable) {
    return (
      <span className={className} title={`${occ.title}${occ.done ? ' — done' : ''}`}>
        {content}
        {occ.done && <span className="sr-only">done</span>}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={clsx(className, 'chores-chip--button')}
      aria-pressed={occ.done}
      aria-label={occ.done ? `${occ.title}: done. Tap to undo` : `Mark ${occ.title} as done`}
      title={occ.done ? `${occ.title} — done. Tap to undo` : `Mark ${occ.title} as done`}
      onClick={() => ticker.toggle(occ)}
    >
      {content}
    </button>
  );
}

interface Row {
  key: string;
  member: Member | null;
  label: string;
}

export function WeekView({ today }: { today: IsoDate }) {
  const { me, isAdult } = useAuth();
  // The server changes nothing older than this, so older days are only for looking at.
  const oldest = iso(subDays(parseISO(today), isAdult ? CHORE_ADULT_LOOKBACK_DAYS : CHORE_CHILD_LOOKBACK_DAYS));
  const members = useMembers();
  const memberMap = useMemberMap();
  const weekStartsOn = useSettings()?.weekStartsOn ?? 1;
  const [offset, setOffset] = useState(0);
  // Narrow layout: days already gone start folded away so today is near the top. Tapping a day header flips it.
  const [flipped, setFlipped] = useState<ReadonlySet<IsoDate>>(new Set());
  const wide = useMediaQuery('(min-width: 760px)');
  const ticker = useChoreTicker();

  const start = addWeeks(startOfWeek(parseISO(today), { weekStartsOn }), offset);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const from = iso(days[0]);
  const to = iso(days[6]);
  const schedule = useSchedule(from, to);

  /** Occurrences keyed by `${rowKey}|${date}`; anything without a known assignee lands in the "anyone" row. */
  const cells = useMemo(() => {
    const map = new Map<string, ChoreOccurrence[]>();
    for (const o of schedule.data ?? []) {
      const row = o.assigneeId && memberMap.has(o.assigneeId) ? o.assigneeId : 'anyone';
      const key = `${row}|${o.date}`;
      map.set(key, [...(map.get(key) ?? []), o]);
    }
    return map;
  }, [schedule.data, memberMap]);

  const rows: Row[] = [
    // The signed-in person first, so their own row is always the easiest to find.
    ...[...members].sort((a, b) => Number(b.id === me?.id) - Number(a.id === me?.id)).map((m) => ({ key: m.id as string, member: m, label: m.name })),
    { key: 'anyone', member: null, label: 'Anyone' },
  ];

  const rowStats = (key: string) => {
    const list = days.flatMap((d) => cells.get(`${key}|${iso(d)}`) ?? []);
    return { total: list.length, done: list.filter((o) => o.done).length };
  };

  const nav = (
    <div className="chores-weeknav">
      <IconButton label="Previous week" variant="solid" onClick={() => setOffset((o) => o - 1)}>
        <ChevronLeft size={20} />
      </IconButton>
      <div className="chores-weeknav__label">
        <strong>{offset === 0 ? 'This week' : offset === 1 ? 'Next week' : offset === -1 ? 'Last week' : rangeLabel(days[0], days[6])}</strong>
        {Math.abs(offset) <= 1 && <span className="muted">{rangeLabel(days[0], days[6])}</span>}
      </div>
      <IconButton label="Next week" variant="solid" onClick={() => setOffset((o) => o + 1)}>
        <ChevronRight size={20} />
      </IconButton>
      {offset !== 0 && (
        <Button size="sm" variant="ghost" className="chores-weeknav__today" onClick={() => setOffset(0)}>
          Back to this week
        </Button>
      )}
    </div>
  );

  let body;
  if (schedule.isPending) body = <LoadingBlock label="Fetching the rota…" />;
  else if (!schedule.data || isRefusal(schedule.error)) body = <LoadError error={schedule.error} onRetry={() => schedule.refetch()} />;
  else if (!schedule.data.length) body = <p className="chores-week__empty muted">Nothing on the rota this week.</p>;
  else if (wide) {
    body = (
      <div className="chores-rota__scroll">
        <table className="chores-rota">
          <thead>
            <tr>
              <th scope="col" className="chores-rota__corner">
                <span className="sr-only">Who</span>
              </th>
              {days.map((d) => (
                <th key={iso(d)} scope="col" className={clsx('chores-rota__day', iso(d) === today && 'is-today')} aria-current={iso(d) === today ? 'date' : undefined}>
                  <span className="chores-rota__dow">{format(d, 'EEE')}</span>
                  <span className="chores-rota__date tabular">{format(d, 'd')}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const stats = rowStats(row.key);
              return (
                <tr key={row.key} style={row.member ? ({ '--member-color': row.member.color } as CSSProperties) : undefined}>
                  <th scope="row">
                    <div className="chores-rota__who">
                      <Avatar member={row.member} size={32} />
                      <span className="chores-rota__name">
                        <strong>{row.label}</strong>
                        <small className="muted tabular">{stats.total ? `${stats.done} of ${stats.total} done` : 'Nothing this week'}</small>
                      </span>
                    </div>
                  </th>
                  {days.map((d) => {
                    const date = iso(d);
                    const list = cells.get(`${row.key}|${date}`) ?? [];
                    return (
                      <td key={date} className={clsx(date === today && 'is-today')}>
                        <div className="chores-rota__cell">
                          {list.map((o) => (
                            <RotaChip key={o.id} occ={o} today={today} oldest={oldest} ticker={ticker} />
                          ))}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  } else {
    const byDate = new Map<IsoDate, ChoreOccurrence[]>();
    for (const o of schedule.data) byDate.set(o.date, [...(byDate.get(o.date) ?? []), o]);
    const order = new Map<ID | null, number>(rows.map((r, i) => [r.member?.id ?? null, i]));
    const rank = (o: ChoreOccurrence) => order.get(o.assigneeId && memberMap.has(o.assigneeId) ? o.assigneeId : null) ?? 999;
    body = (
      <ol className="chores-days">
        {days.map((d) => {
          const date = iso(d);
          const list = [...(byDate.get(date) ?? [])].sort((a, b) => rank(a) - rank(b));
          const done = list.filter((o) => o.done).length;
          const open = (offset !== 0 || date >= today) !== flipped.has(date);
          const head = (
            <>
              <span className="chores-day__date tabular">{format(d, 'd')}</span>
              <span className="chores-day__names">
                <strong>{date === today ? 'Today' : format(d, 'EEEE')}</strong>
                <small className="muted">{date === today ? format(d, 'EEEE d MMMM') : format(d, 'd MMMM')}</small>
              </span>
              {list.length > 0 && (
                <span className="chores-group__count tabular">
                  {done} of {list.length} done
                </span>
              )}
            </>
          );
          return (
            <li key={date} className={clsx('chores-day', date === today && 'is-today', date < today && 'is-past')} aria-current={date === today ? 'date' : undefined}>
              {list.length ? (
                <button
                  type="button"
                  className="chores-day__head chores-day__head--toggle"
                  aria-expanded={open}
                  onClick={() =>
                    setFlipped((s) => {
                      const next = new Set(s);
                      if (!next.delete(date)) next.add(date);
                      return next;
                    })
                  }
                >
                  {head}
                  <ChevronDown size={18} className="chores-day__chevron" aria-hidden="true" />
                </button>
              ) : (
                <div className="chores-day__head">{head}</div>
              )}
              {!list.length ? (
                <p className="chores-day__empty muted">Nothing scheduled</p>
              ) : !open ? null : (
                <ul className="chores-day__list">
                  {list.map((o) => {
                    const member = o.assigneeId ? (memberMap.get(o.assigneeId) ?? null) : null;
                    const tooOld = date < oldest;
                    // A done one keeps its mark; one left undone too long ago has no button.
                    const tickable = date <= today && (!tooOld || o.done);
                    return (
                      <li key={o.id} className={clsx('chores-dayrow', o.done && 'is-done', date < today && !o.done && 'is-missed')}>
                        <span className="chores-dayrow__icon" aria-hidden="true">
                          {o.icon}
                        </span>
                        <span className="chores-dayrow__text">
                          <span className="chores-dayrow__title">{o.title}</span>
                          <span className="chores-dayrow__who">
                            <Avatar member={member} size={18} />
                            {member ? (member.id === me?.id ? 'You' : member.name) : 'Up for grabs'}
                          </span>
                        </span>
                        <PointsPill value={o.points} />
                        {tickable && <TickButton occ={o} size="md" canTick={!tooOld && ticker.canTick(o)} lockedReason={tooOld ? 'Too long ago to change' : undefined} celebrate={ticker.isCelebrating(o)} onToggle={() => ticker.toggle(o)} />}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <div className="chores-week">
      {nav}
      {body}
      {ticker.chooser}
    </div>
  );
}
