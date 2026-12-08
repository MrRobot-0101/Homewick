import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronDown, ChevronLeft, ChevronRight, Lock, Pencil, Plus } from 'lucide-react';
import type { MoneyBudgetCategory, MoneyBudgetMonth } from '@hearth/shared';
import { useMemberMap } from '../../lib/hooks';
import { Button, Card, Chip, IconButton, SectionTitle } from '../../ui';
import { useBudget, useBudgetMonths, useCategories, useIncomes, useSpends } from './api';
import { CategorySheet, IncomeSheet, SpendSheet, type CategoryTarget, type SpendTarget } from './BudgetSheets';
import { costPath, dayLabel, gbp, gbp0, monthLabel } from './format';
import { KindPill, Loaded, Meter, MoneyPage, NoBankNote, PersonName, Pill, SplitBar, Stat, Tile } from './parts';

/** Everyday pots most families want that are not in the built-in list. */
const SUGGESTIONS = [
  { name: 'Eating out', emoji: '🍽️' },
  { name: 'Fuel', emoji: '⛽' },
  { name: 'Fun', emoji: '🎉' },
  { name: 'Clothes', emoji: '👕' },
  { name: 'Pocket money', emoji: '💷' },
];

function CategoryRow({ c, max, readOnly, onBudget, onSpend }: { c: MoneyBudgetCategory; max: number; readOnly: boolean; onBudget: () => void; onSpend: () => void }) {
  const [open, setOpen] = useState(false);
  const firm = c.committed + c.planned;
  const soft = c.used - firm;
  const spendingCounts = c.spent > c.expected;
  return (
    <li className={clsx('money-cat', c.over && 'is-over')}>
      <button type="button" className="money-cat__head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Tile>{c.emoji}</Tile>
        <span className="money-cat__main">
          <span className="money-cat__title">
            <strong>{c.name}</strong>
            <span className="tabular">
              {gbp(c.used)}
              {c.limit !== null && <span className="money-cat__of"> of {gbp(c.limit)}</span>}
            </span>
          </span>
          <Meter firm={firm} soft={soft} limit={c.limit} max={max} label={c.name} />
          <span className="money-cat__note">
            {c.limit === null ? (
              'No budget set'
            ) : c.over ? (
              <span className="money-over">{gbp(-(c.left ?? 0))} over budget</span>
            ) : (
              `${gbp(c.left ?? 0)} left`
            )}
          </span>
        </span>
        <ChevronDown size={18} aria-hidden className={clsx('money-cat__chev', open && 'is-open')} />
      </button>
      {open && (
        <div className="money-cat__body">
          <ul className="money-legend money-legend--tight">
            {c.committed > 0 && (
              <li>
                <span className="money-legend__key money-fill--accent" aria-hidden />
                <span>Bills and contracts</span>
                <strong className="tabular">{gbp(c.committed)}</strong>
              </li>
            )}
            {c.planned > 0 && (
              <li>
                <span className="money-legend__key money-fill--accent" aria-hidden />
                <span>Planned</span>
                <strong className="tabular">{gbp(c.planned)}</strong>
              </li>
            )}
            {(soft > 0 || c.spent > 0) && (
              <li>
                <span className="money-legend__key money-fill--accent2" aria-hidden />
                <span>{spendingCounts || c.expected === 0 ? 'Actually spent' : c.allowance > 0 ? 'Budget from elsewhere' : 'Estimated'}</span>
                <strong className="tabular">{gbp(soft)}</strong>
              </li>
            )}
          </ul>
          {c.items.length > 0 && (
            <ul className="money-rows">
              {c.items.map((i) => (
                <li key={i.ref}>
                  <Link to={costPath(i.ref)} className="money-row money-row--link">
                    <span className="money-row__main">
                      <strong>{i.label}</strong>
                      {i.costKind === 'allowance' || i.costKind === 'estimated' ? (
                        <span>{i.costKind === 'allowance' ? 'A spending limit — what you log is counted instead, not as well' : 'An estimate — real spending replaces it'}</span>
                      ) : i.oneOff ? (
                        <span>{i.overdue ? 'Its date has passed and it is still to pay' : 'Once, this month'}</span>
                      ) : null}
                    </span>
                    <KindPill kind={i.costKind} overdue={i.overdue} />
                    <span className="tabular">{gbp(i.monthly)}</span>
                    <ChevronRight size={16} aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {c.items.length === 0 && c.spent === 0 && <p className="money-quiet">Nothing regular in here, and nothing logged yet this month.</p>}
          {c.spent > 0 && c.expected > c.spent && (
            <p className="money-quiet">
              {gbp(c.spent)} logged so far; the {c.allowance > 0 ? 'budget' : 'estimate'} of {gbp(c.expected)} is used until spending passes it.
            </p>
          )}
          {c.spent > 0 && c.expected > 0 && c.spent >= c.expected && (
            <p className="money-quiet">
              {gbp(c.spent)} logged — more than the {c.allowance > 0 ? 'budget' : 'estimate'} of {gbp(c.expected)}, so what was spent is what counts.
            </p>
          )}
          {!readOnly && (
            <div className="money-actions">
              <Button size="sm" icon={<Plus size={16} />} onClick={onSpend}>
                Log spending
              </Button>
              <Button size="sm" variant="ghost" icon={<Pencil size={16} />} onClick={onBudget}>
                {c.limit === null ? 'Set a budget' : 'Change budget'}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function Totals({ b }: { b: MoneyBudgetMonth }) {
  const t = b.totals;
  const extra = Math.max(0, t.used - t.committed - t.planned);
  const short = t.left < 0;
  return (
    <Card>
      <div className="money-stats">
        <Stat label="Money in" value={gbp0(t.income)} />
        <Stat label="Going out" value={gbp0(t.used)} note={`${gbp0(t.committed)} of it bills${t.planned > 0 ? `, ${gbp0(t.planned)} planned` : ''}`} />
        <Stat
          label={short ? 'Short by' : 'Left over'}
          value={gbp0(Math.abs(t.left))}
          tone={short ? 'danger' : 'good'}
          note={b.isCurrent ? (b.daysLeft === 1 ? 'last day of the month' : `${b.daysLeft} days to go`) : undefined}
        />
      </div>
      {t.income > 0 || t.used > 0 ? (
        <SplitBar
          label={monthLabel(b.month)}
          total={Math.max(t.income, t.used)}
          segments={[
            { key: 'committed', label: 'Bills and contracts', value: t.committed, tone: 'accent' },
            ...(t.planned > 0 ? [{ key: 'planned', label: 'Planned', value: t.planned, tone: 'info' as const }] : []),
            { key: 'extra', label: t.spent >= t.expected ? 'Actually spent' : 'Spending, budgets and estimates', value: extra, tone: 'accent2' },
            { key: 'left', label: 'Left over', value: Math.max(0, t.left), tone: 'good' },
          ]}
        />
      ) : null}
      {!b.isCurrent && b.hasBudget && (
        <p className="money-quiet">
          Planned for the month: {gbp0(t.committed + t.planned + t.expected)} · actually logged: {gbp0(t.spent)}
          {t.expected > 0 ? ` (against ${gbp0(t.expected)} of budgets and estimates)` : ''}.
        </p>
      )}
      {t.budgeted > 0 && (
        <p className="money-quiet">
          Budgets add up to {gbp0(t.budgeted)} a month
          {t.income > 0 && t.budgeted > t.income ? ` — that is ${gbp0(t.budgeted - t.income)} more than comes in.` : '.'}
        </p>
      )}
    </Card>
  );
}

/** /money/budget — the joint monthly budget. This month is live; earlier months are kept as they stood. */
export function BudgetPage() {
  const months = useBudgetMonths();
  const [month, setMonth] = useState<string | undefined>(undefined);
  const budget = useBudget(month);
  const spends = useSpends(month);
  const incomes = useIncomes();
  const allCategories = useCategories();
  const members = useMemberMap();
  const [spend, setSpend] = useState<SpendTarget | null>(null);
  const [income, setIncome] = useState<{ income?: NonNullable<typeof incomes.data>[number] } | null>(null);
  const [category, setCategory] = useState<CategoryTarget | null>(null);

  const list = (months.data ?? []).map((m) => m.month); // newest first
  const shown = budget.data?.month ?? month ?? list[0];
  const index = shown ? list.indexOf(shown) : -1;
  const older = index >= 0 ? list[index + 1] : undefined;
  const newer = index > 0 ? list[index - 1] : undefined;

  return (
    <MoneyPage
      subtitle="What comes in, what goes out, and what is left"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSpend({})}>
          Log spending
        </Button>
      }
    >
      <div className="money-monthnav">
        <IconButton label="Earlier month" disabled={!older} onClick={() => setMonth(older)}>
          <ChevronLeft size={20} />
        </IconButton>
        <div className="money-monthnav__label">
          <strong>{shown ? monthLabel(shown) : 'This month'}</strong>
          {budget.data && !budget.data.isCurrent && <span>As it stood then</span>}
        </div>
        <IconButton label="Later month" disabled={!newer} onClick={() => setMonth(newer === list[0] ? undefined : newer)}>
          <ChevronRight size={20} />
        </IconButton>
      </div>

      <Loaded query={budget} what="the budget">
        {(b) => {
          const readOnly = !b.isCurrent;
          const inBudget = new Set(b.categories.map((c) => c.id));
          const unused = (allCategories.data ?? []).filter((c) => !inBudget.has(c.id));
          const names = new Set((allCategories.data ?? []).map((c) => c.name.toLowerCase()));
          const suggestions = SUGGESTIONS.filter((s) => !names.has(s.name.toLowerCase()));
          const largest = Math.max(0, ...b.categories.filter((c) => c.limit === null).map((c) => c.used));
          return (
            <div className="money-grid">
              <div className="money-col">
                <Totals b={b} />
                <p className="money-quiet">Budgets spread yearly and quarterly bills evenly across the year, so each month carries its share. The forecast shows when they are actually paid.</p>
                {!b.isCurrent && !b.hasBudget && (
                  <p className="money-callout">Homewick was not keeping the budget yet in this month, so only the spending you logged for it is shown.</p>
                )}

                <section aria-label="Where it goes">
                  <SectionTitle>Where it goes</SectionTitle>
                  {b.categories.length > 0 ? (
                    <Card padded={false}>
                      <ul className="money-cats">
                        {b.categories.map((c) => (
                          <CategoryRow
                            key={c.id}
                            c={c}
                            max={largest}
                            readOnly={readOnly}
                            onBudget={() => setCategory({ category: { id: c.id, name: c.name, emoji: c.emoji, builtin: c.builtin, monthlyLimit: c.limit } })}
                            onSpend={() => setSpend({ category: c.id })}
                          />
                        ))}
                      </ul>
                    </Card>
                  ) : (
                    <Card>
                      <p className="money-quiet">
                        {b.isCurrent
                          ? 'Nothing here yet. Add your regular payments, set a budget for something like food, or log a bit of spending and it all appears here.'
                          : 'Nothing was recorded for this month.'}
                      </p>
                    </Card>
                  )}
                  {!readOnly && (
                    <div className="money-addcats">
                      <span className="money-addcats__label">Set a budget for</span>
                      <div className="money-chips">
                        {unused.map((c) => (
                          <Chip key={c.id} onClick={() => setCategory({ category: c })}>
                            {c.emoji} {c.name}
                          </Chip>
                        ))}
                        {suggestions.map((s) => (
                          <Chip key={s.name} onClick={() => setCategory({ suggestion: s })}>
                            {s.emoji} {s.name}
                          </Chip>
                        ))}
                        <Chip icon={<Plus size={14} />} onClick={() => setCategory({})}>
                          Something else
                        </Chip>
                      </div>
                    </div>
                  )}
                </section>
              </div>

              <div className="money-col">
                <section aria-label="Money in">
                  <SectionTitle
                    action={
                      !readOnly ? (
                        <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={() => setIncome({})}>
                          Add
                        </Button>
                      ) : undefined
                    }
                  >
                    Money in
                  </SectionTitle>
                  <Card padded={b.income.length === 0}>
                    {b.income.length === 0 ? (
                      <p className="money-quiet">{readOnly ? 'No income was recorded.' : 'Add the take-home pay for each grown-up, and anything else that comes in regularly.'}</p>
                    ) : (
                      <ul className="money-rows money-rows--padded">
                        {b.income.map((i) => {
                          const full = incomes.data?.find((x) => x.id === i.id);
                          const body = (
                            <>
                              <span className="money-row__main">
                                <strong>{i.label}</strong>
                                <span>{i.memberId ? <PersonName member={members.get(i.memberId)} /> : 'Household'}</span>
                              </span>
                              <span className="tabular">
                                <strong>{gbp(i.monthly)}</strong> a month
                              </span>
                            </>
                          );
                          return (
                            <li key={i.id}>
                              {!readOnly && full ? (
                                <button type="button" className="money-row money-row--link" onClick={() => setIncome({ income: full })} aria-label={`Edit ${i.label}`}>
                                  {body}
                                  <Pencil size={15} aria-hidden />
                                </button>
                              ) : (
                                <div className="money-row">{body}</div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </Card>
                </section>

                <section aria-label="Spending">
                  <SectionTitle
                    action={
                      <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={() => setSpend({})}>
                        Log
                      </Button>
                    }
                  >
                    Spending logged
                  </SectionTitle>
                  <Loaded query={spends} what="the spending log">
                    {(log) =>
                      log.length === 0 ? (
                        <Card>
                          <p className="money-quiet">
                            Nothing logged {b.isCurrent ? 'yet this month' : 'for this month'}. A quick note of the big shop or a tank of fuel is enough — no need to record every coffee.
                          </p>
                        </Card>
                      ) : (
                        <Card padded={false}>
                          <ul className="money-rows money-rows--padded">
                            {log.map((s) => {
                              const cat = b.categories.find((c) => c.id === s.category) ?? allCategories.data?.find((c) => c.id === s.category);
                              if (s.combined) {
                                // Other grown-ups' private present spending: one total, nothing to open.
                                return (
                                  <li key={s.id}>
                                    <div className="money-row">
                                      <Tile size="sm">{cat?.emoji ?? '🎁'}</Tile>
                                      <span className="money-row__main">
                                        <strong>Presents</strong>
                                        <span>
                                          <Lock size={12} aria-hidden /> Kept private by whoever logged {s.combined === 1 ? 'it' : 'them'} · {s.combined} {s.combined === 1 ? 'entry' : 'entries'} this month
                                        </span>
                                      </span>
                                      <strong className="tabular">{gbp(s.amount)}</strong>
                                    </div>
                                  </li>
                                );
                              }
                              return (
                                <li key={s.id}>
                                  <button type="button" className="money-row money-row--link" onClick={() => setSpend({ spend: s })} aria-label={`Edit ${gbp(s.amount)} on ${dayLabel(s.date)}`}>
                                    <Tile size="sm">{cat?.emoji ?? '📦'}</Tile>
                                    <span className="money-row__main">
                                      <strong>{s.note || cat?.name || 'Spending'}</strong>
                                      <span>
                                        {s.private && <Lock size={12} aria-label="Only you can see this" />} {s.amount < 0 ? 'Refund · ' : ''}
                                        {dayLabel(s.date)}
                                        {s.note && cat ? ` · ${cat.name}` : ''}
                                        {s.memberId && members.get(s.memberId) ? ` · ${members.get(s.memberId)!.name}` : ''}
                                      </span>
                                    </span>
                                    <strong className={clsx('tabular', s.amount < 0 && 'money-good')}>{s.amount < 0 ? `−${gbp(-s.amount)}` : gbp(s.amount)}</strong>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </Card>
                      )
                    }
                  </Loaded>
                </section>

                {(months.data?.length ?? 0) > 1 && (
                  <section aria-label="Earlier months">
                    <SectionTitle>Looking back</SectionTitle>
                    <Card padded={false}>
                      <ul className="money-rows money-rows--padded">
                        {months.data!.slice(0, 12).map((m, i) => (
                          <li key={m.month}>
                            <button type="button" className={clsx('money-row money-row--link', m.month === b.month && 'is-current')} onClick={() => setMonth(i === 0 ? undefined : m.month)}>
                              <span className="money-row__main">
                                <strong>{monthLabel(m.month)}</strong>
                                <span>{m.hasBudget ? `${gbp0(m.used)} went out` : `${gbp0(m.spent)} logged`}</span>
                              </span>
                              {m.income > 0 && m.hasBudget ? <Pill tone={m.left < 0 ? 'danger' : 'good'}>{m.left < 0 ? `${gbp0(-m.left)} short` : `${gbp0(m.left)} left`}</Pill> : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  </section>
                )}
                <NoBankNote>Homewick never connects to your bank, so spending only counts when you log it here.</NoBankNote>
              </div>
            </div>
          );
        }}
      </Loaded>

      <SpendSheet target={spend} onClose={() => setSpend(null)} />
      <IncomeSheet target={income} onClose={() => setIncome(null)} />
      <CategorySheet target={category} onClose={() => setCategory(null)} />
    </MoneyPage>
  );
}
