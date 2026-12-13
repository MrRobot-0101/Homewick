import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { differenceInMinutes, format, isToday, isYesterday } from 'date-fns';
import type { AssistantStatus, BriefingKind, ID } from '@homewick/shared';
import { api } from '../../lib/api';

/** Every key starts with the `assistant` topic so realtime invalidation reaches it. */
export const assistantKeys = {
  status: ['assistant', 'status'] as const,
  conversations: ['assistant', 'conversations'] as const,
  conversation: (id: ID) => ['assistant', 'conversation', id] as const,
  prefs: ['assistant', 'prefs'] as const,
  briefing: (scope: 'me' | 'household') => ['assistant', 'briefing', scope] as const,
};

export function useAssistantStatus(enabled = true) {
  return useQuery({ queryKey: assistantKeys.status, queryFn: () => api.get<AssistantStatus>('/api/assistant/status'), staleTime: 60_000, enabled });
}

/** Which briefing makes sense to ask for right now: morning before noon, evening after. */
export function briefingKindNow(now = new Date()): BriefingKind {
  return now.getHours() < 12 ? 'morning' : 'evening';
}

export function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return 'Hello';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export function firstName(name: string | undefined | null): string {
  return name?.trim().split(/\s+/)[0] ?? '';
}

/** "just now", "12 min ago", "3 hours ago", "yesterday", "2 Dec". */
export function timeAgo(iso: string, now = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const mins = differenceInMinutes(now, then);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (isToday(then) || mins < 6 * 60) {
    const hours = Math.floor(mins / 60);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (isYesterday(then)) return 'yesterday';
  return format(then, then.getFullYear() === now.getFullYear() ? 'd MMM' : 'd MMM yyyy');
}

/** Re-renders on a slow tick so relative times stay honest. */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}
