import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OnboardingState, OnboardingUpdate } from '@homewick/shared';
import { api } from '../../lib/api';
import { toastError } from '../../ui';

/** Under the `settings` topic, so a change on another device refreshes it. */
export const ONBOARDING_KEY = ['settings', 'onboarding'] as const;

export function useOnboarding(enabled = true) {
  return useQuery({ queryKey: ONBOARDING_KEY, queryFn: () => api.get<OnboardingState>('/api/onboarding'), enabled, staleTime: 30_000 });
}

export function useUpdateOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (u: OnboardingUpdate) => api.put<OnboardingState>('/api/onboarding', u),
    onSuccess: (data) => qc.setQueryData(ONBOARDING_KEY, data),
    onError: toastError,
  });
}
