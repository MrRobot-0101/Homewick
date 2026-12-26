/** Data for local events: lists, one event, household and personal settings, feeds and (admins) sources. */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AddLocalEventToCalendarInput,
  DiscoverAreaInfo,
  DiscoverFeedsInfo,
  DiscoverMemberPrefs,
  DiscoverPrefs,
  DiscoverPrefsInput,
  DiscoverSourcePatch,
  DiscoverSourceStatus,
  DiscoverSourcesOverview,
  LocalEvent,
  LocalEventCategory,
  LocalEventPage,
  LocalEventQuery,
} from '@homewick/shared';
import { api, apiRequest, qs } from '../../../lib/api';
import { withParentPin } from '../../auth/ParentPin';
import { toast, toastError } from '../../../ui';
import { showActionToast } from '../actionToast';
import { pathId } from '../../../lib/apiPath';

// Every key starts with 'discover' so the server's 'discover' live updates refresh them all.
const K = {
  list: (q: LocalEventQuery) => ['discover', 'local', 'list', q] as const,
  one: (id: string) => ['discover', 'local', 'one', id] as const,
  prefs: ['discover', 'local', 'prefs'] as const,
  me: ['discover', 'local', 'prefs-me'] as const,
  areas: ['discover', 'local', 'areas'] as const,
  feeds: ['discover', 'local', 'feeds'] as const,
  sources: ['discover', 'sources'] as const,
};

export function useLocalEvents(q: LocalEventQuery, enabled = true) {
  return useQuery({
    queryKey: K.list(q),
    queryFn: () => api.get<LocalEventPage>(`/api/discover/local${qs(q as Record<string, string | number | boolean | undefined>)}`),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  });
}

export function useLocalEvent(id: string | undefined) {
  return useQuery({
    queryKey: K.one(id ?? ''),
    queryFn: () => api.get<LocalEvent>(`/api/discover/local/${pathId(id)}`),
    enabled: Boolean(id),
    retry: false,
  });
}

export function useDiscoverPrefs() {
  return useQuery({ queryKey: K.prefs, queryFn: () => api.get<DiscoverPrefs>('/api/discover/prefs'), staleTime: 5 * 60_000 });
}

export function useMyDiscoverPrefs(enabled = true) {
  return useQuery({ queryKey: K.me, queryFn: () => api.get<DiscoverMemberPrefs>('/api/discover/prefs/me'), enabled, staleTime: 5 * 60_000 });
}

export function useAreas() {
  return useQuery({
    queryKey: K.areas,
    queryFn: () => api.get<{ areas: DiscoverAreaInfo[]; categories: { id: LocalEventCategory; label: string }[] }>('/api/discover/areas'),
    staleTime: Infinity,
  });
}

export function useFeeds(enabled = true) {
  return useQuery({ queryKey: K.feeds, queryFn: () => api.get<DiscoverFeedsInfo>('/api/discover/feeds'), enabled, staleTime: 5 * 60_000 });
}

export function useSources(enabled = true) {
  return useQuery({
    queryKey: K.sources,
    queryFn: () => api.get<DiscoverSourcesOverview>('/api/discover/admin/sources'),
    enabled,
    // While something is collecting, keep the page fresh.
    refetchInterval: (query) => ((query.state.data?.running.length ?? 0) > 0 ? 5_000 : false),
  });
}

/** Save / hide (each person's own marks). */
export function useMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, mark, on }: { id: string; mark: 'saved' | 'hidden'; on: boolean }) => api.put<LocalEvent>(`/api/discover/local/${pathId(id)}/${mark}`, { on }),
    onSuccess: (event, v) => {
      qc.setQueryData(K.one(event.id), event);
      void qc.invalidateQueries({ queryKey: ['discover', 'local', 'list'] });
      toast(v.mark === 'saved' ? (v.on ? 'Saved' : 'Removed from saved') : v.on ? 'Hidden — you won’t see it in lists' : 'Shown again', 'success');
    },
    onError: toastError,
  });
}

/**
 * Hide (or show again) one or several listings of a grouped card. It is always one request, so a lost connection
 * leaves the card either wholly hidden or not at all. Hiding offers Undo.
 */
export function useHideListings() {
  const qc = useQueryClient();
  const send = ({ ids, on }: { ids: string[]; on: boolean }) => api.put<{ ids: string[]; on: boolean }>('/api/discover/local/hidden', { ids, on });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['discover', 'local'] });
  const mutation = useMutation({
    mutationFn: send,
    onSettled: refresh,
    onSuccess: (r, v) => {
      const n = v.ids.length;
      if (!v.on) return toast(n === 1 ? 'Shown again' : `${n} showings shown again`, 'success');
      showActionToast({
        message: n === 1 ? 'Hidden. You won’t see this showing in lists.' : `Hidden ${n} showings. You won’t see them in lists.`,
        actionLabel: 'Undo',
        duration: 8000,
        onAction: () => send({ ids: v.ids, on: false }).then(refresh, toastError),
      });
    },
    onError: toastError,
  });
  return mutation;
}

export function useAddToCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AddLocalEventToCalendarInput }) => api.post<LocalEvent>(`/api/discover/local/${pathId(id)}/calendar`, input),
    onSuccess: (event) => {
      qc.setQueryData(K.one(event.id), event);
      void qc.invalidateQueries({ queryKey: ['discover'] });
      void qc.invalidateQueries({ queryKey: ['events'] });
    },
    onError: toastError,
  });
}

/**
 * A settings save that shows the choice at once, so that a second tap builds on the first. Saves go one at a
 * time, so their replies cannot arrive in the wrong order; only the last one's reply replaces what is shown.
 */
function useChoiceSave<I extends object, T extends object>(name: string, queryKey: readonly string[], url: string, choices: (input: I) => Partial<T>, saved: (qc: QueryClient, data: T) => void) {
  const qc = useQueryClient();
  const mutationKey = ['discover', name];
  return useMutation({
    mutationKey,
    scope: { id: name },
    mutationFn: (input: I) => api.put<T>(url, input),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData<T>(queryKey, (old) => old && { ...old, ...choices(input) });
    },
    onSuccess: (data) => {
      if (qc.isMutating({ mutationKey }) === 1) saved(qc, data);
    },
    onError: (err) => {
      toastError(err);
      void qc.invalidateQueries({ queryKey });
    },
  });
}

export function useSavePrefs() {
  return useChoiceSave<DiscoverPrefsInput, DiscoverPrefs>(
    'save-prefs',
    K.prefs,
    '/api/discover/prefs',
    // "Home" is worked out by the server, so it shows when the reply arrives.
    ({ home: _home, ...choices }) => choices,
    (qc, p) => {
      qc.setQueryData(K.prefs, p);
      void qc.invalidateQueries({ queryKey: ['discover'] });
    },
  );
}

export function useSaveMyPrefs() {
  return useChoiceSave<Partial<DiscoverMemberPrefs>, DiscoverMemberPrefs>(
    'save-my-prefs',
    K.me,
    '/api/discover/prefs/me',
    (choices) => choices,
    (qc, p) => qc.setQueryData(K.me, p),
  );
}

export function useFeedActions() {
  const qc = useQueryClient();
  const done = (info: DiscoverFeedsInfo | null) => {
    if (info) qc.setQueryData(K.feeds, info);
  };
  return {
    // Feed addresses are credentials (admins only); making, replacing or switching one off takes the admin's PIN.
    createPersonal: useMutation({
      mutationFn: () =>
        withParentPin({ title: 'Make your calendar link?', body: 'Any old link stops working.', confirmLabel: 'Make the link' }, (parentPin) =>
          api.post<DiscoverFeedsInfo>('/api/discover/feeds/personal', { parentPin }),
        ),
      onSuccess: done,
      onError: toastError,
    }),
    revokePersonal: useMutation({
      mutationFn: () =>
        withParentPin({ title: 'Switch off your calendar?', body: 'The link stops working straight away.', confirmLabel: 'Switch off', danger: true }, (parentPin) =>
          apiRequest<DiscoverFeedsInfo>('DELETE', '/api/discover/feeds/personal', { parentPin }),
        ),
      onSuccess: done,
      onError: toastError,
    }),
    // The household links are a lasting key to the household's feeds: replacing or switching them off takes an admin's PIN.
    rotateHousehold: useMutation({
      mutationFn: () =>
        withParentPin(
          { title: 'Make new household links?', body: 'All household and category links stop working. Personal links are unaffected.', confirmLabel: 'Make new links', danger: true },
          (parentPin) => api.post<DiscoverFeedsInfo>('/api/discover/feeds/household/rotate', { parentPin }),
        ),
      onSuccess: done,
      onError: toastError,
    }),
    revokeHousehold: useMutation({
      mutationFn: () =>
        withParentPin(
          { title: 'Switch the household links off?', body: 'All household and category links stop working. Personal links are unaffected.', confirmLabel: 'Switch off', danger: true },
          (parentPin) => apiRequest<DiscoverFeedsInfo>('DELETE', '/api/discover/feeds/household', { parentPin }),
        ),
      onSuccess: done,
      onError: toastError,
    }),
  };
}

export function useSourceActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: K.sources });
  return {
    patch: useMutation({
      mutationFn: ({ id, patch }: { id: string; patch: DiscoverSourcePatch }) => api.patch<DiscoverSourceStatus>(`/api/discover/admin/sources/${pathId(id)}`, patch),
      onSuccess: refresh,
      onError: toastError,
    }),
    sync: useMutation({
      mutationFn: (id: string) => api.post<DiscoverSourceStatus>(`/api/discover/admin/sources/${pathId(id)}/sync`),
      onMutate: () => setTimeout(refresh, 500),
      onSuccess: (s) => {
        void refresh();
        void qc.invalidateQueries({ queryKey: ['discover', 'local'] });
        const at = s.lastAttemptAt ?? '';
        if (s.lastSuccessAt && s.lastSuccessAt >= at) toast(`${s.label} is up to date`, 'success');
        else if (s.lastErrorAt && s.lastErrorAt >= at) toast(`${s.label}: ${s.lastError ?? 'it failed'}`, 'error');
        else toast(`${s.label} is still collecting`, 'info');
      },
      onError: (err) => {
        void refresh();
        toastError(err);
      },
    }),
    syncAll: useMutation({
      mutationFn: () => api.post<DiscoverSourcesOverview>('/api/discover/admin/sync'),
      onMutate: () => setTimeout(refresh, 500),
      onSuccess: (o) => {
        qc.setQueryData(K.sources, o);
        void qc.invalidateQueries({ queryKey: ['discover', 'local'] });
        toast(o.running.length ? 'Some sources are still collecting' : 'All sources checked', 'success');
      },
      onError: (err) => {
        void refresh();
        toastError(err);
      },
    }),
  };
}
