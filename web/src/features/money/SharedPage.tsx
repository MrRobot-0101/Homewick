import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { ArrowRight, HandCoins, Plus, Trash2 } from 'lucide-react';
import type { ExpenseSplitMode, ID, Member, SharedExpense, SharedExpensesView } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, Field, Modal, SectionTitle, SegmentedControl, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { Attachments } from '../attachments/Attachments';
import { useDeleteExpense, useExpenses, useSaveExpense, useSettleUp } from './api';
import { dayLabel, gbp, isDate, parseAmount, todayIso } from './format';
import { AmountInput, Loaded, MoneyPage, PeoplePicker, PersonName, Pill, Stat, useAdults } from './parts';

const name = (members: Map<ID, Member>, id: ID) => members.get(id)?.name ?? 'Former member';

/* ─────────────────────────────── Add / edit an expense ─────────────────────────────── */

interface ExpenseTarget {
  expense?: SharedExpense;
}

function ExpenseSheet({ target, onClose }: { target: ExpenseTarget | null; onClose: () => void }) {
  const { me } = useAuth();
  const adults = useAdults();
  const save = useSaveExpense();
  const remove = useDeleteExpense();
  const editing = target?.expense;
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [paidBy, setPaidBy] = useState<ID[]>([]);
  const [mode, setMode] = useState<ExpenseSplitMode>('equal');
  const [between, setBetween] = useState<ID[]>([]);
  const [values, setValues] = useState<Record<ID, string>>({});
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ description?: string; amount?: string; paidBy?: string; split?: string }>({});

  useEffect(() => {
    if (!target) return;
    const ids = adults.map((a) => a.id);
    setDescription(editing?.description ?? '');
    setAmount(editing ? String(editing.amount) : '');
    setDate(editing?.date ?? todayIso());
    setPaidBy(editing ? [editing.paidBy] : me && ids.includes(me.id) ? [me.id] : []);
    // Shares are kept as the amounts they came to, so an old "by shares" split is edited as amounts.
    setMode(editing ? (editing.splitMode === 'equal' ? 'equal' : 'amounts') : 'equal');
    setBetween(editing ? editing.shares.map((s) => s.memberId) : ids);
    setValues(editing && editing.splitMode !== 'equal' ? Object.fromEntries(editing.shares.map((s) => [s.memberId, String(s.amount)])) : {});
    setNote(editing?.note ?? '');
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const total = parseAmount(amount);
  const validTotal = total !== null && !Number.isNaN(total) && total > 0;
  const typed = adults.map((a) => ({ id: a.id, value: parseAmount(values[a.id] ?? '') }));
  const typedSum = Math.round(typed.reduce((sum, t) => sum + (t.value && !Number.isNaN(t.value) ? t.value : 0), 0) * 100) / 100;
  const leftToShare = validTotal ? Math.round((total - typedSum) * 100) / 100 : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problems: typeof errors = {};
    if (!description.trim()) problems.description = 'Say what it was for';
    if (!validTotal) problems.amount = 'Type how much it cost';
    if (!paidBy[0]) problems.paidBy = 'Choose who paid';
    let split: { memberId: ID; value?: number }[] = [];
    if (mode === 'equal') {
      split = between.map((memberId) => ({ memberId }));
      if (split.length === 0) problems.split = 'Choose who it is shared between';
    } else {
      if (typed.some((t) => t.value !== null && (Number.isNaN(t.value) || t.value < 0))) problems.split = 'Each box needs a number, or leave it empty';
      split = typed.filter((t) => t.value !== null && t.value > 0).map((t) => ({ memberId: t.id, value: t.value! }));
      if (!problems.split && split.length === 0) problems.split = mode === 'amounts' ? 'Type each person’s part' : 'Give at least one person a share';
      if (!problems.split && mode === 'amounts' && validTotal && leftToShare !== 0) {
        problems.split = leftToShare! > 0 ? `${gbp(leftToShare!)} is still to be shared out` : `That is ${gbp(-leftToShare!)} more than the total`;
      }
    }
    setErrors(problems);
    if (Object.keys(problems).length) return;
    save.mutate(
      { id: editing?.id, input: { description: description.trim(), amount: total!, paidBy: paidBy[0], date: isDate(date) ? date : todayIso(), splitMode: mode, split, note: note.trim() } },
      {
        onSuccess: () => {
          toast(editing ? 'Saved' : 'Added', 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Remove “${editing.description}”?`, body: 'The balances are worked out again without it.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? 'Edit expense' : 'Add a shared expense'}
      footer={
        <>
          {editing && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={() => void del()} className="money-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="money-expense-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="money-expense-form" className="money-form" onSubmit={submit}>
        <Field label="What was it for?" error={errors.description}>
          <TextInput value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} placeholder="Weekly shop, new kettle, meal out…" autoFocus={!editing} />
        </Field>
        <div className="money-form__row">
          <Field label="How much?" error={errors.amount}>
            <AmountInput value={amount} onChange={setAmount} />
          </Field>
          <Field label="When">
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <div className="money-field">
          <span className="h-field__label">Who paid?</span>
          <PeoplePicker value={paidBy} onChange={setPaidBy} single label="Who paid" />
          {errors.paidBy && <span className="money-error">{errors.paidBy}</span>}
        </div>
        <div className="money-field">
          <span className="h-field__label">How is it split?</span>
          <SegmentedControl
            value={mode}
            onChange={setMode}
            options={[
              { value: 'equal', label: 'Equally' },
              { value: 'amounts', label: 'By amount' },
              { value: 'shares', label: 'By shares' },
            ]}
          />
          {mode === 'equal' ? (
            <>
              <PeoplePicker value={between} onChange={setBetween} label="Shared between" />
              {validTotal && between.length > 0 && <span className="money-hint">{gbp(Math.round((total / between.length) * 100) / 100)} each</span>}
            </>
          ) : (
            <ul className="money-splitrows">
              {adults.map((a) => {
                const mine = parseAmount(values[a.id] ?? '');
                const weightSum = typedSum;
                return (
                  <li key={a.id}>
                    <PersonName member={a} />
                    {mode === 'amounts' ? (
                      <AmountInput value={values[a.id] ?? ''} onChange={(v) => setValues((old) => ({ ...old, [a.id]: v }))} placeholder="0" />
                    ) : (
                      <span className="money-sharebox">
                        <TextInput inputMode="decimal" aria-label={`${a.name}’s shares`} value={values[a.id] ?? ''} onChange={(e) => setValues((old) => ({ ...old, [a.id]: e.target.value }))} placeholder="0" />
                        <span className="tabular">{validTotal && mine && !Number.isNaN(mine) && weightSum > 0 ? gbp(Math.round(((total * mine) / weightSum) * 100) / 100) : '—'}</span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {mode === 'amounts' && validTotal && leftToShare !== 0 && !errors.split && (
            <span className="money-hint">{leftToShare! > 0 ? `${gbp(leftToShare!)} still to share out` : `${gbp(-leftToShare!)} over the total`}</span>
          )}
          {mode === 'shares' && <span className="money-hint">For example 2 and 1 means one person covers two thirds.</span>}
          {errors.split && <span className="money-error">{errors.split}</span>}
        </div>
        <Field label="Note (optional)">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </Field>
      </form>
      {/* Outside the form on purpose: the file sheet has its own buttons and must not submit this one. */}
      <div className="money-receipt">
        <Attachments ownerType="money.expense" ownerId={editing?.id ?? null} title="Receipt" compact labels={['Receipt']} accept="image/*,application/pdf" emptyHint="Add a photo of the receipt." />
      </div>
    </Modal>
  );
}

/* ───────────────────────────────────── Settle up ───────────────────────────────────── */

interface SettleTarget {
  from: ID;
  to: ID;
  amount: number;
  /** Editing a repayment already on record. */
  expense?: SharedExpense;
}

function SettleSheet({ target, onClose }: { target: SettleTarget | null; onClose: () => void }) {
  const members = useMemberMap();
  const settle = useSettleUp();
  const save = useSaveExpense();
  const remove = useDeleteExpense();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);
  const editing = target?.expense;

  useEffect(() => {
    if (!target) return;
    setAmount(String(target.amount));
    setDate(target.expense?.date ?? todayIso());
    setError(null);
  }, [target]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const value = parseAmount(amount);
    if (value === null || Number.isNaN(value) || value <= 0) return setError('Type how much was paid back');
    const done = { onSuccess: () => (toast(editing ? 'Saved' : 'Repayment recorded', 'success'), onClose()), onError: toastError };
    if (editing) save.mutate({ id: editing.id, input: { amount: value, date: isDate(date) ? date : todayIso() } }, done);
    else settle.mutate({ from: target.from, to: target.to, amount: value, date: isDate(date) ? date : todayIso() }, done);
  };
  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: 'Remove this repayment?', body: 'The balances go back to how they were before it.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? 'Edit repayment' : 'Settle up'}
      size="sm"
      footer={
        <>
          {editing && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={() => void del()} className="money-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="money-settle-form" loading={settle.isPending || save.isPending}>
            {editing ? 'Save' : 'Mark as paid'}
          </Button>
        </>
      }
    >
      {target && (
        <form id="money-settle-form" className="money-form" onSubmit={submit}>
          <div className="money-settle">
            <PersonName member={members.get(target.from)} />
            <ArrowRight size={18} aria-label="pays" />
            <PersonName member={members.get(target.to)} />
          </div>
          <Field label="How much was paid back?" error={error}>
            <AmountInput value={amount} onChange={setAmount} autoFocus />
          </Field>
          <Field label="When">
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <p className="money-quiet">Homewick only keeps the tally — the money itself moves however you like: bank transfer, cash, or the next round.</p>
        </form>
      )}
    </Modal>
  );
}

/* ─────────────────────────────────────── Page ─────────────────────────────────────── */

function splitSummary(e: SharedExpense, members: Map<ID, Member>): string {
  if (e.repayment) return `Paid back to ${name(members, e.shares[0]?.memberId ?? '')}`;
  if (e.shares.length === 1) return `All for ${name(members, e.shares[0].memberId)}`;
  if (e.splitMode === 'equal') return e.shares.length === 2 ? 'Split equally' : `Split equally between ${e.shares.length}`;
  return e.shares.map((s) => `${name(members, s.memberId)} ${gbp(s.amount)}`).join(' · ');
}

function Balances({ v, onSettle }: { v: SharedExpensesView; onSettle: (t: SettleTarget) => void }) {
  const members = useMemberMap();
  const square = v.repayments.length === 0;
  return (
    <Card className="money-balances">
      {square ? (
        <div className="money-square">
          <span aria-hidden>🤝</span>
          <div>
            <strong>All square</strong>
            <span>Nobody owes anybody anything.</span>
          </div>
        </div>
      ) : (
        <ul className="money-repayments">
          {v.repayments.map((r) => (
            <li key={`${r.from}-${r.to}`}>
              <span className="money-repayment">
                <Avatar member={members.get(r.from)} size={36} />
                <span className="money-repayment__text">
                  <span>
                    <strong>{name(members, r.from)}</strong> owes <strong>{name(members, r.to)}</strong>
                  </span>
                  <strong className="money-repayment__sum tabular">{gbp(r.amount)}</strong>
                </span>
              </span>
              <Button variant="primary" icon={<HandCoins size={18} />} onClick={() => onSettle(r)}>
                Settle up
              </Button>
            </li>
          ))}
        </ul>
      )}
      {v.balances.length > 0 && (
        <ul className="money-rows">
          {v.balances.map((b) => (
            <li key={b.memberId} className="money-row">
              <span className="money-row__main">
                <PersonName member={members.get(b.memberId)} />
                <span>
                  Paid {gbp(b.paid)} · share {gbp(b.share)}
                </span>
              </span>
              {b.balance === 0 ? <Pill tone="quiet">Square</Pill> : b.balance > 0 ? <Pill tone="good">Is owed {gbp(b.balance)}</Pill> : <Pill tone="warning">Owes {gbp(-b.balance)}</Pill>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** /money/shared — who paid for what, who owes whom, and the simplest way to square up. */
export function SharedPage() {
  const query = useExpenses();
  const members = useMemberMap();
  const adults = useAdults();
  const { me } = useAuth();
  const [expense, setExpense] = useState<ExpenseTarget | null>(null);
  const [settle, setSettle] = useState<SettleTarget | null>(null);
  const alone = adults.length < 2;

  return (
    <MoneyPage
      subtitle="Who paid for what, and who owes whom"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setExpense({})}>
          Add an expense
        </Button>
      }
    >
      {alone && (
        <p className="money-callout">
          Shared expenses are split between the grown-ups in the household, and there is only one so far. Add another grown-up in Settings → People and this page works out who owes whom.
        </p>
      )}
      <Loaded query={query} what="shared expenses">
        {(v) =>
          v.expenses.length === 0 ? (
            <EmptyState
              icon="🤝"
              title="Nothing shared yet"
              body="When one of you pays for something that is for both of you — the big shop, a meal out, a present — add it here. Homewick keeps the tally and works out the simplest way to square up."
              action={
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setExpense({})}>
                  Add the first one
                </Button>
              }
            />
          ) : (
            <div className="money-grid">
              <div className="money-col">
                <Balances v={v} onSettle={setSettle} />
                <Card>
                  <div className="money-stats money-stats--two">
                    <Stat label="Shared spending so far" value={gbp(v.total)} />
                    <Stat label="Things logged" value={String(v.expenses.filter((e) => !e.repayment).length)} />
                  </div>
                </Card>
              </div>
              <div className="money-col">
                <section aria-label="Expenses">
                  <SectionTitle>What has been paid</SectionTitle>
                  <Card padded={false}>
                    <ul className="money-rows money-rows--padded">
                      {v.expenses.map((e) => {
                        const mine = me ? e.shares.find((s) => s.memberId === me.id) : undefined;
                        return (
                          <li key={e.id}>
                            <button
                              type="button"
                              className={clsx('money-row money-row--link', e.repayment && 'money-row--repayment')}
                              onClick={() => (e.repayment ? setSettle({ from: e.paidBy, to: e.shares[0]?.memberId ?? '', amount: e.amount, expense: e }) : setExpense({ expense: e }))}
                            >
                              <Avatar member={members.get(e.paidBy)} size={32} />
                              <span className="money-row__main">
                                <strong>{e.repayment ? `${name(members, e.paidBy)} paid back ${name(members, e.shares[0]?.memberId ?? '')}` : e.description}</strong>
                                <span>
                                  {dayLabel(e.date)}
                                  {e.repayment ? '' : ` · ${name(members, e.paidBy)} paid · ${splitSummary(e, members)}`}
                                </span>
                                {e.note && <span>{e.note}</span>}
                              </span>
                              <span className="money-row__amount tabular">
                                <strong>{gbp(e.amount)}</strong>
                                {!e.repayment && mine && mine.amount !== e.amount && <span>your share {gbp(mine.amount)}</span>}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                </section>
              </div>
            </div>
          )
        }
      </Loaded>
      <ExpenseSheet target={expense} onClose={() => setExpense(null)} />
      <SettleSheet target={settle} onClose={() => setSettle(null)} />
    </MoneyPage>
  );
}
