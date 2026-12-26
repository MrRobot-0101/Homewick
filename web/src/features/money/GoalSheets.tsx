import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import type { SavingsGoal } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { PlusButton } from '../../lib/licence';
import { Button, Field, Modal, SegmentedControl, TextInput, toast, toastError } from '../../ui';
import { useAddContribution, useSaveGoal } from './api';
import { gbp, isDate, parseAmount, todayIso } from './format';
import { AmountInput, PeoplePicker } from './parts';

const GOAL_EMOJI = ['🏖️', '🚗', '🏠', '🎄', '🎓', '💍', '🛋️', '🚲', '🐶', '☔', '🎁', '🎯'];

/** Add or edit a savings goal. Only a name and a target are needed. */
export function GoalEditor({ target, onClose, onSaved }: { target: { goal?: SavingsGoal } | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const save = useSaveGoal();
  const editing = target?.goal;
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('🎯');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [monthly, setMonthly] = useState('');
  const [starting, setStarting] = useState('');
  const [errors, setErrors] = useState<{ name?: string; amount?: string; date?: string; monthly?: string; starting?: string }>({});

  const open = Boolean(target);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setEmoji(editing?.emoji ?? '🏖️');
    setAmount(editing ? String(editing.target) : '');
    setDate(editing?.targetDate ?? '');
    setMonthly(editing?.monthlyContribution ? String(editing.monthlyContribution) : '');
    setStarting('');
    setErrors({});
    // Filled when it opens (or for another goal), never again while someone is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = parseAmount(amount);
    const perMonth = parseAmount(monthly);
    const already = parseAmount(starting);
    const problems: typeof errors = {};
    if (!name.trim()) problems.name = 'Give it a name';
    if (value === null || Number.isNaN(value) || value <= 0) problems.amount = 'Type how much you want to save';
    if (date && (!isDate(date) || (!editing && date < todayIso()))) problems.date = 'Choose a date in the future, or leave it empty';
    if (perMonth !== null && (Number.isNaN(perMonth) || perMonth < 0)) problems.monthly = 'Type an amount, or leave it empty';
    if (!editing && already !== null && (Number.isNaN(already) || already < 0)) problems.starting = 'Type an amount, or leave it empty';
    setErrors(problems);
    if (Object.keys(problems).length) return;
    save.mutate(
      {
        id: editing?.id,
        input: {
          name: name.trim(),
          emoji,
          target: value!,
          targetDate: date || null,
          monthlyContribution: perMonth || null,
          ...(!editing && already ? { startingAmount: already } : {}),
        },
      },
      {
        onSuccess: (goal) => {
          toast(editing ? 'Saved' : `${goal.name} added`, 'success');
          onSaved?.(goal.id);
          onClose();
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'New savings goal'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="money.budget" variant="primary" type="submit" form="money-goal-form" loading={save.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="money-goal-form" className="money-form" onSubmit={submit}>
        <Field label="What are you saving for?" error={errors.name}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Summer holiday" autoFocus={!editing} />
        </Field>
        <div className="money-field">
          <span className="h-field__label">Icon</span>
          <div className="money-emojis" role="radiogroup" aria-label="Icon">
            {[...new Set([emoji, ...GOAL_EMOJI])].map((e) => (
              <button key={e} type="button" role="radio" aria-checked={e === emoji} className={clsx('money-emoji', e === emoji && 'is-selected')} onClick={() => setEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        </div>
        <div className="money-form__row">
          <Field label="How much?" error={errors.amount}>
            <AmountInput value={amount} onChange={setAmount} placeholder="2,000" />
          </Field>
          <Field label="By when?" hint="Optional" error={errors.date}>
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <div className="money-form__row">
          <Field label="Put aside each month" hint="Optional. Counts as a cost in the budget." error={errors.monthly}>
            <AmountInput value={monthly} onChange={setMonthly} placeholder="0" />
          </Field>
          {!editing && (
            <Field label="Already saved" hint="Optional" error={errors.starting}>
              <AmountInput value={starting} onChange={setStarting} placeholder="0" />
            </Field>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** Put money in (or take some out). Returns whether the goal was reached by it through `onReached`. */
export function ContributionSheet({ goal, onClose, onReached }: { goal: SavingsGoal | null; onClose: () => void; onReached?: () => void }) {
  const { me } = useAuth();
  const add = useAddContribution();
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [who, setWho] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!goal) return;
    setDirection('in');
    setAmount(goal.monthlyContribution ? String(goal.monthlyContribution) : '');
    setDate(todayIso());
    setNote('');
    setWho(me ? [me.id] : []);
    setError(null);
    // Filled for each goal opened, not again when its figures are fetched afresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal?.id, me?.id]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!goal) return;
    const value = parseAmount(amount);
    if (value === null || Number.isNaN(value) || value <= 0) return setError('Type an amount');
    if (direction === 'out' && value > goal.saved) return setError(`There is only ${gbp(goal.saved)} in it`);
    const wasReached = goal.status === 'reached';
    add.mutate(
      { goalId: goal.id, input: { amount: direction === 'in' ? value : -value, date: isDate(date) ? date : todayIso(), note: note.trim(), memberId: who[0] ?? null } },
      {
        onSuccess: (updated) => {
          if (updated.status === 'reached' && !wasReached) onReached?.();
          else toast(direction === 'in' ? `${gbp(value)} added to ${goal.name}` : `${gbp(value)} taken out`, 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open={Boolean(goal)}
      onClose={onClose}
      title={goal ? `${goal.emoji} ${goal.name}` : ''}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="money.budget" variant="primary" type="submit" form="money-contribution-form" loading={add.isPending}>
            {direction === 'in' ? 'Add to savings' : 'Take out'}
          </PlusButton>
        </>
      }
    >
      <form id="money-contribution-form" className="money-form" onSubmit={submit}>
        <SegmentedControl
          value={direction}
          onChange={setDirection}
          options={[
            { value: 'in', label: 'Put money in' },
            { value: 'out', label: 'Take money out' },
          ]}
        />
        <Field label="How much?" error={error}>
          <AmountInput value={amount} onChange={setAmount} autoFocus />
        </Field>
        <Field label="When">
          <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="money-field">
          <span className="h-field__label">Who</span>
          <PeoplePicker value={who} onChange={setWho} single label="Who" />
        </div>
        <Field label="Note (optional)">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Birthday money, bonus…" />
        </Field>
      </form>
    </Modal>
  );
}
