import { useMemo, useState } from 'react';
import { useFeature } from '../../lib/licence';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import type { CostKind, MoneyForecast, MoneyForecastMonth } from '@hearth/shared';
import { Card, EmptyState, SectionTitle } from '../../ui';
import { useForecast } from './api';
import { costPath, dayLabel, gbp, gbp0, gbpShort, monthLabel, monthShort } from './format';
import { BarRow, KindPill, LeftOverStat, Loaded, MoneyPage, NoBankNote, Pill, Stat, Tile } from './parts';

const REASONS: Record<MoneyForecastMonth['notable'][number]['reason'], string> = {
  yearly: 'Yearly payment',
  quarterly: 'Quarterly payment',
  'one-off': 'One-off',
  'price-change': 'New price starts',
  ends: 'Payments stop',
  overdue: 'Overdue — still to pay',
};

/** The parts of a month's costs, firmest first, as the chart stacks them (bottom up) and the legend names them. */
const PARTS = [
  { key: 'committed', label: 'Bills and contracts', fill: 'money-fill--accent', of: (m: MoneyForecastMonth) => m.committed },
  { key: 'estimated', label: 'Estimates, and budgets from elsewhere', fill: 'money-fill--info', of: (m: MoneyForecastMonth) => m.estimated + m.allowance },
  { key: 'planned', label: 'Planned (could change)', fill: 'money-fill--planned', of: (m: MoneyForecastMonth) => m.planned },
] as const;

/** A round number a little above the largest value, for the top of the scale. */
function niceMax(value: number): number {
  if (value <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

/**
 * Twelve columns, one a month: regular costs with everyday spending stacked on top (a 2px gap
 * between them), and a line across each column for the money coming in. Tap a column for the month.
 */
function Chart({ f, selected, onSelect }: { f: MoneyForecast; selected: string; onSelect: (month: string) => void }) {
  const top = niceMax(Math.max(...f.months.map((m) => Math.max(m.income, m.costs + m.everyday))));
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / top) * 100))}%`;
  const hasIncome = f.months.some((m) => m.income > 0);
  const hasEveryday = f.months.some((m) => m.everyday > 0);
  const parts = PARTS.filter((p) => f.months.some((m) => p.of(m) > 0));
  return (
    <div className="money-chart">
      <div className="money-chart__plot">
        <div className="money-chart__grid" aria-hidden>
          {[1, 0.5, 0].map((t) => (
            <span key={t} style={{ bottom: `${t * 100}%` }}>
              <i>{gbpShort(top * t)}</i>
            </span>
          ))}
        </div>
        <div className="money-chart__cols" role="group" aria-label="The next twelve months">
          {f.months.map((m) => (
            <button
              key={m.month}
              type="button"
              className={clsx('money-chart__col', m.month === selected && 'is-selected', m.expensive && 'is-expensive')}
              aria-pressed={m.month === selected}
              title={`${monthLabel(m.month)} — out ${gbp0(m.costs + m.everyday)}, in ${gbp0(m.income)}`}
              onClick={() => onSelect(m.month)}
            >
              <span className="money-chart__stack">
                {m.everyday > 0 && <span className="money-chart__seg money-fill--accent2" style={{ height: pct(m.everyday) }} />}
                {[...PARTS].reverse().map((p) => (p.of(m) > 0 ? <span key={p.key} className={clsx('money-chart__seg', p.fill)} style={{ height: pct(p.of(m)) }} /> : null))}
                {m.income > 0 && <span className="money-chart__income" style={{ bottom: pct(m.income) }} />}
              </span>
              <span className="money-chart__label">
                {monthShort(m.month)}
                {m.month.endsWith('-01') && <i>{m.month.slice(0, 4)}</i>}
              </span>
              {/* The name starts with what is on screen ("Dec"), then says the rest. */}
              <span className="sr-only">{` ${monthLabel(m.month)}: ${gbp0(m.costs + m.everyday)} going out, ${gbp0(m.income)} coming in${m.expensive ? ', an expensive month' : ''}`}</span>
              {m.expensive && <span className="money-chart__flag" aria-hidden />}
            </button>
          ))}
        </div>
      </div>
      <ul className="money-legend">
        {(parts.length ? parts : PARTS.slice(0, 1)).map((p) => (
          <li key={p.key}>
            <span className={clsx('money-legend__key', p.fill)} aria-hidden />
            <span>{p.label}</span>
          </li>
        ))}
        {hasEveryday && (
          <li>
            <span className="money-legend__key money-fill--accent2" aria-hidden />
            <span>Everyday spending, from your budgets</span>
          </li>
        )}
        {hasIncome && (
          <li>
            <span className="money-legend__key money-legend__key--line" aria-hidden />
            <span>Money coming in</span>
          </li>
        )}
        {f.months.some((m) => m.expensive) && (
          <li>
            <span className="money-legend__key money-legend__key--dot" aria-hidden />
            <span>Expensive month</span>
          </li>
        )}
      </ul>
    </div>
  );
}

function MonthDetail({ m, f }: { m: MoneyForecastMonth; f: MoneyForecast }) {
  const emoji = useMemo(() => new Map(f.byCategory.map((c) => [c.category, c])), [f.byCategory]);
  const out = m.costs + m.everyday;
  const split = PARTS.map((p) => ({ ...p, value: p.of(m) })).filter((p) => p.value > 0);
  // The same cost can stand out for two reasons on one day (a yearly bill at its new price): say it once.
  const notable = useMemo(() => {
    const seen = new Map<string, { ref: string; label: string; amount: number; date: string | null; reasons: string[]; costKind: CostKind; overdue: boolean }>();
    for (const n of m.notable) {
      const key = `${n.ref}|${n.date ?? ''}`;
      const found = seen.get(key);
      if (found) found.reasons.push(REASONS[n.reason].toLowerCase());
      else seen.set(key, { ref: n.ref, label: n.label, amount: n.amount, date: n.date, reasons: [REASONS[n.reason]], costKind: n.costKind, overdue: n.reason === 'overdue' });
    }
    return [...seen.values()];
  }, [m.notable]);
  return (
    <Card className="money-monthdetail">
      <div className="money-month__head">
        <h2>{monthLabel(m.month)}</h2>
        {m.expensive && <Pill tone="warning">Expensive month</Pill>}
      </div>
      <div className="money-stats">
        <Stat label="Going out" value={gbp0(out)} note={m.everyday > 0 ? `${gbp0(m.costs)} costs + ${gbp0(m.everyday)} everyday` : undefined} />
        <Stat label="Coming in" value={gbp0(m.income)} />
        <LeftOverStat income={m.income} left={m.net} />
      </div>
      {split.length > 0 && (
        <ul className="money-legend money-legend--tight">
          {split.map((p) => (
            <li key={p.key}>
              <span className={clsx('money-legend__key', p.fill)} aria-hidden />
              <span>{p.label}</span>
              <strong className="tabular">{gbp(p.value)}</strong>
            </li>
          ))}
          {m.everyday > 0 && (
            <li>
              <span className="money-legend__key money-fill--accent2" aria-hidden />
              <span>Everyday spending (your Money budgets)</span>
              <strong className="tabular">{gbp(m.everyday)}</strong>
            </li>
          )}
        </ul>
      )}
      {m.actual !== null && (
        <p className="money-quiet">
          Actually logged so far this month: <strong className="tabular">{gbp(m.actual)}</strong>
          {m.everyday > 0 || m.estimated + m.allowance > 0 ? `, against ${gbp(m.everyday + m.estimated + m.allowance)} of budgets and estimates.` : '.'}
        </p>
      )}
      {notable.length > 0 && (
        <>
          <h3 className="money-subhead">What stands out</h3>
          <ul className="money-rows">
            {notable.map((n, i) => (
              <li key={`${n.ref}-${i}`}>
                <Link to={costPath(n.ref)} className="money-row money-row--link">
                  <span className="money-row__main">
                    <strong>{n.label}</strong>
                    <span>
                      {n.reasons.join(', ')}
                      {n.date ? ` · ${dayLabel(n.date)}` : ''}
                    </span>
                  </span>
                  <KindPill kind={n.costKind} />
                  <strong className="tabular">{gbp(n.amount)}</strong>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {m.byCategory.length > 0 && (
        <>
          <h3 className="money-subhead">Costs by type</h3>
          <ul className="money-rows">
            {m.byCategory.map((c) => (
              <li key={c.category} className="money-row">
                <Tile size="sm">{emoji.get(c.category)?.emoji ?? '📦'}</Tile>
                <span className="money-row__main">
                  <strong>{emoji.get(c.category)?.name ?? c.category}</strong>
                </span>
                <span className="tabular">{gbp(c.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** /money/forecast — the next twelve months, with every cost in the month it really falls. */
export function ForecastPage() {
  const { access } = useFeature('money.forecast');
  const query = useForecast(12, access === 'full');
  const [picked, setPicked] = useState<string | null>(null);

  // On Free the forecast is not worked out (the note at the top of the page explains Plus). Budgets, payments
  // and everything else in Money stay readable.
  if (access !== 'full')
    return (
      <MoneyPage subtitle="The next twelve months, month by month">
        <EmptyState icon="🔒" title="Part of Homewick Plus" body="See the next twelve months from your bills, budgets and what comes in." />
      </MoneyPage>
    );

  return (
    <MoneyPage subtitle="The next twelve months, month by month">
      <Loaded query={query} what="the forecast">
        {(f) => {
          if (f.totalCosts === 0 && f.totalIncome === 0 && f.totalEveryday === 0) {
            return (
              <>
                <EmptyState
                  icon="🔭"
                  title="Nothing to forecast yet"
                  body="Add what comes in and your regular payments to see the year ahead."
                  action={
                    <Link to="/money/budget" className="h-btn h-btn--primary">
                      Start with the budget
                    </Link>
                  }
                />
                <NoBankNote />
              </>
            );
          }
          const selected = f.months.find((m) => m.month === picked) ?? f.months[0];
          const expensive = f.months.filter((m) => m.expensive);
          const tight = f.months.filter((m) => m.income > 0 && m.net < 0);
          const maxCategory = Math.max(0, ...f.byCategory.map((c) => c.total));
          return (
            <>
              <Card>
                <div className="money-stats">
                  <Stat label="Going out over the year" value={gbp0(f.totalCosts + f.totalEveryday)} note={`about ${gbp0(f.averageMonthlyCosts)} a month in costs`} />
                  <Stat label="Coming in" value={gbp0(f.totalIncome)} />
                  <LeftOverStat income={f.totalIncome} left={f.totalNet} />
                </div>
                <Chart f={f} selected={selected.month} onSelect={setPicked} />
                <details className="money-table">
                  <summary>Show the figures as a table</summary>
                  <div className="money-table__scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Month</th>
                          <th scope="col">Bills</th>
                          <th scope="col">Estimates</th>
                          <th scope="col">Planned</th>
                          <th scope="col">Everyday</th>
                          <th scope="col">In</th>
                          <th scope="col">Left</th>
                        </tr>
                      </thead>
                      <tbody>
                        {f.months.map((m) => (
                          <tr key={m.month}>
                            <th scope="row">{monthLabel(m.month)}</th>
                            <td>{gbp0(m.committed)}</td>
                            <td>{gbp0(m.estimated + m.allowance)}</td>
                            <td>{gbp0(m.planned)}</td>
                            <td>{gbp0(m.everyday)}</td>
                            <td>{gbp0(m.income)}</td>
                            <td className={m.net < 0 ? 'money-over' : undefined}>{gbp0(m.net)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </Card>

              {(expensive.length > 0 || tight.length > 0 || f.risesImpact !== 0) && (
                <div className="money-alerts">
                  {expensive.length > 0 && (
                    <p className="money-callout">
                      <strong>{expensive.length === 1 ? 'One expensive month' : `${expensive.length} expensive months`}:</strong> {expensive.map((m) => `${monthLabel(m.month)} (${gbp0(m.costs + m.everyday)})`).join(', ')}. Tap a month on the chart to
                      see why.
                    </p>
                  )}
                  {tight.length > 0 && (
                    <p className="money-callout money-callout--warning">
                      <strong>More going out than coming in</strong> in {tight.map((m) => monthLabel(m.month)).join(', ')}.
                    </p>
                  )}
                  {f.risesImpact !== 0 && (
                    <p className="money-callout">
                      Known price changes {f.risesImpact > 0 ? 'add' : 'take off'} <strong>{gbp0(Math.abs(f.risesImpact))}</strong> over these twelve months.{' '}
                      <Link to="/money/contracts" className="money-link">
                        See price rises
                      </Link>
                    </p>
                  )}
                </div>
              )}

              <div className="money-grid">
                <div className="money-col">
                  <MonthDetail m={selected} f={f} />
                </div>
                <div className="money-col">
                  {f.byCategory.length > 0 && (
                    <section aria-label="Costs over the year, by type">
                      <SectionTitle>Costs over the year</SectionTitle>
                      <Card>
                        <div className="money-barlist">
                          {f.byCategory.map((c) => (
                            <BarRow key={c.category} icon={<Tile size="sm">{c.emoji}</Tile>} label={c.name} value={c.total} max={maxCategory} />
                          ))}
                        </div>
                        {f.totalEveryday > 0 && (
                          <p className="money-quiet">
                            Plus {gbp0(f.totalEveryday)} of everyday spending — food, fuel and the other budgets you have set — at {gbp0(f.totalEveryday / f.months.length)} a month.
                          </p>
                        )}
                      </Card>
                    </section>
                  )}
                  <NoBankNote />
                </div>
              </div>
            </>
          );
        }}
      </Loaded>
    </MoneyPage>
  );
}
