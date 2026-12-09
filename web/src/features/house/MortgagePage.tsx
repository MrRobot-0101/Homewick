import { useEffect, useState, type FormEvent } from 'react';
import { useFeature } from '../../lib/licence';
import { Check, Mail, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import type { HouseMortgageInput, HouseMortgageOverview, HouseMortgageView, HouseProperty } from '@hearth/shared';
import { Attachments } from '../attachments/Attachments';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, SectionTitle, SegmentedControl, Switch, confirmDialog, toast } from '../../ui';
import { api } from '../../lib/api';
import { useModuleEnabled } from '../../shell/areas';
import { houseApi, useAct, useEstimate, useMortgage } from './api';
import { fromNumber, money, monthsText, orNull, pounds, shortDate, telHref, timeLeft, toNumber, useToday } from './format';
import { DateField, Fact, FieldRow, HousePage, LoadError, MoneyField, MoreDetails, NotesField, NumberField, Pill, Progress, SelectField, SheetFooter, Stat, TextField, useFields, type Tone } from './parts';

const RATE_LABEL = { fixed: 'Fixed', tracker: 'Tracker', variable: 'Variable' } as const;
const FIX_TONE: Record<HouseMortgageView['fixStage'], Tone> = { none: 'quiet', ok: 'good', window: 'warning', soon: 'warning', ended: 'danger' };
const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** Read a set of number fields; returns null (after marking the first bad one) when any is not a number. */
function readNumbers<K extends string>(values: Record<K, string>, setError: (key: K | '') => void): Record<K, number | null> | null {
  const out = {} as Record<K, number | null>;
  for (const key of Object.keys(values) as K[]) {
    const n = toNumber(values[key]);
    if (n === undefined) {
      setError(key);
      return null;
    }
    out[key] = n;
  }
  setError('');
  return out;
}

/* ───────── Sheets ───────── */

const blankPart = { name: '', lender: '', accountRef: '', startDate: '', originalLoan: '', balance: '', interestRate: '', rateType: 'fixed' as string, repaymentType: 'repayment' as string, fixedEnds: '', followOnRate: '', monthlyPayment: '', paymentDay: '', termEnds: '', overpaymentAllowancePct: '10', allowanceYear: 'anniversary' as string, ercNotes: '', productFee: '', brokerName: '', brokerPhone: '', brokerEmail: '', notes: '' };

function PartSheet({ target, count, onClose }: { target: { part?: HouseMortgageView } | null; count: number; onClose: () => void }) {
  const part = target?.part;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields(blankPart);
  const [bad, setBad] = useState('');

  useEffect(() => {
    if (!target) return;
    setBad('');
    setAll(
      part
        ? {
            name: part.name,
            lender: part.lender,
            accountRef: part.accountRef,
            startDate: part.startDate ?? '',
            originalLoan: fromNumber(part.originalLoan),
            balance: '',
            interestRate: fromNumber(part.interestRate),
            rateType: part.rateType,
            repaymentType: part.repaymentType,
            fixedEnds: part.fixedEnds ?? '',
            followOnRate: fromNumber(part.followOnRate),
            monthlyPayment: fromNumber(part.monthlyPayment),
            paymentDay: fromNumber(part.paymentDay),
            termEnds: part.termEnds ?? '',
            overpaymentAllowancePct: fromNumber(part.overpaymentAllowancePct),
            allowanceYear: part.allowanceYear,
            ercNotes: part.ercNotes,
            productFee: fromNumber(part.productFee),
            brokerName: part.brokerName,
            brokerPhone: part.brokerPhone,
            brokerEmail: part.brokerEmail,
            notes: part.notes,
          }
        : blankPart,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), part?.id]);

  const err = (key: string, message = 'Enter a number') => (bad === key ? message : undefined);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = readNumbers(
      { originalLoan: f.originalLoan, balance: f.balance, interestRate: f.interestRate, followOnRate: f.followOnRate, monthlyPayment: f.monthlyPayment, paymentDay: f.paymentDay, overpaymentAllowancePct: f.overpaymentAllowancePct, productFee: f.productFee },
      setBad,
    );
    if (!n) return;
    if (n.paymentDay !== null && (!Number.isInteger(n.paymentDay) || n.paymentDay < 1 || n.paymentDay > 31)) return setBad('paymentDay');
    const input: HouseMortgageInput = {
      lender: f.lender.trim(),
      accountRef: f.accountRef.trim(),
      startDate: orNull(f.startDate),
      originalLoan: n.originalLoan,
      interestRate: n.interestRate,
      rateType: f.rateType as HouseMortgageInput['rateType'],
      repaymentType: f.repaymentType as HouseMortgageInput['repaymentType'],
      fixedEnds: f.rateType === 'variable' ? null : orNull(f.fixedEnds),
      followOnRate: n.followOnRate,
      monthlyPayment: n.monthlyPayment,
      paymentDay: n.paymentDay,
      termEnds: orNull(f.termEnds),
      overpaymentAllowancePct: n.overpaymentAllowancePct,
      allowanceYear: f.allowanceYear as HouseMortgageInput['allowanceYear'],
      ercNotes: f.ercNotes.trim(),
      productFee: n.productFee,
      brokerName: f.brokerName.trim(),
      brokerPhone: f.brokerPhone.trim(),
      brokerEmail: f.brokerEmail.trim(),
      notes: f.notes.trim(),
    };
    if (f.name.trim()) input.name = f.name.trim();
    if (!part && n.balance !== null) input.balance = n.balance;
    const saved = await run(() => (part ? houseApi.updatePart(part.id, input) : houseApi.createPart(input)), part ? 'Saved' : 'Mortgage added');
    if (saved) onClose();
  };

  const remove = async () => {
    if (!part) return;
    if (!(await confirmDialog({ title: `Delete ${part.name}?`, body: 'Its balance log, overpayments and documents go too.', confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deletePart(part.id), 'Deleted')) onClose();
  };

  const dealWord = f.rateType === 'fixed' ? 'fixed rate' : 'deal';
  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={part ? `Edit ${part.name.toLowerCase() === 'mortgage' ? 'mortgage' : part.name}` : count ? 'Add another mortgage part' : 'Add your mortgage'}
      size="lg"
      footer={<SheetFooter formId="house-part-form" saving={busy} saveLabel={part ? 'Save' : 'Add'} onCancel={onClose} onDelete={part ? () => void remove() : undefined} />}
    >
      <form id="house-part-form" className="house-form" onSubmit={(e) => void submit(e)}>
        {!part && <p className="house-help">Your latest statement or the lender’s app has most of this. Fill in what you know — everything can be added later.</p>}
        <FieldRow>
          <TextField label="Lender" value={f.lender} onChange={set('lender')} placeholder="Nationwide" maxLength={80} autoFocus={!part} />
          <TextField label="Account number" value={f.accountRef} onChange={set('accountRef')} maxLength={60} />
        </FieldRow>
        {(part || count > 0) && <TextField label="What do you call this part?" value={f.name} onChange={set('name')} placeholder={count > 0 && !part ? `Mortgage part ${count + 1}` : 'Mortgage'} maxLength={80} />}
        <FieldRow>
          {!part && <MoneyField label="Balance today" value={f.balance} onChange={set('balance')} error={err('balance')} placeholder="197,950" hint="What you still owe." />}
          <MoneyField label="Monthly payment" value={f.monthlyPayment} onChange={set('monthlyPayment')} error={err('monthlyPayment')} placeholder="1,169.18" />
          {part && <NumberField label="Paid on" value={f.paymentDay} onChange={set('paymentDay')} error={err('paymentDay', 'A day from 1 to 31')} placeholder="1" suffix="of the month" inputMode="numeric" />}
        </FieldRow>
        {!part && <NumberField label="Paid on" value={f.paymentDay} onChange={set('paymentDay')} error={err('paymentDay', 'A day from 1 to 31')} placeholder="1" suffix="of the month" inputMode="numeric" />}
        <Field label="Kind of rate">
          <SegmentedControl
            value={f.rateType as 'fixed' | 'tracker' | 'variable'}
            onChange={set('rateType')}
            options={[
              { value: 'fixed', label: 'Fixed' },
              { value: 'tracker', label: 'Tracker' },
              { value: 'variable', label: 'Variable' },
            ]}
          />
        </Field>
        <FieldRow>
          <NumberField label="Interest rate" value={f.interestRate} onChange={set('interestRate')} error={err('interestRate')} placeholder="4.79" suffix="%" />
          {f.rateType !== 'variable' && <DateField label={`When the ${dealWord} ends`} value={f.fixedEnds} onChange={set('fixedEnds')} hint="Homewick reminds you from 6 months before." />}
        </FieldRow>
        <FieldRow>
          <DateField label="Term ends" value={f.termEnds} onChange={set('termEnds')} hint="When the mortgage is due to be paid off." />
          <DateField label="Started on" value={f.startDate} onChange={set('startDate')} />
        </FieldRow>

        <MoreDetails label="Overpayments, fees, broker and the small print" open={Boolean(part)}>
          <FieldRow>
            <MoneyField label="Original loan" value={f.originalLoan} onChange={set('originalLoan')} error={err('originalLoan')} placeholder="200,000" />
            <NumberField label="Rate after the deal ends" value={f.followOnRate} onChange={set('followOnRate')} error={err('followOnRate')} placeholder="7.49" suffix="%" hint="The lender’s standard variable rate." />
          </FieldRow>
          <SelectField
            label="How it is repaid"
            value={f.repaymentType}
            onChange={set('repaymentType')}
            options={[
              { value: 'repayment', label: 'Repayment (capital and interest)' },
              { value: 'interest-only', label: 'Interest only' },
            ]}
          />
          <FieldRow>
            <NumberField label="Overpayment allowance" value={f.overpaymentAllowancePct} onChange={set('overpaymentAllowancePct')} error={err('overpaymentAllowancePct')} suffix="% a year" hint="Most fixed deals allow 10% a year without a charge." />
            <SelectField
              label="The allowance starts again"
              value={f.allowanceYear}
              onChange={set('allowanceYear')}
              options={[
                { value: 'anniversary', label: 'On the mortgage anniversary' },
                { value: 'calendar', label: 'Every 1 January' },
              ]}
            />
          </FieldRow>
          <TextField label="Early repayment charge" value={f.ercNotes} onChange={set('ercNotes')} placeholder="3% until June 2027, then 2%" maxLength={600} />
          <MoneyField label="Product fee" value={f.productFee} onChange={set('productFee')} error={err('productFee')} placeholder="999" />
          <FieldRow>
            <TextField label="Mortgage broker" value={f.brokerName} onChange={set('brokerName')} maxLength={80} />
            <TextField label="Broker’s phone" value={f.brokerPhone} onChange={set('brokerPhone')} type="tel" maxLength={40} />
          </FieldRow>
          <TextField label="Broker’s email" value={f.brokerEmail} onChange={set('brokerEmail')} type="email" maxLength={120} />
          <NotesField value={f.notes} onChange={set('notes')} />
        </MoreDetails>
      </form>
    </Modal>
  );
}

function PropertySheet({ open, property, onClose }: { open: boolean; property: HouseProperty; onClose: () => void }) {
  const { run, busy } = useAct();
  const today = useToday();
  const [f, set, setAll] = useFields({ value: '', valuedOn: '', purchasePrice: '', purchaseDate: '' });
  const [bad, setBad] = useState('');
  useEffect(() => {
    if (open) setAll({ value: fromNumber(property.value), valuedOn: property.valuedOn ?? '', purchasePrice: fromNumber(property.purchasePrice), purchaseDate: property.purchaseDate ?? '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = readNumbers({ value: f.value, purchasePrice: f.purchasePrice }, setBad);
    if (!n) return;
    const valueChanged = n.value !== property.value;
    const saved = await run(() => houseApi.setProperty({ value: n.value, valuedOn: n.value === null ? null : valueChanged && f.valuedOn === (property.valuedOn ?? '') ? today : orNull(f.valuedOn), purchasePrice: n.purchasePrice, purchaseDate: orNull(f.purchaseDate) }), 'Saved');
    if (saved) onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title="What the home is worth" footer={<SheetFooter formId="house-property-form" saving={busy} onCancel={onClose} />}>
      <form id="house-property-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <p className="house-help">Used to work out your loan-to-value, which decides the deals you are offered. Your own estimate is fine; lenders do their own valuation.</p>
        <FieldRow>
          <MoneyField label="Worth about" value={f.value} onChange={set('value')} error={bad === 'value' ? 'Enter a number' : undefined} placeholder="250,000" autoFocus />
          <DateField label="As of" value={f.valuedOn} onChange={set('valuedOn')} max={today} />
        </FieldRow>
        <FieldRow>
          <MoneyField label="What you paid" value={f.purchasePrice} onChange={set('purchasePrice')} error={bad === 'purchasePrice' ? 'Enter a number' : undefined} placeholder="245,000" />
          <DateField label="Bought on" value={f.purchaseDate} onChange={set('purchaseDate')} max={today} />
        </FieldRow>
      </form>
    </Modal>
  );
}

function BalanceSheet({ part, onClose }: { part: HouseMortgageView | null; onClose: () => void }) {
  const { run, busy } = useAct();
  const today = useToday();
  const [f, set, setAll] = useFields({ date: today, balance: '', note: '' });
  const [error, setError] = useState('');
  useEffect(() => {
    if (part) setAll({ date: today, balance: '', note: '' });
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part?.id]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const balance = toNumber(f.balance);
    if (!part || balance === undefined || balance === null) return setError('Enter what you owe, like 197950.40');
    if (await run(() => houseApi.logBalance(part.id, { date: f.date || today, balance, note: f.note.trim() }), 'Balance updated')) onClose();
  };
  return (
    <Modal open={Boolean(part)} onClose={onClose} title="Balance from the lender" footer={<SheetFooter formId="house-balance-form" saving={busy} onCancel={onClose} />}>
      <form id="house-balance-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <p className="house-help">Copy the figure from your lender’s app or latest statement, with its date. Homewick keeps it as the lender’s figure and works out its own estimate from there. A few times a year is plenty.</p>
        <FieldRow>
          <MoneyField label="You owe" value={f.balance} onChange={(v) => (setError(''), set('balance')(v))} error={error} placeholder={part?.balance != null ? String(part.balance) : ''} autoFocus />
          <DateField label="Statement date" value={f.date} onChange={set('date')} max={today} />
        </FieldRow>
        <TextField label="Note" value={f.note} onChange={set('note')} placeholder="Annual statement" maxLength={200} />
      </form>
    </Modal>
  );
}

function OverpaymentSheet({ part, onClose }: { part: HouseMortgageView | null; onClose: () => void }) {
  const { run, busy } = useAct();
  const today = useToday();
  const moneyOn = useModuleEnabled()('money');
  const [f, set, setAll] = useFields({ date: today, amount: '', note: '', toMoney: true as boolean });
  const [error, setError] = useState('');
  useEffect(() => {
    if (part) setAll({ date: today, amount: '', note: '', toMoney: true as boolean });
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part?.id]);
  const amount = toNumber(f.amount);
  const left = part?.allowance.remaining ?? null;
  const over = part && left !== null && typeof amount === 'number' && amount > left;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!part || !amount || amount <= 0) return setError('Enter the amount, like 500');
    if (over) {
      const sure = await confirmDialog({
        title: 'Over this year’s allowance?',
        body: `${money(amount)} is more than the ${money(left!)} left of this year’s overpayment allowance. Going over usually means an early repayment charge. Record it anyway?`,
        confirmLabel: 'Record it',
      });
      if (!sure) return;
    }
    const name = part.lender || part.name || 'mortgage';
    const ok = await run(async () => {
      const after = await houseApi.addOverpayment(part.id, { date: f.date || today, amount, note: f.note.trim() });
      // It is real money going out: optionally put it in Money's spending too (the mortgage's regular cost is already counted there).
      if (moneyOn && f.toMoney) {
        try {
          await api.post('/api/money/spends', { amount, category: 'housing', date: f.date || today, note: `Mortgage overpayment (${name})` });
        } catch {
          toast('Overpayment recorded, but it could not be added to Money’s spending — add it there by hand.', 'error');
        }
      }
      return after;
    }, 'Overpayment recorded');
    if (ok) onClose();
  };
  return (
    <Modal open={Boolean(part)} onClose={onClose} title="Record an overpayment" footer={<SheetFooter formId="house-over-form" saving={busy} onCancel={onClose} />}>
      <form id="house-over-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <p className="house-help">Extra paid on top of the monthly payment. It comes off Homewick’s estimate of the balance; the lender’s figure changes when you next copy one from a statement.</p>
        <FieldRow>
          <MoneyField label="How much extra?" value={f.amount} onChange={(v) => (setError(''), set('amount')(v))} error={error} placeholder="500" autoFocus />
          <DateField label="Paid on" value={f.date} onChange={set('date')} max={today} />
        </FieldRow>
        {over && part ? (
          <p className="house-tip house-tip--warning">
            That is more than the {money(left!)} left of this year’s allowance. Going over usually means an early repayment charge — check with your lender first.
          </p>
        ) : (
          part?.allowance.warning && <p className="house-tip house-tip--warning">{part.allowance.warning}</p>
        )}
        <TextField label="Note" value={f.note} onChange={set('note')} placeholder="Bonus" maxLength={200} />
        {moneyOn && <Switch checked={f.toMoney} onChange={set('toMoney')} label="Also add it to Money’s spending" description="As housing spending on the day it was paid. Turn this off if it is already there." />}
      </form>
    </Modal>
  );
}

/* ───────── "What if" ───────── */

function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return v;
}

function WhatIf({ part }: { part: HouseMortgageView }) {
  const defaultRate = part.followOnRate ?? (part.interestRate !== null ? Math.round((part.interestRate + 1) * 100) / 100 : null);
  const [rate, setRate] = useState(fromNumber(defaultRate));
  const [extra, setExtra] = useState('100');
  const rateN = toNumber(rate);
  const extraN = toNumber(extra);
  const ask = useDebounced({ rate: typeof rateN === 'number' ? Math.min(rateN, 30) : null, extraMonthly: typeof extraN === 'number' ? Math.min(extraN, 1_000_000) : 0, lumpSum: 0 });
  // The "what if" calculator is part of Plus; on Free the mortgage record itself stays readable.
  const full = useFeature('house.property').access === 'full';
  const { data } = useEstimate(part.id, ask, full);
  const c = data?.comparison;
  const o = data?.overpayment;

  if (!full) return null;
  return (
    <section className="house-whatif" aria-label="What if">
      <SectionTitle>What if…</SectionTitle>
      {data && !data.available ? (
        <p className="house-help">{data.missing}</p>
      ) : (
        <div className="house-whatif__grid">
          <div className="house-whatif__box">
            <NumberField label={part.fixStage === 'none' || part.fixStage === 'ended' ? 'The rate changed to' : 'The next deal was at'} value={rate} onChange={setRate} suffix="%" placeholder="5.5" aria-label="Comparison rate" />
            {c ? (
              <p className="house-whatif__result">
                Your payment could be about <strong>{pounds(c.payment)} a month</strong>
                {c.difference !== null && Math.abs(c.difference) >= 1 && (
                  <>
                    {' '}
                    — <span className={c.difference > 0 ? 'house-bad' : 'house-good'}>{pounds(Math.abs(c.difference))} {c.difference > 0 ? 'more' : 'less'}</span> than now
                  </>
                )}
                .<span className="house-whatif__basis"> From {shortDate(c.from)}, on about {pounds(c.balanceThen)} over {monthsText(c.monthsLeftThen)}.</span>
              </p>
            ) : (
              <p className="house-help">Type a rate to see what the payment could become.</p>
            )}
          </div>
          {part.repaymentType === 'repayment' && (
            <div className="house-whatif__box">
              <NumberField label="We paid extra each month" value={extra} onChange={setExtra} prefix="£" placeholder="100" aria-label="Extra each month" />
              {o ? (
                <>
                  <p className="house-whatif__result">
                    You could save about <strong>{pounds(o.interestSaved)}</strong> in interest and finish <strong>{monthsText(o.monthsSaved)} sooner</strong>.
                    <span className="house-whatif__basis"> If the rate stayed at {part.interestRate}% for the whole term.</span>
                  </p>
                  {o.overAllowanceBy !== null && o.overAllowanceBy > 0 && <p className="house-tip house-tip--warning">That is {pounds(o.overAllowanceBy)} a year over your overpayment allowance.</p>}
                </>
              ) : (
                <p className="house-help">{data?.missing ?? 'Type an amount to see what it would save.'}</p>
              )}
            </div>
          )}
        </div>
      )}
      <p className="house-footnote">Estimates only, using standard repayment sums. Your lender’s figures will differ a little, and rates change — treat these as a guide, not a quote.</p>
    </section>
  );
}

/* ───────── One part ───────── */

function FixBanner({ part }: { part: HouseMortgageView }) {
  if (!part.fixedEnds || part.fixDaysLeft === null) return null;
  const deal = part.rateType === 'fixed' ? 'fixed rate' : 'deal';
  const days = part.fixDaysLeft;
  const tip =
    part.fixStage === 'ended'
      ? `You are probably on the lender’s standard rate${part.followOnRate ? ` (${part.followOnRate}%)` : ''} now, which usually costs more. Look at new deals, then update the details here.`
      : part.fixStage === 'soon' || part.fixStage === 'window'
        ? `Time to look at new deals: most lenders let you lock a rate up to 6 months ahead, and you can usually swap to a better one if rates fall before you switch.${part.brokerName ? ` ${part.brokerName} can do the comparing for you.` : ''}`
        : 'Homewick will remind you 6 months before, when you can start locking in the next deal.';
  return (
    <div className={`house-fix house-fix--${part.fixStage}`}>
      <div className="house-fix__head">
        <span>
          <strong>{days < 0 ? `The ${deal} ended ${shortDate(part.fixedEnds)}` : `${timeLeft(days)} left on the ${deal}`}</strong>
          {days >= 0 && <span className="muted"> · ends {shortDate(part.fixedEnds)}</span>}
        </span>
        <Pill tone={FIX_TONE[part.fixStage]}>{part.fixStage === 'ended' ? 'Ended' : part.fixStage === 'ok' ? 'All fine' : 'Look at deals'}</Pill>
      </div>
      <p>{tip}</p>
    </div>
  );
}

/** Past the end of the term with money still owed: no sums to show, just who to talk to. */
function TermEndedBanner({ part }: { part: HouseMortgageView }) {
  if (!part.termEnded || !part.termEnds) return null;
  return (
    <div className="house-fix house-fix--ended" role="note">
      <div className="house-fix__head">
        <strong>The term ended {shortDate(part.termEnds)}</strong>
        <Pill tone="danger">Speak to your lender</Pill>
      </div>
      <p>
        {part.balance !== null ? `${pounds(part.balance)} is still owed. ` : 'There is still money owed. '}
        Your lender will want to agree what happens next — paying it off, a new mortgage, or more time.
        {part.brokerName ? ` ${part.brokerName} can help.` : ''} Once it is sorted, update the balance or the term here.
      </p>
    </div>
  );
}

/** The day this month's payment goes out, or today if that is still to come (a payment can't be logged ahead). */
function paymentDate(today: string, day: number | null): string {
  if (!day) return today;
  const [y, m] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = `${today.slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`;
  return d <= today ? d : today;
}

/** Regular monthly payments ticked off as paid: kept apart from overpayments, and used by Hearth's estimate. */
function Payments({ part }: { part: HouseMortgageView }) {
  const { run, busy } = useAct();
  const today = useToday();
  const date = paymentDate(today, part.paymentDay);
  const month = today.slice(0, 7);
  const paidThisMonth = part.payments.some((p) => p.date.slice(0, 7) === month);
  const tick = async () => {
    if (part.monthlyPayment === null) return toast('Add the monthly payment to the mortgage first (Edit).', 'info');
    await run(() => houseApi.addPayment(part.id, { date }), `Ticked off: ${money(part.monthlyPayment)} paid`);
  };
  return (
    <section className="house-section" aria-label="Monthly payments">
      <SectionTitle
        action={
          !paidThisMonth && (
            <Button size="sm" icon={<Check size={16} />} onClick={() => void tick()} disabled={busy}>
              Tick off this month’s
            </Button>
          )
        }
      >
        Monthly payments
      </SectionTitle>
      {part.payments.length === 0 ? (
        <p className="house-help">Tick off each month’s payment when it goes out and Homewick’s estimate uses what was really paid. Until then it assumes {part.monthlyPayment !== null ? money(part.monthlyPayment) : 'the monthly payment'} went out on time.</p>
      ) : (
        <ul className="house-log">
          {part.payments.slice(0, 6).map((p) => (
            <li key={p.id}>
              <span className="house-log__main">
                <strong>{shortDate(p.date)}</strong>
                {p.note && <span className="muted">{p.note}</span>}
              </span>
              <span className="tabular">{money(p.amount)}</span>
              <IconButton
                label={`Remove the payment of ${shortDate(p.date)}`}
                size="sm"
                onClick={() =>
                  void (async () => {
                    if (await confirmDialog({ title: 'Remove this payment?', body: `${money(p.amount)} on ${shortDate(p.date)}.`, confirmLabel: 'Remove', danger: true })) await run(() => houseApi.deletePayment(part.id, p.id), 'Removed');
                  })()
                }
              >
                <Trash2 size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PartCard({ part, solo, onEdit, onBalance, onOverpay }: { part: HouseMortgageView; solo: boolean; onEdit: () => void; onBalance: () => void; onOverpay: () => void }) {
  const { run } = useAct();
  const a = part.allowance;
  const title = [part.lender, !solo || part.name.toLowerCase() !== 'mortgage' ? part.name : ''].filter(Boolean).join(' · ') || part.name;
  return (
    <Card className="house-part">
      <header className="house-part__head">
        <div>
          <h2>{title}</h2>
          <p className="muted">
            {RATE_LABEL[part.rateType]}
            {part.interestRate !== null && ` at ${part.interestRate}%`}
            {part.repaymentType === 'interest-only' && ' · interest only'}
          </p>
        </div>
        <Button icon={<Pencil size={16} />} size="sm" onClick={onEdit}>
          Edit
        </Button>
      </header>

      <div className="house-stats house-stats--inner">
        <Stat
          label="Lender’s figure"
          value={part.balance !== null ? pounds(part.balance) : '—'}
          note={part.balanceDate ? `${part.balances.some((b) => b.source === 'statement') ? 'statement' : 'the loan'} on ${shortDate(part.balanceDate)}` : 'Add one from a statement'}
        />
        <Stat label="Homewick’s estimate" value={part.estimatedBalance !== null ? pounds(part.estimatedBalance) : '—'} note={part.estimatedBalanceDate ? `for ${shortDate(part.estimatedBalanceDate)} · not the lender’s figure` : 'Not enough to work it out yet'} />
        <Stat label="Each month" value={part.monthlyPayment !== null ? money(part.monthlyPayment) : '—'} note={part.paymentDay ? `on the ${ordinal(part.paymentDay)}` : undefined} />
        <Stat
          label={part.repaymentType === 'interest-only' || part.termEnded ? 'Term ends' : 'Paid off'}
          value={part.termEnds ? shortDate(part.termEnds) : '—'}
          note={part.termEnded ? 'Ended' : part.termMonthsLeft !== null ? `${monthsText(part.termMonthsLeft)} to go` : undefined}
          tone={part.termEnded ? 'danger' : undefined}
        />
      </div>

      {part.estimateNote && <p className="house-help house-estimate-note">Homewick’s estimate: {part.estimateNote}</p>}

      <TermEndedBanner part={part} />
      <FixBanner part={part} />

      <dl className="house-facts">
        <Fact label="Account number">{part.accountRef}</Fact>
        <Fact label="Rate after the deal">{part.followOnRate !== null ? `${part.followOnRate}%` : null}</Fact>
        <Fact label="Early repayment charge">{part.ercNotes}</Fact>
        <Fact label="Product fee">{part.productFee !== null ? money(part.productFee) : null}</Fact>
        <Fact label="Original loan">{part.originalLoan !== null ? `${pounds(part.originalLoan)}${part.startDate ? ` · ${shortDate(part.startDate)}` : ''}` : null}</Fact>
        <Fact label="Broker">
          {(part.brokerName || part.brokerPhone || part.brokerEmail) && (
            <span className="house-contactline">
              {part.brokerName}
              {part.brokerPhone && (
                <a href={telHref(part.brokerPhone)} className="house-callchip">
                  <Phone size={14} aria-hidden /> {part.brokerPhone}
                </a>
              )}
              {part.brokerEmail && (
                <a href={`mailto:${part.brokerEmail}`} className="house-callchip">
                  <Mail size={14} aria-hidden /> Email
                </a>
              )}
            </span>
          )}
        </Fact>
        <Fact label="Notes">{part.notes}</Fact>
      </dl>

      <Payments part={part} />

      <section className="house-section" aria-label="Overpayments">
        <SectionTitle
          action={
            <Button size="sm" icon={<Plus size={16} />} onClick={onOverpay}>
              Record one
            </Button>
          }
        >
          Overpayments this year
        </SectionTitle>
        {a.limit !== null ? (
          <>
            <Progress value={a.used} max={a.limit} label="Overpayment allowance used" />
            <p className="house-help">
              <strong>{money(a.used)}</strong> of {money(a.limit)} used · {money(a.remaining ?? 0)} left until {shortDate(a.yearEnd)}
              {a.used > a.limit && <span className="house-bad"> · over the allowance</span>}
            </p>
            {a.warning && <p className="house-tip house-tip--warning">{a.warning}</p>}
          </>
        ) : (
          <p className="house-help">
            {a.used > 0 ? `${money(a.used)} overpaid since ${shortDate(a.yearStart)}. ` : ''}
            {a.warning ?? 'Add your overpayment allowance (usually 10% a year) and a balance from a statement to see how much room is left.'}
          </p>
        )}
        {part.overpayments.length > 0 && (
          <ul className="house-log">
            {part.overpayments.slice(0, 6).map((o) => (
              <li key={o.id}>
                <span className="house-log__main">
                  <strong>{shortDate(o.date)}</strong>
                  {o.note && <span className="muted">{o.note}</span>}
                </span>
                <span className="tabular">{money(o.amount)}</span>
                <IconButton label={`Remove the overpayment of ${shortDate(o.date)}`} size="sm" onClick={() => void (async () => { if (await confirmDialog({ title: 'Remove this overpayment?', body: `${money(o.amount)} on ${shortDate(o.date)}. Homewick’s estimate goes back up; the lender’s figures are left as they are.`, confirmLabel: 'Remove', danger: true })) await run(() => houseApi.deleteOverpayment(part.id, o.id), 'Removed'); })()}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="house-section" aria-label="Balance log">
        <SectionTitle
          action={
            <Button size="sm" icon={<Plus size={16} />} onClick={onBalance}>
              Update
            </Button>
          }
        >
          Lender’s figures
        </SectionTitle>
        {part.balances.length === 0 ? (
          <p className="house-help">None yet. Copy the balance from your lender’s app or a statement now and then; Homewick’s estimate starts again from each one.</p>
        ) : (
          <ul className="house-log">
            {part.balances.slice(0, 6).map((b, i) => {
              const prev = part.balances[i + 1];
              return (
                <li key={b.id}>
                  <span className="house-log__main">
                    <strong>{shortDate(b.date)}</strong>
                    <span className="muted">{[b.source === 'estimate' ? 'Homewick’s old estimate, not from the lender' : null, b.note, prev ? `${b.balance <= prev.balance ? 'down' : 'up'} ${pounds(Math.abs(prev.balance - b.balance))}` : null].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="tabular">{money(b.balance)}</span>
                  <IconButton label={`Remove the balance of ${shortDate(b.date)}`} size="sm" onClick={() => void (async () => { if (await confirmDialog({ title: 'Remove this balance?', body: `${money(b.balance)} on ${shortDate(b.date)}.`, confirmLabel: 'Remove', danger: true })) await run(() => houseApi.deleteBalance(part.id, b.id), 'Removed'); })()}>
                    <Trash2 size={16} />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <WhatIf part={part} />

      <Attachments ownerType="house.mortgage" ownerId={part.id} title="Documents" labels={['Mortgage offer', 'Statement', 'Valuation', 'Deeds']} emptyHint="Keep the mortgage offer, the annual statements and the valuation here." />
    </Card>
  );
}

/* ───────── The page ───────── */

/** Lenders price in loan-to-value bands; this is the next one down from where the family is. */
function nextBand(ltv: number): number | null {
  const below = [95, 90, 85, 80, 75, 60].find((band) => band < ltv);
  return ltv <= 60 ? null : (below ?? null);
}

function Headline({ data, onProperty }: { data: HouseMortgageOverview; onProperty: () => void }) {
  const t = data.totals;
  const p = data.property;
  return (
    <div className="house-stats">
      {data.parts.length > 1 && (
        <Stat
          label="Lenders’ figures in all"
          value={t.balance !== null ? pounds(t.balance) : '—'}
          note={[t.estimatedBalance !== null ? `Homewick’s estimate ${pounds(t.estimatedBalance)}` : null, t.monthlyPayment !== null ? `${money(t.monthlyPayment)} a month` : null].filter(Boolean).join(' · ') || undefined}
        />
      )}
      <button type="button" className="house-stat house-stat--link" onClick={onProperty}>
        <span className="house-stat__label">The home is worth</span>
        <span className="house-stat__value">{p.value !== null ? pounds(p.value) : 'Add a value'}</span>
        <span className="house-stat__note">{p.value !== null ? `${p.valuedOn ? `as of ${shortDate(p.valuedOn)} · ` : ''}tap to update` : 'To see your loan-to-value'}</span>
      </button>
      <Stat
        label="Loan-to-value"
        value={t.ltv !== null ? `${t.ltv}%` : '—'}
        note={t.ltv !== null ? (nextBand(t.ltv) === null ? 'In the band with the best rates' : `Deals usually get cheaper at ${nextBand(t.ltv)}% and below`) : 'What you owe as a share of the home’s value'}
      />
      <Stat label="Yours so far" value={t.equity !== null ? pounds(t.equity) : '—'} note="The home’s value less what you owe" />
    </div>
  );
}

/** /house/mortgage — what is owed, on what terms, and when to act. */
export function MortgagePage() {
  const query = useMortgage();
  const [sheet, setSheet] = useState<{ part?: HouseMortgageView } | null>(null);
  const [propertyOpen, setPropertyOpen] = useState(false);
  const [balanceFor, setBalanceFor] = useState<HouseMortgageView | null>(null);
  const [overpayFor, setOverpayFor] = useState<HouseMortgageView | null>(null);
  const data = query.data;

  return (
    <HousePage
      title="Mortgage"
      subtitle="What you owe, your deal, and when to look for the next one"
      actions={
        data && data.parts.length > 0 ? (
          <Button icon={<Plus size={18} />} onClick={() => setSheet({})}>
            Add a part
          </Button>
        ) : undefined
      }
    >
      {query.isPending ? (
        <LoadingBlock label="Loading the mortgage…" />
      ) : query.isError || !data ? (
        <LoadError what="the mortgage" error={query.error} onRetry={() => void query.refetch()} />
      ) : data.parts.length === 0 ? (
        <EmptyState
          icon="🏡"
          title="Add your mortgage"
          body="Above all the date your fixed rate ends: Homewick reminds you six months ahead, when you can start locking in the next deal, so you never slip on to the lender’s expensive standard rate."
          action={
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
              Add mortgage details
            </Button>
          }
        />
      ) : (
        <>
          <Headline data={data} onProperty={() => setPropertyOpen(true)} />
          {data.parts.map((part) => (
            <PartCard key={part.id} part={part} solo={data.parts.length === 1} onEdit={() => setSheet({ part })} onBalance={() => setBalanceFor(part)} onOverpay={() => setOverpayFor(part)} />
          ))}
        </>
      )}

      <PartSheet target={sheet} count={data?.parts.length ?? 0} onClose={() => setSheet(null)} />
      <PropertySheet open={propertyOpen} property={data?.property ?? { value: null, valuedOn: null, purchasePrice: null, purchaseDate: null }} onClose={() => setPropertyOpen(false)} />
      <BalanceSheet part={balanceFor} onClose={() => setBalanceFor(null)} />
      <OverpaymentSheet part={overpayFor} onClose={() => setOverpayFor(null)} />
    </HousePage>
  );
}
