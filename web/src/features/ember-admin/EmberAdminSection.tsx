/** Settings → Ember AI: the household administrator's controls. Admins only (the shell enforces that). */
import { LoadingBlock } from '../../ui';
import { ErrorNote } from '../settings/components';
import { useEmberAdmin } from './data';
import { GeneralPanel, LimitsPanel, PrivacyPanel, RoutingPanel } from './GeneralPanels';
import { ProvidersPanel } from './ProvidersPanel';
import { AccessPanel, BlockedContentPanel, SafeguardingPanel, ToolsPanel } from './AccessPanels';
import { ActivityPanel, DiagnosticsPanel } from './StatusPanels';
import { UsagePanel } from './UsagePanel';
import { ChildrenChatsPanel } from './ChildrenChatsPanel';
import { CloudPanel } from './CloudPanel';
import { ConsentPanel } from './EmberConsent';
import { isRefusal } from '../../lib/api';
import './ember-admin.css';

const JUMPS: [string, string][] = [
  ['emb-general', 'General'],
  ['emb-providers', 'Providers'],
  ['emb-routing', 'Models'],
  ['emb-access', 'Access'],
  ['emb-safety', 'Safeguarding'],
  ['emb-children', 'Children’s chats'],
  ['emb-blocked', 'Blocked words'],
  ['emb-tools', 'Tools'],
  ['emb-privacy', 'Privacy'],
  ['emb-usage', 'Usage'],
  ['emb-limits', 'Limits'],
  ['emb-activity', 'Activity'],
  ['emb-diagnostics', 'Diagnostics'],
];

/** On Homewick Cloud there is no provider or model to choose. */
const CLOUD_JUMPS: Record<string, string> = { 'emb-providers': 'Allowance', 'emb-routing': 'Everyday answers' };

export function EmberAdminSection() {
  const q = useEmberAdmin();
  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const s = q.data;
  return (
    <>
      <nav className="emb-jumps" aria-label="Ember settings">
        {JUMPS.filter(([id]) => !(s.managed && id === 'emb-diagnostics')).map(([id, label]) => [id, s.managed ? (CLOUD_JUMPS[id] ?? label) : label]).map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className="emb-jump"
            onClick={(e) => {
              e.preventDefault();
              document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            {label}
          </a>
        ))}
      </nav>
      <ConsentPanel state={s} />
      <div id="emb-general" className="emb-anchor">
        <GeneralPanel state={s} />
      </div>
      <div id="emb-providers" className="emb-anchor">
        {s.managed ? <CloudPanel state={s} /> : <ProvidersPanel state={s} />}
      </div>
      <div id="emb-routing" className="emb-anchor">
        <RoutingPanel state={s} />
      </div>
      <div id="emb-access" className="emb-anchor">
        <AccessPanel state={s} />
      </div>
      <div id="emb-safety" className="emb-anchor">
        <SafeguardingPanel state={s} />
      </div>
      <div id="emb-children" className="emb-anchor">
        <ChildrenChatsPanel />
      </div>
      <div id="emb-blocked" className="emb-anchor">
        <BlockedContentPanel state={s} />
      </div>
      <div id="emb-tools" className="emb-anchor">
        <ToolsPanel state={s} />
      </div>
      <div id="emb-privacy" className="emb-anchor">
        <PrivacyPanel state={s} />
      </div>
      <div id="emb-usage" className="emb-anchor">
        <UsagePanel managed={s.managed} />
      </div>
      <div id="emb-limits" className="emb-anchor">
        <LimitsPanel state={s} />
      </div>
      <div id="emb-activity" className="emb-anchor">
        <ActivityPanel />
      </div>
      {!s.managed && (
        <div id="emb-diagnostics" className="emb-anchor">
          <DiagnosticsPanel />
        </div>
      )}
    </>
  );
}
