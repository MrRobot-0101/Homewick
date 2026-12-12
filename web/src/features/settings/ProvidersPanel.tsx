import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleMinus, ExternalLink } from 'lucide-react';
import type { ProviderInfo, ProviderLicenceStatus, ProvidersOverview, ProviderState } from '@hearth/shared';
import { api } from '../../lib/api';
import { LoadingBlock, Switch, confirmDialog, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, Panel, Pill, type Tone } from './components';

export const providersQueryKey = ['settings', 'providers'] as const;

/** The provider registry as this server sees it (GET /api/admin/providers). Admins only. */
export function useProviders() {
  return useQuery({ queryKey: providersQueryKey, queryFn: () => api.get<ProvidersOverview>('/api/admin/providers') });
}

const LICENCE: Record<ProviderLicenceStatus, { label: string; tone: Tone }> = {
  approved: { label: 'Licensed', tone: 'success' },
  'agreement-required': { label: 'Needs an agreement', tone: 'warning' },
  'non-commercial': { label: 'Non-commercial only', tone: 'warning' },
  'household-supplied': { label: 'Your own feeds', tone: 'info' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

const STATE_TONE: Record<ProviderState, Tone> = {
  active: 'success',
  'off-by-admin': 'neutral',
  'off-by-default': 'neutral',
  'needs-setup': 'warning',
  'awaiting-approval': 'warning',
  'not-for-commercial-use': 'neutral',
  'not-for-this-deployment': 'neutral',
  withdrawn: 'neutral',
};

const PERMISSIONS: [keyof ProviderInfo['permissions'], string][] = [
  ['commercial', 'Commercial use'],
  ['cloud', 'Homewick Cloud'],
  ['selfHosted', 'Self-hosted'],
  ['cache', 'Caching'],
  ['aiSummaries', 'AI summaries'],
  ['spokenBriefings', 'Spoken briefings'],
];

const isLink = (doc: string) => /^https?:\/\//i.test(doc);

function cacheText(minutes: number | null): string {
  if (minutes === null) return '';
  if (minutes % (24 * 60) === 0) return ` (up to ${minutes / (24 * 60)} day${minutes === 24 * 60 ? '' : 's'})`;
  if (minutes % 60 === 0) return ` (up to ${minutes / 60} hour${minutes === 60 ? '' : 's'})`;
  return ` (up to ${minutes} minutes)`;
}

/** Settings → Integrations → Data providers: what each outside data source's licence allows, and an on/off switch where it may run. */
export function ProvidersPanel() {
  const q = useProviders();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<ProviderInfo>(`/api/admin/providers/${encodeURIComponent(id)}`, { enabled }),
    onSuccess: (p) => {
      qc.setQueryData<ProvidersOverview>(providersQueryKey, (old) => (old ? { ...old, providers: old.providers.map((x) => (x.id === p.id ? p : x)) } : old));
      qc.invalidateQueries({ queryKey: ['settings', 'integrations-health'] });
      toast(`${p.label} ${p.enabled ? 'switched on' : 'switched off'}`, 'success');
    },
    onError: toastError,
  });

  if (q.isLoading) return <LoadingBlock label="Checking data providers…" />;
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const { deployment, commercial, providers } = q.data;
  const active = providers.filter((p) => p.state === 'active').length;
  /** Switching off the only weather provider stops the forecast and the weather-based ideas: say so first. */
  const onToggle = async (p: ProviderInfo, enabled: boolean) => {
    const lastWeather = !enabled && p.category === 'weather' && !providers.some((x) => x.id !== p.id && x.category === 'weather' && x.state === 'active');
    if (
      lastWeather &&
      !(await confirmDialog({
        title: `Switch off ${p.label}?`,
        body: 'It is the only weather provider running, so the weather on Today and in Discover will stop.',
        confirmLabel: 'Switch off',
        danger: true,
      }))
    )
      return;
    toggle.mutate({ id: p.id, enabled });
  };

  return (
    <SettingsSection
      title="Data providers"
      description={
        <>
          Where weather, places, events and offers come from. This server is{' '}
          <strong>{deployment === 'cloud' ? 'Homewick Cloud' : 'self-hosted'}</strong>
          {commercial ? ', run commercially' : ', for personal use'}.
        </>
      }
      actions={<Pill tone={active ? 'success' : 'neutral'}>{active === 1 ? '1 running' : `${active} running`}</Pill>}
    >
      <Panel>
        <ul className="set-rows">
          {providers.map((p) => (
            <ProviderRow key={p.id} p={p} busy={toggle.isPending && toggle.variables?.id === p.id} onToggle={(enabled) => void onToggle(p, enabled)} />
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

function ProviderRow({ p, busy, onToggle }: { p: ProviderInfo; busy: boolean; onToggle: (enabled: boolean) => void }) {
  const licence = LICENCE[p.licence.status];
  const docs = p.licence.documentation;
  return (
    <li className="set-row set-row--provider">
      <span className="set-row__icon">{p.state === 'active' ? <CircleCheck size={18} /> : <CircleMinus size={18} />}</span>
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{p.label}</span> <Pill tone={STATE_TONE[p.state]}>{p.state === 'active' ? 'Running' : 'Off'}</Pill> <Pill tone={licence.tone}>{licence.label}</Pill>
        </div>
        <div className="set-row__meta">
          <span className="set-meta">{p.stateMessage}</span>
        </div>
        {/* The licence's small print, for whoever runs the server: folded away so the list stays readable. */}
        <p className="set-meta set-provider__summary">{p.licence.summary}</p>
        <details className="set-provider__more">
          <summary>Technical details</summary>
        <div className="set-provider__perms" aria-label="What the licence allows">
          {PERMISSIONS.map(([key, label]) => {
            const allowed = Boolean(p.permissions[key]);
            return (
              <span key={key} className={allowed ? 'set-provider__perm is-yes' : 'set-provider__perm is-no'}>
                {allowed ? '✓' : '✕'} {label}
                {key === 'cache' && allowed ? cacheText(p.permissions.cacheMaxMinutes) : ''}
              </span>
            );
          })}
        </div>
        <dl className="set-provider__facts">
          {p.attribution && (
            <>
              <dt>Attribution</dt>
              <dd>
                {p.attribution.text}
                {p.attribution.licence ? ` (${p.attribution.licence})` : ''}
              </dd>
            </>
          )}
          <dt>Rate limit</dt>
          <dd>{p.rateLimit}</dd>
          {p.licence.approvalReference && (
            <>
              <dt>Approval</dt>
              <dd>{p.licence.approvalReference}</dd>
            </>
          )}
          {p.notes && (
            <>
              <dt>Notes</dt>
              <dd>{p.notes}</dd>
            </>
          )}
          {docs.length > 0 && (
            <>
              <dt>Terms</dt>
              <dd className="set-provider__docs">
                {docs.map((doc) =>
                  isLink(doc) ? (
                    <a key={doc} href={doc} target="_blank" rel="noreferrer noopener">
                      {doc.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')} <ExternalLink size={12} aria-hidden />
                    </a>
                  ) : (
                    <span key={doc}>{doc}</span>
                  ),
                )}
                <span className="muted"> · reviewed {p.licence.reviewedOn}</span>
              </dd>
            </>
          )}
        </dl>
        </details>
      </div>
      <div className="set-row__actions">
        {p.switchable ? (
          <Switch checked={p.enabled || p.state === 'needs-setup'} onChange={onToggle} disabled={busy} label={<span className="sr-only">Use {p.label}</span>} />
        ) : null}
      </div>
    </li>
  );
}
