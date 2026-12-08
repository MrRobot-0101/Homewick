import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { ChevronDown, Trash2 } from 'lucide-react';
import type { MoneyCategory, MoneyIncome, MoneySpend, RegularCostFrequency } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useModuleEnabled } from '../../shell/areas';
import { Button, Field, Modal, Select, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useCategories, useDeleteCategory, useDeleteIncome, useDeleteSpend, useSaveCategory, useSaveIncome, useSaveSpend } from './api';
import { FREQUENCIES, isDate, parseAmount, todayIso } from './format';
import { AmountInput, PeoplePicker } from './parts';

const EMOJI = ['🛒', '⛽', '🍽️', '🎉', '👕', '☕', '🎬', '💊', '💇', '📚', '🎮', '🏋️', '🧸', '🌱', '🚌', '💷'];

/* ───────────────────────────── Quick "spent" log ───────────────────────────── */

export interface SpendTarget {
  spend?: MoneySpend;
  category?: string;
}

/** Log a bit of spending: amount, category, done. Everything else has a sensible default. */
export function SpendSheet({ target, onClose }: { target: SpendTarget | null; onClose: () => void }) {
  const { me } = useAuth();
  const enabled = useModuleEnabled();
  const categories = useCategories().data ?? [];
  const save = useSaveSpend();
  const remove = useDeleteSpend();
  const editing = target?.spend;
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [who, setWho] = useState<string[]>([]);
  const [refund, setRefund] = useState(false);
  const [more, setMore] = useState(false);
  const [keepPrivate, setKeepPrivate] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setAmount(editing ? String(Math.abs(editing.amount)) : '');
    setRefund(editing ? editing.amount < 0 : false);
    setMore(editing ? editing.amount < 0 : false);
    setKeepPrivate(editing ? editing.private !== false : true);
    setCategory(editing?.category ?? target.category ?? localStorage.getItem('hearth-money-last-category') ?? 'food');
    setDate(editing?.date ?? todayIso());
    setNote(editing?.note ?? '');
    setWho(editing ? (editing.memberId ? [editing.memberId] : []) : me ? [me.id] : []);
    setError(null);
  }, [target, editing, me]);

  // Variable categories the family made come first: they are what the log is mostly for.
  const options = [...categories].sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.sort - b.sort);
  const chosen = options.some((c) => c.id === category) ? category : (options[0]?.id ?? '');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = parseAmount(amount);
    if (value === null || Number.isNaN(value) || value <= 0) return setError(refund ? 'Type how much came back' : 'Type how much was spent');
    if (!isDate(date)) return setError('Choose the day');
    // Present spending is private to whoever logs it unless they say otherwise; nothing else can be.
    const privacy = chosen === 'gifts' ? { private: keepPrivate } : editing?.private ? { private: false } : {};
    save.mutate(
      { id: editing?.id, input: { amount: refund ? -value : value, category: chosen, date, note: note.trim(), memberId: who[0] ?? null, ...privacy } },
      {
        onSuccess: () => {
          localStorage.setItem('hearth-money-last-category', chosen);
          toast(editing ? 'Saved' : refund ? 'Refund taken off this month’s spending' : 'Added to this month’s spending', 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: 'Remove this entry?', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? (refund ? 'Edit refund' : 'Edit spending') : refund ? 'Log a refund' : 'Log spending'}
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
          <Button variant="primary" type="submit" form="money-spend-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="money-spend-form" className="money-form" onSubmit={submit}>
        <Field label={refund ? 'How much came back?' : 'How much?'} error={error}>
          <AmountInput value={amount} onChange={setAmount} autoFocus={!editing} />
        </Field>
        <div className="money-field">
          <span className="h-field__label">What on?</span>
          <div className="money-chips" role="radiogroup" aria-label="Category">
            {options.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={c.id === chosen} className={clsx('money-chip', c.id === chosen && 'is-selected')} onClick={() => setCategory(c.id)}>
                <span aria-hidden>{c.emoji}</span> {c.name}
              </button>
            ))}
          </div>
        </div>
        {chosen === 'gifts' && (
          <div className="money-field">
            <Switch
              checked={keepPrivate}
              onChange={setKeepPrivate}
              label="Keep this to myself"
              description={
                keepPrivate
                  ? 'Other grown-ups see only a total for presents — not what it was, who it is for or what it cost on its own. It still counts in the budget.'
                  : 'Every grown-up in the family will see this, note included.'
              }
            />
            {!keepPrivate && enabled('occasions') && (
              <p className="money-callout money-callout--warning" role="note">
                For a surprise, keep the present in Occasions too.
              </p>
            )}
          </div>
        )}
        <Field label="Note (optional)">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Big shop, cinema, school shoes…" maxLength={200} />
        </Field>
        <div className="money-form__row">
          <Field label="When">
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <div className="money-field">
          <span className="h-field__label">Who spent it</span>
          <PeoplePicker value={who} onChange={setWho} single label="Who spent it" />
        </div>
        <button type="button" className="money-more" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          <ChevronDown size={18} aria-hidden className={clsx(more && 'is-open')} />
          {more ? 'Fewer options' : 'More options'}
        </button>
        {more && (
          <Switch
            checked={refund}
            onChange={setRefund}
            label="This is a refund"
            description="Money that came back (a return, say). It comes off this month’s spending in that category."
          />
        )}
      </form>
    </Modal>
  );
}

/* ─────────────────────────────────── Income ─────────────────────────────────── */

const INCOME_FREQUENCIES = FREQUENCIES.filter((f) => f.value !== 'one-off');

export function IncomeSheet({ target, onClose }: { target: { income?: MoneyIncome } | null; onClose: () => void }) {
  const { me } = useAuth();
  const save = useSaveIncome();
  const remove = useDeleteIncome();
  const editing = target?.income;
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<RegularCostFrequency>('monthly');
  const [payDay, setPayDay] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [who, setWho] = useState<string[]>([]);
  const [errors, setErrors] = useState<{ label?: string; amount?: string; payDay?: string }>({});

  useEffect(() => {
    if (!target) return;
    setLabel(editing?.label ?? 'Take-home pay');
    setAmount(editing ? String(editing.amount) : '');
    setFrequency(editing?.frequency ?? 'monthly');
    setPayDay(editing?.payDay ? String(editing.payDay) : '');
    setNextDate(editing && editing.frequency !== 'monthly' ? (editing.nextDate ?? '') : '');
    setWho(editing ? (editing.memberId ? [editing.memberId] : []) : me ? [me.id] : []);
    setErrors({});
  }, [target, editing, me]);

  // Monthly pay has a pay day; anything else is placed by one known date.
  const monthBased = frequency === 'monthly';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = parseAmount(amount);
    const day = payDay.trim() === '' ? null : Number(payDay);
    const problems: typeof errors = {};
    if (!label.trim()) problems.label = 'Say what it is';
    if (value === null || Number.isNaN(value) || value <= 0) problems.amount = 'Type the amount that arrives';
    if (monthBased && day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) problems.payDay = 'A day of the month, 1 to 31';
    setErrors(problems);
    if (Object.keys(problems).length) return;
    save.mutate(
      {
        id: editing?.id,
        input: {
          label: label.trim(),
          amount: value!,
          frequency,
          memberId: who[0] ?? null,
          payDay: monthBased ? day : null,
          nextDate: monthBased ? null : nextDate && isDate(nextDate) ? nextDate : null,
        },
      },
      { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError },
    );
  };

  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Remove ${editing.label}?`, body: 'It stops counting as money coming in.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? 'Edit money coming in' : 'Add money coming in'}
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
          <Button variant="primary" type="submit" form="money-income-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="money-income-form" className="money-form" onSubmit={submit}>
        <div className="money-field">
          <span className="h-field__label">Whose is it?</span>
          <PeoplePicker value={who} onChange={setWho} single label="Whose income" />
          <span className="h-field__hint">Leave everyone unticked for money that belongs to the household, like child benefit.</span>
        </div>
        <Field label="What is it?" error={errors.label}>
          <TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="Take-home pay, child benefit…" />
        </Field>
        <div className="money-form__row">
          <Field label="Amount each time" hint="After tax — what actually lands in the account." error={errors.amount}>
            <AmountInput value={amount} onChange={setAmount} />
          </Field>
          <Field label="How often">
            <Select value={frequency} onChange={(e) => setFrequency(e.target.value as RegularCostFrequency)}>
              {INCOME_FREQUENCIES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {monthBased ? (
          <Field label="Pay day (day of the month)" hint="Optional — it lets Homewick show pay days next to what is going out." error={errors.payDay}>
            <TextInput inputMode="numeric" value={payDay} onChange={(e) => setPayDay(e.target.value)} placeholder="28" />
          </Field>
        ) : (
          <Field label="Next pay day" hint="Optional — Homewick works out the ones after it.">
            <TextInput type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
          </Field>
        )}
      </form>
    </Modal>
  );
}

/* ───────────────────────────────── Categories ───────────────────────────────── */

export interface CategoryTarget {
  category?: Pick<MoneyCategory, 'id' | 'name' | 'emoji' | 'builtin' | 'monthlyLimit'>;
  /** Pre-filled name and emoji for a suggested new category. */
  suggestion?: { name: string; emoji: string };
}

/** Set a category's monthly budget; family-made ones can also be renamed or removed. */
export function CategorySheet({ target, onClose }: { target: CategoryTarget | null; onClose: () => void }) {
  const save = useSaveCategory();
  const remove = useDeleteCategory();
  const editing = target?.category;
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('💷');
  const [limit, setLimit] = useState('');
  const [errors, setErrors] = useState<{ name?: string; limit?: string }>({});

  useEffect(() => {
    if (!target) return;
    setName(editing?.name ?? target.suggestion?.name ?? '');
    setEmoji(editing?.emoji ?? target.suggestion?.emoji ?? '💷');
    setLimit(editing?.monthlyLimit != null ? String(editing.monthlyLimit) : '');
    setErrors({});
  }, [target, editing]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = parseAmount(limit);
    const problems: typeof errors = {};
    if (!name.trim()) problems.name = 'Give it a name';
    if (value !== null && (Number.isNaN(value) || value < 0)) problems.limit = 'Type an amount, or leave it empty for no limit';
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const input = editing?.builtin ? { monthlyLimit: value } : { name: name.trim(), emoji, monthlyLimit: value };
    save.mutate({ id: editing?.id, input }, { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError });
  };

  const del = async () => {
    if (!editing || editing.builtin) return;
    if (!(await confirmDialog({ title: `Remove ${editing.name}?`, body: 'Spending already logged against it is kept for the months it happened in.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => (toast('Removed'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? `${editing.emoji} ${editing.name}` : 'New category'}
      size="sm"
      footer={
        <>
          {editing && !editing.builtin && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={() => void del()} className="money-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="money-category-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="money-category-form" className="money-form" onSubmit={submit}>
        {!editing?.builtin && (
          <>
            <Field label="Name" error={errors.name}>
              <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Eating out" autoFocus={!editing && !target?.suggestion} />
            </Field>
            <div className="money-field">
              <span className="h-field__label">Icon</span>
              <div className="money-emojis" role="radiogroup" aria-label="Icon">
                {[...new Set([emoji, ...EMOJI])].map((e) => (
                  <button key={e} type="button" role="radio" aria-checked={e === emoji} className={clsx('money-emoji', e === emoji && 'is-selected')} onClick={() => setEmoji(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        <Field label="Budget for a month" hint="Leave empty if you do not want a limit on this one." error={errors.limit}>
          <AmountInput value={limit} onChange={setLimit} placeholder="No limit" autoFocus={Boolean(editing) || Boolean(target?.suggestion)} />
        </Field>
      </form>
    </Modal>
  );
}
