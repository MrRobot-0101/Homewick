import { useState, type CSSProperties } from 'react';
import { addDays, endOfMonth, format, parseISO, startOfMonth, startOfWeek } from 'date-fns';
import clsx from 'clsx';
import type { IsoDate, LeaderboardEntry, Member } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useSettings } from '../../lib/hooks';
import { Avatar, EmptyState, LoadingBlock, SegmentedControl } from '../../ui';
import { useLeaderboard } from './api';
import { LoadError } from './LoadError';
import { iso } from './util';

type Range = 'week' | 'month' | 'all';

const RANGE_OPTIONS: { value: Range; label: string }[] = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
];

interface Ranked extends LeaderboardEntry {
  member: Member;
  /** 1-based; people on the same points share a rank. */
  rank: number;
}

const MEDALS = ['🥇', '🥈', '🥉'];

export function ScoresView({ today }: { today: IsoDate }) {
  const { me } = useAuth();
  const memberMap = useMemberMap();
  const weekStartsOn = useSettings()?.weekStartsOn ?? 1;
  const [range, setRange] = useState<Range>('week');

  const now = parseISO(today);
  let from: IsoDate | undefined;
  let to: IsoDate | undefined;
  let caption: string;
  if (range === 'week') {
    const start = startOfWeek(now, { weekStartsOn });
    from = iso(start);
    to = iso(addDays(start, 6));
    caption = `${format(start, 'EEE d MMM')} – ${format(addDays(start, 6), 'EEE d MMM')}`;
  } else if (range === 'month') {
    from = iso(startOfMonth(now));
    to = iso(endOfMonth(now));
    caption = format(now, 'MMMM yyyy');
  } else {
    caption = 'Every chore ever ticked off';
  }

  const board = useLeaderboard(from, to);

  const ranked: Ranked[] = [];
  for (const e of [...(board.data ?? [])].sort((a, b) => b.points - a.points || b.completed - a.completed)) {
    const member = memberMap.get(e.memberId);
    if (!member) continue;
    const prev = ranked[ranked.length - 1];
    ranked.push({ ...e, member, rank: prev && prev.points === e.points ? prev.rank : ranked.length + 1 });
  }
  const top = Math.max(1, ...ranked.map((r) => r.points));
  const podium = ranked.filter((r) => r.points > 0).slice(0, 3);
  const totalPoints = ranked.reduce((s, r) => s + r.points, 0);

  let body;
  if (board.isPending) body = <LoadingBlock label="Adding up the points…" />;
  else if (board.isError) body = <LoadError error={board.error} onRetry={() => board.refetch()} />;
  else if (!podium.length) {
    body = (
      <EmptyState
        icon="🏆"
        title="No points yet"
        body={range === 'all' ? 'Tick off a chore and you will be first on the board.' : `Nobody has scored ${range === 'week' ? 'this week' : 'this month'} yet. First tick takes the lead.`}
      />
    );
  } else {
    body = (
      <div className="chores-scores__body">
        <ol className={clsx('chores-podium', `chores-podium--${podium.length}`)} aria-label="Top three">
          {podium.map((r, i) => (
            <li key={r.memberId} className={clsx('chores-podium__place', `chores-podium__place--${i + 1}`)} style={{ '--member-color': r.member.color } as CSSProperties}>
              <span className="chores-podium__avatar">
                {i === 0 && (
                  <span className="chores-podium__crown" aria-hidden="true">
                    👑
                  </span>
                )}
                <Avatar member={r.member} size={i === 0 ? 72 : 56} />
              </span>
              <strong className="chores-podium__name">{r.memberId === me?.id ? 'You' : r.member.name}</strong>
              <div className="chores-podium__block">
                <span className="chores-podium__medal" aria-hidden="true">
                  {MEDALS[r.rank - 1] ?? MEDALS[i]}
                </span>
                <span className="sr-only">Place {r.rank}:</span>
                <span className="chores-podium__points tabular">{r.points}</span>
                <span className="chores-podium__unit">{r.points === 1 ? 'point' : 'points'}</span>
              </div>
            </li>
          ))}
        </ol>

        <section className="chores-board" aria-labelledby="chores-board-title">
          <header className="chores-group__head">
            <h3 id="chores-board-title">Everyone</h3>
            <span className="chores-group__count tabular">{totalPoints} points all together</span>
          </header>
          <ol className="chores-board__list">
            {ranked.map((r) => (
              <li
                key={r.memberId}
                className={clsx('chores-board__row', r.memberId === me?.id && 'is-me')}
                style={{ '--member-color': r.member.color } as CSSProperties}
                title={`${r.member.name}: ${r.points} ${r.points === 1 ? 'point' : 'points'} from ${r.completed} ${r.completed === 1 ? 'chore' : 'chores'}`}
              >
                <span className="chores-board__rank tabular">{r.points > 0 ? r.rank : '–'}</span>
                <Avatar member={r.member} size={40} />
                <div className="chores-board__main">
                  <div className="chores-board__line">
                    <strong>
                      {r.member.name}
                      {r.memberId === me?.id && <span className="chores-board__you">You</span>}
                    </strong>
                    <span className="chores-board__points tabular">
                      {r.points} <small>pts</small>
                    </span>
                  </div>
                  <div className="chores-board__track">
                    {r.points > 0 && <div className="chores-board__bar" style={{ width: `${Math.max(3, (r.points / top) * 100)}%` }} />}
                  </div>
                  <span className="chores-board__done muted tabular">{r.completed === 0 ? 'Nothing ticked off yet' : `${r.completed} ${r.completed === 1 ? 'chore' : 'chores'} done`}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    );
  }

  return (
    <div className="chores-scores">
      <div className="chores-scores__head">
        <SegmentedControl options={RANGE_OPTIONS} value={range} onChange={setRange} />
        <span className="muted chores-scores__caption">{caption}</span>
      </div>
      {body}
    </div>
  );
}
