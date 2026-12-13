/**
 * The calendar's optional "Local events" layer: what Discover has found nearby, shown as day decorations
 * (never as family events, and never added to the calendar on its own). Off by default; each person turns
 * it on for themselves (remembered on this device), like the Bills layer. Long runs (a panto on for
 * five weeks) show on their first and last day only, so they don't crowd every day.
 */
import { useCallback, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { CalendarLayerEvent } from '@homewick/shared';
import { api, qs } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useModuleEnabled } from '../../../shell/areas';
import type { DayDecor, DecorLookup } from '../../calendar/data';
import { dayKey, type ViewRange } from '../../calendar/dates';
import './calendarLayer.css';

const KEY = 'homewick-calendar-local-events';
/** Runs longer than this many days show on their first and last day only. */
const LONG_RUN_DAYS = 3;

export interface LocalEventsLayer {
  /** Discover is on and this is a signed-in person (not the wall display). */
  allowed: boolean;
  on: boolean;
  toggle(): void;
}

export function useLocalEventsLayer(): LocalEventsLayer {
  const { role } = useAuth();
  const enabled = useModuleEnabled();
  const allowed = role !== null && role !== 'display' && enabled('discover');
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

const addDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

const spanDays = (e: CalendarLayerEvent) => Math.round((Date.parse(`${e.endDate}T12:00:00Z`) - Date.parse(`${e.startDate}T12:00:00Z`)) / 86_400_000) + 1;

/** The day lookup with each day's local events added, when the layer is on. */
export function useDecorWithLocalEvents(range: ViewRange, layer: LocalEventsLayer, get: DecorLookup): DecorLookup {
  const from = dayKey(range.start);
  const to = dayKey(range.end);
  const q = useQuery({
    queryKey: ['discover', 'layer', from, to],
    queryFn: () => api.get<CalendarLayerEvent[]>(`/api/discover/layer${qs({ from, to })}`),
    enabled: layer.on,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarLayerEvent[]>();
    if (!layer.on || !Array.isArray(q.data)) return m;
    const put = (d: string, e: CalendarLayerEvent) => {
      if (d < from || d > to) return;
      const list = m.get(d);
      if (list) list.push(e);
      else m.set(d, [e]);
    };
    for (const e of q.data) {
      if (spanDays(e) > LONG_RUN_DAYS) {
        put(e.startDate, e);
        put(e.endDate, e);
        continue;
      }
      for (let d = e.startDate; d <= e.endDate; d = addDay(d)) put(d, e);
    }
    return m;
  }, [layer.on, q.data, from, to]);
  return useCallback<DecorLookup>(
    (day) => {
      const base = get(day);
      const localEvents = byDay.get(day);
      if (!localEvents) return base;
      const decor: DayDecor = base ? { ...base, localEvents } : { holidays: [], bins: [], binsMoved: false, weather: null, localEvents };
      return decor;
    },
    [get, byDay],
  );
}
