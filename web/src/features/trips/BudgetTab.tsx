import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { PiggyBank, Plus } from 'lucide-react';
import type { ID, TripBudgetCategory, TripBudgetView, TripDetail, TripSpend, TripSpendInput } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Card, Chip, confirmDialog, EmptyState, Field, LoadingBlock, MemberPicker, Modal, SectionTitle, SegmentedControl, TextInput, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useAddSpend, useDeleteSpend, useSaveBudget, useTripBudget, useUpdateSpend } from './api';
import { BUDGET_CATEGORIES, budgetMeta, dayLabel, foreignMoney, isDate, money, parseAmount, useToday } from './format';
import { Group, LoadError } from './parts';

/* ───────────────────────────── Setting the budget ──────────────────────────── */

function BudgetEditor({ trip, budget, open, onClose }: { trip: TripDetail; budget: TripBudgetView; open: boolean; onClose: () => void }) {
  const save = useSaveBudget();
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [currency, setCurrency] = useState('');
  const [rate, setRate] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  // Filled in when the sheet opens only: a background refresh must not wipe what is being typed.
  useEffect(() => {
    if (!open) return;
    setShowErrors(false);
    setAmounts(Object.fromEntries(budget.lines.map((l) => [l.category, l.planned ? String(l.planned) : ''])));
    setCurrency(budget.currency ?? '');
    setRate(budget.rate ? String(budget.rate) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsed = budget.lines.map((l) => ({ category: l.category, value: parseAmount(amounts[l.category] ?? '') }));
  const total = parsed.reduce((sum, p) => sum + (p.value && !Number.isNaN(p.value) ? p.value : 0), 0);
  const rateValue = rate.trim() ? Number(rate) : null;
  const errors = {
    amounts: parsed.some((p) => Number.isNaN(p.value)),
    currency: currency.trim() && !/^[A-Za-z]{3}$/.test(currency.trim()) ? 'Three letters, like EUR' : null,
    rate: rateValue !== null && !(rateValue > 0) ? 'A number, like 1.17' : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (errors.amounts || errors.currency || errors.rate) return;
    save.mutate(
      {
        tripId: trip.id,
        input: {
          lines: parsed.map((p) => ({ category: p.category, planned: p.value ?? 0 })),
          currency: currency.trim() ? currency.trim().toUpperCase() : null,
          rate: currency.trim() ? rateValue : null,
        },
      },
      { onSuccess: () => (toast('Budget saved', 'success'), onClose()), onError: toastError },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Holiday budget"
      footer={
        <>
          <span className="trips-footer-left trips-budget-total">
            Total <strong>{money(total)}</strong>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="trips-budget-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="trips-budget-form" className="trips-form" onSubmit={submit} noValidate>
        <div className="trips-budget-inputs">
          {budget.lines.map((line) => {
            const meta = budgetMeta(line.category);
            const bad = showErrors && Number.isNaN(parseAmount(amounts[line.category] ?? ''));
            return (
              <Field key={line.category} label={`${meta.emoji} ${meta.label}`} error={bad && 'Just the number'} hint={line.committed > 0 ? `${money(line.committed)} already booked` : undefined}>
                <span className="trips-money">
                  <span aria-hidden>£</span>
                  <TextInput value={amounts[line.category] ?? ''} onChange={(e) => setAmounts((a) => ({ ...a, [line.category]: e.target.value }))} inputMode="decimal" placeholder="0" aria-label={`${meta.label} budget in pounds`} />
                </span>
              </Field>
            );
          })}
        </div>
        <div className="trips-form__row">
          <Field label="Holiday money" hint="Optional: the currency you will spend in" error={showErrors && errors.currency}>
            <TextInput value={currency} onChange={(e) => setCurrency(e.target.value)} placeholder="EUR" maxLength={3} autoCapitalize="characters" />
          </Field>
          <Field label={`How many ${currency.trim().toUpperCase() || 'of them'} to £1?`} hint="Type in the rate you got" error={showErrors && errors.rate}>
            <TextInput value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" placeholder="1.17" disabled={!currency.trim()} />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

/* ─────────────────────────────── Logging a spend ───────────────────────────── */

interface SpendDraft {
  mode: 'gbp' | 'foreign';
  amount: string;
  currency: string;
  rate: string;
  category: TripBudgetCategory;
  paidBy: ID | null;
  note: string;
  date: string;
}

function SpendEditor({ trip, budget, target, onClose }: { trip: TripDetail; budget: TripBudgetView; target: { spend?: TripSpend } | null; onClose: () => void }) {
  const { me } = useAuth();
  const today = useToday();
  const add = useAddSpend();
  const update = useUpdateSpend();
  const remove = useDeleteSpend();
  const [draft, setDraft] = useState<SpendDraft | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const spend = target?.spend;

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    const s = target.spend;
    setDraft(
      s
        ? {
            mode: s.foreignAmount !== null ? 'foreign' : 'gbp',
            amount: String(s.foreignAmount ?? s.amount),
            currency: s.foreignCurrency ?? budget.currency ?? '',
            rate: String(s.rate ?? budget.rate ?? ''),
            category: s.category,
            paidBy: s.paidBy,
            note: s.note,
            date: s.date,
          }
        : {
            // While away with holiday money set up, the local currency is the quick way in.
            mode: budget.currency && budget.rate && trip.phase === 'now' ? 'foreign' : 'gbp',
            amount: '',
            currency: budget.currency ?? '',
            rate: budget.rate ? String(budget.rate) : '',
            category: 'spending',
            paidBy: me?.id ?? null,
            note: '',
            date: today,
          },
    );
    // Only when the sheet opens: typing must not reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  if (!target || !draft) return null;
  const set = (patch: Partial<SpendDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const amount = parseAmount(draft.amount);
  const rate = draft.rate.trim() ? Number(draft.rate) : null;
  const foreign = draft.mode === 'foreign';
  const pounds = foreign && amount && !Number.isNaN(amount) && rate && rate > 0 ? Math.round((amount / rate) * 100) / 100 : null;
  const errors = {
    amount: amount === null ? 'How much was it?' : Number.isNaN(amount) || amount <= 0 ? 'Just the number, like 12.50' : null,
    currency: foreign && !/^[A-Za-z]{3}$/.test(draft.currency.trim()) ? 'Three letters, like EUR' : null,
    rate: foreign && !(rate !== null && rate > 0) ? 'Needed to work out the pounds' : null,
    date: isDate(draft.date) ? null : 'Pick a day',
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: TripSpendInput = foreign
      ? { foreignAmount: amount!, foreignCurrency: draft.currency.trim().toUpperCase(), rate: rate!, category: draft.category, paidBy: draft.paidBy, note: draft.note.trim(), date: draft.date }
      : { amount: amount!, foreignAmount: null, category: draft.category, paidBy: draft.paidBy, note: draft.note.trim(), date: draft.date };
    const done = { onSuccess: () => (toast(spend ? 'Saved' : 'Added', 'success'), onClose()), onError: toastError };
    if (spend) update.mutate({ tripId: trip.id, id: spend.id, patch: input }, done);
    else add.mutate({ tripId: trip.id, input }, done);
  };

  const del = async () => {
    if (!spend) return;
    if (!(await confirmDialog({ title: 'Delete this spend?', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ tripId: trip.id, id: spend.id }, { onSuccess: onClose, onError: toastError });
  };

  const code = draft.currency.trim().toUpperCase();
  return (
    <Modal
      open
      onClose={onClose}
      title={spend ? 'Change this spend' : 'What did you spend?'}
      footer={
        <>
          {spend && (
            <Button variant="ghost" className="trips-footer-left trips-danger__delete" onClick={del} loading={remove.isPending}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="trips-spend-form" loading={add.isPending || update.isPending}>
            {spend ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="trips-spend-form" className="trips-form" onSubmit={submit} noValidate>
        <SegmentedControl
          size="sm"
          options={[
            { value: 'gbp', label: 'In pounds' },
            { value: 'foreign', label: code ? `In ${code}` : 'In local money' },
          ]}
          value={draft.mode}
          onChange={(mode) => set({ mode })}
        />
        <Field label="Amount" error={showErrors && errors.amount} hint={pounds !== null ? `About ${money(pounds)}` : undefined}>
          <span className="trips-money trips-money--big">
            <span aria-hidden>{foreign ? code || '¤' : '£'}</span>
            <TextInput value={draft.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" placeholder="0.00" autoFocus={!spend} aria-label="Amount" />
          </span>
        </Field>
        {foreign && (
          <div className="trips-form__row">
            <Field label="Currency" error={showErrors && errors.currency}>
              <TextInput value={draft.currency} onChange={(e) => set({ currency: e.target.value })} placeholder="EUR" maxLength={3} autoCapitalize="characters" />
            </Field>
            <Field label={`How many ${code || 'of them'} to £1?`} error={showErrors && errors.rate} hint="Remembered for next time">
              <TextInput value={draft.rate} onChange={(e) => set({ rate: e.target.value })} inputMode="decimal" placeholder="1.17" />
            </Field>
          </div>
        )}
        <Group label="What was it for?">
          <div className="trips-chips">
            {BUDGET_CATEGORIES.map((c) => (
              <Chip key={c.value} selected={draft.category === c.value} onClick={() => set({ category: c.value })}>
                <span aria-hidden>{c.emoji}</span> {c.label}
              </Chip>
            ))}
          </div>
        </Group>
        <Field label="Note">
          <TextInput value={draft.note} onChange={(e) => set({ note: e.target.value })} placeholder="Lunch at the beach" maxLength={200} />
        </Field>
        <Group label="Who paid?">
          <MemberPicker value={draft.paidBy} onChange={(paidBy) => set({ paidBy })} />
        </Group>
        <Field label="Day" error={showErrors && errors.date}>
          <TextInput type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
        </Field>
      </form>
    </Modal>
  );
}

/* ────────────────────────────────── The tab ────────────────────────────────── */

/** Booked and spent against the budget, as one bar. */
function UsedBar({ planned, committed, spent }: { planned: number; committed: number; spent: number }) {
  const scale = Math.max(planned, committed + spent, 1);
  const pct = (n: number) => `${Math.min(100, (n / scale) * 100)}%`;
  const over = committed + spent > planned && planned > 0;
  return (
    <div className={clsx('trips-usedbar', over && 'is-over')} role="img" aria-label={`${money(committed)} booked and ${money(spent)} spent of a ${money(planned)} budget`}>
      <span className="trips-usedbar__booked" style={{ width: pct(committed) }} />
      <span className="trips-usedbar__spent" style={{ width: pct(spent) }} />
    </div>
  );
}

export function BudgetTab({ trip }: { trip: TripDetail }) {
  const members = useMemberMap();
  const query = useTripBudget(trip.id);
  const [editing, setEditing] = useState(false);
  const [spendTarget, setSpendTarget] = useState<{ spend?: TripSpend } | null>(null);
  const budget = query.data;

  if (query.isPending) return <LoadingBlock label="Adding it up…" />;
  if (!budget) return <LoadError what="the budget" error={query.error} onRetry={() => void query.refetch()} />;

  const { totals } = budget;
  const untouched = totals.planned === 0 && totals.committed === 0 && budget.spends.length === 0;
  const over = totals.remaining < 0;
  const hasBudget = totals.planned > 0;

  return (
    <div className="trips-budget">
      {untouched ? (
        <EmptyState
          icon={<PiggyBank size={44} />}
          title="Set a holiday budget"
          body="Say roughly what you want to spend on travel, somewhere to stay, food and activities."
          action={
            <div className="trips-empty-actions">
              <Button variant="primary" onClick={() => setEditing(true)}>
                Set a budget
              </Button>
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button icon={<Plus size={18} />} onClick={() => setSpendTarget({})} disabled={locked}>
                    Just log a spend {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            </div>
          }
        />
      ) : (
        <>
          <Card className="trips-budget__summary">
            <div className="trips-budget__headline">
              <div>
                <strong className={clsx('trips-budget__big', over && hasBudget && 'is-over')}>{hasBudget ? (over ? `${money(-totals.remaining)} over` : `${money(totals.remaining)} left`) : money(totals.committed + totals.spent)}</strong>
                <span className="muted">{hasBudget ? `of a ${money(totals.planned)} budget` : 'booked and spent so far — no budget set'}</span>
              </div>
              <Button size="sm" onClick={() => setEditing(true)}>
                {hasBudget ? 'Change budget' : 'Set a budget'}
              </Button>
            </div>
            {hasBudget && <UsedBar planned={totals.planned} committed={totals.committed} spent={totals.spent} />}
            <dl className="trips-budget__stats">
              <div>
                <dt>
                  <span className="trips-dot trips-dot--booked" aria-hidden /> Booked
                </dt>
                <dd>{money(totals.committed)}</dd>
                {budget.bookingsOwed > 0 && <dd className="trips-budget__sub">{money(budget.bookingsOwed)} of it still to pay</dd>}
              </div>
              <div>
                <dt>
                  <span className="trips-dot trips-dot--spent" aria-hidden /> Spent
                </dt>
                <dd>{money(totals.spent)}</dd>
                {budget.spentPerDay !== null && totals.spent > 0 && <dd className="trips-budget__sub">about {money(budget.spentPerDay)} a day</dd>}
              </div>
              {budget.perDay !== null && budget.daysLeft !== null && (
                <div>
                  <dt>Left per day</dt>
                  <dd className={clsx(budget.perDay < 0 && 'is-over')}>{money(budget.perDay)}</dd>
                  <dd className="trips-budget__sub">
                    {trip.phase === 'now' ? `for the ${budget.daysLeft} ${budget.daysLeft === 1 ? 'day' : 'days'} left` : `across ${budget.daysLeft} ${budget.daysLeft === 1 ? 'day' : 'days'}`}
                  </dd>
                </div>
              )}
            </dl>
          </Card>

          <section className="trips-section" aria-label="By category">
            <SectionTitle>Where it goes</SectionTitle>
            <Card padded={false} className="trips-budget__lines">
              {budget.lines
                .filter((l) => l.planned > 0 || l.committed > 0 || l.spent > 0)
                .map((line) => {
                  const meta = budgetMeta(line.category);
                  const used = line.committed + line.spent;
                  return (
                    <div key={line.category} className="trips-line">
                      <div className="trips-line__head">
                        <span>
                          <span aria-hidden>{meta.emoji}</span> {meta.label}
                        </span>
                        <span className={clsx('tabular', line.planned > 0 && line.remaining < 0 && 'is-over')}>
                          {line.planned > 0 ? (line.remaining < 0 ? `${money(-line.remaining)} over` : `${money(line.remaining)} left`) : money(used)}
                        </span>
                      </div>
                      {line.planned > 0 && <UsedBar planned={line.planned} committed={line.committed} spent={line.spent} />}
                      <span className="trips-line__sub">
                        {[line.committed > 0 ? `${money(line.committed)} booked` : null, line.spent > 0 ? `${money(line.spent)} spent` : null, line.planned > 0 ? `budget ${money(line.planned)}` : 'no budget set']
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                  );
                })}
            </Card>
          </section>

          <section className="trips-section" aria-label="Spending">
            <SectionTitle
              action={
                <PlusLock feature="trips.manage">
                  {(locked) => (
                    <Button size="sm" variant="primary" icon={<Plus size={16} />} onClick={() => setSpendTarget({})} disabled={locked}>
                      Add spend {locked && <PlusBadge />}
                    </Button>
                  )}
                </PlusLock>
              }
            >
              Spent while away
            </SectionTitle>
            {budget.spends.length === 0 ? (
              <p className="trips-quiet">Nothing logged yet.</p>
            ) : (
              <Card padded={false} className="trips-spends">
                {budget.spends.map((s) => {
                  const meta = budgetMeta(s.category);
                  const payer = s.paidBy ? members.get(s.paidBy) : undefined;
                  return (
                    <button key={s.id} type="button" className="trips-spend" onClick={() => setSpendTarget({ spend: s })}>
                      <span className="trips-spend__icon" aria-hidden>
                        {meta.emoji}
                      </span>
                      <span className="trips-spend__text">
                        <strong>{s.note || meta.label}</strong>
                        <span>
                          {dayLabel(s.date)}
                          {s.note ? ` · ${meta.label}` : ''}
                          {payer ? ` · ${payer.name}` : ''}
                        </span>
                      </span>
                      {payer && <Avatar member={payer} size={24} />}
                      <span className="trips-spend__amount tabular">
                        <strong>{money(s.amount)}</strong>
                        {s.foreignAmount !== null && <span>{foreignMoney(s.foreignAmount, s.foreignCurrency)}</span>}
                      </span>
                    </button>
                  );
                })}
              </Card>
            )}
          </section>
        </>
      )}

      <BudgetEditor trip={trip} budget={budget} open={editing} onClose={() => setEditing(false)} />
      <SpendEditor trip={trip} budget={budget} target={spendTarget} onClose={() => setSpendTarget(null)} />
    </div>
  );
}
