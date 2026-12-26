/**
 * Queries and mutations for the location feature. Every query key starts with
 * the realtime topic it depends on ("locations" or "places").
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChildLocationSharing,
  GeocodeResult,
  ID,
  List,
  LocationAdminSettings,
  LocationPrefs,
  LocationPrefsInput,
  LocationUpdate,
  MemberLocation,
  Place,
  PlaceInput,
  PlaceKind,
  PlaceReminder,
  PlaceReminderInput,
  TravelMode,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { pathId } from '../../lib/apiPath';
import { sameSession } from '../../lib/sessionOwner';

export const keys = {
  prefs: ['locations', 'prefs'] as const,
  family: ['locations', 'family'] as const,
  places: ['places', 'all'] as const,
  reminders: ['places', 'reminders'] as const,
  lists: ['lists', 'for-place-reminders'] as const,
  settings: ['locations', 'settings'] as const,
  children: ['locations', 'children'] as const,
};

export const DEFAULT_PREFS: LocationPrefs = {
  sharing: false,
  visibleToFamily: true,
  travelMode: 'drive',
  shareWith: 'adults',
  shareWithMemberIds: [],
  showOnDisplay: false,
  pausedUntil: null,
  state: 'off',
  recipients: [],
  lastSharedAt: null,
  keptForHours: 24,
};
export const DEFAULT_RADIUS_M = 150;

/* ───────── Prefs ───────── */

export function useLocationPrefs(enabled = true) {
  return useQuery({ queryKey: keys.prefs, queryFn: () => api.get<LocationPrefs>('/api/location/prefs'), enabled, staleTime: 5 * 60_000 });
}

export function useSaveLocationPrefs() {
  const qc = useQueryClient();
  // While a later change is still to be sent, an earlier answer is already out of date.
  const last = () => qc.isMutating({ mutationKey: keys.prefs }) === 1;
  return useMutation({
    mutationKey: keys.prefs,
    // One at a time, in the order they were tapped.
    scope: { id: 'location-prefs' },
    mutationFn: (patch: LocationPrefsInput) => api.put<LocationPrefs>('/api/location/prefs', patch),
    onMutate: async (patch) => {
      const still = sameSession();
      await qc.cancelQueries({ queryKey: keys.prefs });
      const previous = qc.getQueryData<LocationPrefs>(keys.prefs);
      // Pausing and who-receives-it are worked out by the server; only the plain choices show at once.
      const { pauseMinutes: _pause, chosen, forMember: _member, ...plain } = patch;
      const next: LocationPrefs = { ...(previous ?? DEFAULT_PREFS), ...plain };
      if (chosen) {
        const others = (next.shareWithMemberIds ?? []).filter((id) => id !== chosen.id);
        next.shareWithMemberIds = chosen.on ? [...others, chosen.id] : others;
      }
      qc.setQueryData<LocationPrefs>(keys.prefs, next);
      return { previous, still };
    },
    // Neither answer is put in the cache once someone else may be here: it is the person's who tapped.
    onError: (_err, _patch, ctx) => {
      if (ctx?.previous && ctx.still() && last()) qc.setQueryData(keys.prefs, ctx.previous);
    },
    onSuccess: (data, _patch, ctx) => {
      if (ctx.still() && last()) qc.setQueryData(keys.prefs, data);
    },
    onSettled: () => (last() ? qc.invalidateQueries({ queryKey: ['locations'] }) : undefined),
  });
}

/* ───────── Household settings (how long positions are kept) ───────── */

export function useLocationSettings(enabled = true) {
  return useQuery({ queryKey: keys.settings, queryFn: () => api.get<LocationAdminSettings>('/api/location/settings'), enabled, staleTime: 5 * 60_000 });
}

export function useSaveLocationSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<LocationAdminSettings>) => api.put<LocationAdminSettings>('/api/location/settings', patch),
    onSuccess: (data) => {
      qc.setQueryData(keys.settings, data);
      qc.invalidateQueries({ queryKey: ['locations'] });
    },
  });
}

/* ───────── Children's sharing (admins): the parents and guardians decide ───────── */

export function useChildSharing(enabled = true) {
  return useQuery({ queryKey: keys.children, queryFn: () => api.get<ChildLocationSharing[]>('/api/location/children'), enabled, staleTime: 60_000 });
}

export function useSetChildSharing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { memberId: string; sharing: boolean }) => api.put<ChildLocationSharing[]>(`/api/location/children/${pathId(v.memberId)}`, { sharing: v.sharing }),
    onSuccess: (data) => {
      qc.setQueryData(keys.children, data);
      qc.invalidateQueries({ queryKey: ['locations'] });
    },
  });
}

/** "1 hour", "24 hours", "7 days". */
export function hoursText(h: number): string {
  if (h % 24 === 0 && h >= 48) return `${h / 24} days`;
  return h === 1 ? '1 hour' : `${h} hours`;
}

/* ───────── Positions ───────── */

export function useFamilyLocations(refetchInterval: number | (() => number) = 5 * 60_000) {
  return useQuery({
    queryKey: keys.family,
    queryFn: () => api.get<MemberLocation[]>('/api/location/family'),
    refetchInterval,
  });
}

/** Send one fix. Resolves with what the server kept (null when it was discarded). */
export async function sendLocation(update: LocationUpdate): Promise<MemberLocation | null> {
  const res = await api.post<{ location: MemberLocation | null }>('/api/location', update);
  return res.location;
}

/* ───────── Places ───────── */

export function usePlaces() {
  return useQuery({ queryKey: keys.places, queryFn: () => api.get<Place[]>('/api/places') });
}

export function useSavePlace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: ID | null; input: PlaceInput }) => (id ? api.patch<Place>(`/api/places/${pathId(id)}`, input) : api.post<Place>('/api/places', input)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['places'] });
      qc.invalidateQueries({ queryKey: ['locations'] });
    },
  });
}

export function useDeletePlace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: ID) => api.delete(`/api/places/${pathId(id)}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['places'] });
      qc.invalidateQueries({ queryKey: ['locations'] });
    },
  });
}

export const searchAddress = (query: string) => api.get<GeocodeResult[]>(`/api/geocode${qs({ q: query })}`);

/* ───────── Place reminders ───────── */

export function usePlaceReminders() {
  return useQuery({ queryKey: keys.reminders, queryFn: () => api.get<PlaceReminder[]>('/api/place-reminders') });
}

export function useCreatePlaceReminder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PlaceReminderInput) => api.post<PlaceReminder>('/api/place-reminders', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['places'] }),
  });
}

export function useUpdatePlaceReminder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: ID; patch: Partial<PlaceReminderInput> }) => api.patch<PlaceReminder>(`/api/place-reminders/${pathId(id)}`, patch),
    onMutate: async ({ id, patch }) => {
      const still = sameSession();
      await qc.cancelQueries({ queryKey: keys.reminders });
      const previous = qc.getQueryData<PlaceReminder[]>(keys.reminders);
      if (previous) qc.setQueryData<PlaceReminder[]>(keys.reminders, previous.map((r) => (r.id === id ? { ...r, ...patch } : r)));
      return { previous, still };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous && ctx.still()) qc.setQueryData(keys.reminders, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['places'] }),
  });
}

export function useDeletePlaceReminder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: ID) => api.delete(`/api/place-reminders/${pathId(id)}`),
    onMutate: async (id) => {
      const still = sameSession();
      await qc.cancelQueries({ queryKey: keys.reminders });
      const previous = qc.getQueryData<PlaceReminder[]>(keys.reminders);
      if (previous) qc.setQueryData<PlaceReminder[]>(keys.reminders, previous.filter((r) => r.id !== id));
      return { previous, still };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous && ctx.still()) qc.setQueryData(keys.reminders, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['places'] }),
  });
}

/** Lists a reminder can open (e.g. the shopping list at the supermarket). */
export function useListsForReminders(enabled = true) {
  return useQuery({ queryKey: keys.lists, queryFn: () => api.get<List[]>('/api/lists'), enabled, staleTime: 60_000 });
}

/* ───────── Small shared bits ───────── */

export const PLACE_KINDS: { value: PlaceKind; label: string; icon: string }[] = [
  { value: 'home', label: 'Home', icon: '🏠' },
  { value: 'school', label: 'School', icon: '🏫' },
  { value: 'work', label: 'Work', icon: '💼' },
  { value: 'shop', label: 'Shop', icon: '🛒' },
  { value: 'other', label: 'Other', icon: '📍' },
];

export const PLACE_ICONS = ['🏠', '🏫', '💼', '🛒', '📍', '⚽', '🏊', '🎭', '🎵', '🏥', '🦷', '👵', '🚉', '⛪', '🌳', '☕', '💪', '📚', '🐕', '🏕️'];

export const TRAVEL_MODES: { value: TravelMode; label: string }[] = [
  { value: 'drive', label: 'Car' },
  { value: 'walk', label: 'Walk' },
  { value: 'cycle', label: 'Bike' },
  { value: 'transit', label: 'Bus or train' },
];

/** "just now", "12 min ago", "3 h ago", "yesterday", "4 days ago". */
export function timeAgo(iso: string, now: number): string {
  const mins = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(mins) || mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** Re-renders on a timer so "x min ago" stays honest. Returns the current time in ms. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, everyMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [everyMs]);
  return now;
}
