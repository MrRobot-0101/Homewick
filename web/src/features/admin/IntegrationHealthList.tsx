import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleMinus } from 'lucide-react';
import type { IntegrationHealth, IntegrationStatus } from '@homewick/shared';
import { api, isRefusal } from '../../lib/api';
import { Button, LoadingBlock } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { ErrorNote, Panel, Pill, type Tone } from '../settings/components';
import { clock, whenText } from './format';
import './admin.css';

const STATUS: Record<IntegrationStatus, { label: string; tone: Tone; Icon: typeof CircleCheck }> = {
  ok: { label: 'Working', tone: 'success', Icon: CircleCheck },
  warning: { label: 'Needs a look', tone: 'warning', Icon: CircleAlert },
  error: { label: 'Not working', tone: 'danger', Icon: CircleAlert },
  unknown: { label: 'Not heard from yet', tone: 'neutral', Icon: CircleHelp },
  off: { label: 'Not set up', tone: 'neutral', Icon: CircleMinus },
};

/** What to check, in plain words, for each integration. */
const WHERE: Record<string, string> = {
  homeassistant: 'check the address and token in Settings → Smart home',
  gcal: 'reconnect in Settings → Calendars',
  anthropic: 'check the key and account credit',
  weather: 'check the server’s internet connection',
  'bank-holidays': 'check the server’s internet connection',
  geocode: 'check the server’s internet connection',
  'council-bins': 'see Settings → Bin days',
  push: 'check the server’s internet connection',
  dvla: 'check the DVLA key in Settings → Vehicles',
  'fuel-prices': 'a retailer feed may be down',
  'energy-reference': 'last prices still used',
  octopus: 'check the Octopus details in Renewals → Energy',
  ticketmaster: 'check the Ticketmaster key',
  'deal-feeds': 'check the feed addresses',
  pangolin: 'check the Pangolin resource and PUBLIC_URL',
};

/** The one-line explanation shown under an integration: what happened, since when, and what to check. */
export function troubleshooting(h: IntegrationHealth): string | null {
  const where = WHERE[h.name];
  if (h.status === 'error' || h.status === 'warning') {
    const since = h.lastSuccessAt ? `Failing since ${whenText(h.lastSuccessAt)}` : null;
    if (since && where) return `${since} — ${where}.`;
    if (since) return `${since}.`;
    return where ? `${where[0].toUpperCase()}${where.slice(1)}.` : null;
  }
  if (h.status === 'unknown' && h.name === 'pangolin') return 'Not used yet. Open Homewick through it once.';
  return null;
}

export function IntegrationHealthList() {
  const q = useQuery({
    queryKey: ['settings', 'integrations-health'],
    queryFn: () => api.get<IntegrationHealth[]>('/api/admin/integrations'),
    refetchInterval: 60_000,
  });
  const [showOff, setShowOff] = useState(false);

  if (q.isLoading) return <LoadingBlock label="Checking services…" />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const on = q.data.filter((h) => h.status !== 'off');
  const off = q.data.filter((h) => h.status === 'off');
  const problems = on.filter((h) => h.status === 'error' || h.status === 'warning').length;

  return (
    <SettingsSection
      title="Status"
      actions={problems ? <Pill tone="danger">{problems === 1 ? '1 problem' : `${problems} problems`}</Pill> : on.length ? <Pill tone="success">All fine</Pill> : undefined}
    >
      <Panel>
        {on.length === 0 ? (
          <p className="muted adm-empty">Nothing is set up yet.</p>
        ) : (
          <ul className="set-rows">
            {on.map((h) => (
              <HealthRow key={h.name} h={h} />
            ))}
          </ul>
        )}
        {off.length > 0 && (
          <div className="adm-more">
            <Button variant="ghost" size="sm" onClick={() => setShowOff((v) => !v)} aria-expanded={showOff}>
              {showOff ? 'Hide' : 'Show'} {off.length === 1 ? '1 service' : `${off.length} services`} not set up
            </Button>
            {showOff && (
              <ul className="set-rows">
                {off.map((h) => (
                  <HealthRow key={h.name} h={h} />
                ))}
              </ul>
            )}
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}

function HealthRow({ h }: { h: IntegrationHealth }) {
  const s = STATUS[h.status];
  const help = troubleshooting(h);
  const lastProblem = typeof h.detail.lastProblem === 'string' ? h.detail.lastProblem : null;
  return (
    <li className="set-row adm-health">
      <span className={`set-row__icon adm-icon adm-icon--${s.tone}`} aria-hidden>
        {h.status === 'unknown' ? <CircleDashed size={20} /> : <s.Icon size={20} />}
      </span>
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{h.label}</span>
          <Pill tone={s.tone}>{s.label}</Pill>
        </div>
        {h.message && h.status !== 'off' && !(h.status === 'unknown' && help) && <p className="adm-msg">{h.message}</p>}
        {help && <p className="adm-help">{help}</p>}
        <div className="set-row__meta">
          {h.lastSuccessAt && <span className="set-meta">Last worked {whenText(h.lastSuccessAt)}</span>}
          {h.lastErrorAt && h.status !== 'error' && <span className="set-meta">Last problem {whenText(h.lastErrorAt)}{lastProblem ? `: ${lastProblem}` : ''}</span>}
          {h.lastErrorAt && h.status === 'error' && <span className="set-meta">Failed at {clock(h.lastErrorAt)}</span>}
        </div>
      </div>
    </li>
  );
}
