/** "Places near you": the places the server holds, a page at a time. */
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HiddenPlace, NearbyPlacesPage, PlaceDataSources, PlaceGroup } from '@homewick/shared';
import { api, qs } from '../../../lib/api';

export const PLACES_PAGE = 30;

export interface PlaceFilters {
  /** Left out: best for you now. */
  sort?: 'best' | 'near';
  group?: PlaceGroup;
  q?: string;
  maxDistanceKm?: number;
  openNow?: boolean;
  free?: boolean;
  indoor?: boolean;
  noFilms?: boolean;
}

/** No copy is kept for offline use: the places' providers limit how long they may be held. */
export function fetchPlaces(filters: PlaceFilters, offset: number, limit = PLACES_PAGE): Promise<NearbyPlacesPage> {
  return api.get<NearbyPlacesPage>(`/api/discover/places${qs({ ...filters, offset: offset || undefined, limit } as Record<string, string | number | boolean | undefined>)}`);
}

// Keys start with 'discover' so the server's 'discover' live updates refresh them.
export function useNearbyPlaces(filters: PlaceFilters) {
  return useInfiniteQuery({
    queryKey: ['discover', 'places', filters],
    queryFn: ({ pageParam }) => fetchPlaces(filters, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.places.length < last.total ? last.offset + last.places.length : undefined),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    // "Open now" goes out of date on a page left open.
    refetchInterval: 5 * 60_000,
  });
}

export function useOtherCinemas(maxDistanceKm: number | undefined, enabled: boolean) {
  const filters: PlaceFilters = { sort: 'near', group: 'cinema-theatre', noFilms: true, maxDistanceKm };
  return useQuery({ queryKey: ['discover', 'places', 'other-cinemas', filters], queryFn: () => fetchPlaces(filters, 0, 8), staleTime: 60_000, enabled, retry: false });
}

/** "Not for us" (and, with `mark: null`, its Undo) for the person signed in. */
export function useMarkPlace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { placeId: string; mark: 'never' | null }) => api.post<{ hidden: boolean }>('/api/discover/places/mark', v),
    onSettled: () => client.invalidateQueries({ queryKey: ['discover', 'places'] }),
  });
}

/** Whose information this home holds, for "Where places come from". */
export function usePlaceDataSources() {
  return useQuery({ queryKey: ['discover', 'credits'], queryFn: () => api.get<PlaceDataSources>('/api/discover/credits') });
}

/** What the person signed in has hidden. Like the list, no copy is kept for offline use. */
export function useHiddenPlaces() {
  return useQuery({ queryKey: ['discover', 'places', 'hidden'], queryFn: () => api.get<HiddenPlace[]>('/api/discover/places/hidden') });
}
