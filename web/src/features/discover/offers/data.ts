import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DiscoverFeedsInfo,
  ID,
  Membership,
  MembershipInput,
  MembershipsInfo,
  Offer,
  OfferDraft,
  OfferInput,
  OfferKind,
  OfferLinkImportResult,
  OfferPage,
  OfferPrefs,
  OfferPrefsInput,
  OfferPriceCheck,
  OfferPriceCheckInput,
  OfferQuery,
} from '@homewick/shared';
import { api, ApiRequestError, qs } from '../../../lib/api';
import { toastError } from '../../../ui';
import { pathId } from '../../../lib/apiPath';

/* Every key starts with the realtime Topic ('discover'), so a change anywhere refreshes these. */

export function useOffers(q: OfferQuery, enabled = true) {
  return useQuery({
    queryKey: ['discover', 'offers', q],
    queryFn: () =>
      api.get<OfferPage>(
        `/api/discover/offers${qs({
          section: q.section,
          kind: q.kind,
          q: q.q,
          minPercent: q.minPercent,
          eligibleOnly: q.eligibleOnly ? 1 : undefined,
          maxDistanceKm: q.maxDistanceKm,
          budget: q.budget,
          people: q.people,
          from: q.from,
          to: q.to,
          verifiedOnly: q.verifiedOnly ? 1 : undefined,
          saved: q.saved ? 1 : undefined,
          includeHidden: q.includeHidden ? 1 : undefined,
          limit: q.limit,
        })}`,
      ),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useOffer(id: ID | null) {
  return useQuery({
    queryKey: ['discover', 'offer', id],
    queryFn: async () => {
      const offer = await api.get<Offer>(`/api/discover/offers/${pathId(id)}`);
      // Only the offer that was asked for is shown.
      if (offer?.id !== id) throw new ApiRequestError(404, 'not_found', 'Not found');
      return offer;
    },
    enabled: !!id,
    staleTime: 30_000,
  });
}

export function useMemberships(enabled = true) {
  return useQuery({ queryKey: ['discover', 'memberships'], queryFn: () => api.get<MembershipsInfo>('/api/discover/memberships'), staleTime: 5 * 60_000, enabled });
}

export function useOfferPrefs() {
  return useQuery({ queryKey: ['discover', 'offer-prefs'], queryFn: () => api.get<OfferPrefs>('/api/discover/offers/prefs'), staleTime: 5 * 60_000 });
}

export function usePriceChecks(enabled = true) {
  return useQuery({ queryKey: ['discover', 'offer-prices'], queryFn: () => api.get<OfferPriceCheck[]>('/api/discover/offers/prices'), staleTime: 60_000, enabled });
}

export function useDiscoverFeeds(enabled = true) {
  return useQuery({ queryKey: ['discover', 'feeds'], queryFn: () => api.get<DiscoverFeedsInfo>('/api/discover/feeds'), staleTime: 5 * 60_000, enabled, retry: false });
}

/** Writes. Each refreshes everything under 'discover' once it lands. */
export function useOfferActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['discover'] });
  const opts = { onSuccess: done, onError: toastError };
  return {
    mark: useMutation({ mutationFn: (v: { id: ID; saved?: boolean; hidden?: boolean }) => api.post<Offer>(`/api/discover/offers/${pathId(v.id)}/mark`, { saved: v.saved, hidden: v.hidden }), ...opts }),
    confirm: useMutation({ mutationFn: (id: ID) => api.post<Offer>(`/api/discover/offers/${pathId(id)}/confirm`), ...opts }),
    create: useMutation({ mutationFn: (input: OfferInput) => api.post<Offer>('/api/discover/offers', input), ...opts }),
    update: useMutation({ mutationFn: (v: { id: ID; input: Partial<OfferInput> }) => api.patch<Offer>(`/api/discover/offers/${pathId(v.id)}`, v.input), ...opts }),
    remove: useMutation({ mutationFn: (id: ID) => api.delete(`/api/discover/offers/${pathId(id)}`), ...opts }),
    addPrice: useMutation({ mutationFn: (input: OfferPriceCheckInput) => api.post<OfferPriceCheck>('/api/discover/offers/prices', input), ...opts }),
    removePrice: useMutation({ mutationFn: (id: ID) => api.delete(`/api/discover/offers/prices/${pathId(id)}`), ...opts }),
    readEmail: useMutation({ mutationFn: (text: string) => api.post<OfferDraft>('/api/discover/offers/import/email', { text }), onError: toastError }),
    readLink: useMutation({ mutationFn: (url: string) => api.post<OfferLinkImportResult>('/api/discover/offers/import/link', { url }), onError: toastError }),
  };
}

export function useMembershipActions() {
  const qc = useQueryClient();
  const opts = { onSuccess: () => qc.invalidateQueries({ queryKey: ['discover'] }), onError: toastError };
  return {
    create: useMutation({ mutationFn: (input: MembershipInput) => api.post<Membership>('/api/discover/memberships', input), ...opts }),
    update: useMutation({ mutationFn: (v: { id: ID; input: Partial<MembershipInput> }) => api.patch<Membership>(`/api/discover/memberships/${pathId(v.id)}`, v.input), ...opts }),
    remove: useMutation({ mutationFn: (id: ID) => api.delete(`/api/discover/memberships/${pathId(id)}`), ...opts }),
    prefs: useMutation({ mutationFn: (input: OfferPrefsInput) => api.put<OfferPrefs>('/api/discover/offers/prefs', input), ...opts }),
  };
}

export const KIND_LABELS: Record<OfferKind, string> = {
  'free-tickets': 'Free tickets',
  'discounted-tickets': 'Discounted tickets',
  'member-event': 'Member event',
  ballot: 'Ballot',
  'ticket-release': 'Ticket release',
  'theme-park': 'Theme park',
  restaurant: 'Food & drink',
  spa: 'Spa',
  hotel: 'Hotel & stays',
  'two-for-one': '2 for 1',
  'last-minute': 'Last minute',
  seasonal: 'Seasonal',
  'cinema-theatre': 'Cinema & theatre',
  'day-out': 'Day out',
};

export const KIND_EMOJI: Partial<Record<OfferKind, string>> = {
  'free-tickets': '🎟️',
  ballot: '🎟️',
  'ticket-release': '⏰',
  'member-event': '⭐',
  'theme-park': '🎢',
  restaurant: '🍽️',
  spa: '💆',
  hotel: '🛏️',
  'cinema-theatre': '🎭',
  'two-for-one': '2️⃣',
  'day-out': '🧭',
};
