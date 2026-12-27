import { useCallback, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IntegrationsView, OptionalSourcePatch, SourceCredit } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { useSmartHomeOffered } from '../../shell/areas';
import { pathId } from '../../lib/apiPath';
import { toastError } from '../../ui';
import { useGoogleStatus } from './home/googleData';

/** Under `settings`, so it is asked again when the household's settings change. */
const KEY = ['settings', 'integrations'] as const;

/** What this household can connect or choose, and what needs attention: the server decides (admins only). */
export function useIntegrations() {
  const { isAdmin } = useAuth();
  return useQuery({ queryKey: KEY, queryFn: () => api.get<IntegrationsView>('/api/integrations'), enabled: isAdmin, staleTime: 30_000 });
}

/** Changes, each answered with the whole page as it now is. */
export function useIntegrationActions() {
  const qc = useQueryClient();
  const done = {
    onSuccess: (view: IntegrationsView) => qc.setQueryData(KEY, view),
    onError: toastError,
  };
  return {
    source: useMutation({ mutationFn: ({ id, patch }: { id: string; patch: OptionalSourcePatch }) => api.patch<IntegrationsView>(`/api/integrations/sources/${pathId(id)}`, patch), ...done }),
    lookup: useMutation({ mutationFn: ({ id, on }: { id: string; on: boolean }) => api.patch<IntegrationsView>(`/api/integrations/lookups/${pathId(id)}`, { on }), ...done }),
    removeKey: useMutation({ mutationFn: (id: string) => api.delete<IntegrationsView>(`/api/integrations/saved-keys/${pathId(id)}`), ...done }),
  };
}

export const useSourceCredits = () => useQuery({ queryKey: ['settings', 'credits'], queryFn: () => api.get<SourceCredit[]>('/api/integrations/credits'), staleTime: 5 * 60_000 });

/** What the settings search may find: only what the server says is on offer to this person. Not known yet: nothing. */
export function useOffers(): (what: string) => boolean {
  const view = useIntegrations().data;
  const google = useGoogleStatus().data;
  const calendarLinks = useSettings()?.integrationStatus?.calendarLinks;
  const smartHome = useSmartHomeOffered();
  const offers = useMemo(() => {
    const on = new Set<string>();
    // Possible here, whether or not the household has the area switched on: the switch for it can then be found.
    if (smartHome) on.add('smart-home');
    if (google && (google.connected || (google.configured && google.canConnect))) on.add('google-calendar');
    if (calendarLinks) on.add('calendar-links');
    if (view) {
      for (const part of [view.connections, view.sources, view.lookups]) for (const { id } of part) on.add(id);
      if (view.pictures) on.add('pictures');
      if (view.savedKeys.length) on.add('saved-keys');
    }
    return on;
  }, [view, google, calendarLinks, smartHome]);
  return useCallback((what) => offers.has(what), [offers]);
}
