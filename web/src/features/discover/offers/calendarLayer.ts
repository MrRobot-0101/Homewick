/**
 * The calendar's optional offer layers (Settings → Memberships → On the family calendar): exclusive member
 * events, offer end dates, ballot deadlines and ticket releases, shown as day decorations — never as family
 * events, and never with codes. All off by default; nothing is fetched until a grown-up switches one on.
 */
import { useCallback, useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { OfferCalendarItem } from '@homewick/shared';
import { api, qs } from '../../../lib/api';
import { useModuleEnabled } from '../../../shell/areas';
import type { DayDecor, DecorLookup } from '../../calendar/data';
import { dayKey, type ViewRange } from '../../calendar/dates';
import { useOfferPrefs } from './data';

const LAYER_PARAM: Record<'memberEvents' | 'expiries' | 'ballots' | 'releases', OfferCalendarItem['layer']> = {
  memberEvents: 'member-events',
  expiries: 'expiries',
  ballots: 'ballots',
  releases: 'releases',
};

const addDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** The day lookup with each day's offer items added, for the layers the household switched on. */
export function useDecorWithOffers(range: ViewRange, get: DecorLookup): DecorLookup {
  const enabled = useModuleEnabled()('discover');
  const prefs = useOfferPrefs();
  const layers = enabled && prefs.data ? (Object.keys(LAYER_PARAM) as (keyof typeof LAYER_PARAM)[]).filter((k) => prefs.data!.layers[k]).map((k) => LAYER_PARAM[k]) : [];
  const from = dayKey(range.start);
  const to = dayKey(range.end);
  const q = useQuery({
    queryKey: ['discover', 'offer-calendar', from, to, layers.join(',')],
    queryFn: () => api.get<OfferCalendarItem[]>(`/api/discover/offers/calendar${qs({ from, to, layers: layers.join(',') })}`),
    enabled: layers.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const byDay = useMemo(() => {
    const m = new Map<string, OfferCalendarItem[]>();
    if (!layers.length || !Array.isArray(q.data)) return m;
    for (const it of q.data) {
      // A member event over a weekend shows on each of its days (within the view).
      for (let d = it.startDate < from ? from : it.startDate, n = 0; d <= it.endDate && d <= to && n < 31; d = addDay(d), n++) {
        const list = m.get(d);
        if (list) list.push(it);
        else m.set(d, [it]);
      }
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers.join(','), q.data, from, to]);
  return useCallback<DecorLookup>(
    (day) => {
      const base = get(day);
      const offers = byDay.get(day);
      if (!offers) return base;
      const decor: DayDecor = base ? { ...base, offers } : { holidays: [], bins: [], binsMoved: false, weather: null, offers };
      return decor;
    },
    [get, byDay],
  );
}

export const OFFER_LAYER_ICON: Record<OfferCalendarItem['layer'], string> = {
  'member-events': '⭐',
  expiries: '⌛',
  ballots: '🎟️',
  releases: '⏰',
};
