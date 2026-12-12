import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarClock, ChevronRight, Copy, FileText, Hourglass, CircleHelp, PiggyBank, Plus, Target, TrendingUp, TriangleAlert, Wallet } from 'lucide-react';
import type { MoneyAlert, MoneyCommitmentPrefsInput, MoneySummary } from '@hearth/shared';
import { Button, Card, SectionTitle, toast, toastError } from '../../ui';
import { useBudget, useGoals, useSavePrefs, useSummary } from './api';
import { IncomeSheet, SpendSheet, type SpendTarget } from './BudgetSheets';
import { dayLabel, gbp, gbp0, monthLabel } from './format';
import { GoalEditor } from './GoalSheets';
import { PaymentEditor, type PaymentTarget } from './PaymentEditor';
import { LeftOverStat, Loaded, Meter, MoneyPage, NoBankNote, Ring, SplitBar, Stat, Tile, useCanChangeMoney } from './parts';

const ALERT_ICONS: Record<MoneyAlert['kind'], typeof TrendingUp> = {
  'price-rise': TrendingUp,
  'contract-ending': FileText,
  'notice-deadline': CalendarClock,
  'over-budget': TriangleAlert,
  'nearly-over-budget': Wallet,
  'goal-behind': Target,
  'trial-ending': Hourglass,
  'review-due': CircleHelp,
  overspent: TriangleAlert,
  lookalike: Copy,
};

/** "These look like the same cost": one tap stops counting one of them, the other says they differ. */
function SameCostAlert({ alert, same }: { alert: MoneyAlert; same: NonNullable<MoneyAlert['sameCost']> }) {
  const save = useSavePrefs();
  const answer = (input: MoneyCommitmentPrefsInput, done: string) =>
    save.mutate({ ref: same.ref, input }, { onSuccess: () => toast(done, 'success'), onError: toastError });
  return (
    <div className={clsx('money-alert money-alert--stacked', `money-alert--${alert.severity}`)}>
      <span className="money-alert__icon" aria-hidden>
        <Copy size={20} />
      </span>
      <span className="money-alert__text">
        <Link to={alert.url}>
          <strong>{alert.title}</strong>
        </Link>
        <span>{alert.detail}</span>
        <span className="money-actions">
          <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => answer({ sameAs: same.sameAs }, `Counting ${same.label} once, as ${same.otherLabel}`)}>
            Count once
          </Button>
          <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => answer({ separate: true }, 'Both are counted')}>
            They are different
          </Button>
        </span>
      </span>
    </div>
  );
}

function AlertRow({ alert }: { alert: MoneyAlert }) {
  const Icon = ALERT_ICONS[alert.kind] ?? TriangleAlert;
  if (alert.sameCost) return <SameCostAlert alert={alert} same={alert.sameCost} />;
  return (
    <Link to={alert.url} className={clsx('money-alert', `money-alert--${alert.severity}`)}>
      <span className="money-alert__icon" aria-hidden>
        <Icon size={20} />
      </span>
      <span className="money-alert__text">
        <strong>{alert.title}</strong>
        <span>{alert.detail}</span>
      </span>
      <ChevronRight size={18} aria-hidden className="money-alert__go" />
    </Link>
  );
}

/** First visit: three ways in, biggest win first. */
function GettingStarted({ onIncome, onPayment, onGoal }: { onIncome: () => void; onPayment: () => void; onGoal: () => void }) {
  const canChange = useCanChangeMoney();
  if (!canChange) {
    return (
      <Card className="money-start">
        <div className="money-start__head">
          <Tile size="lg">🐷</Tile>
          <div>
            <h2>Nothing saved here yet</h2>
            <p className="muted">Budgets, regular payments and savings goals are part of Homewick Plus.</p>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <Card className="money-start">
      <div className="money-start__head">
        <Tile size="lg">🐷</Tile>
        <div>
          <h2>Let’s see where the money goes</h2>
        </div>
      </div>
      <ol className="money-steps">
        <li>
          <span>
            <strong>Say what comes in</strong>
            <span>Take-home pay for each grown-up.</span>
          </span>
          <Button variant="primary" icon={<Plus size={18} />} onClick={onIncome}>
            Add income
          </Button>
        </li>
        <li>
          <span>
            <strong>Add your regular payments</strong>
            <span>Direct debits, standing orders and subscriptions.</span>
          </span>
          <Button icon={<Plus size={18} />} onClick={onPayment}>
            Add a payment
          </Button>
        </li>
        <li>
          <span>
            <strong>Set something to save for</strong>
            <span>A holiday, a new car, a rainy day.</span>
          </span>
          <Button icon={<Plus size={18} />} onClick={onGoal}>
            Add a goal
          </Button>
        </li>
      </ol>
      <NoBankNote />
    </Card>
  );
}

function MonthCard({ s }: { s: MoneySummary }) {
  const canChange = useCanChangeMoney();
  const overspent = s.left < 0;
  // The same split as the budget page: bills and contracts, plans, then spending (or the budgets and estimates it replaces).
  const used = s.used;
  const committed = s.committed;
  const extra = Math.max(0, used - committed - s.planned);
  return (
    <Card className="money-month">
      <div className="money-month__head">
        <h2>{monthLabel(s.month)}</h2>
        <Link to="/money/budget" className="money-link">
          Open the budget <ChevronRight size={16} aria-hidden />
        </Link>
      </div>
      <div className="money-stats">
        <Stat label="Money in" value={gbp0(s.income)} />
        <Stat label="Going out" value={gbp0(used)} note={`${gbp0(committed)} of it bills${s.planned > 0 ? `, ${gbp0(s.planned)} planned` : ''}`} />
        <LeftOverStat income={s.income} left={s.left} note={overspent ? 'More is going out than coming in' : 'to spend or save'} />
      </div>
      {s.income > 0 ? (
        <SplitBar
          label="This month"
          total={Math.max(s.income, used)}
          segments={[
            { key: 'committed', label: 'Bills and contracts', value: committed, tone: 'accent' },
            ...(s.planned > 0 ? [{ key: 'planned', label: 'Planned', value: s.planned, tone: 'info' as const }] : []),
            { key: 'extra', label: s.spent >= s.allowance + s.estimated ? 'Actually spent' : 'Spending, budgets and estimates', value: extra, tone: 'accent2' },
            { key: 'left', label: 'Left over', value: Math.max(0, s.left), tone: 'good' },
          ]}
        />
      ) : (
        <p className="money-quiet">
          {canChange ? (
            <>
              Add what comes in on the <Link to="/money/budget">budget</Link> to see what is left over each month.
            </>
          ) : (
            'Adding what comes in is part of Homewick Plus, so Homewick cannot say what is left over.'
          )}
        </p>
      )}
    </Card>
  );
}

/** /money — this month at a glance, what is about to go out, and what needs a look. */
export function OverviewPage() {
  const summary = useSummary();
  const budget = useBudget();
  const goals = useGoals();
  const [spend, setSpend] = useState<SpendTarget | null>(null);
  const [income, setIncome] = useState(false);
  const [payment, setPayment] = useState<PaymentTarget | null>(null);
  const [goal, setGoal] = useState(false);
  const canChange = useCanChangeMoney();

  const limited = (budget.data?.categories ?? []).filter((c) => c.limit !== null && c.limit > 0).sort((a, b) => b.used / (b.limit ?? 1) - a.used / (a.limit ?? 1));
  const openGoals = (goals.data ?? []).filter((g) => !g.archived).slice(0, 3);

  return (
    <MoneyPage
      subtitle="Your household’s money, in one place"
      actions={
        summary.data?.setUp && canChange ? (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSpend({})}>
            Log spending
          </Button>
        ) : undefined
      }
    >
      <Loaded query={summary} what="your money">
        {(s) =>
          !s.setUp ? (
            <GettingStarted onIncome={() => setIncome(true)} onPayment={() => setPayment({})} onGoal={() => setGoal(true)} />
          ) : (
            <div className="money-grid">
              <div className="money-col">
                <MonthCard s={s} />

                <section aria-label="Leaving the account">
                  <SectionTitle
                    action={
                      <Link to="/money/upcoming" className="money-link">
                        All upcoming <ChevronRight size={16} aria-hidden />
                      </Link>
                    }
                  >
                    Leaving the account
                  </SectionTitle>
                  <Card>
                    <div className="money-stats money-stats--two">
                      <Stat label="Next 7 days" value={gbp0(s.next7.total)} note={s.next7.count === 1 ? '1 payment' : `${s.next7.count} payments`} />
                      <Stat label="Next 30 days" value={gbp0(s.next30.total)} note={s.next30.count === 1 ? '1 payment' : `${s.next30.count} payments`} />
                    </div>
                    {s.nextPayments.length > 0 ? (
                      <ul className="money-rows">
                        {s.nextPayments.map((p) => (
                          <li key={`${p.ref}-${p.date}`} className="money-row">
                            <span className="money-row__main">
                              <strong>{p.label}</strong>
                              <span>{dayLabel(p.date)}</span>
                            </span>
                            <strong className="tabular">{gbp(p.amount)}</strong>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="money-quiet">Nothing with a date in the next month.</p>
                    )}
                  </Card>
                </section>

                {limited.length > 0 && (
                  <section aria-label="Budgets">
                    <SectionTitle
                      action={
                        <Link to="/money/budget" className="money-link">
                          Budget <ChevronRight size={16} aria-hidden />
                        </Link>
                      }
                    >
                      How the budgets are doing
                    </SectionTitle>
                    <Card>
                      <ul className="money-budgets">
                        {limited.slice(0, 5).map((c) => (
                          <li key={c.id}>
                            <span className="money-budgets__head">
                              <span>
                                <span aria-hidden>{c.emoji}</span> {c.name}
                              </span>
                              <span className={clsx('tabular', c.over && 'money-over')}>{c.over ? `${gbp(-(c.left ?? 0))} over` : `${gbp(c.left ?? 0)} left`}</span>
                            </span>
                            <Meter firm={c.committed + c.planned} soft={c.used - c.committed - c.planned} limit={c.limit} label={c.name} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                  </section>
                )}
              </div>

              <div className="money-col">
                <section aria-label="Worth a look">
                  <SectionTitle>Worth a look</SectionTitle>
                  {s.alerts.length ? (
                    <div className="money-alerts">
                      {s.alerts.map((a) => (
                        <AlertRow key={a.id} alert={a} />
                      ))}
                    </div>
                  ) : (
                    <Card>
                      <p className="money-quiet">Nothing needs your attention.</p>
                    </Card>
                  )}
                </section>

                <section aria-label="Savings">
                  <SectionTitle
                    action={
                      <Link to="/money/goals" className="money-link">
                        Savings <ChevronRight size={16} aria-hidden />
                      </Link>
                    }
                  >
                    Savings goals
                  </SectionTitle>
                  {openGoals.length ? (
                    <div className="money-goalstrip">
                      {openGoals.map((g) => (
                        <Link key={g.id} to={`/money/goals/${g.id}`} className="money-goalchip">
                          <Ring percent={g.percent} size={64} stroke={7} tone={g.status === 'reached' ? 'good' : 'accent'} label={`${g.name}: ${g.percent}% saved`}>
                            <span className="money-ring__emoji">{g.emoji}</span>
                          </Ring>
                          <span className="money-goalchip__text">
                            <strong>{g.name}</strong>
                            <span>
                              {gbp0(g.saved)} of {gbp0(g.target)}
                            </span>
                          </span>
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <Card>
                      <p className="money-quiet">Nothing to save for yet.</p>
                      <Button icon={<PiggyBank size={18} />} onClick={() => setGoal(true)}>
                        Add a savings goal
                      </Button>
                    </Card>
                  )}
                </section>

                <NoBankNote />
              </div>
            </div>
          )
        }
      </Loaded>

      <SpendSheet target={spend} onClose={() => setSpend(null)} />
      <IncomeSheet target={income ? {} : null} onClose={() => setIncome(false)} />
      <PaymentEditor target={payment} onClose={() => setPayment(null)} />
      <GoalEditor target={goal ? {} : null} onClose={() => setGoal(false)} />
    </MoneyPage>
  );
}
