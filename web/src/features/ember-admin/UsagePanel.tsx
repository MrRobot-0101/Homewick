/** Usage and costs: what Ember has spent and on what. Counts and money only — never anyone's words. */
import { useState } from 'react';
import type { EmberUsageRow, EmberUsageSummary } from '@homewick/shared';
import { LoadingBlock, SegmentedControl } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { ErrorNote, Notice, Panel } from '../settings/components';
import { money, useEmberUsage } from './data';
import { Advanced } from './parts';
import { isRefusal } from '../../lib/api';

const RANGES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n));
const dayLabel = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });

export function UsagePanel({ managed = false }: { managed?: boolean }) {
  const [days, setDays] = useState('30');
  const q = useEmberUsage(Number(days));
  return (
    <SettingsSection
      title={managed ? 'Usage' : 'Usage and costs'}
      description={managed ? undefined : 'Costs are estimates.'}
      actions={<SegmentedControl size="sm" options={RANGES} value={days} onChange={setDays} />}
    >
      {q.isLoading ? <LoadingBlock /> : !q.data || isRefusal(q.error) ? <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} /> : managed ? <CloudUsage u={q.data} /> : <Usage u={q.data} />}
    </SettingsSection>
  );
}

/** On Homewick Cloud: how much Ember was used and by whom. There is no bill, model or token count of the household's. */
function CloudUsage({ u }: { u: EmberUsageSummary }) {
  const t = u.totals;
  const people = [...u.byMember].sort((a, b) => b.requests - a.requests);
  return (
    <Panel>
      <div className="emb-tiles">
        <Tile label="Answered with AI" value={String(t.requests - t.builtIn - t.blocked)} sub="Counts towards your allowance" />
        <Tile label="Answered by Homewick" value={String(t.builtIn)} sub="Free, no AI used" />
      </div>
      <DayChart rows={u.byDay} money={(n) => String(n)} />
      {people.length > 0 && (
        <dl className="set-facts" aria-label="By person">
          {people.map((p) => (
            <div key={p.key} className="set-facts__row">
              <dt>{p.label}</dt>
              <dd>{p.requests === 1 ? '1 message' : `${p.requests} messages`}</dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}

function Usage({ u }: { u: EmberUsageSummary }) {
  const m = (n: number) => money(n, u.currency);
  const t = u.totals;
  return (
    <Panel>
      {u.warnings.map((w) => (
        <Notice key={w} tone="warning">
          {w}
        </Notice>
      ))}
      <div className="emb-tiles">
        <Tile label="Spent today" value={m(u.spentToday)} sub={u.remainingToday !== null ? `${m(u.remainingToday)} left today` : 'No daily limit'} />
        <Tile label="Spent this month" value={m(u.spentThisMonth)} sub={u.remainingThisMonth !== null ? `${m(u.remainingThisMonth)} left this month` : 'No monthly limit'} />
        <Tile label="AI requests" value={String(t.requests - t.builtIn - t.blocked)} sub={`${t.localRequests} on your network`} />
        <Tile label="Answered by Homewick" value={String(t.builtIn)} sub="Free, no AI used" />
      </div>
      <DayChart rows={u.byDay} money={m} />
      <p className="set-hint">
        {tokens(t.inputTokens)} tokens read, {tokens(t.outputTokens)} written. {t.blocked > 0 && `${t.blocked} refused by limits or safeguarding. `}
        {t.failed > 0 && `${t.failed} failed. `}
        {t.reportedCost > 0 && `Providers reported ${m(t.reportedCost)}. `}
        {u.includesEstimates && 'Some requests had no usage report, so their figures are estimates.'}
      </p>
      <UsageTable title="By person" rows={u.byMember} money={m} />
      <UsageTable title="By model" rows={u.byModel} money={m} />
      <Advanced label="Day by day">
        <UsageTable title="By day" rows={[...u.byDay].reverse().filter((r) => r.requests > 0)} money={m} labelOf={dayLabel} />
      </Advanced>
    </Panel>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="emb-tile">
      <span className="emb-tile__label">{label}</span>
      <strong className="emb-tile__value">{value}</strong>
      <span className="emb-tile__sub">{sub}</span>
    </div>
  );
}

/** One series, so one hue and no legend. Bars show cost when there is any, otherwise requests. */
function DayChart({ rows, money: m }: { rows: EmberUsageRow[]; money: (n: number) => string }) {
  const byCost = rows.some((r) => r.estimatedCost > 0);
  const value = (r: EmberUsageRow) => (byCost ? r.estimatedCost : r.requests);
  const max = Math.max(...rows.map(value), 0);
  const [hover, setHover] = useState<number | null>(null);
  if (max === 0) return <p className="set-hint">Nothing used in this period.</p>;
  const tip = (r: EmberUsageRow) => `${dayLabel(r.key)}: ${r.requests} request${r.requests === 1 ? '' : 's'}${byCost ? `, ${m(r.estimatedCost)}` : ''}`;
  return (
    <figure className="emb-chart">
      <figcaption className="emb-chart__title">{byCost ? 'Estimated cost each day' : 'Requests each day'}</figcaption>
      <div className="emb-chart__plot" role="img" aria-label={`${byCost ? 'Estimated cost' : 'Requests'} each day. Highest: ${byCost ? m(max) : max}. The table under "Day by day" has every figure.`}>
        <span className="emb-chart__max" aria-hidden>
          {byCost ? m(max) : max}
        </span>
        <div className="emb-chart__bars" onMouseLeave={() => setHover(null)}>
          {rows.map((r, i) => (
            <div key={r.key} className="emb-chart__slot" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={-1}>
              <div className="emb-chart__bar" style={{ height: `${(value(r) / max) * 100}%` }} data-active={hover === i || undefined} />
            </div>
          ))}
        </div>
        {hover !== null && (
          <div className="emb-chart__tip" style={{ left: `${((hover + 0.5) / rows.length) * 100}%` }} aria-hidden>
            {tip(rows[hover])}
          </div>
        )}
      </div>
      <div className="emb-chart__axis" aria-hidden>
        <span>{dayLabel(rows[0].key)}</span>
        <span>{dayLabel(rows[rows.length - 1].key)}</span>
      </div>
    </figure>
  );
}

function UsageTable({ title, rows, money: m, labelOf = (s) => s }: { title: string; rows: EmberUsageRow[]; money: (n: number) => string; labelOf?: (s: string) => string }) {
  if (!rows.length) return null;
  const sorted = title === 'By day' ? rows : [...rows].sort((a, b) => b.estimatedCost - a.estimatedCost || b.requests - a.requests);
  return (
    <div className="emb-table-wrap">
      <table className="emb-table">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())}</th>
            <th scope="col">Requests</th>
            <th scope="col">Tokens</th>
            <th scope="col">Estimated</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.key}>
              <th scope="row">{labelOf(r.label)}</th>
              <td>{r.requests}</td>
              <td>{tokens(r.inputTokens + r.outputTokens)}</td>
              <td>{m(r.estimatedCost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
