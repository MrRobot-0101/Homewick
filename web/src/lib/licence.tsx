/**
 * The household's edition as the server reports it (GET /api/licence). It is only for showing the right
 * screens: every Plus capability is checked again by the server on each request, so changing anything here
 * unlocks nothing. The server's `licence` topic refreshes it on every device when a licence changes.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Lock, Sparkles } from 'lucide-react';
import { FEATURE_INFO, type FeatureAccess, type FeatureId, type LicenceSummary } from '@homewick/shared';
import { api, ApiRequestError } from './api';
import { useAuth } from './auth';
import { Button } from '../ui';
import './licence.css';

export const LICENCE_KEY = ['licence'] as const;

export function useLicence() {
  return useQuery({ queryKey: LICENCE_KEY, queryFn: () => api.get<LicenceSummary>('/api/licence'), staleTime: 60_000 });
}

/** How a Plus capability is available now. Unknown (still loading, or offline with nothing cached): treated as full, the server decides. */
export function useFeature(feature: FeatureId): { access: FeatureAccess; canManage: boolean; loading: boolean } {
  const q = useLicence();
  return { access: q.data?.features[feature] ?? 'full', canManage: q.data?.canManage ?? false, loading: q.isLoading };
}

/**
 * Whether to ask the server for a Plus capability's data: only once the licence says it is fully available,
 * so a household without it never makes a request the server would refuse (the server still checks).
 */
export function useEntitled(feature: FeatureId): boolean {
  const { access, loading } = useFeature(feature);
  return !loading && access === 'full';
}

/**
 * True when adding to or changing a Plus area is locked (the free edition): disable its "Add" buttons and put a
 * <PlusBadge /> on them, so nobody fills in a form only to be told on Save. `null` is an area of Homewick Free: never locked.
 */
export function usePlusLocked(feature: FeatureId | null): boolean {
  const q = useLicence();
  return feature !== null && (q.data?.features[feature] ?? 'full') !== 'full';
}

/** For a button in a Plus area: `<PlusLock feature="trips.manage">{(locked) => <Button disabled={locked}>Add {locked && <PlusBadge />}</Button>}</PlusLock>`. */
export function PlusLock({ feature, children }: { feature: FeatureId; children: (locked: boolean) => ReactNode }) {
  return <>{children(usePlusLocked(feature))}</>;
}

/**
 * A button that starts or saves a change in a Plus area: greyed out and marked Plus while the area is locked. Use it to
 * open an empty form, and as Save in a form that can also be opened to look at a saved record (which stays readable).
 * Not for a button beside a saved record in a list: there the mark squeezes the record on a phone. Use `usePlusLocked`, and
 * put the mark in the heading.
 */
export function PlusButton({ feature, disabled, children, ...rest }: ComponentProps<typeof Button> & { feature: FeatureId | null }) {
  const locked = usePlusLocked(feature);
  return (
    <Button {...rest} disabled={disabled || locked}>
      {children} {locked && <PlusBadge />}
    </Button>
  );
}

/** Did the server refuse this because it needs Plus? */
export function isPlusRequired(err: unknown): err is ApiRequestError {
  return err instanceof ApiRequestError && err.status === 403 && err.code === 'plus_required';
}

/** A small "Plus" mark beside a locked control or menu entry. */
export function PlusBadge({ locked = true }: { locked?: boolean }) {
  return (
    <span className="lic-badge" title="Part of Homewick Plus">
      {locked ? <Lock size={12} aria-hidden /> : <Sparkles size={12} aria-hidden />}
      Plus
    </span>
  );
}

/**
 * Explains, in place of (or above) a Plus capability, why it is not available. Admins get a link to
 * Settings → Licence; other grown-ups a plain explanation; children only the explanation (never a purchase prompt).
 */
export function PlusNotice({ feature, children, compact }: { feature: FeatureId; children?: ReactNode; compact?: boolean }) {
  const { access, canManage } = useFeature(feature);
  const { role } = useAuth();
  if (access === 'full') return null;
  const info = FEATURE_INFO[feature];
  const readOnly = access === 'readOnly';
  return (
    <div className={compact ? 'lic-notice lic-notice--compact' : 'lic-notice'} role="note">
      <Lock size={16} aria-hidden className="lic-notice__icon" />
      <div className="lic-notice__text">
        <strong>
          {info.name} <PlusBadge />
        </strong>
        <span>
          {children ??
            (readOnly ? 'Still visible. Changes need Plus.' : info.summary)}
        </span>
        {canManage ? (
          <Link to="/settings/licence" className="lic-notice__link">
            See Plus and the free trial
          </Link>
        ) : role === 'child' ? null : (
          <span className="lic-notice__ask">A family admin can turn this on.</span>
        )}
      </div>
    </div>
  );
}

/** Shows `children` with full access, `locked` otherwise (defaults to a PlusNotice). */
export function PlusGate({ feature, children, locked }: { feature: FeatureId; children: ReactNode; locked?: ReactNode }) {
  const { access } = useFeature(feature);
  if (access === 'full') return <>{children}</>;
  return <>{locked ?? <PlusNotice feature={feature} />}</>;
}
