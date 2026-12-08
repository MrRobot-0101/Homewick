import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, TrendingUp } from 'lucide-react';
import type { MoneyCommitmentDetail } from '@hearth/shared';
import { Button, Card, EmptyState, Modal, SectionTitle } from '../../ui';
import { useContracts } from './api';
import { ChangeLine } from './CostDetailPage';
import { costPath, daysUntil, dueLabel, gbp, gbp0, longDate, priceEach } from './format';
import { PriceChangeSheet, type PriceChangeTarget } from './PriceChangeSheet';
import { Loaded, MoneyPage, NoBankNote, Pill, Stat } from './parts';

const targetOf = (c: MoneyCommitmentDetail): PriceChangeTarget => ({ ref: c.ref, label: c.label, price: c.price, unit: c.priceUnit, frequency: c.frequency });

/** The next date that matters for a contract: notice deadline first, then the end itself. */
function nextDate(c: MoneyCommitmentDetail): { date: string; what: string } | null {
  if (c.noticeBy && daysUntil(c.noticeBy) >= 0) return { date: c.noticeBy, what: 'Give notice by' };
  if (c.contractEnd && daysUntil(c.contractEnd) >= 0) return { date: c.contractEnd, what: c.kind === 'renewal' ? 'Due' : 'Contract ends' };
  return null;
}

function ContractRow({ c }: { c: MoneyCommitmentDetail }) {
  const next = nextDate(c);
  const soon = next !== null && daysUntil(next.date) <= 45;
  const last = c.history[0];
  return (
    <li className="money-contract">
      <Link to={costPath(c.ref)} className="money-row money-row--link">
        <span className="money-row__main">
          <strong>{c.label}</strong>
          <span>
            {priceEach(c.amount, c.frequency)}
            {c.frequency !== 'yearly' && c.frequency !== 'one-off' ? ` · ${gbp0(c.yearly)} a year` : ''} · {c.sourceLabel}
          </span>
          <span className="money-row__tags">
            {next && (
              <Pill tone={soon ? 'warning' : 'info'}>
                {next.what} {longDate(next.date)}
              </Pill>
            )}
            {c.kind !== 'renewal' && c.contractEnd && daysUntil(c.contractEnd) < 0 && <Pill tone="good">Out of contract — free to switch</Pill>}
            {c.rises.length > 0 && <Pill tone="warning">Changes {dueLabel(c.rises[0].effectiveDate)}</Pill>}
            {last && last.difference !== null && last.difference !== 0 && (
              <Pill tone="quiet">
                Last {last.difference > 0 ? 'went up' : 'came down'} {gbp(Math.abs(last.difference))}
              </Pill>
            )}
          </span>
        </span>
        <ChevronRight size={16} aria-hidden />
      </Link>
    </li>
  );
}

/** /money/contracts — price rises on the way, what they add up to, and when contracts end. */
export function ContractsPage() {
  const query = useContracts();
  const [price, setPrice] = useState<PriceChangeTarget | null>(null);
  const [picking, setPicking] = useState(false);

  return (
    <MoneyPage
      subtitle="Price rises, contract end dates and notice periods"
      actions={
        query.data && query.data.items.some((c) => c.trackable) ? (
          <Button variant="primary" icon={<TrendingUp size={18} />} onClick={() => setPicking(true)}>
            Add a price change
          </Button>
        ) : undefined
      }
    >
      <Loaded query={query} what="contracts and prices">
        {(v) => {
          if (v.items.length === 0) {
            return (
              <>
                <EmptyState
                  icon="📈"
                  title="Nothing to track yet"
                  body="Once you have regular payments or renewals, this is where you note a price rise from a letter, see what it adds up to over a year, and keep an eye on contract end dates."
                  action={
                    <Link to="/money/costs" className="h-btn h-btn--primary">
                      Add a payment
                    </Link>
                  }
                />
                <NoBankNote />
              </>
            );
          }
          const dated = v.items
            .filter((c) => nextDate(c) !== null)
            .sort((a, b) => nextDate(a)!.date.localeCompare(nextDate(b)!.date));
          const others = v.items.filter((c) => nextDate(c) === null);
          const up = v.yearlyImpact > 0;
          return (
            <div className="money-grid">
              <div className="money-col">
                <Card>
                  <div className="money-stats">
                    <Stat label="A year, at today’s prices" value={gbp0(v.yearlyNow)} />
                    <Stat label="After known changes" value={gbp0(v.yearlyAfter)} />
                    <Stat
                      label={up ? 'Extra each year' : v.yearlyImpact < 0 ? 'Saved each year' : 'Difference'}
                      value={v.yearlyImpact === 0 ? '£0' : gbp0(Math.abs(v.yearlyImpact))}
                      tone={up ? 'danger' : v.yearlyImpact < 0 ? 'good' : undefined}
                      note={v.rises.length === 0 ? 'no changes on the way' : v.rises.length === 1 ? 'from 1 change' : `from ${v.rises.length} changes`}
                    />
                  </div>
                </Card>

                <section aria-label="Price changes on the way">
                  <SectionTitle>On the way</SectionTitle>
                  {v.rises.length === 0 ? (
                    <Card>
                      <p className="money-quiet">No price changes on record. When a letter or email says a price is going up, add it here — Homewick reminds you a week before and uses the new price in the forecast from that date.</p>
                    </Card>
                  ) : (
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {v.rises.map((r) => {
                          const item = v.items.find((c) => c.ref === r.ref);
                          return (
                            <li key={r.id}>
                              <Link to={r.url} className="money-row money-row--link">
                                <span className="money-row__stack">
                                  <strong>{r.label}</strong>
                                  <ChangeLine change={r} unit={item?.priceUnit ?? ''} />
                                </span>
                                <ChevronRight size={16} aria-hidden />
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </Card>
                  )}
                </section>

                {dated.length > 0 && (
                  <section aria-label="Contracts with a date coming up">
                    <SectionTitle>Dates coming up</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-contracts">
                        {dated.map((c) => (
                          <ContractRow key={c.ref} c={c} />
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Homewick reminds the grown-ups before each of these.</p>
                  </section>
                )}
              </div>

              <div className="money-col">
                {others.length > 0 && (
                  <section aria-label="Everything else">
                    <SectionTitle>{dated.length > 0 ? 'Everything else' : 'Your payments and renewals'}</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-contracts">
                        {others.map((c) => (
                          <ContractRow key={c.ref} c={c} />
                        ))}
                      </ul>
                    </Card>
                  </section>
                )}
                <NoBankNote />
              </div>
            </div>
          );
        }}
      </Loaded>

      <Modal open={picking} onClose={() => setPicking(false)} title="Which price is changing?" size="sm">
        <ul className="money-rows">
          {(query.data?.items ?? [])
            .filter((c) => c.trackable)
            .map((c) => (
              <li key={c.ref}>
                <button
                  type="button"
                  className="money-row money-row--link"
                  onClick={() => {
                    setPicking(false);
                    setPrice(targetOf(c));
                  }}
                >
                  <span className="money-row__main">
                    <strong>{c.label}</strong>
                    <span>
                      {gbp(c.price)} {c.priceUnit} · {c.sourceLabel}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </li>
            ))}
        </ul>
      </Modal>
      <PriceChangeSheet target={price} onClose={() => setPrice(null)} />
    </MoneyPage>
  );
}
