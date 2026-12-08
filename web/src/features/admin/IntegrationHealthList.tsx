import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleMinus, FlaskConical } from 'lucide-react';
import type { IntegrationHealth, IntegrationStatus } from '@hearth/shared';
import { api } from '../../lib/api';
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
  homeassistant: "check Home Assistant is running and the address and token in Settings → Smart home are right",
  gcal: 'open Settings → Calendars and reconnect Google if it asks',
  anthropic: 'check the Anthropic key below and that the account has credit',
  weather: "the forecast service may be having a break; Homewick shows the last forecast meanwhile. Check the server can reach the internet",
  'bank-holidays': 'check the server can reach the internet; the saved dates are still used',
  geocode: 'check the server can reach the internet',
  'council-bins': "open Settings → Bin days to see what the council said; councils change their websites now and then",
  push: "check the server can reach the internet. Phones that have been reset need notifications switching on again",
  dvla: 'check the DVLA key in Settings → Vehicles',
  'fuel-prices': 'fuel prices come from the retailers’ own feeds; one may be down for a while',
  'energy-reference': 'reference prices are fetched now and then; the last ones are still used',
  octopus: 'check the Octopus details in Renewals → Energy',
  ticketmaster: 'check the Ticketmaster key in Settings → Integrations; the events already found are still shown',
  'deal-feeds': 'a deals site may be down or have moved its feed; check the feed addresses in Settings → Integrations',
  pangolin: 'check the Pangolin resource points at Homewick and that PUBLIC_URL in .env matches the address you use',
};

/** The one-line explanation shown under an integration: what happened, since when, and what to check. */
export function troubleshooting(h: IntegrationHealth): string | null {
  const where = WHERE[h.name];
  if (h.status === 'error' || h.status === 'warning') {
    const since = h.lastSuccessAt ? `${h.label} hasn't answered properly since ${whenText(h.lastSuccessAt)}` : null;
    if (since && where) return `${since} — ${where}.`;
    if (since) return `${since}.`;
    return where ? `What to check: ${where}.` : null;
  }
  if (h.status === 'unknown' && h.name === 'pangolin') return 'No request has come through the remote-access address yet. Open Homewick through it once and look again.';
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
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const on = q.data.filter((h) => h.status !== 'off');
  const off = q.data.filter((h) => h.status === 'off');
  const problems = on.filter((h) => h.status === 'error' || h.status === 'warning').length;

  return (
    <SettingsSection
      title="How they're doing"
      description="Every outside service Homewick uses, and when it last worked. Refreshes every minute."
      actions={problems ? <Pill tone="danger">{problems === 1 ? '1 problem' : `${problems} problems`}</Pill> : on.length ? <Pill tone="success">All fine</Pill> : undefined}
    >
      <Panel>
        {on.length === 0 ? (
          <p className="muted adm-empty">Nothing is set up yet. The services below add extras when you want them.</p>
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
        {!h.verified && h.status !== 'off' && (
          <p className="adm-unverified">
            <FlaskConical size={14} aria-hidden /> Stand-in tested only, not yet checked against the real service
          </p>
        )}
      </div>
    </li>
  );
}
