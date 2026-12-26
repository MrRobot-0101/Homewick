import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Challenge, ChallengeInput, Plan, PlanConfirmPreview, PlanEditInput, PlanEditResult, PlanFeedbackInput, PlanModeInfo, PlanRequestPatch, PlanSummary,
  PlannerSettings, ProactiveSettings, ProactiveSuggestion, RegionalStatus, TasteAction, TasteExplicit, TasteProfile,
} from '@homewick/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { toastError } from '../../../ui';
import { pathId } from '../../../lib/apiPath';

/* Every key starts with 'discover': the server publishes that topic after every planner change. */

export interface PlannerInfo {
  settings: PlannerSettings;
  modes: PlanModeInfo[];
  regional: RegionalStatus;
  hasOrigin: boolean;
}

export function usePlannerInfo() {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'planner', me?.id], queryFn: () => api.get<PlannerInfo>('/api/discover/planner'), enabled: !!me && !isDisplay, staleTime: 5 * 60_000 });
}

export function usePlans() {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'plans', me?.id], queryFn: () => api.get<PlanSummary[]>('/api/discover/plans'), enabled: !!me && !isDisplay });
}

export function usePlan(id: string | null) {
  return useQuery({ queryKey: ['discover', 'plan', id], queryFn: () => api.get<Plan>(`/api/discover/plans/${pathId(id)}`), enabled: !!id });
}

export function usePreview() {
  return useMutation({ mutationFn: (body: { text?: string; request?: PlanRequestPatch }) => api.post<Plan>('/api/discover/plans/preview', body) });
}

export function useStartPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { text?: string; request?: PlanRequestPatch }) => api.post<Plan>('/api/discover/plans', body),
    onSuccess: (p) => {
      qc.setQueryData(['discover', 'plan', p.id], p);
      void qc.invalidateQueries({ queryKey: ['discover', 'plans'] });
    },
    onError: toastError,
  });
}

/** Changes that return the plan. A 409 (someone else changed it) refetches so the person sees the latest. */
function usePlanMutation<I, O>(fn: (input: I) => Promise<O>, planOf: (o: O) => Plan) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (o) => {
      const p = planOf(o);
      qc.setQueryData(['discover', 'plan', p.id], p);
      void qc.invalidateQueries({ queryKey: ['discover', 'plans'] });
    },
    onError: (err, _v) => {
      toastError(err);
      void qc.invalidateQueries({ queryKey: ['discover', 'plan'] });
    },
  });
}

export const useEditPlan = (id: string) => usePlanMutation((e: PlanEditInput) => api.post<PlanEditResult>(`/api/discover/plans/${pathId(id)}/edit`, e), (r) => r.plan);
export const useUndoPlan = (id: string) => usePlanMutation((version: number) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/undo`, { version }), (p) => p);
export const useSharePlan = (id: string) => usePlanMutation((b: { version: number; memberIds: string[] }) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/share`, b), (p) => p);
export const useVote = (id: string) => usePlanMutation((b: { optionId: string; vote: 'yes' | 'maybe' | 'no' }) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/vote`, b), (p) => p);
export const useConfirm = (id: string) => usePlanMutation((b: { version: number; optionId: string; confirmKey: string; acceptWarnings?: boolean }) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/confirm`, b), (p) => p);
export const useCancelPlan = (id: string) => usePlanMutation((removeFromCalendar: boolean) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/cancel`, { removeFromCalendar }), (p) => p);
export const useFeedback = (id: string) => usePlanMutation((f: PlanFeedbackInput) => api.post<Plan>(`/api/discover/plans/${pathId(id)}/feedback`, f), (p) => p);

export function useConfirmPreview(id: string) {
  return useMutation({ mutationFn: (b: { version: number; optionId: string }) => api.post<PlanConfirmPreview>(`/api/discover/plans/${pathId(id)}/confirm/preview`, b), onError: toastError });
}

export function useAlternatives(planId: string, optionId: string | null, stopId: string | null) {
  return useQuery({
    queryKey: ['discover', 'plan', planId, 'alternatives', optionId, stopId],
    queryFn: () => api.get<{ stopId: string; alternatives: { placeId: string; title: string; note: string }[] }>(`/api/discover/plans/${pathId(planId)}/alternatives?optionId=${encodeURIComponent(optionId!)}&stopId=${encodeURIComponent(stopId!)}`),
    enabled: !!optionId && !!stopId,
  });
}

/* ── What Ember knows about me ── */

export function useTaste() {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'taste', me?.id], queryFn: () => api.get<TasteProfile>('/api/discover/taste'), enabled: !!me && !isDisplay });
}

export function useTasteChange() {
  const qc = useQueryClient();
  return {
    save: useMutation({
      mutationFn: (b: { explicit: Partial<TasteExplicit>; onboarded?: boolean }) => api.put<TasteProfile>('/api/discover/taste', b),
      onSuccess: (p) => qc.setQueryData(['discover', 'taste', p.memberId], p),
      onError: toastError,
    }),
    act: useMutation({
      mutationFn: (a: TasteAction) => api.post<TasteProfile>('/api/discover/taste/action', a),
      onSuccess: (p) => {
        qc.setQueryData(['discover', 'taste', p.memberId], p);
        void qc.invalidateQueries({ queryKey: ['discover', 'suggestions'] });
        void qc.invalidateQueries({ queryKey: ['discover', 'personalisation'] });
      },
      onError: toastError,
    }),
  };
}

/* ── Proactive ── */

export function useProactive() {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'proactive', me?.id], queryFn: () => api.get<ProactiveSuggestion | null>('/api/discover/proactive'), enabled: !!me && !isDisplay, staleTime: 15 * 60_000 });
}

export function useProactiveAct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { id: string; action: 'show' | 'cheaper' | 'another-weekend' | 'dismiss' | 'stop' }) => api.post<{ request: PlanRequestPatch | null }>(`/api/discover/proactive/${pathId(b.id)}`, { action: b.action }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['discover', 'proactive'] }),
    onError: toastError,
  });
}

export function useProactiveSettings() {
  const { me, isDisplay } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['discover', 'proactive-settings', me?.id], queryFn: () => api.get<ProactiveSettings>('/api/discover/proactive/settings'), enabled: !!me && !isDisplay });
  const save = useMutation({
    // One at a time, so the last change made is the one kept.
    scope: { id: 'proactive-settings' },
    mutationFn: (p: Partial<ProactiveSettings>) => api.put<ProactiveSettings>('/api/discover/proactive/settings', p),
    onSuccess: (s) => qc.setQueryData(['discover', 'proactive-settings', me?.id], s),
    onError: toastError,
  });
  return { q, save };
}

/* ── Challenges and memories ── */

/** The server says whether this person may hide, undo or remove a challenge (a child may not, for household ones). */
export type ChallengeView = Challenge & { canManage?: boolean };

export function useChallenges() {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'challenges', me?.id], queryFn: () => api.get<ChallengeView[]>('/api/discover/challenges'), enabled: !!me && !isDisplay });
}

export function useChallengeChange() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['discover', 'challenges'] });
  return {
    create: useMutation({ mutationFn: (c: ChallengeInput) => api.post<Challenge>('/api/discover/challenges', c), onSuccess: done, onError: toastError }),
    patch: useMutation({ mutationFn: (b: { id: string; patch: { title?: string; target?: number; dismissed?: boolean } }) => api.patch<Challenge>(`/api/discover/challenges/${pathId(b.id)}`, b.patch), onSuccess: done, onError: toastError }),
    tick: useMutation({ mutationFn: (b: { id: string; title: string }) => api.post<Challenge>(`/api/discover/challenges/${pathId(b.id)}/entries`, { title: b.title }), onSuccess: done, onError: toastError }),
    untick: useMutation({ mutationFn: (b: { id: string; entryId: string }) => api.delete<Challenge>(`/api/discover/challenges/${pathId(b.id)}/entries/${pathId(b.entryId)}`), onSuccess: done, onError: toastError }),
    remove: useMutation({ mutationFn: (id: string) => api.delete(`/api/discover/challenges/${pathId(id)}`), onSuccess: done, onError: toastError }),
  };
}

export interface Memory {
  planId: string;
  date: string;
  title: string;
  places: string[];
  verdict: string | null;
  memory: string;
  albumId: string | null;
}

export function useMemories(range: 'all' | 'year') {
  const { me, isDisplay } = useAuth();
  return useQuery({ queryKey: ['discover', 'memories', me?.id, range], queryFn: () => api.get<Memory[]>(`/api/discover/memories?range=${range}`), enabled: !!me && !isDisplay });
}

export const pounds = (minor: number) => `£${(minor / 100).toFixed(minor % 100 ? 2 : 0)}`;
