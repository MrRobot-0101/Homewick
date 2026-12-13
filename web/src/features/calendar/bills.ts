/**
 * The calendar's optional "Bills" layer: every payment Money counts (routine monthly ones included) on
 * its day. Off by default, so routine payments never crowd the family calendar; grown-ups only, and
 * only while Money is switched on. Children and the wall display never ask for it.
 */
import { useCallback, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { MoneyCalendarItem } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useModuleEnabled } from '../../shell/areas';
import type { DayDecor, DecorLookup } from './data';
import { dayKey, type ViewRange } from './dates';

const KEY = 'homewick-calendar-bills';

export interface BillsLayer {
  /** May this person see bills at all (a grown-up, with Money on)? */
  allowed: boolean;
  /** Shown right now. */
  on: boolean;
  toggle(): void;
}

export function useBillsLayer(): BillsLayer {
  const { isAdult } = useAuth();
  const enabled = useModuleEnabled();
  const allowed = isAdult && enabled('money');
  const [stored, setStored] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setStored((prev) => {
      try {
        localStorage.setItem(KEY, prev ? '0' : '1');
      } catch {
        /* not remembered */
      }
      return !prev;
    });
  }, []);
  return { allowed, on: allowed && stored, toggle };
}

/** The day lookup with each day's bills added, when the layer is on. */
export function useDecorWithBills(range: ViewRange, layer: BillsLayer, get: DecorLookup): DecorLookup {
  const from = dayKey(range.start);
  const to = dayKey(range.end);
  const q = useQuery({
    queryKey: ['money', 'calendar', from, to],
    queryFn: () => api.get<MoneyCalendarItem[]>(`/api/money/calendar${qs({ from, to })}`),
    enabled: layer.on,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const byDay = useMemo(() => {
    const m = new Map<string, MoneyCalendarItem[]>();
    if (!layer.on || !Array.isArray(q.data)) return m;
    for (const b of q.data) {
      const list = m.get(b.date);
      if (list) list.push(b);
      else m.set(b.date, [b]);
    }
    return m;
  }, [layer.on, q.data]);
  return useCallback<DecorLookup>(
    (day) => {
      const base = get(day);
      const bills = byDay.get(day);
      if (!bills) return base;
      const decor: DayDecor = base ? { ...base, bills } : { holidays: [], bins: [], binsMoved: false, weather: null, bills };
      return decor;
    },
    [get, byDay],
  );
}
