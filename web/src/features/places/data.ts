import { useQuery } from '@tanstack/react-query';
import type { MapStatus, PlaceSearchResult } from '@homewick/shared';
import { api, qs } from '../../lib/api';

/** Whether place search and the map can be shown, and the credit to show with them. */
export function useMapStatus(enabled = true): MapStatus | undefined {
  return useQuery({ queryKey: ['map-status'], queryFn: () => api.get<MapStatus>('/api/map/status'), staleTime: 5 * 60_000, enabled }).data;
}

/** Only ever called when the person asks (Search button or Enter), never as they type. */
export const searchPlaces = (q: string, anywhere: boolean) => api.get<PlaceSearchResult[]>(`/api/places/search${qs({ q: q.trim(), anywhere: anywhere ? 1 : undefined })}`);

export const reversePlace = (lat: number, lon: number) => api.get<PlaceSearchResult | null>(`/api/places/reverse${qs({ lat, lon })}`);

export const TILE_URL = '/api/map/tiles/{z}/{x}/{y}.png';
