/**
 * Data for the wall display. Every panel has its own query so one failing
 * endpoint never takes the rest of the screen with it. All of them poll on an
 * interval as a belt-and-braces companion to realtime invalidation, and every
 * key starts with the Topic it depends on.
 */
import { useRef } from 'react';
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type {
  AgendaItem,
  BinCollection,
  ChoreOccurrence,
  EventOccurrence,
  Holiday,
  HouseholdSettings,
  ID,
  IsoDate,
  List,
  ListItem,
  ListWithItems,
  MealsToday,
  NearbyEvent,
  PetFeed,
  PetsToday,
  PetWalkDue,
  Photo,
  SmartHomeSummary,
  SmartHomeView,
  Suggestion,
  WeatherForecast,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useLiveStreamOpen } from '../../lib/realtime';
import { outbox } from '../../lib/outbox';
import { choreTickChange } from '../chores/api';
import { useListItemToggle as useListItemToggleIn } from '../lists/data';
import { fedChange, petsApi } from '../pets/api';
import { readFailed, useDisplay, type CalendarRead } from './kiosk';
import { checkEvery, NIGHT_CHECK_MS } from './night';
import { addDaysIso, isNightAt } from './time';
import { pathId } from '../../lib/apiPath';

const MIN = 60_000;

/**
 * Poll every `ms`, even when the kiosk browser thinks the tab is in the background. While the live stream is
 * connected every change arrives through it, so the poll is only a safety net: every 5 minutes at most, and every
 * 30 minutes on a paired display at night. The connection is read as state, so losing it shortens the wait at once
 * instead of after the long wait already running. A calendar read that went wrong is not left for that long either.
 */
export function usePoll() {
  const { quiet } = useDisplay();
  const live = useLiveStreamOpen();
  return (ms: number, unseen = false) => ({
    refetchInterval: (query?: CalendarRead) => checkEvery(ms, { live, night: quiet, unseen, retry: query?.meta?.path !== undefined && readFailed(query) }),
    refetchIntervalInBackground: true,
    staleTime: Math.min(ms / 2, 30_000),
  });
}

/** Other modules may be half-built or return an error body; never trust the shape of a list. */
function asList<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * What a read that asks for a new range each day last brought. A board with no connection at midnight goes on showing
 * the days it already has: the panels pick out today's from them.
 */
function useLastKnown<T>(q: UseQueryResult<T>): { data: T | undefined; isPending: boolean; isError: boolean } {
  const last = useRef<T | undefined>(q.data);
  if (q.data !== undefined) last.current = q.data;
  return { data: last.current, isPending: q.isPending, isError: q.isError };
}

/* ───────── Settings ───────── */

/** Same cache entry as `useSettings()`, but also says whether the first load has finished (so we don't flash panels). */
export function useDisplaySettings(paired: boolean): { settings: HouseholdSettings | undefined; settled: boolean } {
  const live = useLiveStreamOpen();
  const q = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<HouseholdSettings>('/api/settings'),
    staleTime: 5 * MIN,
    refetchInterval: (query) => {
      const { display, timezone } = query.state.data ?? {};
      return checkEvery(5 * MIN, { live, night: paired && isNightAt(Date.now(), display?.nightStart, display?.nightEnd, timezone) });
    },
    refetchIntervalInBackground: true,
  });
  return { settings: q.data, settled: q.data !== undefined || q.isError };
}

/* ───────── Calendar ───────── */

/** Today plus the following week, in one request shared by the clock line, Today and Upcoming. */
export function useDisplayEvents(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  const from = today;
  const to = addDaysIso(today, 8);
  const path = `/api/events${qs({ from, to })}`;
  return useLastKnown(useQuery({
    queryKey: ['events', 'display', from, to],
    queryFn: async () => asList<EventOccurrence>(await api.get(path)),
    meta: { path }, // for "Calendar delayed" (useCalendarDelay)
    enabled,
    placeholderData: keepPreviousData,
    ...poll(2 * MIN),
  }));
}

export function useDisplayHolidays(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  const from = today;
  const to = addDaysIso(today, 7);
  return useLastKnown(useQuery({
    queryKey: ['holidays', 'display', from, to],
    queryFn: async () => asList<Holiday>(await api.get(`/api/holidays${qs({ from, to })}`)),
    enabled,
    placeholderData: keepPreviousData,
    ...poll(5 * MIN),
  }));
}

/**
 * Dated things from the household areas (a vet visit, a birthday, food to use up) for today and the
 * week ahead. The server leaves out anything a wall display must not show; `agenda.ts` then drops
 * what the calendar already says.
 */
export function useDisplayAgenda(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  const from = today;
  const to = addDaysIso(today, 7);
  const path = `/api/agenda${qs({ from, to })}`;
  return useLastKnown(useQuery({
    queryKey: ['agenda', 'display', from, to],
    queryFn: async () => asList<AgendaItem>(await api.get(path)),
    meta: { path }, // for "Calendar delayed" (useCalendarDelay)
    enabled,
    placeholderData: keepPreviousData,
    ...poll(5 * MIN),
  }));
}

/* ───────── Home ───────── */

export function useDisplayWeather(enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: ['weather', 'display'],
    queryFn: () => api.get<WeatherForecast>('/api/weather'),
    enabled,
    ...poll(15 * MIN),
  });
}

export function useDisplayBins(enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: ['bins', 'display', 'upcoming'],
    queryFn: async () => asList<BinCollection>(await api.get(`/api/bins/upcoming${qs({ days: 14 })}`)),
    enabled,
    ...poll(5 * MIN),
  });
}

/** Tonight's meal. Null when the meals area has nothing to say (or is switched off). Asked for afresh each day. */
export function useDisplayDinner(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: ['meals', 'display', today],
    queryFn: async () => {
      const data = await api.get<MealsToday>('/api/meals/today');
      return data && typeof data === 'object' && data.date === today ? data : null;
    },
    enabled,
    ...poll(5 * MIN),
  });
}

/** The smart home in a sentence or two. The server sends an empty headline until Home Assistant is connected and set up. */
export function useDisplaySmartHome(enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: ['smarthome', 'display', 'summary'],
    queryFn: async () => {
      const data = await api.get<SmartHomeSummary>('/api/smarthome/summary');
      return data && typeof data === 'object' ? data : null;
    },
    enabled,
    ...poll(MIN),
  });
}

/** The lights and scenes this display may use, for the buttons on the smart home strip. */
export function useDisplaySmartControls() {
  const poll = usePoll();
  return useQuery({
    queryKey: ['smarthome', 'display', 'controls'],
    queryFn: () => api.get<SmartHomeView>('/api/smarthome'),
    ...poll(MIN),
  });
}

/* ───────── Pets ───────── */

const petsKey = (day: IsoDate) => ['pets', 'display', day] as const;

export function useDisplayPets(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: petsKey(today),
    queryFn: async () => {
      const data = await api.get<PetsToday>('/api/pets/today');
      return data && data.date === today && Array.isArray(data.feeds) && Array.isArray(data.walks) ? data : null;
    },
    enabled,
    ...poll(MIN),
  });
}

export type PetTick =
  | { kind: 'feed'; feed: PetFeed; done: boolean; memberId: ID | null }
  | { kind: 'walk'; walk: PetWalkDue; done: boolean; memberId: ID | null };

/**
 * "Fed" / "Walked" (or taking a tick back) straight from the wall, optimistically. These are the pets
 * area's own routes, which let a display tick these two things — and only for pets that let children.
 */
export function usePetTick(today: IsoDate) {
  const qc = useQueryClient();
  const key = petsKey(today);
  return useMutation({
    mutationFn: async (v: PetTick): Promise<unknown> => {
      const who = v.memberId ? { memberId: v.memberId } : {};
      // "Fed" is kept on the display and sent later if the connection drops; walks need a connection.
      if (v.kind === 'feed') return outbox.send(fedChange(v.feed, v.done, { memberId: v.memberId, fedBy: v.memberId }));
      if (v.done) return petsApi.markWalked(v.walk.petId, { date: v.walk.date, slotId: v.walk.slotId, ...who });
      return v.walk.walk ? petsApi.undoWalked(v.walk.walk.id) : undefined;
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<PetsToday | null>(key);
      const at = new Date().toISOString();
      qc.setQueryData<PetsToday | null>(key, (old) => {
        if (!old) return old;
        if (v.kind === 'feed') {
          const feeds = old.feeds.map((f): PetFeed =>
            f.mealId === v.feed.mealId && f.date === v.feed.date
              ? v.done
                ? { ...f, state: 'fed', fedBy: v.memberId, fedAt: at, canMark: true }
                : { ...f, state: 'due', fedBy: null, fedAt: null }
              : f,
          );
          return { ...old, feeds };
        }
        const walks = old.walks.map((w): PetWalkDue =>
          w.petId === v.walk.petId && w.date === v.walk.date && w.slotId === v.walk.slotId && (w.walk?.id ?? null) === (v.walk.walk?.id ?? null)
            ? v.done
              ? { ...w, state: 'walked', canMark: true, walk: { id: '', petId: w.petId, date: w.date, slotId: w.slotId, walkedBy: v.memberId, walkedAt: at, minutes: null, note: '' } }
              : { ...w, state: 'due', walk: null }
            : w,
        );
        return { ...old, walks };
      });
      return { previous };
    },
    onError: (_err, _v, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(key, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['pets'] }),
  });
}

/* ───────── Chores ───────── */

const choresKey = (day: IsoDate) => ['chores', 'display', day] as const;

export function useDisplayChores(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  return useQuery({
    queryKey: choresKey(today),
    queryFn: async () => asList<ChoreOccurrence>(await api.get(`/api/chores/schedule${qs({ from: today, to: today })}`)).filter((c) => c.date === today),
    enabled,
    ...poll(MIN),
  });
}

/** Tick a chore off (or undo it) straight from the wall, optimistically. */
export function useChoreToggle(today: IsoDate) {
  const qc = useQueryClient();
  const key = choresKey(today);
  return useMutation({
    // The occurrence's assignee always travels with the request: a fixed chore shared by several people has one
    // occurrence each, and the server needs to know whose is being ticked. `memberId` is who actually did it.
    // Kept on the display and sent later if the connection drops (lib/outbox).
    mutationFn: (v: { occ: ChoreOccurrence; done: boolean; memberId: ID | null }) =>
      outbox.send<ChoreOccurrence>(choreTickChange(v.occ, v.done, { memberId: v.memberId, doneBy: v.memberId })),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ChoreOccurrence[]>(key);
      qc.setQueryData<ChoreOccurrence[]>(key, (old) =>
        old?.map((o) =>
          o.id === v.occ.id && o.assigneeId === v.occ.assigneeId
            ? { ...o, done: v.done, doneBy: v.done ? v.memberId : null, doneAt: v.done ? new Date().toISOString() : null }
            : o,
        ),
      );
      return { previous };
    },
    onError: (_err, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });
}

/* ───────── Lists ───────── */

const listKey = (id: ID) => ['lists', 'display', id] as const;

/** The pinned lists, or — when nothing is pinned — the first shopping list. Lists that fail to load are simply left out. */
export function useDisplayLists(pinnedIds: ID[], enabled: boolean): { lists: ListWithItems[]; settled: boolean } {
  const poll = usePoll();
  const needFallback = enabled && pinnedIds.length === 0;
  const all = useQuery({
    queryKey: ['lists', 'display', 'all'],
    queryFn: async () => asList<List>(await api.get('/api/lists')),
    enabled: needFallback,
    ...poll(5 * MIN),
  });
  const fallback = needFallback ? all.data?.find((l) => l.type === 'shopping' && !l.archived) : undefined;
  const ids = pinnedIds.length ? pinnedIds.slice(0, 2) : fallback ? [fallback.id] : [];

  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: listKey(id),
      queryFn: () => api.get<ListWithItems>(`/api/lists/${pathId(id)}`),
      enabled,
      ...poll(MIN),
    })),
  });

  const lists = results
    .map((r) => r.data)
    .filter((l): l is ListWithItems => Boolean(l && Array.isArray(l.items)));
  const settled = !enabled || (needFallback && !fallback ? !all.isPending : results.every((r) => !r.isPending));
  return { lists, settled };
}

/** Tick a list item (or un-tick it), optimistically. */
export const useListItemToggle = () => useListItemToggleIn(listKey);

/* ───────── Photos ───────── */

/** Enough for over an hour at the usual pace. The server keeps the same choice and order for some hours. */
const SLIDESHOW_PHOTOS = 200;

/**
 * The slideshow's photos. The list is a long one, so it is asked for less often than the rest; a photo or album that
 * changes still arrives at once through the live stream. The list is kept up to date at night too, when no photo is
 * up, so the morning does not start with a photo that has since been deleted or made private.
 */
export function useDisplayPhotos(enabled: boolean) {
  const { quiet } = useDisplay();
  const live = useLiveStreamOpen();
  return useQuery({
    queryKey: ['albums', 'display', 'slideshow'],
    queryFn: async () => asList<Photo>(await api.get(`/api/photos/slideshow${qs({ limit: SLIDESHOW_PHOTOS })}`)).filter((p) => Boolean(p?.displayUrl)),
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: quiet || live ? NIGHT_CHECK_MS : 5 * MIN,
    refetchIntervalInBackground: true,
  });
}

/* ───────── Discover ───────── */

export function useDisplaySuggestions(enabled: boolean) {
  const { quiet } = useDisplay();
  const poll = usePoll();
  return useQuery({
    queryKey: ['discover', 'display', 'suggestions'],
    queryFn: async () => asList<Suggestion>(await api.get('/api/discover/suggestions')),
    enabled,
    ...poll(5 * MIN, quiet),
  });
}

export function useDisplayNearby(today: IsoDate, enabled: boolean) {
  const poll = usePoll();
  const from = today;
  const to = addDaysIso(today, 14);
  return useLastKnown(useQuery({
    queryKey: ['discover', 'display', 'events', from, to],
    queryFn: async () => asList<NearbyEvent>(await api.get(`/api/discover/events${qs({ from, to })}`)),
    enabled,
    placeholderData: keepPreviousData,
    ...poll(5 * MIN),
  }));
}
