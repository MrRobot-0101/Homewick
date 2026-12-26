/** Data layer for the calendar: event queries, optional day decorations, and optimistic mutations. */
import { useCallback, useMemo } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { addDays, differenceInCalendarDays } from 'date-fns';
import type { CalendarLayerEvent } from '@homewick/shared';
import type { BinCollection, CalendarEvent, CalendarFeed, EventInput, EventOccurrence, Holiday, ID, MoneyCalendarItem, OfferCalendarItem, TravelEstimate, WeatherDay, WeatherForecast } from '@homewick/shared';
import { api, qs, isRefusal } from '../../lib/api';
import { useCategories, useMemberMap } from '../../lib/hooks';
import { dayKey, isDayString, parseDay, type ViewRange } from './dates';
import { expandEvent } from './recurrence';

import type { Scope } from './dates';
import { pathId } from '../../lib/apiPath';
export type { Scope };

/* ───────── Events ───────── */

/** Query bounds for a visible range: its first and last day (date bounds cover the whole day at both ends). */
export function rangeBounds(range: ViewRange): { from: string; to: string } {
  return { from: dayKey(range.start), to: dayKey(range.end) };
}

const eventsKey = (from: string, to: string) => ['events', from, to] as const;
const fetchEvents = async (from: string, to: string): Promise<EventOccurrence[]> => {
  const data = await api.get<EventOccurrence[]>(`/api/events${qs({ from, to })}`);
  return Array.isArray(data) ? data : [];
};

export function useEventsRange(range: ViewRange) {
  const { from, to } = rangeBounds(range);
  return useQuery({ queryKey: eventsKey(from, to), queryFn: () => fetchEvents(from, to), placeholderData: keepPreviousData });
}

/** Warm the cache for a neighbouring period so swiping feels instant. */
export function prefetchEvents(qc: QueryClient, range: ViewRange): void {
  const { from, to } = rangeBounds(range);
  void qc.prefetchQuery({ queryKey: eventsKey(from, to), queryFn: () => fetchEvents(from, to), staleTime: 30_000 });
}

/** A single event, for deep links to something outside the loaded range. */
export function useEvent(id: ID | null, enabled: boolean) {
  return useQuery({
    queryKey: ['events', 'one', id],
    queryFn: () => api.get<CalendarEvent & { nextStart?: string }>(`/api/events/${pathId(id)}`),
    enabled: enabled && Boolean(id),
    retry: false,
  });
}

/**
 * Turn a bare event into an occurrence: the one starting at `occurrenceStart`, else the date the server says is next
 * for a repeat, else its first.
 */
export function asOccurrence(event: CalendarEvent & { nextStart?: string }, occurrenceStart?: string | null): EventOccurrence {
  const { nextStart, ...ev } = event;
  const start = occurrenceStart || nextStart || ev.start;
  let end = ev.end;
  if (start !== ev.start) {
    if (ev.allDay) {
      end = dayKey(addDays(parseDay(start), Math.max(0, differenceInCalendarDays(parseDay(ev.end), parseDay(ev.start)))));
    } else {
      const duration = Math.max(0, new Date(ev.end).getTime() - new Date(ev.start).getTime());
      const s = new Date(start).getTime();
      end = Number.isNaN(s) ? ev.end : new Date(s + duration).toISOString();
    }
  }
  return { ...ev, occurrenceId: `${ev.id}:${start}`, occurrenceStart: start, occurrenceEnd: end, isRecurring: Boolean(ev.rrule) };
}

/** Category colour first; a lone member's colour next; the Homewick accent otherwise. */
export function useEventColor(): (ev: Pick<CalendarEvent, 'categoryId' | 'memberIds'>) => string {
  const categories = useCategories();
  const members = useMemberMap();
  return useMemo(() => {
    const byId = new Map(categories.map((c) => [c.id, c.color]));
    return (ev) => {
      const cat = ev.categoryId ? byId.get(ev.categoryId) : undefined;
      if (cat) return cat;
      if (ev.memberIds.length === 1) return members.get(ev.memberIds[0])?.color ?? 'var(--accent)';
      return 'var(--accent)';
    };
  }, [categories, members]);
}

/* ───────── Day decorations (all optional: any failure simply shows nothing) ───────── */

export interface DayDecor {
  holidays: Holiday[];
  bins: BinCollection['bins'];
  binsMoved: boolean;
  weather: WeatherDay | null;
  /** Payments from Money on this day, when a grown-up has turned on the Bills layer (see bills.ts). */
  bills?: MoneyCalendarItem[];
  /** Offer dates (member events, ballots, releases, end dates) when a layer is on (discover/offers/calendarLayer.ts). */
  offers?: OfferCalendarItem[];
  /** Local events from Discover, when someone has turned on the Local events layer (discover/local/calendarLayer.ts). */
  localEvents?: CalendarLayerEvent[];
}
export type DecorLookup = (day: string) => DayDecor | undefined;

const QUIET = { retry: false, refetchOnWindowFocus: false } as const;

export function useDayDecor(range: ViewRange, todayKey: string): { get: DecorLookup; units: 'metric' | 'imperial' } {
  const from = dayKey(range.start);
  const to = dayKey(range.end);

  const holidaysQ = useQuery({
    queryKey: ['holidays', from, to],
    queryFn: () => api.get<Holiday[]>(`/api/holidays${qs({ from, to })}`),
    staleTime: 60 * 60_000,
    placeholderData: keepPreviousData,
    ...QUIET,
  });

  // Bin collections only exist looking forward from today; ask for whole weeks so the key is stable while browsing.
  const daysAhead = differenceInCalendarDays(range.end, parseDay(todayKey)) + 1;
  const binDays = daysAhead <= 0 ? 0 : Math.min(180, Math.ceil(daysAhead / 7) * 7);
  const binsQ = useQuery({
    queryKey: ['bins', 'upcoming', binDays],
    queryFn: () => api.get<BinCollection[]>(`/api/bins/upcoming${qs({ days: binDays })}`),
    enabled: binDays > 0,
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    ...QUIET,
  });

  const weatherQ = useQuery({
    queryKey: ['weather'],
    queryFn: () => api.get<WeatherForecast>('/api/weather'),
    staleTime: 10 * 60_000,
    ...QUIET,
  });

  const holidays = isRefusal(holidaysQ.error) ? undefined : holidaysQ.data;
  const bins = isRefusal(binsQ.error) || binDays === 0 ? undefined : binsQ.data;
  const weather = isRefusal(weatherQ.error) ? undefined : weatherQ.data;

  const map = useMemo(() => {
    const m = new Map<string, DayDecor>();
    const slot = (day: string): DayDecor => {
      let d = m.get(day);
      if (!d) m.set(day, (d = { holidays: [], bins: [], binsMoved: false, weather: null }));
      return d;
    };
    if (Array.isArray(holidays)) {
      for (const h of holidays) {
        if (!isDayString(h?.date)) continue;
        const last = isDayString(h.endDate) && h.endDate > h.date ? h.endDate : h.date;
        let d = parseDay(h.date < from ? from : h.date);
        const stop = last > to ? to : last;
        for (let k = dayKey(d); k <= stop; d = addDays(d, 1), k = dayKey(d)) slot(k).holidays.push(h);
      }
    }
    if (Array.isArray(bins)) {
      for (const c of bins) {
        if (!isDayString(c?.date) || c.date < from || c.date > to || !Array.isArray(c.bins) || !c.bins.length) continue;
        const d = slot(c.date);
        d.bins = c.bins;
        d.binsMoved = Boolean(c.moved);
      }
    }
    if (weather?.available && Array.isArray(weather.daily)) {
      for (const w of weather.daily) {
        if (!isDayString(w?.date) || w.date < from || w.date > to) continue;
        slot(w.date).weather = w;
      }
    }
    return m;
  }, [holidays, bins, weather, from, to]);

  const get = useCallback<DecorLookup>((day) => map.get(day), [map]);
  return { get, units: weather?.units === 'imperial' ? 'imperial' : 'metric' };
}

/** Name of the subscribed calendar an imported event came from (silent when feeds cannot be read). */
export function useFeedName(feedId: ID | null): string | null {
  const q = useQuery({
    queryKey: ['feeds'],
    queryFn: () => api.get<CalendarFeed[]>('/api/calendar/feeds'),
    enabled: Boolean(feedId),
    staleTime: 5 * 60_000,
    ...QUIET,
  });
  if (!feedId || !Array.isArray(q.data)) return null;
  return q.data.find((f) => f.id === feedId)?.name ?? null;
}

/** Travel time to an occurrence for the signed-in member; null unless the server has a usable estimate. */
export function useTravelEstimate(eventId: ID | null, occurrenceStart: string | null, enabled: boolean): TravelEstimate | null {
  const q = useQuery({
    queryKey: ['locations', 'travel', eventId, occurrenceStart],
    queryFn: () => api.get<TravelEstimate>(`/api/location/travel${qs({ eventId, occurrenceStart })}`),
    enabled: enabled && Boolean(eventId),
    staleTime: 5 * 60_000,
    ...QUIET,
  });
  if (!q.data || isRefusal(q.error) || !q.data.available || q.data.minutes === null || q.data.minutes === undefined) return null;
  return q.data;
}

/* ───────── Optimistic mutations ───────── */

type Snapshot = [QueryKey, EventOccurrence[]][];

/** Rewrite every cached range of occurrences; returns what was there so it can be put back. */
function patchRanges(qc: QueryClient, fn: (data: EventOccurrence[], from: string, to: string) => EventOccurrence[]): Snapshot {
  const snapshot: Snapshot = [];
  for (const [key, data] of qc.getQueriesData<unknown>({ queryKey: ['events'] })) {
    // Only touch range queries (['events', from, to]); other features may keep differently shaped data under the topic.
    if (key.length !== 3 || !isDayString(key[1]) || !isDayString(key[2]) || !Array.isArray(data)) continue;
    const current = data as EventOccurrence[];
    snapshot.push([key, current]);
    const next = fn(current, key[1], key[2]);
    next.sort((a, b) => (a.occurrenceStart < b.occurrenceStart ? -1 : a.occurrenceStart > b.occurrenceStart ? 1 : 0));
    qc.setQueryData(key, next);
  }
  return snapshot;
}

function restore(qc: QueryClient, snapshot: Snapshot | undefined): void {
  for (const [key, data] of snapshot ?? []) qc.setQueryData(key, data);
}

let tempCounter = 0;
export const isTempId = (id: ID): boolean => id.startsWith('tmp-');

/**
 * The event as it will look once saved, for showing straight away. A group booking's shares need names the form
 * doesn't carry, so a changed booking waits for the server's answer; switching one off shows at once.
 */
function withoutBooking(input: Partial<EventInput>): Omit<Partial<EventInput>, 'booking'> & Pick<Partial<CalendarEvent>, 'booking'> {
  const { booking, ...rest } = input;
  return booking === null ? { ...rest, booking: null } : rest;
}

function draftEvent(input: Partial<EventInput>, base: Partial<CalendarEvent>, createdBy: ID | null): CalendarEvent {
  const now = new Date().toISOString();
  return {
    id: `tmp-${Date.now()}-${++tempCounter}`,
    title: '',
    description: '',
    location: '',
    categoryId: null,
    memberIds: [],
    allDay: false,
    start: now,
    end: now,
    rrule: null,
    exdates: [],
    reminders: [],
    albumId: null,
    place: null,
    guestIds: [],
    booking: null,
    source: 'local',
    feedId: null,
    createdBy,
    createdAt: now,
    updatedAt: now,
    ...base,
    ...withoutBooking(input),
  };
}

/** The plain event fields of an occurrence (drops the occurrence-only keys). */
function eventOf(occ: EventOccurrence): CalendarEvent {
  const { occurrenceId: _id, occurrenceStart: _s, occurrenceEnd: _e, isRecurring: _r, ...ev } = occ;
  return ev;
}

export interface UpdateVars {
  occ: EventOccurrence;
  scope: Scope;
  input: Partial<EventInput>;
}
export interface DeleteVars {
  occ: EventOccurrence;
  scope: Scope;
}

const scopeQuery = (occ: EventOccurrence, scope: Scope) => (occ.isRecurring ? qs({ scope, occurrenceStart: occ.occurrenceStart }) : '');

/**
 * Create / update / delete with instant feedback: the cached ranges are rewritten straight away
 * (recurring series are expanded locally), rolled back if the server says no, and refreshed either way.
 */
export function useEventMutations(meId: ID | null) {
  const qc = useQueryClient();
  const settle = () => qc.invalidateQueries({ queryKey: ['events'] });

  const create = useMutation({
    mutationFn: (input: EventInput) => api.post<CalendarEvent>('/api/events', input),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ['events'] });
      const ev = draftEvent(input, {}, meId);
      return patchRanges(qc, (data, from, to) => [...data, ...expandEvent(ev, from, to)]);
    },
    onError: (_err, _input, snapshot) => restore(qc, snapshot),
    onSettled: settle,
  });

  const update = useMutation({
    mutationFn: ({ occ, scope, input }: UpdateVars) => api.patch<CalendarEvent>(`/api/events/${pathId(occ.id)}${scopeQuery(occ, scope)}`, input),
    onMutate: async ({ occ, scope, input }) => {
      await qc.cancelQueries({ queryKey: ['events'] });
      const whole = !occ.isRecurring || scope === 'all';
      const base = eventOf(occ);
      const next: CalendarEvent = whole
        ? { ...base, ...withoutBooking(input) }
        : draftEvent(input, { ...base, start: occ.occurrenceStart, end: occ.occurrenceEnd, exdates: [], rrule: scope === 'one' ? null : base.rrule }, base.createdBy);
      if (!whole && scope === 'one') next.rrule = null;
      return patchRanges(qc, (data, from, to) => {
        const kept = data.filter((o) => {
          if (o.id !== occ.id) return true;
          if (whole) return false;
          if (scope === 'one') return o.occurrenceStart !== occ.occurrenceStart;
          return o.occurrenceStart < occ.occurrenceStart;
        });
        return [...kept, ...expandEvent(next, from, to)];
      });
    },
    onError: (_err, _vars, snapshot) => restore(qc, snapshot),
    onSettled: settle,
  });

  const remove = useMutation({
    mutationFn: ({ occ, scope }: DeleteVars) => api.delete<{ ok: true; trashId?: string | null }>(`/api/events/${pathId(occ.id)}${scopeQuery(occ, scope)}`),
    onMutate: async ({ occ, scope }) => {
      await qc.cancelQueries({ queryKey: ['events'] });
      const whole = !occ.isRecurring || scope === 'all';
      return patchRanges(qc, (data) =>
        data.filter((o) => {
          if (o.id !== occ.id) return true;
          if (whole) return false;
          if (scope === 'one') return o.occurrenceStart !== occ.occurrenceStart;
          return o.occurrenceStart < occ.occurrenceStart;
        }),
      );
    },
    onError: (_err, _vars, snapshot) => restore(qc, snapshot),
    onSettled: settle,
  });

  return { create, update, remove };
}
