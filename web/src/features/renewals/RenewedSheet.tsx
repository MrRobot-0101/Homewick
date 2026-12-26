import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import type { RenewalView, RenewedInput } from '@homewick/shared';
import { Button, Field, Modal, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useMarkRenewed, useUpdateRenewal } from './api';
import { isDate, longDate, money, nextDateAfter, parseAmount, savingLine, sinceWord, useToday } from './format';
import { kindMeta } from './kinds';

/**
 * "Done it": record who it is with now and what it costs, and move on to the
 * next date. Shows the change from last time as the price is typed.
 */
export function RenewedSheet({ renewal, onClose }: { renewal: RenewalView | null; onClose: () => void }) {
  const today = useToday();
  const mutation = useMarkRenewed();
  const update = useUpdateRenewal();
  const [provider, setProvider] = useState('');
  const [price, setPrice] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [suggested, setSuggested] = useState('');
  // What was there when this was opened: the renewal may move on underneath while someone types.
  const [opened, setOpened] = useState<{ date: string; provider: string; price: number | null }>({ date: '', provider: '', price: null });

  const id = renewal?.id;
  useEffect(() => {
    if (!renewal) return;
    const next = nextDateAfter(renewal, today) ?? '';
    setProvider(renewal.provider);
    setPrice(renewal.price === null ? '' : String(renewal.price));
    setNextDate(next);
    setSuggested(next);
    setOpened({ date: renewal.renewalDate, provider: renewal.provider, price: renewal.price });
    // Re-seed only when a different renewal is opened, not on every background refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!renewal) return null;
  const meta = kindMeta(renewal.kind);
  const amount = parseAmount(price);
  const priceError = Number.isNaN(amount) ? 'Enter an amount, like 412.50' : null;
  const dateError = nextDate && (!isDate(nextDate) || nextDate <= renewal.renewalDate) ? 'Pick a date after the one just renewed' : null;
  const oneOff = renewal.repeatMonths === null;
  const since = sinceWord(renewal.repeatMonths);
  const period = renewal.pricePeriod === 'month' ? 'a month' : oneOff || (renewal.repeatMonths ?? 12) > 12 ? '' : 'a year';
  const change = amount !== null && !Number.isNaN(amount) && renewal.price !== null ? savingLine(Math.round((renewal.price - amount) * 100) / 100, renewal.currency, since) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (priceError || dateError) return;
    const input: RenewedInput = { provider: provider.trim(), renewing: opened.date };
    // Only say what was actually stated: an empty price leaves the old one alone.
    if (amount !== null) input.price = amount;
    // Leave the date to the server unless it was changed here — it knows the real day of the month.
    if (nextDate && nextDate !== suggested) input.nextRenewalDate = nextDate;
    mutation.mutate(
      { id: renewal.id, input },
      {
        onSuccess: (updated) => {
          if (updated.alreadyRenewed) return void keepTyped(updated, input);
          const saved = updated.history[0] ? savingLine(updated.history[0].saving, updated.currency, since) : null;
          const next = updated.archived ? 'Finished and archived.' : `Next due ${longDate(updated.renewalDate)}.`;
          toast(saved ? `${saved.text}. ${next}` : `Saved. ${next}`, 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  /** Someone else marked it first, so nothing was saved: say so, and offer to keep what was typed. */
  const keepTyped = async (current: RenewalView, typed: RenewedInput) => {
    const patch = {
      // Only what was changed here, and is not there already.
      ...(typed.price != null && typed.price !== opened.price && typed.price !== current.price ? { price: typed.price } : {}),
      ...(typed.provider !== undefined && typed.provider !== opened.provider && typed.provider !== current.provider ? { provider: typed.provider } : {}),
    };
    onClose();
    if (Object.keys(patch).length === 0) return void toast(`Already marked as renewed. Next due ${longDate(current.renewalDate)}.`, 'success');
    const what = [patch.provider !== undefined && 'who it’s with', patch.price !== undefined && `the price of ${money(patch.price, current.currency)}`].filter(Boolean).join(' and ');
    const save = await confirmDialog({ title: 'Already marked as renewed', body: `Nothing you typed has been saved yet. Save ${what} to it?`, confirmLabel: 'Save' });
    if (save) update.mutate({ id: current.id, patch }, { onSuccess: () => toast('Saved', 'success'), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${renewal.title} — renewed`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rnw-renewed-form" loading={mutation.isPending} disabled={Boolean(priceError || dateError)}>
            Save
          </Button>
        </>
      }
    >
      <form id="rnw-renewed-form" className="rnw-form" onSubmit={submit}>
        {renewal.stage === 'ok' && renewal.daysLeft > 60 && (
          <p className="rnw-change rnw-change--same" role="note">
            Not due until {longDate(renewal.renewalDate)}. Saving moves it on to the date below.
          </p>
        )}
        <Field label="Who it's with now">
          <TextInput value={provider} onChange={(e) => setProvider(e.target.value)} placeholder={meta.providerHint} maxLength={80} autoComplete="off" />
        </Field>
        <Field label={`New price${period ? ` (${period})` : ''}`} error={priceError} hint={renewal.price !== null ? `${since[0].toUpperCase()}${since.slice(1)}: ${money(renewal.price, renewal.currency)}${period ? ` ${period}` : ''}` : 'Optional.'}>
          <span className="rnw-money">
            <span aria-hidden>£</span>
            <TextInput value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" aria-label="New price in pounds" />
          </span>
        </Field>
        {change && (
          <p className={clsx('rnw-change', `rnw-change--${change.tone}`)} role="status">
            {change.text}
          </p>
        )}
        <Field
          label="Next renewal date"
          error={dateError}
          hint={oneOff ? 'One-off: leave empty to finish and archive it.' : undefined}
        >
          <TextInput type="date" value={nextDate} min={renewal.renewalDate} onChange={(e) => setNextDate(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}
