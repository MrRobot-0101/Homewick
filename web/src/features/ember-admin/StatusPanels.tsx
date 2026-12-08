/** Activity history (never content) and connection diagnostics. */
import { Activity, Stethoscope } from 'lucide-react';
import type { EmberActivity } from '@hearth/shared';
import { Button, EmptyState, LoadingBlock } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { Notice, Panel, Pill } from '../settings/components';
import { useDiagnostics, useEmberActivity } from './data';

const KIND_LABEL: Record<EmberActivity['kind'], string> = {
  settings: 'Settings',
  provider: 'Provider',
  access: 'Access',
  rule: 'Blocked words',
  blocked: 'Refused',
  budget: 'Spending',
  failure: 'Problem',
  action: 'Action',
  safeguarding: 'Safeguarding',
};

export function ActivityPanel() {
  const q = useEmberActivity();
  return (
    <SettingsSection title="Activity history" description="Changes to these settings, refused requests, children's chats read, spending limits reached and provider problems. It never records what anyone said to Ember.">
      <Panel flush>
        {q.isLoading ? (
          <LoadingBlock />
        ) : !q.data?.length ? (
          <EmptyState icon={<Activity />} title="Nothing yet" />
        ) : (
          <ul className="emb-rows">
            {q.data.slice(0, 100).map((a) => (
              <li key={a.id} className="emb-row emb-row--dense">
                <Pill tone={a.kind === 'blocked' || a.kind === 'failure' || a.kind === 'safeguarding' ? 'warning' : 'neutral'}>{KIND_LABEL[a.kind]}</Pill>
                <span className="emb-row__text">{a.summary}</span>
                <time className="set-hint" dateTime={a.at}>
                  {new Date(a.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </SettingsSection>
  );
}

export function DiagnosticsPanel() {
  const d = useDiagnostics();
  const r = d.data;
  return (
    <SettingsSection
      title="Connection diagnostics"
      description="Checks every provider and the routing. Testing sends a request for the model list only, never a chat message, so it costs nothing."
      actions={
        <Button icon={<Stethoscope size={16} />} loading={d.isPending} onClick={() => d.mutate()}>
          Run checks
        </Button>
      }
    >
      {r && (
        <Panel>
          {r.problems.length ? (
            <Notice tone="warning" title="Worth a look">
              <ul className="emb-bullets">
                {r.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Notice>
          ) : (
            <Notice tone="success">Everything looks right.</Notice>
          )}
          <ul className="emb-list">
            {r.providers.map((p) => (
              <li key={p.id} className="emb-list__row">
                <span className="emb-list__main">
                  <strong>{p.label}</strong> <span className="set-hint">{p.message}</span>
                </span>
                {p.latencyMs !== null && <span className="set-hint">{p.latencyMs} ms</span>}
                <Pill tone={p.ok ? 'success' : 'danger'}>{p.ok ? 'Connected' : 'Not working'}</Pill>
              </li>
            ))}
          </ul>
          <dl className="emb-dl">
            <dt>Everyday questions</dt>
            <dd>{r.routing.economy ?? 'Not set'}</dd>
            <dt>Harder questions</dt>
            <dd>{r.routing.advanced ?? 'Not set'}</dd>
            <dt>If those fail</dt>
            <dd>{r.routing.fallbacks.length ? r.routing.fallbacks.join(', ') : 'Nothing else'}</dd>
          </dl>
        </Panel>
      )}
    </SettingsSection>
  );
}
