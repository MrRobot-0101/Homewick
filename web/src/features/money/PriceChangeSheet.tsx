import { useEffect, useState, type FormEvent } from 'react';
import type { CostFrequency } from '@homewick/shared';
import { PlusButton } from '../../lib/licence';
import { Button, Field, Modal, SegmentedControl, TextInput, toast, toastError } from '../../ui';
import { useAddPriceChange } from './api';
import { gbp, isDate, parseAmount, todayIso } from './format';
import { AmountInput } from './parts';

export interface PriceChangeTarget {
  ref: string;
  label: string;
  /** The price now, in the unit a change is entered in, and what that unit is ("a month", "a year"). */
  price: number;
  unit: string;
  frequency: CostFrequency;
}

type Mode = 'new' | 'amount' | 'percent';

/** "It goes up by £3 on 1 April" — or a percentage, or simply the new price. Past dates fill in the history. */
export function PriceChangeSheet({ target, onClose }: { target: PriceChangeTarget | null; onClose: () => void }) {
  const add = useAddPriceChange();
  const [mode, setMode] = useState<Mode>('amount');
  const [value, setValue] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ value?: string; date?: string }>({});

  useEffect(() => {
    if (!target) return;
    setMode('amount');
    setValue('');
    setDate('');
    setNote('');
    setErrors({});
  }, [target]);

  const number = mode === 'percent' ? parseAmount(value.replace('%', '')) : parseAmount(value);
  const valid = number !== null && !Number.isNaN(number);
  const newPrice = !target || !valid ? null : mode === 'new' ? number! : mode === 'amount' ? target.price + number! : Math.round(target.price * (1 + number! / 100) * 100) / 100;
  const past = isDate(date) && date <= todayIso();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const problems: typeof errors = {};
    if (!valid) problems.value = mode === 'percent' ? 'Type the percentage' : 'Type an amount';
    else if (newPrice !== null && newPrice <= 0) problems.value = 'That would take the price to nothing';
    else if (newPrice === target.price) problems.value = 'That is the same as the price now';
    if (!isDate(date)) problems.date = 'Choose the date it changes';
    setErrors(problems);
    if (Object.keys(problems).length) return;
    add.mutate(
      {
        ref: target.ref,
        effectiveDate: date,
        note: note.trim(),
        ...(mode === 'new' ? { newAmount: number! } : mode === 'amount' ? { increaseAmount: number! } : { increasePercent: number! }),
      },
      {
        onSuccess: (saved) => {
          const done = !past ? 'Price change saved' : saved?.priceUpdated === false ? `Kept in the history. The price stays ${gbp(target.price)}` : 'Price updated and kept in the history';
          toast(done, 'success');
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
      title="Record a price change"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="money.budget" variant="primary" type="submit" form="money-rise-form" loading={add.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      {target && (
        <form id="money-rise-form" className="money-form" onSubmit={submit}>
          <p className="money-quiet">
            <strong>{target.label}</strong> is {gbp(target.price)} {target.unit} now.
          </p>
          <SegmentedControl
            value={mode}
            onChange={(m) => (setMode(m), setValue(''))}
            options={[
              { value: 'amount', label: 'Up by £' },
              { value: 'percent', label: 'Up by %' },
              { value: 'new', label: 'New price' },
            ]}
          />
          <Field
            label={mode === 'new' ? `New price ${target.unit}` : mode === 'amount' ? `How much more ${target.unit}?` : 'What percentage?'}
            hint={mode === 'new' ? undefined : 'For a price cut, put a minus in front.'}
            error={errors.value}
          >
            {mode === 'percent' ? <TextInput inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="3.9" autoFocus /> : <AmountInput value={value} onChange={setValue} autoFocus allowNegative={mode === 'amount'} />}
          </Field>
          <Field label="From when?" hint="A past date updates the price now, unless a later change is on record." error={errors.date}>
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Note (optional)">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Yearly April rise" />
          </Field>
          {newPrice !== null && newPrice > 0 && newPrice !== target.price && (
            <p className="money-callout">
              {gbp(target.price)} → <strong>{gbp(newPrice)}</strong> {target.unit}
              {isDate(date) ? ' from that date.' : '.'}
            </p>
          )}
        </form>
      )}
    </Modal>
  );
}
