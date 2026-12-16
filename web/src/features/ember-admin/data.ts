import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EmberActivity,
  EmberAdminState,
  EmberCloudAllowance,
  EmberConfig,
  EmberConsentState,
  EmberDiagnostics,
  EmberMemberAccess,
  EmberMemberAccessInput,
  EmberProvider,
  EmberProviderInput,
  EmberRule,
  EmberRuleScope,
  EmberRuleTestResult,
  EmberSafetySettings,
  EmberUsageSummary,
  ID,
  SafeguardingChild,
  SafeguardingTranscript,
} from '@homewick/shared';
import { api } from '../../lib/api';
import { toast, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';

/** Under the `assistant` topic, so the server's realtime "assistant" messages refresh them. */
export const emberAdminKeys = {
  state: ['assistant', 'admin', 'state'] as const,
  activity: ['assistant', 'admin', 'activity'] as const,
  usage: (days: number) => ['assistant', 'admin', 'usage', days] as const,
  allowance: ['assistant', 'admin', 'allowance'] as const,
  children: ['assistant', 'admin', 'children'] as const,
  transcript: (id: ID) => ['assistant', 'admin', 'children', id] as const,
};

export const useEmberAdmin = () => useQuery({ queryKey: emberAdminKeys.state, queryFn: () => api.get<EmberAdminState>('/api/admin/ember') });
export const useEmberActivity = () => useQuery({ queryKey: emberAdminKeys.activity, queryFn: () => api.get<EmberActivity[]>('/api/admin/ember/activity') });
export const useEmberUsage = (days: number) =>
  useQuery({ queryKey: emberAdminKeys.usage(days), queryFn: () => api.get<EmberUsageSummary>(`/api/admin/ember/usage?days=${days}`) });

/** Homewick Cloud only: the household's Ember allowance, as Homewick Cloud reports it (the server caches it for a minute). */
export const useCloudAllowance = (enabled: boolean) =>
  useQuery({ queryKey: emberAdminKeys.allowance, queryFn: () => api.get<EmberCloudAllowance>('/api/admin/ember/allowance'), enabled, staleTime: 60_000 });

/** Children's Ember chats, for admins (safeguarding). Refreshes live as a child chats. */
export const useChildrenChats = () => useQuery({ queryKey: emberAdminKeys.children, queryFn: () => api.get<SafeguardingChild[]>('/api/admin/ember/children') });
export const useTranscript = (id: ID | null) =>
  useQuery({
    queryKey: emberAdminKeys.transcript(id ?? ''),
    queryFn: () => api.get<SafeguardingTranscript>(`/api/admin/ember/children/conversations/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
  });

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['assistant'] });
}

/** Save the whole config, built from the latest saved one so two panels never undo each other. */
export function useSaveConfig() {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (change: (c: EmberConfig) => EmberConfig) => {
      const current = qc.getQueryData<EmberAdminState>(emberAdminKeys.state)?.config ?? (await api.get<EmberAdminState>('/api/admin/ember')).config;
      return api.put<EmberConfig>('/api/admin/ember/config', change(structuredClone(current)));
    },
    onSuccess: (config) => {
      qc.setQueryData<EmberAdminState>(emberAdminKeys.state, (s) => (s ? { ...s, config } : s));
      void invalidate();
    },
    onError: toastError,
  });
}

/** An admin has read Ember's privacy note and agrees; `enable` switches Ember on as well. */
export function useAgreeToEmber() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ version, enable }: { version: string; enable: boolean }) => api.post<EmberConsentState>('/api/admin/ember/consent', { version, accept: true, enable }),
    onSuccess: (_c, v) => {
      if (v.enable) toast('Ember is on', 'success');
      void invalidate();
    },
    onError: toastError,
  });
}

/** An admin agrees to share allergies and diets with Ember (health information: its own yes). */
export function useAgreeToDietary() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ version }: { version: string }) => api.post<EmberConsentState>('/api/admin/ember/consent/dietary', { version, accept: true }),
    onSuccess: () => void invalidate(),
    onError: toastError,
  });
}

export function useProviderMutations() {
  const invalidate = useInvalidate();
  const done = (message: string) => () => {
    toast(message, 'success');
    void invalidate();
  };
  return {
    create: useMutation({ mutationFn: (input: EmberProviderInput) => api.post<EmberProvider>('/api/admin/ember/providers', input), onSuccess: done('Provider added'), onError: toastError }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: ID; input: Partial<EmberProviderInput> }) => api.put<EmberProvider>(`/api/admin/ember/providers/${id}`, input),
      onSuccess: done('Provider saved'),
      onError: toastError,
    }),
    remove: useMutation({ mutationFn: (id: ID) => api.delete(`/api/admin/ember/providers/${id}`), onSuccess: done('Provider removed'), onError: toastError }),
    test: useMutation({
      mutationFn: (id: ID) => api.post<{ ok: boolean; message: string; models: string[]; latencyMs: number | null }>(`/api/admin/ember/providers/${id}/test`),
      onSuccess: (r) => {
        toast(r.message, r.ok ? 'success' : 'error');
        void invalidate();
      },
      onError: toastError,
    }),
  };
}

export function useSetMemberAccess() {
  const invalidate = useInvalidate();
  return useMutation({
    // Letting a child use Ember is confirmed with the parent's PIN (the server checks it).
    mutationFn: ({ id, input, child, name }: { id: ID; input: EmberMemberAccessInput; child?: boolean; name?: string }) =>
      child && input.enabled
        ? withParentPin({ title: `Let ${name ?? 'this child'} use Ember?`, body: 'You can read their chats with Ember, and switch it off again at any time.', confirmLabel: 'Allow' }, (parentPin) =>
            api.put<EmberMemberAccess>(`/api/admin/ember/members/${id}`, { ...input, parentPin }),
          )
        : api.put<EmberMemberAccess>(`/api/admin/ember/members/${id}`, input),
    onSuccess: () => void invalidate(),
    onError: toastError,
  });
}

export function useRules() {
  const invalidate = useInvalidate();
  return {
    add: useMutation({ mutationFn: (input: { text: string; scope: EmberRuleScope }) => api.post<EmberRule>('/api/admin/ember/rules', input), onSuccess: () => void invalidate(), onError: toastError }),
    remove: useMutation({ mutationFn: (id: ID) => api.delete(`/api/admin/ember/rules/${id}`), onSuccess: () => void invalidate(), onError: toastError }),
    safety: useMutation({ mutationFn: (s: EmberSafetySettings) => api.put<EmberSafetySettings>('/api/admin/ember/safety', s), onSuccess: () => void invalidate(), onError: toastError }),
    test: useMutation({ mutationFn: (input: { text: string; child: boolean }) => api.post<EmberRuleTestResult>('/api/admin/ember/rules/test', input), onError: toastError }),
  };
}

export const useDiagnostics = () => useMutation({ mutationFn: () => api.post<EmberDiagnostics>('/api/admin/ember/diagnostics'), onError: toastError });

export const fetchModels = (id: ID) => api.get<{ ok: boolean; message: string; models: string[] }>(`/api/admin/ember/providers/${id}/models`);

export const CURRENCY_SYMBOL: Record<string, string> = { GBP: '£', EUR: '€', USD: '$' };
export const money = (n: number, currency: string) => {
  const sym = CURRENCY_SYMBOL[currency] ?? '';
  if (n === 0) return `${sym}0`;
  if (n < 0.01) return `under ${sym}0.01`;
  return `${sym}${n.toFixed(2)}`;
};
