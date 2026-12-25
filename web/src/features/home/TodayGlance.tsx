import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, differenceInCalendarDays, differenceInMinutes, format, parseISO } from 'date-fns';
import { CalendarDays, ChevronRight, ClipboardCheck, ShoppingBasket, Trash2, UtensilsCrossed, BellRing } from 'lucide-react';
import type { AgendaItem, BinCollection, ChoreOccurrence, EventOccurrence, List } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTimeFormatter } from '../../lib/hooks';
import { useRenewals } from '../renewals/api';
import { useMealsToday } from './areas';
import { HomeCard } from './parts';
import { lowerFirst, untilText } from './nextUp';
import { isoDate, occursOn } from './time';

/** Phones: the glance sits above the cards; wider screens already show the cards themselves side by side. */
export const PHONE_QUERY = '(max-width: 719px)';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    // addListener: Safari before 14 and older Android WebViews have no addEventListener on MediaQueryList.
    if (mq.addEventListener) mq.addEventListener('change', on);
    else mq.addListener(on);
    return () => (mq.removeEventListener ? mq.removeEventListener('change', on) : mq.removeListener(on));
  }, [query]);
  return matches;
}

/** The DOM id of a Today card's slot, so a glance row can jump to the card. */
export const slotId = (cardId: string) => `today-${cardId}`;

interface Row {
  id: string;
  icon: ReactNode;
  label: string;
  value: string;
  sub?: string;
  /** Something to do, on its own line ("Defrost chicken breasts"). */
  action?: string;
  urgent?: boolean;
}

function jump(cardId: string) {
  const el = document.getElementById(slotId(cardId));
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  // Move focus too, so keyboard and screen-reader users land where they asked to go.
  el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

function useEventsRow(now: Date, on: boolean): Row | null {
  const fmt = useTimeFormatter();
  const today = isoDate(now);
  const tomorrow = isoDate(addDays(now, 1));
  // The same request (and cache entry) as the "Today" agenda card.
  const q = useQuery({
    queryKey: ['events', 'home', today, tomorrow],
    queryFn: () => api.get<EventOccurrence[]>(`/api/events${qs({ from: today, to: tomorrow })}`),
    enabled: on,
  });
  if (!on || !Array.isArray(q.data)) return null;
  const todays = q.data.filter((e) => occursOn(e, today));
  const timed = todays.filter((e) => !e.allDay).sort((a, b) => a.occurrenceStart.localeCompare(b.occurrenceStart));
  const count = todays.length;
  const countText = count === 0 ? 'Nothing on today' : `${count} ${count === 1 ? 'thing' : 'things'} today`;
  const live = timed.find((e) => new Date(e.occurrenceStart) <= now && new Date(e.occurrenceEnd) > now);
  const next = timed.find((e) => new Date(e.occurrenceStart) > now);
  if (live) return { id: 'agenda', icon: <CalendarDays size={18} />, label: 'Now', value: live.title, sub: `Until ${fmt(live.occurrenceEnd).trim()} · ${countText}` };
  if (next) {
    const mins = differenceInMinutes(new Date(next.occurrenceStart), now);
    const when = mins <= 60 ? untilText(Math.max(1, mins)) : `at ${fmt(next.occurrenceStart).trim()}`;
    return { id: 'agenda', icon: <CalendarDays size={18} />, label: 'Next', value: next.title, sub: `${when} · ${countText}`, urgent: mins <= 60 };
  }
  const tomorrowFirst = q.data.filter((e) => occursOn(e, tomorrow)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.occurrenceStart.localeCompare(b.occurrenceStart))[0];
  return {
    id: 'agenda',
    icon: <CalendarDays size={18} />,
    label: 'Today',
    value: count === 0 ? 'Nothing on today' : 'Nothing else today',
    sub: tomorrowFirst ? `Tomorrow: ${tomorrowFirst.allDay ? '' : `${fmt(tomorrowFirst.occurrenceStart).trim()} `}${tomorrowFirst.title}` : undefined,
  };
}

function useDinnerRow(on: boolean): Row | null {
  const { me } = useAuth();
  const data = useMealsToday(on);
  if (!on || !data) return null;
  const meal = data.tonight;
  const cook = data.cook ? (data.cook.id === me?.id ? 'You are cooking' : `${data.cook.name} is cooking`) : undefined;
  const defrost = Array.isArray(data.defrost) && data.defrost.length > 0 ? `Defrost ${data.defrost.map((d) => lowerFirst(d.name)).join(', ')}` : undefined;
  if (!meal) return { id: 'dinner', icon: <UtensilsCrossed size={18} />, label: 'Dinner', value: 'Nothing planned yet' };
  return { id: 'dinner', icon: <UtensilsCrossed size={18} />, label: 'Dinner', value: meal.title, sub: cook, action: defrost };
}

function useBinsRow(now: Date, on: boolean): Row | null {
  // The same request (and cache entry) as the Bins card.
  const q = useQuery({
    queryKey: ['bins', 'home', 'upcoming', 14],
    queryFn: () => api.get<BinCollection[]>(`/api/bins/upcoming${qs({ days: 14 })}`),
    staleTime: 5 * 60_000,
    enabled: on,
  });
  if (!on || !Array.isArray(q.data)) return null;
  const today = isoDate(now);
  const next = q.data.filter((c) => c.date >= today && c.bins.length > 0).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!next) return null;
  const days = differenceInCalendarDays(parseISO(next.date), now);
  const tonight = days === 1 && now.getHours() >= 16 && !next.putOut;
  const when = days <= 0 ? 'Today' : days === 1 ? (tonight ? 'Put out tonight' : 'Tomorrow') : days < 7 ? format(parseISO(next.date), 'EEEE') : format(parseISO(next.date), 'EEE d MMM');
  return { id: 'bins', icon: <Trash2 size={18} />, label: 'Bins', value: next.bins.map((b) => b.name).join(', '), sub: next.notes?.some((n) => n.kind === 'council_moved') ? `${when} · changed day` : next.notes?.some((n) => n.kind === 'council_unclear') ? `${when} · check the council` : when, urgent: (days === 0 && !next.putOut) || tonight };
}

function useChoresRow(today: string, on: boolean): Row | null {
  const { me } = useAuth();
  // The same request (and cache entry) as the "My chores" card, so ticks there show here at once.
  const q = useQuery({
    queryKey: ['chores', 'home', 'schedule', today],
    queryFn: () => api.get<ChoreOccurrence[]>(`/api/chores/schedule${qs({ from: today, to: today })}`),
    enabled: on,
  });
  if (!on || !Array.isArray(q.data)) return null;
  const mine = q.data.filter((o) => o.date === today && (o.assigneeId === null || o.assigneeId === me?.id));
  if (mine.length === 0) return { id: 'chores', icon: <ClipboardCheck size={18} />, label: 'Chores', value: 'None for you today' };
  const left = mine.filter((o) => !o.done);
  return {
    id: 'chores',
    icon: <ClipboardCheck size={18} />,
    label: 'Chores',
    value: left.length === 0 ? 'All done' : `${mine.length - left.length} of ${mine.length} done`,
    sub: left.length ? `Next: ${left[0]!.title}` : undefined,
  };
}

function useShoppingRow(on: boolean): Row | null {
  // The same request (and cache entry) as the shopping card.
  const lists = useQuery({ queryKey: ['lists', 'home', 'index'], queryFn: () => api.get<List[]>('/api/lists'), enabled: on });
  if (!on || !Array.isArray(lists.data)) return null;
  const list = lists.data.find((l) => l.type === 'shopping' && !l.archived);
  if (!list) return null;
  return { id: 'shopping', icon: <ShoppingBasket size={18} />, label: 'Shopping', value: list.openCount === 0 ? 'All bought' : `${list.openCount} to get`, sub: /^shopping$/i.test(list.name.trim()) ? undefined : list.name };
}

function useDueRow(now: Date, on: { renewals: boolean; comingUp: boolean }): Row | null {
  const { isAdult } = useAuth();
  const renewals = useRenewals(on.renewals && isAdult);
  const from = isoDate(now);
  const to = isoDate(addDays(now, 21));
  // The same request (and cache entry) as the "Coming up" card.
  const agenda = useQuery({
    queryKey: ['agenda', from, to],
    queryFn: () => api.get<AgendaItem[]>(`/api/agenda${qs({ from, to })}`),
    staleTime: 5 * 60_000,
    enabled: on.comingUp,
  });
  const wanting = useMemo(() => (on.renewals && isAdult && Array.isArray(renewals.data) ? renewals.data.filter((r) => !r.archived && r.stage !== 'ok') : []), [on.renewals, isAdult, renewals.data]);
  if (wanting.length > 0) {
    const first = wanting[0]!;
    return {
      id: 'renewals',
      icon: <BellRing size={18} />,
      label: 'Due',
      value: wanting.length === 1 ? first.title : `${wanting.length} renewals need attention`,
      sub: wanting.length === 1 ? undefined : `First: ${first.title}`,
      urgent: wanting.some((r) => r.daysLeft < 0),
    };
  }
  if (!on.comingUp || !Array.isArray(agenda.data)) return null;
  const next = agenda.data.find((i) => i.module !== 'calendar') ?? agenda.data[0];
  if (!next) return null;
  const days = differenceInCalendarDays(parseISO(next.date), now);
  const when = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : days < 7 ? format(parseISO(next.date), 'EEEE') : format(parseISO(next.date), 'EEE d MMM');
  return { id: 'coming-up', icon: <BellRing size={18} />, label: 'Coming up', value: next.title, sub: when };
}

/**
 * Phones only: one short list of what matters today (what is next, dinner, bins, chores, the shopping
 * and anything due), so it all fits on the first screen. Each row jumps to its card further down.
 * Rows follow the person's own Today cards: a card they have switched off has no row here.
 */
export function TodayGlance({ now, cardIds }: { now: Date; cardIds: string[] }) {
  const has = (id: string) => cardIds.includes(id);
  const rows = [
    useEventsRow(now, has('agenda')),
    useDinnerRow(has('dinner')),
    useBinsRow(now, has('bins')),
    useChoresRow(isoDate(now), has('chores')),
    useShoppingRow(has('shopping')),
    useDueRow(now, { renewals: has('renewals'), comingUp: has('coming-up') }),
  ].filter((r): r is Row => r !== null);

  if (rows.length < 2) return null;

  return (
    <HomeCard title="At a glance" className="home-glance">
      <ul className="home-glance__list">
        {rows.map((r) => (
          <li key={r.id}>
            <a
              href={`#${slotId(r.id)}`}
              className={r.urgent ? 'home-glance__row is-urgent' : 'home-glance__row'}
              onClick={(e) => {
                e.preventDefault();
                jump(r.id);
              }}
            >
              <span className="home-glance__icon" aria-hidden>
                {r.icon}
              </span>
              <span className="home-glance__text">
                <strong>{r.value}</strong>
                <span>
                  <span className="home-glance__label">{r.label}</span>
                  {r.sub && ` · ${r.sub}`}
                </span>
                {r.action && <span className="home-glance__action">{r.action}</span>}
              </span>
              <ChevronRight size={16} className="home-glance__go" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </HomeCard>
  );
}
