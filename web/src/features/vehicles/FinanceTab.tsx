import { useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { VehicleDetail, VehicleFinanceInput, VehicleFinanceType } from '@hearth/shared';
import { Button, Card, EmptyState, Field, Modal, SectionTitle, Select, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct } from './api';
import { dateLabel, dueLabel, FINANCE_LABEL, isDate, longDate, miles, money, parseNum, pounds, str } from './format';
import { NumField, Stat } from './parts';

interface Draft {
  type: VehicleFinanceType;
  lender: string;
  agreementNumber: string;
  startDate: string;
  termMonths: string;
  monthlyPayment: string;
  paymentDay: string;
  deposit: string;
  apr: string;
  balloon: string;
  annualMileage: string;
  excessPencePerMile: string;
  startMiles: string;
  notes: string;
}
const blank: Draft = { type: 'pcp', lender: '', agreementNumber: '', startDate: '', termMonths: '48', monthlyPayment: '', paymentDay: '', deposit: '', apr: '', balloon: '', annualMileage: '', excessPencePerMile: '', startMiles: '', notes: '' };

function FinanceEditor({ v, open, onClose }: { v: VehicleDetail; open: boolean; onClose: () => void }) {
  const save = useAct(calls.saveFinance);
  const remove = useAct(calls.removeFinance);
  const [d, setD] = useState<Draft>(blank);
  const [showErrors, setShowErrors] = useState(false);
  const f = v.finance;

  useEffect(() => {
    if (!open) return;
    setShowErrors(false);
    setD(
      f
        ? {
            type: f.type,
            lender: f.lender,
            agreementNumber: f.agreementNumber,
            startDate: f.startDate,
            termMonths: str(f.termMonths),
            monthlyPayment: str(f.monthlyPayment),
            paymentDay: str(f.paymentDay),
            deposit: str(f.deposit),
            apr: str(f.apr),
            balloon: str(f.balloon),
            annualMileage: str(f.annualMileage),
            excessPencePerMile: str(f.excessPencePerMile),
            startMiles: str(f.startMiles),
            notes: f.notes,
          }
        : blank,
    );
    // Only when the sheet opens: a background refresh of the data must not wipe what is being typed.
  }, [open]);

  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const n = {
    termMonths: parseNum(d.termMonths),
    monthlyPayment: parseNum(d.monthlyPayment),
    paymentDay: parseNum(d.paymentDay),
    deposit: parseNum(d.deposit),
    apr: parseNum(d.apr),
    balloon: parseNum(d.balloon),
    annualMileage: parseNum(d.annualMileage),
    excessPencePerMile: parseNum(d.excessPencePerMile),
    startMiles: parseNum(d.startMiles),
  };
  const bad = (x: number | null, min: number, max: number, whole = false) => Number.isNaN(x) || (x !== null && (x < min || x > max || (whole && !Number.isInteger(x))));
  const errors = {
    startDate: isDate(d.startDate) ? null : 'The day the agreement started',
    termMonths: n.termMonths === null || bad(n.termMonths, 1, 120, true) ? 'A number of months, such as 48' : null,
    monthlyPayment: n.monthlyPayment === null || bad(n.monthlyPayment, 0.01, 100_000) ? 'The monthly payment in pounds' : null,
    paymentDay: bad(n.paymentDay, 1, 31, true) ? 'A day of the month, 1 to 31' : null,
    deposit: bad(n.deposit, 0, 1_000_000) ? 'An amount in pounds' : null,
    apr: bad(n.apr, 0, 100) ? 'A percentage, such as 6.9' : null,
    balloon: bad(n.balloon, 0, 1_000_000) ? 'An amount in pounds' : null,
    annualMileage: bad(n.annualMileage, 1000, 100_000, true) ? 'Miles a year, such as 8000' : null,
    excessPencePerMile: bad(n.excessPencePerMile, 0, 500) ? 'Pence per mile, such as 14.4' : null,
    startMiles: bad(n.startMiles, 0, 2_000_000, true) ? 'Whole miles' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);
  const pcp = d.type === 'pcp';
  const hasAllowance = d.type === 'pcp' || d.type === 'lease';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: VehicleFinanceInput = {
      type: d.type,
      lender: d.lender,
      agreementNumber: d.agreementNumber,
      startDate: d.startDate,
      termMonths: n.termMonths!,
      monthlyPayment: n.monthlyPayment!,
      paymentDay: n.paymentDay ?? undefined,
      deposit: n.deposit,
      apr: n.apr,
      balloon: pcp ? n.balloon : null,
      annualMileage: hasAllowance ? n.annualMileage : null,
      excessPencePerMile: hasAllowance ? n.excessPencePerMile : null,
      startMiles: hasAllowance ? n.startMiles : null,
      notes: d.notes,
    };
    save.mutate({ id: v.id, input }, { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError });
  };

  const del = async () => {
    if (!(await confirmDialog({ title: 'Remove the finance details?', body: 'The payments come out of the household budget and the end-of-agreement reminders stop.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(v.id, { onSuccess: () => (toast('Removed'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={f ? 'Finance details' : 'Add finance details'}
      size="lg"
      footer={
        <>
          {f && (
            <Button variant="ghost" className="veh-danger" onClick={() => void del()}>
              Remove
            </Button>
          )}
          <span className="veh-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-finance" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-finance" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-form__row">
          <Field label="Kind of agreement">
            <Select value={d.type} onChange={(e) => set({ type: e.target.value as VehicleFinanceType })}>
              <option value="pcp">PCP (personal contract purchase)</option>
              <option value="hp">Hire purchase</option>
              <option value="lease">Lease (contract hire)</option>
              <option value="loan">Loan</option>
            </Select>
          </Field>
          <Field label="Lender">
            <TextInput value={d.lender} onChange={(e) => set({ lender: e.target.value })} maxLength={80} placeholder="Polestar Financial Services" />
          </Field>
        </div>
        <div className="veh-form__row veh-form__row--3">
          <Field label="Started on" error={err('startDate')}>
            <TextInput type="date" value={d.startDate} onChange={(e) => set({ startDate: e.target.value })} />
          </Field>
          <NumField label="Runs for" value={d.termMonths} onChange={(termMonths) => set({ termMonths })} after="months" decimal={false} error={err('termMonths')} />
          <NumField label="Monthly payment" value={d.monthlyPayment} onChange={(monthlyPayment) => set({ monthlyPayment })} before="£" error={err('monthlyPayment')} />
        </div>
        <div className="veh-form__row veh-form__row--3">
          <NumField label="Taken on day" value={d.paymentDay} onChange={(paymentDay) => set({ paymentDay })} decimal={false} placeholder="15" hint="Of the month. Empty = same day as the start." error={err('paymentDay')} />
          <NumField label="Deposit paid" value={d.deposit} onChange={(deposit) => set({ deposit })} before="£" hint="Optional" error={err('deposit')} />
          <NumField label="APR" value={d.apr} onChange={(apr) => set({ apr })} after="%" hint="Optional" error={err('apr')} />
        </div>
        {pcp && <NumField label="Optional final payment" value={d.balloon} onChange={(balloon) => set({ balloon })} before="£" hint="Also called the balloon or guaranteed future value (GFV). It is on the agreement." error={err('balloon')} />}
        {hasAllowance && (
          <div className="veh-form__row veh-form__row--3">
            <NumField label="Mileage allowed" value={d.annualMileage} onChange={(annualMileage) => set({ annualMileage })} after="a year" decimal={false} placeholder="8000" error={err('annualMileage')} />
            <NumField label="Charge for going over" value={d.excessPencePerMile} onChange={(excessPencePerMile) => set({ excessPencePerMile })} after="p a mile" placeholder="14.4" error={err('excessPencePerMile')} />
            <NumField label="Odometer at the start" value={d.startMiles} onChange={(startMiles) => set({ startMiles })} after="miles" decimal={false} placeholder="0" error={err('startMiles')} />
          </div>
        )}
        <div className="veh-form__row">
          <Field label="Agreement number">
            <TextInput value={d.agreementNumber} onChange={(e) => set({ agreementNumber: e.target.value })} maxLength={60} />
          </Field>
        </div>
        <Field label="Notes">
          <TextArea value={d.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={2000} />
        </Field>
      </form>
    </Modal>
  );
}

/** "What is it worth now?" — typed in, to estimate what would be left over at the end. */
export function Valuation({ v }: { v: VehicleDetail }) {
  const save = useAct(calls.update);
  const [text, setText] = useState(str(v.currentValue));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(str(v.currentValue)), [v.currentValue]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = parseNum(text);
    if (Number.isNaN(n) || (n !== null && n < 0)) return setError('An amount in pounds');
    setError(null);
    save.mutate({ id: v.id, patch: { currentValue: n } }, { onSuccess: () => toast(n === null ? 'Valuation cleared' : 'Valuation saved', 'success'), onError: toastError });
  };
  return (
    <form className="veh-valuation" onSubmit={submit} noValidate>
      <NumField
        label="What is it worth now?"
        value={text}
        onChange={setText}
        before="£"
        error={error}
        hint={v.valuedOn && v.currentValue !== null ? `Last valued ${longDate(v.valuedOn)}. Free valuations: Auto Trader, Motorway, webuyanycar.` : 'Optional. Get a free valuation from Auto Trader, Motorway or webuyanycar and type it in.'}
      />
      <Button type="submit" loading={save.isPending} disabled={text === str(v.currentValue)}>
        Save
      </Button>
    </form>
  );
}

export function FinanceTab({ v }: { v: VehicleDetail }) {
  const [editing, setEditing] = useState(false);
  const f = v.finance;

  if (!f) {
    return (
      <>
        <EmptyState
          icon="💷"
          title="Is it on finance?"
          body="Add the PCP, hire purchase, lease or loan details to see what is left to pay, put the payments in the household budget, and be reminded well before it ends."
          action={
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing(true)}>
              Add finance details
            </Button>
          }
        />
        <FinanceEditor key="editor" v={v} open={editing} onClose={() => setEditing(false)} />
      </>
    );
  }

  const done = f.paymentsRemaining === 0;
  const progress = Math.round((f.paymentsMade / f.termMonths) * 100);

  return (
    <>
      <div className="veh-grid">
        <div className="veh-col">
          <Card className="veh-finance">
            <div className="veh-cardhead">
              <div>
                <h2>{FINANCE_LABEL[f.type]}</h2>
                <p className="veh-meta">{[f.lender, f.agreementNumber ? `agreement ${f.agreementNumber}` : '', f.apr !== null ? `${f.apr}% APR` : ''].filter(Boolean).join(' · ')}</p>
              </div>
              <Button size="sm" icon={<Pencil size={16} />} onClick={() => setEditing(true)}>
                Edit
              </Button>
            </div>

            <p className="veh-finance__big">
              <strong className="tabular">{money(f.monthlyPayment)}</strong> a month
              {f.nextPaymentDate && <span className="muted"> · next on {dateLabel(f.nextPaymentDate)}</span>}
            </p>

            <div className="veh-progress" role="meter" aria-valuemin={0} aria-valuemax={f.termMonths} aria-valuenow={f.paymentsMade} aria-label="Payments made">
              <div style={{ width: `${progress}%` }} />
            </div>
            <p className="veh-meta">
              {f.paymentsMade} of {f.termMonths} payments made · {done ? 'all paid' : `${f.paymentsRemaining} to go`}
            </p>

            <div className="veh-stats veh-stats--inline">
              <Stat value={done ? 'Finished' : dateLabel(f.endDate)} label={done ? `on ${longDate(f.endDate)}` : 'last payment'} hint={done ? undefined : dueLabel(f.daysToEnd)} />
              <Stat value={pounds(f.remainingToPay)} label="still to pay" hint={f.type === 'pcp' && f.balloon ? `plus ${pounds(f.balloon)} if you keep it` : 'in monthly payments'} />
              <Stat value={pounds(f.paidSoFar)} label="paid so far" hint={f.deposit ? `including the ${pounds(f.deposit)} deposit` : undefined} />
            </div>
            <p className="veh-footnote">
              Over the whole agreement: {pounds(f.totalPayable)}
              {f.type === 'pcp' && f.balloon ? ' if you pay the final payment and keep the car' : ''}. Homewick counts the first payment as the first {ordinal(f.paymentDay)} after the start date — if the count above is one out, adjust the
              start date.
            </p>
          </Card>

          {f.mileage && (
            <Card>
              <div className="veh-cardhead">
                <h2>Mileage allowance</h2>
              </div>
              <p>
                {miles(f.annualMileage ?? 0)} a year, so {miles(f.mileage.allowedAtEnd)} on the clock by the end.
              </p>
              {f.mileage.projectedAtEnd === null ? (
                <p className="veh-quiet">Add a couple of odometer readings under Mileage to see whether you are on track.</p>
              ) : f.mileage.excessMiles ? (
                <p className="veh-note veh-note--warning">
                  Heading for about {miles(f.mileage.projectedAtEnd)}: around {miles(f.mileage.excessMiles)} over
                  {f.mileage.excessCharge !== null ? `, which could cost about ${money(f.mileage.excessCharge)} if you hand it back` : ''}.
                </p>
              ) : (
                <p className="veh-note veh-note--good">Heading for about {miles(f.mileage.projectedAtEnd)} — inside the allowance.</p>
              )}
            </Card>
          )}
          {f.notes && <p className="veh-notes">{f.notes}</p>}
        </div>

        <div className="veh-col">
          {f.type === 'pcp' && (
            <section className="veh-section" aria-label="At the end of the PCP">
              <SectionTitle>When it ends</SectionTitle>
              <Card>
                <p>
                  On <strong>{longDate(f.endDate)}</strong> you choose one of three things. Homewick will remind the grown-ups six months, three months, a month and a week before.
                </p>
                <Valuation v={v} />
                {f.equity !== null && (
                  <p className={f.equity >= 0 ? 'veh-note veh-note--good' : 'veh-note veh-note--warning'}>
                    {f.equity >= 0 ? (
                      <>
                        If it is still worth that at the end, there is about <strong>{pounds(f.equity)}</strong> left over after the final payment — yours to put towards the next car.
                      </>
                    ) : (
                      <>
                        At that value the car is worth about <strong>{pounds(-f.equity)}</strong> less than the final payment, so handing it back is likely to be the better deal.
                      </>
                    )}
                  </p>
                )}
              </Card>
              <ol className="veh-options">
                {f.options.map((o, i) => (
                  <li key={o.key}>
                    <span className="veh-options__n" aria-hidden>
                      {i + 1}
                    </span>
                    <div>
                      <strong>{o.title}</strong>
                      <p>{o.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {f.type === 'lease' && (
            <Card>
              <p>
                The lease ends on <strong>{longDate(f.endDate)}</strong> and the car goes back. Homewick will remind the grown-ups three months, a month and a week before, so there is time to arrange what comes next and to put right any damage.
              </p>
            </Card>
          )}
          {(f.type === 'hp' || f.type === 'loan') && (
            <Card>
              <p>
                {done ? 'All paid — the car is yours.' : (
                  <>
                    After the last payment on <strong>{longDate(f.endDate)}</strong> the car is yours and {money(f.monthlyPayment)} a month comes back into the budget.
                  </>
                )}
              </p>
            </Card>
          )}
        </div>

      </div>
      <FinanceEditor key="editor" v={v} open={editing} onClose={() => setEditing(false)} />
    </>
  );
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}
