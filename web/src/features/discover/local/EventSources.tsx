import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import clsx from 'clsx';
import { formatDistanceToNowStrict } from 'date-fns';
import { ArrowLeft, ExternalLink, KeyRound, RefreshCw } from 'lucide-react';
import type { DiscoverSourceStatus } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Card, Field, LoadingBlock, SectionTitle, Switch, TextArea, TextInput } from '../../../ui';
import { QueryError } from '../states';
import { useIntegrations } from '../../settings/integrations';
import { useSourceActions, useSources } from './data';
import { safeHref } from '../../../lib/safeLink';
import { isRefusal } from '../../../lib/api';

const STATUS_TEXT: Record<DiscoverSourceStatus['status'], string> = { ok: 'Working', warning: 'Needs attention', error: 'Failing', off: 'Off', unknown: 'Not run yet' };
const METHOD_TEXT: Record<DiscoverSourceStatus['method'], string> = { api: 'Official API', feed: 'Feed', 'structured-data': 'Public pages (structured data)', manual: 'Entered by the family' };

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  const s = formatDistanceToNowStrict(d, { addSuffix: true });
  return `${s} (${d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})`;
}

/** Admin: every configured source with its health, timings, counts, API usage and controls. */
export function EventSources() {
  const { isAdmin } = useAuth();
  const view = useIntegrations();
  const q = useSources(isAdmin && view.data?.diagnostics === true);
  const actions = useSourceActions();

  // Only for whoever runs the server, where they switched diagnostics on (Settings → Integrations → Server diagnostics).
  if (!isAdmin || (view.data && !view.data.diagnostics)) return <Navigate to="/settings/integrations" replace />;
  if (q.isPending) return <LoadingBlock label="Loading sources…" />;
  if (!q.data || isRefusal(q.error)) return <QueryError title="Couldn't load the sources" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const o = q.data;
  const groups: [string, DiscoverSourceStatus[]][] = [
    ['Event sources', o.sources.filter((s) => s.kind === 'events')],
    ['Offer sources', o.sources.filter((s) => s.kind === 'offers')],
    ['Place sources', o.sources.filter((s) => s.kind === 'places')],
  ];

  return (
    <div className="dsc-tab lev-sources">
      <Link className="h-btn h-btn--ghost h-btn--md lev-back" to="/settings/integrations/diagnostics">
        <ArrowLeft size={18} aria-hidden="true" />
        <span>Server diagnostics</span>
      </Link>
      <Card className="lev-stats">
        <dl>
          <div>
            <dt>Upcoming events</dt>
            <dd className="tabular">{o.upcomingEvents}</dd>
          </div>
          <div>
            <dt>Duplicates merged</dt>
            <dd className="tabular">{o.duplicatesRemoved}</dd>
          </div>
          <div>
            <dt>Requests today</dt>
            <dd className="tabular">{o.apiCallsToday}</dd>
          </div>
          <div>
            <dt>AI calls</dt>
            <dd className="tabular">{o.aiCalls}</dd>
          </div>
        </dl>
        <p className="muted">
          Each source is checked every {Math.round(o.syncIntervalMinutes / 60)} hours. No AI is used.
        </p>
        <Button variant="primary" icon={<RefreshCw size={18} className={clsx(o.running.length > 0 && 'lev-spin')} />} loading={actions.syncAll.isPending} onClick={() => actions.syncAll.mutate()}>
          {o.running.length ? 'Collecting…' : 'Sync all now'}
        </Button>
      </Card>

      {groups.map(([title, list]) =>
        list.length ? (
          <section key={title} className="lev-section">
            <SectionTitle>{title}</SectionTitle>
            <ul className="lev-srclist">
              {list.map((s) => (
                <li key={s.id}>
                  <SourceCard s={s} running={o.running.includes(s.id)} />
                </li>
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}

function SourceCard({ s, running }: { s: DiscoverSourceStatus; running: boolean }) {
  const actions = useSourceActions();
  const [key, setKey] = useState('');
  const [lines, setLines] = useState<string | null>(null);
  const configText = lines ?? s.config.join('\n');
  // Not licensed to run on this server (core/providers): the message says why; nothing here can switch it on.
  const unlicensed = s.licensed === false;
  // Never available on this kind of server (OpenStreetMap places on Homewick Cloud): the reason, and no switch.
  const unavailable = unlicensed && s.unavailableHere === true;

  return (
    <Card className={clsx('lev-src', `lev-src--${s.status}`)}>
      <div className="lev-src__head">
        <div className="lev-src__titles">
          <h3 className="lev-src__title">{s.label}</h3>
          <span className="lev-src__sub muted">
            {METHOD_TEXT[s.method]} ·{' '}
            <a href={safeHref(s.homepage)} target="_blank" rel="noopener noreferrer">
              website <ExternalLink size={12} aria-hidden="true" />
            </a>
          </span>
        </div>
        {!unavailable && <Switch checked={s.enabled} disabled={unlicensed} label={<span className="sr-only">Use {s.label}</span>} onChange={(enabled) => actions.patch.mutate({ id: s.id, patch: { enabled } })} />}
      </div>
      <div className="lev-src__badges">
        <span className={clsx('lev-pill', `lev-pill--${s.status}`)}>{running ? 'Collecting now…' : unavailable ? 'Not available here' : unlicensed ? 'Off: needs setting up' : STATUS_TEXT[s.status]}</span>
      </div>
      {s.message && <p className="lev-src__msg">{s.message}</p>}
      {s.lastError && s.status !== 'ok' && <p className="lev-src__err">Last error: {s.lastError}</p>}
      <dl className="lev-src__facts">
        <div>
          <dt>Last success</dt>
          <dd>{ago(s.lastSuccessAt)}</dd>
        </div>
        <div>
          <dt>Next check</dt>
          <dd>{s.enabled && s.ready ? (s.nextRunAt ? ago(s.nextRunAt) : 'soon') : '—'}</dd>
        </div>
        {s.backoffUntil && (
          <div>
            <dt>Paused until</dt>
            <dd>
              {ago(s.backoffUntil)} after {s.consecutiveFailures} failure{s.consecutiveFailures === 1 ? '' : 's'}
            </dd>
          </div>
        )}
        <div>
          <dt>Found last time</dt>
          <dd className="tabular">{s.itemsFound}</dd>
        </div>
        <div>
          <dt>Stored now</dt>
          <dd className="tabular">{s.itemsStored}</dd>
        </div>
        <div>
          <dt>Duplicates merged</dt>
          <dd className="tabular">{s.duplicatesRemoved}</dd>
        </div>
        <div>
          <dt>Requests today</dt>
          <dd className="tabular">
            {s.apiCallsToday}
            {s.dailyCallLimit ? ` of ${s.dailyCallLimit}` : ''} <span className="muted">({s.apiCallsTotal} in all)</span>
          </dd>
        </div>
      </dl>

      {s.needsKey && !s.keyHelp?.includes('set on the server') && (
        <form
          className="lev-src__key"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            actions.patch.mutate({ id: s.id, patch: { key: key.trim() } }, { onSuccess: () => setKey('') });
          }}
        >
          <Field label={s.keyLabel ?? 'API key'} hint={s.keyHelp ?? undefined}>
            <TextInput type="password" autoComplete="off" placeholder={s.keyMask || 'Paste the key'} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <div className="lev-row">
            <Button type="submit" size="sm" icon={<KeyRound size={16} />} disabled={!key.trim()} loading={actions.patch.isPending}>
              Save key
            </Button>
            {s.keyMask && (
              <Button size="sm" variant="ghost" onClick={() => actions.patch.mutate({ id: s.id, patch: { key: '' } })}>
                Remove key
              </Button>
            )}
          </div>
        </form>
      )}

      {s.configLabel && (
        <div className="lev-src__config">
          <Field label={s.configLabel} hint={s.configHelp ?? undefined}>
            <TextArea rows={3} placeholder={s.configPlaceholder ?? ''} value={configText} onChange={(e) => setLines(e.target.value)} />
          </Field>
          <Button
            size="sm"
            disabled={lines === null}
            loading={actions.patch.isPending}
            onClick={() =>
              actions.patch.mutate(
                {
                  id: s.id,
                  patch: {
                    config: configText
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean),
                  },
                },
                { onSuccess: () => setLines(null) },
              )
            }
          >
            Save
          </Button>
        </div>
      )}

      {!unavailable && (
        <div className="lev-row">
          <Button size="sm" icon={<RefreshCw size={16} className={clsx(running && 'lev-spin')} />} disabled={unlicensed || !s.ready || running} loading={actions.sync.isPending && actions.sync.variables === s.id} onClick={() => actions.sync.mutate(s.id)}>
            Sync now
          </Button>
        </div>
      )}

      <details className="lev-details">
        <summary>Terms and recent runs</summary>
        <p className="lev-src__terms">{s.terms}</p>
        {s.runs.length > 0 ? (
          <div className="lev-runs" role="region" aria-label={`Recent runs for ${s.label}`} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Result</th>
                  <th>Found</th>
                  <th>New</th>
                  <th>Changed</th>
                  <th>Cancelled</th>
                  <th>Merged</th>
                  <th>Requests</th>
                </tr>
              </thead>
              <tbody>
                {s.runs.map((r) => (
                  <tr key={r.startedAt}>
                    <td>{new Date(r.startedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td title={r.error ?? undefined}>{r.ok ? (r.notModified ? 'Unchanged' : 'OK') : `Failed${r.error ? `: ${r.error}` : ''}`}</td>
                    <td className="tabular">{r.items}</td>
                    <td className="tabular">{r.added}</td>
                    <td className="tabular">{r.updated}</td>
                    <td className="tabular">{r.cancelled}</td>
                    <td className="tabular">{r.duplicatesRemoved}</td>
                    <td className="tabular">{r.apiCalls}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No runs yet.</p>
        )}
      </details>
    </Card>
  );
}
