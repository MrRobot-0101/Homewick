import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import type { CostFrequency, RegularPayment, RegularPaymentInput, RegularPaymentKind, RegularPaymentPatch } from '@hearth/shared';
import { Button, Checkbox, Field, Modal, SegmentedControl, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCategories, useCommitments, useSavePayment } from './api';
import { FREQUENCIES, isDate, parseAmount, priceEach } from './format';
import { AmountInput, PeoplePicker } from './parts';

export const PAYMENT_KINDS: { value: RegularPaymentKind; label: string }[] = [
  { value: 'direct-debit', label: 'Direct debit' },
  { value: 'standing-order', label: 'Standing order' },
  { value: 'subscription', label: 'Subscription' },
  { value: 'card', label: 'Card payment' },
  { value: 'other', label: 'Something else' },
];
export const paymentKindLabel = (kind: RegularPaymentKind | null): string => PAYMENT_KINDS.find((k) => k.value === kind)?.label ?? 'Payment';

export interface PaymentTarget {
  payment?: RegularPayment;
  /** Defaults for a new one. */
  kind?: RegularPaymentKind;
  linked?: { module: string; id: string };
  name?: string;
  /** Default budget category for a new one (the linked cost's own, when opened from one). */
  category?: string;
}

interface Errors {
  name?: string;
  amount?: string;
  day?: string;
  date?: string;
  notice?: string;
  cancelUrl?: string;
}

/** Add or edit a regular payment. The few things that matter come first; the rest sit under "More". */
export function PaymentEditor({ target, onClose, onSaved }: { target: PaymentTarget | null; onClose: () => void; onSaved?: (p: RegularPayment) => void }) {
  const editing = target?.payment;
  const categories = useCategories().data ?? [];
  const commitments = useCommitments(Boolean(target)).data ?? [];
  const save = useSavePayment();

  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [kind, setKind] = useState<RegularPaymentKind>('direct-debit');
  const [category, setCategory] = useState('other');
  const [frequency, setFrequency] = useState<CostFrequency>('monthly');
  const [day, setDay] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [account, setAccount] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [essential, setEssential] = useState<'essential' | 'nice'>('essential');
  const [contractEnd, setContractEnd] = useState('');
  const [noticeDays, setNoticeDays] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [trialEnds, setTrialEnds] = useState('');
  const [cancelUrl, setCancelUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [linked, setLinked] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [keepHistory, setKeepHistory] = useState(true);
  const [more, setMore] = useState(false);
  const [errors, setErrors] = useState<Errors>({});

  useEffect(() => {
    if (!target) return;
    const p = target.payment;
    const startKind = p?.kind ?? target.kind ?? 'direct-debit';
    setName(p?.name ?? target.name ?? '');
    setAmount(p ? String(p.amount) : '');
    setKind(startKind);
    setCategory(p?.category ?? target.category ?? (startKind === 'subscription' ? 'subscriptions' : 'utilities'));
    setCategoryTouched(Boolean(p || target.category));
    setStartsOn(p?.startsOn ?? '');
    setFrequency(p?.frequency ?? 'monthly');
    setDay(p?.paymentDay ? String(p.paymentDay) : '');
    setNextDate(p && p.frequency !== 'monthly' ? (p.nextDate ?? '') : '');
    setAccount(p?.account ?? localStorage.getItem('hearth-money-last-account') ?? '');
    setMemberIds(p?.memberIds ?? []);
    setEssential(p ? (p.essential ? 'essential' : 'nice') : startKind === 'subscription' ? 'nice' : 'essential');
    setContractEnd(p?.contractEnd ?? '');
    setNoticeDays(p?.noticeDays != null ? String(p.noticeDays) : '');
    setEndsOn(p?.endsOn ?? '');
    setTrialEnds(p?.trialEnds ?? '');
    setCancelUrl(p?.cancelUrl ?? '');
    setNotes(p?.notes ?? '');
    const link = p?.linked ?? target.linked ?? null;
    setLinked(link ? `${link.module}:${link.id}` : '');
    setKeepHistory(true);
    setMore(Boolean(p && (p.contractEnd || p.noticeDays != null || p.endsOn || p.trialEnds || p.cancelUrl || p.notes || p.linked || p.startsOn)) || Boolean(target.linked));
    setErrors({});
  }, [target]);

  // A new payment opened from another cost (a renewal) goes in that cost's category unless chosen otherwise.
  const linkedCategory = !editing && target?.linked ? commitments.find((c) => c.ref === `${target.linked!.module}:${target.linked!.id}`)?.category : undefined;
  useEffect(() => {
    if (linkedCategory && !categoryTouched) setCategory(linkedCategory);
  }, [linkedCategory, categoryTouched]);

  const monthly = frequency === 'monthly';
  const amountValue = parseAmount(amount);
  const priceChanged = Boolean(editing) && amountValue !== null && !Number.isNaN(amountValue) && amountValue !== editing!.amount && frequency === editing!.frequency;

  // Things elsewhere in Hearth this payment could be the same as (so they are counted once).
  const linkable = commitments.filter((c) => c.module !== 'money' && c.frequency !== 'one-off').sort((a, b) => a.label.localeCompare(b.label));
  // The link it has may point at something that has gone (deleted, or its area switched off): say so rather than show "No".
  const linkGone = Boolean(linked) && !linkable.some((c) => c.ref === linked) && commitments.length > 0;

  const changeKind = (next: RegularPaymentKind) => {
    setKind(next);
    if (!editing && next === 'subscription') {
      setCategory('subscriptions');
      setEssential('nice');
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problems: Errors = {};
    const dayValue = day.trim() === '' ? null : Number(day);
    const notice = noticeDays.trim() === '' ? null : Number(noticeDays);
    if (!name.trim()) problems.name = 'Give it a name';
    if (amountValue === null || Number.isNaN(amountValue) || amountValue <= 0) problems.amount = 'Type the amount that is taken';
    if (monthly && dayValue !== null && (!Number.isInteger(dayValue) || dayValue < 1 || dayValue > 31)) problems.day = 'A day of the month, 1 to 31';
    if (frequency === 'one-off' && !isDate(nextDate)) problems.date = 'A one-off payment needs its date';
    if (notice !== null && (!Number.isInteger(notice) || notice < 0 || notice > 366)) problems.notice = 'A number of days';
    if (cancelUrl.trim() && !/^https?:\/\/\S+$/i.test(cancelUrl.trim())) problems.cancelUrl = 'A web address starting https://';
    setErrors(problems);
    if (Object.keys(problems).length) {
      if (problems.notice || problems.cancelUrl) setMore(true);
      return;
    }
    const [linkModule, ...linkRest] = linked.split(':');
    // Leave the date alone unless it was really changed: a payment on the 31st shown as "28 February"
    // keeps falling on the 31st, and one that has not started keeps its first date.
    const sameSchedule = Boolean(editing) && frequency === editing!.frequency;
    const dayUnchanged = sameSchedule && monthly && dayValue === editing!.paymentDay;
    const dateUnchanged = sameSchedule && !monthly && (nextDate || null) === (editing!.nextDate ?? null);
    const startUnchanged = (startsOn || null) === (editing?.startsOn ?? null);
    const schedule: Partial<RegularPaymentInput> =
      monthly && isDate(startsOn) && !startUnchanged
        ? { nextDate: startsOn, paymentDay: dayValue }
        : (monthly ? dayUnchanged && startUnchanged : dateUnchanged)
          ? {}
          : { paymentDay: monthly ? dayValue : null, nextDate: monthly ? null : isDate(nextDate) ? nextDate : null };
    const input: RegularPaymentInput & RegularPaymentPatch = {
      name: name.trim(),
      amount: amountValue!,
      kind,
      category,
      frequency,
      ...schedule,
      account: account.trim(),
      memberIds,
      essential: essential === 'essential',
      contractEnd: isDate(contractEnd) ? contractEnd : null,
      noticeDays: notice,
      endsOn: isDate(endsOn) ? endsOn : null,
      trialEnds: isDate(trialEnds) ? trialEnds : null,
      cancelUrl: cancelUrl.trim() || null,
      notes: notes.trim(),
      linked: linked ? { module: linkModule, id: linkRest.join(':') } : null,
    };
    if (editing && priceChanged) input.keepHistory = keepHistory;
    save.mutate(
      { id: editing?.id, input },
      {
        onSuccess: (saved) => {
          if (account.trim()) localStorage.setItem('hearth-money-last-account', account.trim());
          toast(editing ? 'Saved' : `${saved.name} added`, 'success');
          onSaved?.(saved);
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
      title={editing ? `Edit ${editing.name}` : kind === 'subscription' ? 'Add a subscription' : 'Add a regular payment'}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="money-payment-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="money-payment-form" className="money-form" onSubmit={submit}>
        <Field label="What is it?" error={errors.name}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Council tax, Netflix, gym…" autoFocus={!editing} />
        </Field>
        <div className="money-form__row">
          <Field label="Amount each time" error={errors.amount}>
            <AmountInput value={amount} onChange={setAmount} />
          </Field>
          <Field label="How often">
            <Select value={frequency} onChange={(e) => setFrequency(e.target.value as CostFrequency)}>
              {FREQUENCIES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {priceChanged && (
          <div className="money-callout">
            <Checkbox checked={keepHistory} onChange={setKeepHistory} label={`Keep the old price (${priceEach(editing!.amount, editing!.frequency)}) in the price history`} />
          </div>
        )}
        <div className="money-form__row">
          {monthly ? (
            <Field label="Day of the month it is taken" hint="Optional, but it puts the payment on the timeline." error={errors.day}>
              <TextInput inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} placeholder="1" />
            </Field>
          ) : (
            <Field label={frequency === 'one-off' ? 'Date' : 'Next date it is taken'} hint={frequency === 'one-off' ? undefined : 'Optional — Homewick works out the ones after it.'} error={errors.date}>
              <TextInput type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
            </Field>
          )}
          <Field label="Which account?" hint="Optional">
            <TextInput value={account} onChange={(e) => setAccount(e.target.value)} maxLength={60} placeholder="Joint account" />
          </Field>
        </div>
        <div className="money-form__row">
          <Field label="Kind">
            <Select value={kind} onChange={(e) => changeKind(e.target.value as RegularPaymentKind)}>
              {PAYMENT_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Budget category">
            <Select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setCategoryTouched(true);
              }}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="money-field">
          <span className="h-field__label">Could you manage without it?</span>
          <SegmentedControl
            value={essential}
            onChange={setEssential}
            options={[
              { value: 'essential', label: 'Essential' },
              { value: 'nice', label: 'Nice to have' },
            ]}
          />
        </div>
        <div className="money-field">
          <span className="h-field__label">Who is it for?</span>
          <PeoplePicker value={memberIds} onChange={setMemberIds} adultsOnly={false} label="Who is it for" />
          <span className="h-field__hint">Nobody ticked means the whole household.</span>
        </div>

        <button type="button" className="money-more" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          <ChevronDown size={18} aria-hidden className={clsx(more && 'is-open')} />
          {more ? 'Fewer details' : 'More: contract, free trial, cancel link, notes'}
        </button>
        {more && (
          <>
            <div className="money-form__row">
              <Field label="Contract ends" hint="The end of the minimum term.">
                <TextInput type="date" value={contractEnd} onChange={(e) => setContractEnd(e.target.value)} />
              </Field>
              <Field label="Notice needed (days)" hint="Homewick reminds you before the last day to give it." error={errors.notice}>
                <TextInput inputMode="numeric" value={noticeDays} onChange={(e) => setNoticeDays(e.target.value)} placeholder="30" />
              </Field>
            </div>
            {monthly && (
              <Field label="First payment" hint="Only for a payment that has not started yet — nothing is counted or reminded before it.">
                <TextInput type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </Field>
            )}
            <div className="money-form__row">
              <Field label="Free trial ends" hint="Nothing is counted until then.">
                <TextInput type="date" value={trialEnds} onChange={(e) => setTrialEnds(e.target.value)} />
              </Field>
              <Field label="Last payment" hint="For payments that stop, like a loan.">
                <TextInput type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            </div>
            <Field label="Where to cancel (web address)" error={errors.cancelUrl}>
              <TextInput inputMode="url" value={cancelUrl} onChange={(e) => setCancelUrl(e.target.value)} placeholder="https://…" />
            </Field>
            {(linkable.length > 0 || linked) && (
              <Field label="Is this the same as something Homewick already counts?" hint="For example the direct debit for a renewal, or the mortgage from Our home. Linking them means it is only counted once.">
                <Select value={linked} onChange={(e) => setLinked(e.target.value)}>
                  <option value="">No — count it on its own</option>
                  {linkGone && <option value={linked}>Something that is not there any more (deleted, or its area is switched off)</option>}
                  {linkable.map((c) => (
                    <option key={c.ref} value={c.ref}>
                      {c.label} · {c.sourceLabel} · {priceEach(c.amount, c.frequency)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Notes">
              <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000} placeholder="Account number, who to ring, anything worth remembering" />
            </Field>
          </>
        )}
      </form>
    </Modal>
  );
}
