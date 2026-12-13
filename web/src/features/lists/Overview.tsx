import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import clsx from 'clsx';
import type { ID, List, ListItem } from '@homewick/shared';
import { listQueryOptions } from './data';
import { compareItems, countLabel } from './util';

const PREVIEW = 3;

export function ProgressRing({ total, open, size = 40 }: { total: number; open: number; size?: number }) {
  const stroke = 4.5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const done = total - open;
  const frac = total ? done / total : 0;
  const mid = size / 2;
  const complete = total > 0 && open === 0;
  return (
    <svg className={clsx('lists-ring', complete && 'is-complete')} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={total ? `${done} of ${total} ticked off` : 'Empty'}>
      <circle className="lists-ring__track" cx={mid} cy={mid} r={r} fill="none" strokeWidth={stroke} />
      {frac > 0 && <circle className="lists-ring__bar" cx={mid} cy={mid} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} transform={`rotate(-90 ${mid} ${mid})`} />}
      {complete ? (
        <path className="lists-ring__tick" d={`M ${mid - 5.5} ${mid + 0.5} l 3.6 3.6 l 7.2 -7.6`} fill="none" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
      ) : total > 0 ? (
        <text className="lists-ring__num" x={mid} y={mid} textAnchor="middle" dominantBaseline="central">
          {open > 99 ? '99+' : open}
        </text>
      ) : null}
    </svg>
  );
}

interface CardProps {
  list: List;
  selected?: boolean;
  /** One-line version for the desktop side column. */
  compact?: boolean;
  /** Open items, when loaded (full cards only). */
  preview?: ListItem[];
}

export function ListCard({ list, selected, compact, preview }: CardProps) {
  const more = preview ? list.openCount - Math.min(preview.length, PREVIEW) : 0;
  return (
    <Link
      to={`/lists/${list.id}`}
      className={clsx('h-card h-card--clickable lists-card', compact && 'lists-card--compact', selected && 'is-selected', list.archived && 'is-archived')}
      style={{ '--list-color': list.color } as CSSProperties}
      aria-current={selected ? 'page' : undefined}
    >
      <span className="lists-card__top">
        <span className="lists-icon" aria-hidden>
          {list.icon}
        </span>
        <span className="lists-card__titles">
          <strong className="lists-card__name">{list.name}</strong>
          <span className="lists-card__count">{list.archived ? `Archived · ${countLabel(list).toLowerCase()}` : countLabel(list)}</span>
        </span>
        <ProgressRing total={list.itemCount} open={list.openCount} size={compact ? 34 : 42} />
      </span>
      {!compact && preview && preview.length > 0 && (
        <span className="lists-card__preview">
          {preview.slice(0, PREVIEW).map((i) => (
            <span key={i.id} className="lists-card__item">
              <span className="lists-card__dot" aria-hidden />
              <span className="lists-card__itemtext">{i.text}</span>
              {i.quantity && <span className="lists-card__qty">{i.quantity}</span>}
            </span>
          ))}
          {more > 0 && <span className="lists-card__more">and {more} more</span>}
        </span>
      )}
    </Link>
  );
}

/** Open items for each list, for the overview cards. Also warms the cache so opening a list is instant. */
export function usePreviews(lists: List[], enabled: boolean): Map<ID, ListItem[]> {
  return useQueries({
    queries: lists.map((l) => ({ ...listQueryOptions(l.id), enabled })),
    combine: (results) => {
      const map = new Map<ID, ListItem[]>();
      results.forEach((r, i) => {
        if (r.data && lists[i]) map.set(lists[i].id, r.data.items.filter((it) => !it.done).sort(compareItems));
      });
      return map;
    },
  });
}
