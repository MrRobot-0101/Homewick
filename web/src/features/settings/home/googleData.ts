import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GoogleCalendarInfo, GoogleImportRange, GoogleImportResult, GoogleSyncOptionsInput, GoogleSyncStatus, ID } from '@hearth/shared';
import { api } from '../../../lib/api';
import { isPrivateUrl } from './util';

/*
 * Google Calendar sync shares the `feeds` realtime Topic with subscribed
 * calendars (the server publishes it whenever a connection or a linked calendar
 * changes), so every key starts with it.
 */
export const GCAL_STATUS_KEY = ['feeds', 'gcal', 'status'] as const;
export const GCAL_CALENDARS_KEY = ['feeds', 'gcal', 'calendars'] as const;

/** The signed-in member's own Google connection (never any tokens). */
export const useGoogleStatus = () => useQuery({ queryKey: GCAL_STATUS_KEY, queryFn: () => api.get<GoogleSyncStatus>('/api/gcal/status') });

/** The calendars on the connected Google account. Asks Google each time, so only while connected and working. */
export const useGoogleCalendars = (enabled: boolean) =>
  useQuery({ queryKey: GCAL_CALENDARS_KEY, queryFn: () => api.get<GoogleCalendarInfo[]>('/api/gcal/calendars'), enabled, retry: false, staleTime: 5 * 60_000 });

/** After a change that answers with the new status: show it at once, and refresh the calendar if events may have changed. */
function useApplyStatus() {
  const qc = useQueryClient();
  return (next: GoogleSyncStatus, eventsToo = true) => {
    qc.setQueryData(GCAL_STATUS_KEY, next);
    if (eventsToo) qc.invalidateQueries({ queryKey: ['events'] });
  };
}

/** "Also send Hearth changes to Google" and the import range. */
export function useGoogleOptions() {
  const apply = useApplyStatus();
  return useMutation({
    mutationFn: (input: GoogleSyncOptionsInput) => api.put<GoogleSyncStatus>('/api/gcal/options', input),
    onSuccess: (next) => apply(next),
  });
}

/** Bring the linked calendars in again. Safe to repeat: nothing is doubled. */
export function useGoogleImport() {
  const apply = useApplyStatus();
  return useMutation({
    mutationFn: (range?: Partial<GoogleImportRange>) => api.post<GoogleImportResult>('/api/gcal/import', range ?? {}),
    onSuccess: (result) => apply(result.status),
  });
}

/** Clear clashes from the list (all of them when no ids are given). */
export function useDismissConflicts() {
  const apply = useApplyStatus();
  return useMutation({
    mutationFn: (ids?: ID[]) => api.post<GoogleSyncStatus>('/api/gcal/conflicts/dismiss', ids ? { ids } : {}),
    onSuccess: (next) => apply(next, false),
  });
}

/**
 * Google only sends people back to an address that starts with https:// on a
 * public domain name (or to localhost, for trying things out). Says which rule
 * the address Hearth would use breaks, or null when it should be accepted.
 */
export function redirectProblem(redirectUri: string): 'not-https' | 'not-public' | null {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return 'not-public';
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return null;
  if (isPrivateUrl(redirectUri) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[')) return 'not-public';
  if (url.protocol !== 'https:') return 'not-https';
  return null;
}

export const REDIRECT_PROBLEM_TEXT: Record<'not-https' | 'not-public', string> = {
  'not-https': 'Google only sends people back to addresses that start with https://. Open Homewick through its secure internet address and connect from there.',
  'not-public': "Google only sends people back to a proper internet address such as https://homewick.example.com — not a home-network address like this one. Open Homewick through its internet address and connect from there.",
};
