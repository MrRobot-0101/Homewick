import { useQuery } from '@tanstack/react-query';
import type { Deal, DealKind, FreeDay, IsoDate, NearbyEvent, NearbyEventCategory, Suggestion, SuggestionAudience, SuggestionFocus, WeatherForecast } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { api, qs } from '../../lib/api';

/* Every key starts with the realtime Topic it depends on. */

export function useSuggestions(audience: SuggestionAudience | null, focus: SuggestionFocus = 'all') {
  const { me } = useAuth();
  return useQuery({
    queryKey: ['discover', 'suggestions', audience ?? 'all', focus, me?.id],
    queryFn: () => api.get<Suggestion[]>(`/api/discover/suggestions${qs({ audience, focus: focus === 'all' ? undefined : focus })}`),
    staleTime: 5 * 60_000,
  });
}

export function useNearbyEvents(from: IsoDate, to: IsoDate, category: NearbyEventCategory | null) {
  return useQuery({
    queryKey: ['discover', 'events', from, to, category ?? 'all'],
    queryFn: () => api.get<NearbyEvent[]>(`/api/discover/events${qs({ from, to, category })}`),
    staleTime: 5 * 60_000,
  });
}

export function useDeals(kind: DealKind | null) {
  return useQuery({
    queryKey: ['discover', 'deals', kind ?? 'all'],
    queryFn: () => api.get<Deal[]>(`/api/discover/deals${qs({ kind })}`),
    staleTime: 5 * 60_000,
  });
}

export function useFreeDays(from: IsoDate, to: IsoDate) {
  return useQuery({
    queryKey: ['discover', 'free-days', from, to],
    queryFn: () => api.get<FreeDay[]>(`/api/discover/free-days${qs({ from, to })}`),
    staleTime: 60_000,
  });
}

export function useWeather() {
  return useQuery({
    queryKey: ['weather'],
    queryFn: () => api.get<WeatherForecast>('/api/weather'),
    staleTime: 10 * 60_000,
  });
}
