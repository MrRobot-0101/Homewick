import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowDownToLine, ChevronRight } from 'lucide-react';
import type { MoneyUpcomingPayment, MoneyUpcomingPayments } from '@hearth/shared';
import { Card, EmptyState, SectionTitle, SegmentedControl } from '../../ui';
import { useCategories, useUpcoming } from './api';
import { costPath, dayLabel, dueLabel, gbp, gbp0 } from './format';
import { Loaded, MoneyPage, NoBankNote, Pill, Stat, Tile } from './parts';

interface Day {
  date: string;
  items: MoneyUpcomingPayment[];
  total: number;
  running: number;
  payDays: MoneyUpcomingPayments['payDays'];
}

function daysOf(u: MoneyUpcomingPayments): Day[] {
  const days = new Map<string, Day>();
  const day = (date: string) => {
    let d = days.get(date);
    if (!d) days.set(date, (d = { date, items: [], total: 0, running: 0, payDays: [] }));
    return d;
  };
  for (const item of u.items) {
    const d = day(item.date);
    d.items.push(item);
    d.total = Math.round((d.total + item.amount) * 100) / 100;
    d.running = item.runningTotal;
  }
  for (const p of u.payDays) day(p.date).payDays.push(p);
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  // A pay day with nothing going out carries the running total of the day before it.
  let running = 0;
  for (const d of sorted) {
    if (d.items.length) running = d.running;
    else d.running = running;
  }
  return sorted;
}

/** /money/upcoming — everything due to leave the account over the next month or two. */
export function UpcomingPage() {
  const [range, setRange] = useState<'30' | '60'>('30');
  const query = useUpcoming(Number(range));
  const categories = useCategories(true).data;
  const category = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c])), [categories]);

  return (
    <MoneyPage subtitle="What is about to leave the account">
      <div className="money-toolbar">
        <SegmentedControl
          value={range}
          onChange={setRange}
          options={[
            { value: '30', label: 'Next 30 days' },
            { value: '60', label: 'Next 60 days' },
          ]}
        />
      </div>
      <Loaded query={query} what="upcoming payments">
        {(u) => {
          const days = daysOf(u);
          const biggest = u.biggestDays.filter((d) => d.total > 0).slice(0, 3);
          const biggestDates = new Set(biggest.map((d) => d.date));
          if (u.items.length === 0) {
            return (
              <>
                <EmptyState
                  icon="🗓️"
                  title={`Nothing with a date in the next ${u.days} days`}
                  body={
                    u.undated.count > 0
                      ? `${u.undated.count} regular ${u.undated.count === 1 ? 'cost has' : 'costs have'} no payment day yet (about ${gbp0(u.undated.monthly)} a month). Give them a day of the month and they appear here.`
                      : 'Add your direct debits and subscriptions with the day they go out, and Homewick lines them up here with a running total.'
                  }
                  action={
                    <Link to="/money/costs" className="h-btn h-btn--primary">
                      See running costs
                    </Link>
                  }
                />
                <NoBankNote />
              </>
            );
          }
          return (
            <div className="money-grid">
              <div className="money-col">
                <Card>
                  <div className="money-stats money-stats--two">
                    <Stat label={`Going out in ${u.days} days`} value={gbp0(u.total)} note={u.items.length === 1 ? '1 payment' : `${u.items.length} payments`} />
                    <Stat label="Coming in" value={gbp0(u.payDays.reduce((sum, p) => sum + p.amount, 0))} note={u.payDays.length === 1 ? '1 pay day' : `${u.payDays.length} pay days`} />
                  </div>
                </Card>

                <ol className="money-timeline">
                  {days.map((d) => (
                    <li key={d.date} className={clsx('money-day', biggestDates.has(d.date) && 'money-day--big')}>
                      <div className="money-day__head">
                        <span>
                          <strong>{dayLabel(d.date)}</strong>
                          <span className="money-day__when">{dueLabel(d.date)}</span>
                        </span>
                        {biggestDates.has(d.date) && <Pill tone="warning">Big day</Pill>}
                      </div>
                      <Card padded={false}>
                        <ul className="money-rows money-rows--padded">
                          {d.payDays.map((p, i) => (
                            <li key={`pay-${i}`} className="money-row money-row--in">
                              <span className="money-payday" aria-hidden>
                                <ArrowDownToLine size={18} />
                              </span>
                              <span className="money-row__main">
                                <strong>{p.label}</strong>
                                <span>Pay day</span>
                              </span>
                              <strong className="tabular money-in">+{gbp(p.amount)}</strong>
                            </li>
                          ))}
                          {d.items.map((p) => (
                            <li key={p.ref}>
                              <Link to={costPath(p.ref)} className="money-row money-row--link">
                                <Tile size="sm">{category.get(p.category)?.emoji ?? '💷'}</Tile>
                                <span className="money-row__main">
                                  <strong>{p.label}</strong>
                                  <span>
                                    {[category.get(p.category)?.name, p.module !== 'money' ? `from ${p.sourceLabel}` : null, p.estimated ? 'estimate' : null].filter(Boolean).join(' · ')}
                                  </span>
                                </span>
                                <strong className="tabular">{gbp(p.amount)}</strong>
                                <ChevronRight size={16} aria-hidden />
                              </Link>
                            </li>
                          ))}
                        </ul>
                        {d.items.length > 0 && (
                          <div className="money-day__foot">
                            {d.items.length > 1 && (
                              <span>
                                This day <strong className="tabular">{gbp(d.total)}</strong>
                              </span>
                            )}
                            <span>
                              Total so far <strong className="tabular">{gbp(d.running)}</strong>
                            </span>
                          </div>
                        )}
                      </Card>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="money-col">
                {biggest.length > 0 && (
                  <section aria-label="Biggest days">
                    <SectionTitle>Biggest days</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {biggest.map((d) => (
                          <li key={d.date} className="money-row">
                            <span className="money-row__main">
                              <strong>{dayLabel(d.date)}</strong>
                              <span>
                                {d.count === 1 ? '1 payment' : `${d.count} payments`} · {dueLabel(d.date)}
                              </span>
                            </span>
                            <strong className="tabular">{gbp(d.total)}</strong>
                          </li>
                        ))}
                      </ul>
                    </Card>
                    <p className="money-quiet">Worth making sure there is enough in the account the day before.</p>
                  </section>
                )}
                {u.undated.count > 0 && (
                  <Card>
                    <p className="money-quiet">
                      <strong>Not shown:</strong> {u.undated.count} regular {u.undated.count === 1 ? 'cost' : 'costs'} with no payment day (about {gbp0(u.undated.monthly)} a month). They are still counted in the budget.{' '}
                      <Link to="/money/costs">See running costs</Link>
                    </p>
                  </Card>
                )}
                <NoBankNote>Homewick never connects to your bank. These dates and amounts are the ones you have given it; large and yearly payments get a reminder three days before.</NoBankNote>
              </div>
            </div>
          );
        }}
      </Loaded>
    </MoneyPage>
  );
}
