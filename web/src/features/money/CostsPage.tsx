import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Plus } from 'lucide-react';
import type { MoneyCommitment, RunningCosts } from '@homewick/shared';

type NotCounted = RunningCosts['notCounted'][number];
/** Why a cost is left out, in words. */
function leftOutWords(n: NotCounted): string {
  if (n.reason === 'duplicate') return n.countedAs ? `Counted once, also in ${n.countedAs.sourceLabel} (${n.countedAs.label})` : 'Counted once, elsewhere';
  if (n.reason === 'part') return n.countedAs ? `Part of ${n.countedAs.label}, which is counted` : 'Part of another cost';
  if (n.reason === 'linked') return n.countedAs ? `Paid by ${n.countedAs.label}, which is counted` : 'Already counted as one of your payments';
  return 'Set not to count';
}
import { Button, Card, EmptyState, SectionTitle, SegmentedControl } from '../../ui';
import { useRunningCosts } from './api';
import { costPath, dayLabel, gbp, gbp0, priceEach } from './format';
import { PaymentEditor, type PaymentTarget } from './PaymentEditor';
import { SameBillHistory } from './SameBillHistory';
import { BarRow, KindPill, Loaded, type Segment, MoneyPage, NoBankNote, Pill, SplitBar, Stat, Tile, ChangeButton } from './parts';

/** One regular cost in a list: what it is, where it comes from, what it costs a month. */
export function CostRow({ c, emoji, showMonthly = true }: { c: MoneyCommitment; emoji?: string; showMonthly?: boolean }) {
  const each = c.frequency !== 'monthly' ? priceEach(c.amount, c.frequency) : null;
  return (
    <Link to={costPath(c.ref)} className="money-row money-row--link">
      {emoji && <Tile size="sm">{emoji}</Tile>}
      <span className="money-row__main">
        <strong>{c.label}</strong>
        <span>
          {c.sourceLabel}
          {each ? ` · ${each}` : ''}
          {c.nextDue ? ` · next ${dayLabel(c.nextDue)}` : ''}
        </span>
        {c.parts.length > 0 && <span>of which {c.parts.map((p) => `${p.label.toLowerCase()} about ${gbp0(p.monthly || p.amount)}`).join(', ')}</span>}
        {c.alsoIn.length > 0 && <span>Counted once, also in {c.alsoIn.map((a) => a.sourceLabel).join(' and ')}</span>}
        {(c.costKind !== 'committed' || c.overdue || c.lookalike || !c.essential || c.rises.length > 0 || c.endsOn || c.startsOn) && (
          <span className="money-row__tags">
            <KindPill kind={c.costKind} overdue={c.overdue} />
            {c.lookalike && <Pill tone="warning">Looks like one in {c.lookalike.sourceLabel}</Pill>}
            {!c.essential && <Pill tone="accent">Nice to have</Pill>}
            {c.rises.length > 0 && <Pill tone="warning">Price change coming</Pill>}
            {c.startsOn && <Pill tone="info">Starts {dayLabel(c.startsOn)}</Pill>}
            {c.endsOn && <Pill tone="info">Ends {dayLabel(c.endsOn)}</Pill>}
          </span>
        )}
      </span>
      <span className="money-row__amount tabular">
        <strong>{gbp(showMonthly ? c.monthly : c.amount)}</strong>
        {showMonthly && <span>a month</span>}
      </span>
      <ChevronRight size={16} aria-hidden />
    </Link>
  );
}

function Lists({ r }: { r: RunningCosts }) {
  const [view, setView] = useState<'category' | 'source' | 'biggest'>('category');
  const emoji = useMemo(() => new Map(r.byCategory.map((c) => [c.category, c.emoji])), [r.byCategory]);
  const biggest = useMemo(() => [...r.items].sort((a, b) => b.monthly - a.monthly), [r.items]);
  const maxCategory = Math.max(0, ...r.byCategory.map((c) => c.monthly));
  const maxSource = Math.max(0, ...r.bySource.map((s) => s.monthly));

  return (
    <section aria-label="Every regular cost">
      <div className="money-toolbar">
        <SegmentedControl
          value={view}
          onChange={setView}
          options={[
            { value: 'category', label: 'By type' },
            { value: 'source', label: 'By area' },
            { value: 'biggest', label: 'Biggest first' },
          ]}
        />
      </div>
      {view === 'biggest' && (
        <Card padded={false}>
          <ul className="money-rows money-rows--padded">
            {biggest.map((c) => (
              <li key={c.ref}>
                <CostRow c={c} emoji={emoji.get(c.category)} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {view === 'category' &&
        r.byCategory.map((cat) => (
          <Card key={cat.category} padded={false} className="money-group">
            <div className="money-group__head">
              <BarRow icon={<Tile>{cat.emoji}</Tile>} label={cat.name} value={cat.monthly} max={maxCategory} note={`${cat.count === 1 ? '1 cost' : `${cat.count} costs`} · ${gbp0(cat.monthly * 12)} a year`} />
            </div>
            <ul className="money-rows money-rows--padded">
              {biggest
                .filter((c) => c.category === cat.category)
                .map((c) => (
                  <li key={c.ref}>
                    <CostRow c={c} />
                  </li>
                ))}
            </ul>
          </Card>
        ))}
      {view === 'source' &&
        r.bySource.map((src) => (
          <Card key={src.module} padded={false} className="money-group">
            <div className="money-group__head">
              <BarRow label={src.label} value={src.monthly} max={maxSource} note={`${src.count === 1 ? '1 cost' : `${src.count} costs`} · ${gbp0(src.monthly * 12)} a year`} />
            </div>
            <ul className="money-rows money-rows--padded">
              {biggest
                .filter((c) => c.module === src.module)
                .map((c) => (
                  <li key={c.ref}>
                    <CostRow c={c} emoji={emoji.get(c.category)} />
                  </li>
                ))}
            </ul>
          </Card>
        ))}
    </section>
  );
}

/** /money/costs — what the household costs to run each month, from every part of Homewick. */
export function CostsPage() {
  const query = useRunningCosts();
  const [payment, setPayment] = useState<PaymentTarget | null>(null);

  return (
    <MoneyPage
      actions={
        <ChangeButton variant="primary" icon={<Plus size={18} />} onClick={() => setPayment({})}>
          Add a payment
        </ChangeButton>
      }
    >
      <Loaded query={query} what="your running costs">
        {(r) =>
          r.items.length === 0 && r.oneOffs.length === 0 && r.undated.length === 0 && r.notCounted.length === 0 && !r.trials?.length && !r.notStarted?.length ? (
            <>
              <EmptyState
                icon="🧾"
                title="No regular costs yet"
                action={
                  <ChangeButton variant="primary" icon={<Plus size={18} />} onClick={() => setPayment({})}>
                    Add a payment
                  </ChangeButton>
                }
              />
              <NoBankNote />
            </>
          ) : (
            <div className="money-grid money-grid--wide-left">
              <div className="money-col">
                <Card>
                  <div className="money-stats">
                    <Stat label="Each month" value={gbp0(r.monthlyTotal)} />
                    <Stat label="Each year" value={gbp0(r.yearlyTotal)} />
                    <Stat label="Bills and contracts" value={gbp0(r.committedMonthly)} note="a month, firm" />
                  </div>
                  <SplitBar
                    label="How firm the figures are"
                    segments={(
                      [
                      { key: 'committed', label: 'Bills and contracts', value: r.committedMonthly, tone: 'accent' },
                      { key: 'estimated', label: 'Estimates', value: r.estimatedMonthly, tone: 'info' },
                      { key: 'allowance', label: 'Budgets set elsewhere', value: r.allowanceMonthly, tone: 'accent2' },
                      { key: 'planned', label: 'Planned', value: r.plannedMonthly, tone: 'neutral' },
                      ] satisfies Segment[]
                    ).filter((x) => x.key === 'committed' || x.value > 0)}
                  />
                  <SplitBar
                    label="Essential and nice-to-have"
                    segments={[
                      { key: 'essential', label: 'Essential', value: r.essentialMonthly, tone: 'accent' },
                      { key: 'nice', label: 'Nice to have', value: r.niceToHaveMonthly, tone: 'accent2' },
                    ]}
                  />
                </Card>
                {r.items.length > 0 ? <Lists r={r} /> : <p className="money-quiet">Nothing regular yet.</p>}
              </div>

              <div className="money-col">
                {r.oneOffs.length > 0 && (
                  <section aria-label="One-off costs">
                    <SectionTitle>One-offs on the way</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {r.oneOffs.map((c) => (
                          <li key={c.ref}>
                            <CostRow c={c} showMonthly={false} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Not part of the monthly figure.</p>
                  </section>
                )}
                {r.undated.length > 0 && (
                  <section aria-label="One-offs with no date yet">
                    <SectionTitle>No date yet</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {r.undated.map((c) => (
                          <li key={c.ref}>
                            <CostRow c={c} showMonthly={false} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Not in the budget or forecast until dated.</p>
                  </section>
                )}
                {r.notCounted.length > 0 && (
                  <section aria-label="Not counted">
                    <SectionTitle>Left out of the totals</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {r.notCounted.map((n) => (
                          <li key={n.ref}>
                            <Link to={costPath(n.ref)} className="money-row money-row--link">
                              <span className="money-row__main">
                                <strong>{n.label}</strong>
                                <span>{leftOutWords(n)}</span>
                              </span>
                              <span className="tabular money-struck">{n.frequency === 'one-off' ? gbp(n.amount) : gbp(n.monthly)}</span>
                              <ChevronRight size={16} aria-hidden />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  </section>
                )}
                {r.trials && r.trials.length > 0 && (
                  <section aria-label="Free trials">
                    <SectionTitle>Free trials</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {r.trials.map((c) => (
                          <li key={c.ref}>
                            <CostRow c={c} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Not counted as spending until the trial ends.</p>
                  </section>
                )}
                {r.notStarted && r.notStarted.length > 0 && (
                  <section aria-label="Not started yet">
                    <SectionTitle>Not started yet</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {r.notStarted.map((c) => (
                          <li key={c.ref}>
                            <CostRow c={c} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Not counted as spending until the first payment.</p>
                  </section>
                )}
                <SameBillHistory />
                <Card>
                  <p className="money-quiet">
                    Yearly and quarterly costs are spread evenly. The <Link to="/money/forecast">forecast</Link> shows when they are paid.
                  </p>
                </Card>
                <NoBankNote />
              </div>
            </div>
          )
        }
      </Loaded>
      <PaymentEditor target={payment} onClose={() => setPayment(null)} />
    </MoneyPage>
  );
}
