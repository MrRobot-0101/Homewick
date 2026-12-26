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
import { api, apiRequest } from '../../lib/api';
import { toast, toastError } from '../../ui';
import { withParentPin, withParentPinIfAsked, type ParentPinOptions } from '../auth/ParentPin';
import { pathId } from '../../lib/apiPath';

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
    queryFn: () => api.get<SafeguardingTranscript>(`/api/admin/ember/children/conversations/${pathId(id)}`),
    enabled: Boolean(id),
  });

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['assistant'] });
}

/** Some of the settings: a section may hold only some of its own. */
export type EmberConfigChange = { [K in keyof EmberConfig]?: EmberConfig[K] extends object ? Partial<EmberConfig[K]> : EmberConfig[K] };

/** Only the settings `next` changes from `current`, setting by setting within each section. Null when it changes none. */
export function configChanges(current: EmberConfig, next: EmberConfig): EmberConfigChange | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    const before: unknown = current[key as keyof EmberConfig];
    if (same(before, value)) continue;
    changes[key] =
      value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([k, v]) => !same((before as Record<string, unknown>)[k], v))) : value;
  }
  return Object.keys(changes).length ? (changes as EmberConfigChange) : null;
}

/** The PIN box for a change that leaves children less protected. */
const LESS_PROTECTION: ParentPinOptions = { title: 'Loosen a safeguard for children?', body: 'Confirm with your PIN.', confirmLabel: 'Confirm' };

/** A body with the PIN, once one has been typed. */
const withPin = <T extends object>(body: T, parentPin?: string) => (parentPin ? { ...body, parentPin } : body);

/** A DELETE that may need the PIN. Null when they cancel. */
const deleteAskingPin = (url: string, opts: ParentPinOptions) =>
  withParentPinIfAsked(opts, (parentPin) => apiRequest<{ ok: true }>('DELETE', url, parentPin ? { parentPin } : undefined));

/**
 * Save settings. The server asks for the admin's PIN to keep chats for less time, or to protect children less.
 * Null when they cancel.
 */
export const saveEmberConfig = (config: EmberConfigChange) =>
  withParentPinIfAsked(
    config.privacy?.retentionDays === undefined
      ? LESS_PROTECTION
      : {
          title: 'Keep chats for less time?',
          body: 'Older chats are deleted for everyone, children’s chats included. They can’t be brought back.',
          confirmLabel: 'Keep for less time',
          danger: true,
        },
    (parentPin) => api.put<EmberConfig>('/api/admin/ember/config', withPin(config, parentPin)),
  );

/**
 * Save what a change alters, and nothing else. Saves go one at a time, each worked out from what the one before
 * saved, so quick changes never undo each other.
 */
export function useSaveConfig() {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  return useMutation({
    scope: { id: 'ember-config' },
    mutationFn: async (change: (c: EmberConfig) => EmberConfig) => {
      const current = qc.getQueryData<EmberAdminState>(emberAdminKeys.state)?.config ?? (await api.get<EmberAdminState>('/api/admin/ember')).config;
      const changes = configChanges(current, change(structuredClone(current)));
      return changes ? saveEmberConfig(changes) : current;
    },
    onSuccess: (config) => {
      if (!config) return;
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

export function useProviderMutations() {
  const invalidate = useInvalidate();
  const done = (message: string) => () => {
    toast(message, 'success');
    void invalidate();
  };
  return {
    create: useMutation({ mutationFn: (input: EmberProviderInput) => api.post<EmberProvider>('/api/admin/ember/providers', input), onSuccess: done('Provider added'), onError: toastError }),
    // Changing or removing the moderation service can need the PIN. Null when they cancel: nothing was changed.
    update: useMutation({
      mutationFn: ({ id, input }: { id: ID; input: Partial<EmberProviderInput> }) =>
        withParentPinIfAsked(LESS_PROTECTION, (parentPin) => api.put<EmberProvider>(`/api/admin/ember/providers/${pathId(id)}`, withPin(input, parentPin))),
      onSuccess: (saved) => saved && done('Provider saved')(),
      onError: toastError,
    }),
    remove: useMutation({
      mutationFn: (id: ID) => deleteAskingPin(`/api/admin/ember/providers/${pathId(id)}`, LESS_PROTECTION),
      onSuccess: (gone) => gone && done('Provider removed')(),
      onError: toastError,
    }),
    test: useMutation({
      mutationFn: (id: ID) => api.post<{ ok: boolean; message: string; models: string[]; latencyMs: number | null }>(`/api/admin/ember/providers/${pathId(id)}/test`),
      onSuccess: (r) => {
        toast(r.message, r.ok ? 'success' : 'error');
        void invalidate();
      },
      onError: toastError,
    }),
  };
}

export function useSetMemberAccess() {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  return useMutation({
    // One at a time, each worked out from the person's row as the save before left it.
    scope: { id: 'ember-access' },
    // Letting a child use Ember is confirmed with the parent's PIN (the server checks it).
    mutationFn: ({ member, change }: { member: EmberMemberAccess; change: (m: EmberMemberAccess) => EmberMemberAccessInput }) => {
      const latest = qc.getQueryData<EmberAdminState>(emberAdminKeys.state)?.members.find((m) => m.memberId === member.memberId) ?? member;
      const input = change(latest);
      const url = `/api/admin/ember/members/${pathId(member.memberId)}`;
      return member.role === 'child' && input.enabled
        ? withParentPin({ title: `Let ${member.name} use Ember?`, body: 'You can read their chats with Ember, and switch it off again at any time.', confirmLabel: 'Allow' }, (parentPin) =>
            api.put<EmberMemberAccess>(url, { ...input, parentPin }),
          )
        : // More for a child (messages, areas, cloud AI) asks too; the server says when.
          withParentPinIfAsked({ title: `Give ${member.name} more with Ember?`, body: 'Confirm with your PIN.', confirmLabel: 'Confirm' }, (parentPin) =>
            api.put<EmberMemberAccess>(url, withPin(input, parentPin)),
          );
    },
    onSuccess: (saved) => {
      if (!saved) return;
      qc.setQueryData<EmberAdminState>(emberAdminKeys.state, (s) => (s ? { ...s, members: s.members.map((m) => (m.memberId === saved.memberId ? saved : m)) } : s));
      void invalidate();
    },
    onError: toastError,
  });
}

/** Change the restricted categories: only the list that changes is sent, and saves go one at a time. */
function useSaveSafety() {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  return useMutation({
    scope: { id: 'ember-safety' },
    mutationFn: async (change: (s: EmberSafetySettings) => Partial<EmberSafetySettings>) => {
      const current = qc.getQueryData<EmberAdminState>(emberAdminKeys.state)?.safety ?? (await api.get<EmberAdminState>('/api/admin/ember')).safety;
      const next = change(current);
      return withParentPinIfAsked(LESS_PROTECTION, (parentPin) => api.put<EmberSafetySettings>('/api/admin/ember/safety', withPin(next, parentPin)));
    },
    onSuccess: (safety) => {
      if (!safety) return;
      qc.setQueryData<EmberAdminState>(emberAdminKeys.state, (s) => (s ? { ...s, safety } : s));
      void invalidate();
    },
    onError: toastError,
  });
}

export function useRules() {
  const invalidate = useInvalidate();
  return {
    add: useMutation({ mutationFn: (input: { text: string; scope: EmberRuleScope }) => api.post<EmberRule>('/api/admin/ember/rules', input), onSuccess: () => void invalidate(), onError: toastError }),
    remove: useMutation({
      mutationFn: ({ id, text }: { id: ID; text: string }) =>
        deleteAskingPin(`/api/admin/ember/rules/${pathId(id)}`, { title: `Stop blocking “${text}”?`, body: 'Confirm with your PIN.', confirmLabel: 'Remove' }),
      onSuccess: () => void invalidate(),
      onError: toastError,
    }),
    safety: useSaveSafety(),
    test: useMutation({ mutationFn: (input: { text: string; child: boolean }) => api.post<EmberRuleTestResult>('/api/admin/ember/rules/test', input), onError: toastError }),
  };
}

export const useDiagnostics = () => useMutation({ mutationFn: () => api.post<EmberDiagnostics>('/api/admin/ember/diagnostics'), onError: toastError });

export const fetchModels = (id: ID) => api.get<{ ok: boolean; message: string; models: string[] }>(`/api/admin/ember/providers/${pathId(id)}/models`);

export const CURRENCY_SYMBOL: Record<string, string> = { GBP: '£', EUR: '€', USD: '$' };
export const money = (n: number, currency: string) => {
  const sym = CURRENCY_SYMBOL[currency] ?? '';
  if (n === 0) return `${sym}0`;
  if (n < 0.01) return `under ${sym}0.01`;
  return `${sym}${n.toFixed(2)}`;
};
