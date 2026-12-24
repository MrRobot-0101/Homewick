import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Category, HouseholdSettings, ID, Member, SettingsPatch } from '@homewick/shared';
import { api } from './api';

/** All family members (cached; refreshed by the "members" topic). */
export function useMembers(): Member[] {
  const q = useQuery({ queryKey: ['members'], queryFn: () => api.get<Member[]>('/api/members'), staleTime: 5 * 60_000 });
  return q.data ?? [];
}

/** Lookup helper: `const member = useMemberMap().get(id)`. */
export function useMemberMap(): Map<ID, Member> {
  const members = useMembers();
  return useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
}

export function useSettings({ enabled = true } = {}): HouseholdSettings | undefined {
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<HouseholdSettings>('/api/settings'), staleTime: 5 * 60_000, enabled }).data;
}

/** With a `queue`, saves of that name go one at a time, in order. */
export function useUpdateSettings(queue?: string) {
  const qc = useQueryClient();
  return useMutation({
    ...(queue ? { scope: { id: queue } } : {}),
    mutationFn: (patch: SettingsPatch) => api.patch<HouseholdSettings>('/api/settings', patch),
    onSuccess: (data) => qc.setQueryData(['settings'], data),
  });
}

export function useCategories(): Category[] {
  return useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/api/categories'), staleTime: 5 * 60_000 }).data ?? [];
}

/**
 * Formats a time per the household 12h/24h preference: `fmt(new Date())` → "18:30" / "6:30 pm". In the device's own
 * time zone unless `timeZone` names another; one the browser does not know falls back to the device's.
 */
export function useTimeFormatter(timeZone?: string): (d: Date | string) => string {
  const tf = useSettings()?.timeFormat ?? '24h';
  return useMemo(() => {
    // 24-hour times keep their leading zero ("07:30", "00:57"); 12-hour times do not ("7:30 am").
    const options: Intl.DateTimeFormatOptions = { hour: tf === '12h' ? 'numeric' : '2-digit', minute: '2-digit', hour12: tf === '12h' };
    let f: Intl.DateTimeFormat;
    try {
      f = new Intl.DateTimeFormat('en-GB', { ...options, timeZone });
    } catch {
      f = new Intl.DateTimeFormat('en-GB', options);
    }
    return (d: Date | string) => f.format(typeof d === 'string' ? new Date(d) : d).replace(/\s?(am|pm)/i, (m) => m.trim().toLowerCase().padStart(3, ' '));
  }, [tf, timeZone]);
}
