import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Pencil, Plus } from 'lucide-react';
import type { VehicleCandidate, VehicleCandidateInput, VehicleDetail, VehicleFuel, VehicleRunningCosts } from '@hearth/shared';
import { Button, Card, Field, Modal, SectionTitle, Select, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct } from './api';
import { FINANCE_LABEL, FUELS, fuelLabel, isDate, longDate, miles, money, num, parseNum, plugsIn, pounds, str } from './format';
import { Basis, NumField, Stat } from './parts';

function PlanEditor({ v, open, onClose }: { v: VehicleDetail; open: boolean; onClose: () => void }) {
  const save = useAct(calls.saveReplacement);
  const r = v.replacement;
  const [date, setDate] = useState('');
  const [budget, setBudget] = useState('');
  const [saved, setSaved] = useState('');
  const [notes, setNotes] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDate(r.replaceOn ?? '');
    setBudget(str(r.budget));
    setSaved(str(r.savedSoFar));
    setNotes(r.notes);
    setShowErrors(false);
    // Only when the sheet opens: a background refresh of the data must not wipe what is being typed.
  }, [open]);

  const budgetN = parseNum(budget);
  const savedN = parseNum(saved);
  const errors = {
    date: date !== '' && !isDate(date) ? 'A date' : null,
    budget: Number.isNaN(budgetN) || (budgetN !== null && budgetN < 0) ? 'An amount in pounds' : null,
    saved: Number.isNaN(savedN) || (savedN !== null && savedN < 0) ? 'An amount in pounds' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    save.mutate({ id: v.id, input: { replaceOn: date || null, budget: budgetN, savedSoFar: savedN, notes } }, { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Plan for the next car"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-replace" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-replace" className="veh-form" onSubmit={submit} noValidate>
        <Field label="Replace it around" error={err('date')} hint={v.finance ? `Leave empty to follow the end of the ${FINANCE_LABEL[v.finance.type]} (${longDate(v.finance.endDate)}).` : 'A rough date is fine.'}>
          <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="veh-form__row">
          <NumField label="Budget or deposit to find" value={budget} onChange={setBudget} before="£" error={err('budget')} placeholder="5000" />
          <NumField label="Saved so far" value={saved} onChange={setSaved} before="£" error={err('saved')} placeholder="0" />
        </div>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} placeholder="Must fit three child seats. Tow bar. Test drive before March." />
        </Field>
      </form>
    </Modal>
  );
}

interface Draft {
  name: string;
  link: string;
  fuel: VehicleFuel;
  price: string;
  rangeMiles: string;
  monthlyFinance: string;
  milesPerKwh: string;
  mpg: string;
  taxPerYear: string;
  insurancePerYear: string;
  pros: string;
  cons: string;
}
const blank: Draft = { name: '', link: '', fuel: 'electric', price: '', rangeMiles: '', monthlyFinance: '', milesPerKwh: '', mpg: '', taxPerYear: '', insurancePerYear: '', pros: '', cons: '' };

type CandidateTarget = { candidate?: VehicleCandidate };

function CandidateEditor({ v, target, onClose }: { v: VehicleDetail; target: CandidateTarget | null; onClose: () => void }) {
  const add = useAct(calls.addCandidate);
  const update = useAct(calls.updateCandidate);
  const remove = useAct(calls.removeCandidate);
  const c = target?.candidate;
  const [d, setD] = useState<Draft>(blank);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    setD(
      c
        ? {
            name: c.name,
            link: c.link,
            fuel: c.fuel,
            price: str(c.price),
            rangeMiles: str(c.rangeMiles),
            monthlyFinance: str(c.monthlyFinance),
            milesPerKwh: str(c.milesPerKwh),
            mpg: str(c.mpg),
            taxPerYear: str(c.taxPerYear),
            insurancePerYear: str(c.insurancePerYear),
            pros: c.pros,
            cons: c.cons,
          }
        : { ...blank, fuel: v.fuel },
    );
  }, [target, c, v.fuel]);

  if (!target) return null;
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const n = {
    price: parseNum(d.price),
    rangeMiles: parseNum(d.rangeMiles),
    monthlyFinance: parseNum(d.monthlyFinance),
    milesPerKwh: parseNum(d.milesPerKwh),
    mpg: parseNum(d.mpg),
    taxPerYear: parseNum(d.taxPerYear),
    insurancePerYear: parseNum(d.insurancePerYear),
  };
  const bad = (x: number | null, min: number, max: number, whole = false) => Number.isNaN(x) || (x !== null && (x < min || x > max || (whole && !Number.isInteger(x))));
  const link = d.link.trim();
  const errors = {
    name: d.name.trim() ? null : 'Which car is it?',
    link: link === '' || /^https?:\/\/\S+$/i.test(link) ? null : 'A web address starting with https://',
    price: bad(n.price, 0, 10_000_000) ? 'An amount in pounds' : null,
    rangeMiles: bad(n.rangeMiles, 0, 2000, true) ? 'Whole miles' : null,
    monthlyFinance: bad(n.monthlyFinance, 0, 100_000) ? 'An amount in pounds' : null,
    milesPerKwh: bad(n.milesPerKwh, 0.5, 10) ? 'Usually between 2 and 5' : null,
    mpg: bad(n.mpg, 5, 300) ? 'Miles per gallon, such as 48' : null,
    taxPerYear: bad(n.taxPerYear, 0, 10_000) ? 'An amount in pounds' : null,
    insurancePerYear: bad(n.insurancePerYear, 0, 50_000) ? 'An amount in pounds' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);
  const electric = plugsIn(d.fuel);
  const engine = d.fuel !== 'electric';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: VehicleCandidateInput = {
      name: d.name.trim(),
      link,
      fuel: d.fuel,
      price: n.price,
      rangeMiles: n.rangeMiles,
      monthlyFinance: n.monthlyFinance,
      milesPerKwh: electric ? n.milesPerKwh : null,
      mpg: engine ? n.mpg : null,
      taxPerYear: n.taxPerYear,
      insurancePerYear: n.insurancePerYear,
      pros: d.pros,
      cons: d.cons,
    };
    const done = { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError };
    if (c) update.mutate({ id: v.id, candidateId: c.id, patch: input }, done);
    else add.mutate({ id: v.id, input }, done);
  };
  const del = async () => {
    if (!c) return;
    if (!(await confirmDialog({ title: `Take ${c.name} off the shortlist?`, confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate({ id: v.id, candidateId: c.id }, { onSuccess: () => (toast('Removed'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={c ? c.name : 'Add a car to the shortlist'}
      size="lg"
      footer={
        <>
          {c && (
            <Button variant="ghost" className="veh-danger" onClick={() => void del()}>
              Remove
            </Button>
          )}
          <span className="veh-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-candidate" loading={add.isPending || update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-candidate" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-form__row">
          <Field label="Which car?" error={err('name')}>
            <TextInput value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={100} placeholder="Kia EV3 Air" autoFocus={!c} />
          </Field>
          <Field label="Fuel">
            <Select value={d.fuel} onChange={(e) => set({ fuel: e.target.value as VehicleFuel })}>
              {FUELS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="veh-form__row veh-form__row--3">
          <NumField label="Price" value={d.price} onChange={(price) => set({ price })} before="£" error={err('price')} />
          <NumField label="Monthly payment" value={d.monthlyFinance} onChange={(monthlyFinance) => set({ monthlyFinance })} before="£" error={err('monthlyFinance')} hint="If on finance" />
          <NumField label="Range" value={d.rangeMiles} onChange={(rangeMiles) => set({ rangeMiles })} after="miles" decimal={false} error={err('rangeMiles')} />
        </div>
        <div className="veh-form__row veh-form__row--3">
          {electric && <NumField label="Efficiency" value={d.milesPerKwh} onChange={(milesPerKwh) => set({ milesPerKwh })} after="mi/kWh" placeholder="3.5" error={err('milesPerKwh')} />}
          {engine && <NumField label="Fuel economy" value={d.mpg} onChange={(mpg) => set({ mpg })} after="mpg" placeholder="48" error={err('mpg')} />}
          <NumField label="Road tax" value={d.taxPerYear} onChange={(taxPerYear) => set({ taxPerYear })} before="£" after="a year" error={err('taxPerYear')} />
          <NumField label="Insurance quote" value={d.insurancePerYear} onChange={(insurancePerYear) => set({ insurancePerYear })} before="£" after="a year" error={err('insurancePerYear')} />
        </div>
        <Field label="Link" error={err('link')} hint="The advert or the maker's page">
          <TextInput type="url" inputMode="url" value={d.link} onChange={(e) => set({ link: e.target.value })} maxLength={500} placeholder="https://" />
        </Field>
        <div className="veh-form__row">
          <Field label="For">
            <TextArea value={d.pros} onChange={(e) => set({ pros: e.target.value })} maxLength={2000} placeholder="Big boot, 7-year warranty" />
          </Field>
          <Field label="Against">
            <TextArea value={d.cons} onChange={(e) => set({ cons: e.target.value })} maxLength={2000} placeholder="Long wait, no heat pump" />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

function CostLines({ r, fuel }: { r: VehicleRunningCosts; fuel: VehicleFuel }) {
  const lines: [string, number | null][] = [
    ['Finance', r.financePerYear],
    [fuel === 'electric' ? 'Electricity' : plugsIn(fuel) ? 'Electricity and fuel' : 'Fuel', r.energyPerYear],
    ['Road tax', r.taxPerYear],
    ['Insurance', r.insurancePerYear],
  ];
  return (
    <dl className="veh-costs">
      {lines.map(([label, amount]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="tabular">{amount === null ? <span className="muted">not known</span> : pounds(amount)}</dd>
        </div>
      ))}
      <div className="veh-costs__total">
        <dt>A year, all in</dt>
        <dd className="tabular">{pounds(r.totalPerYear)}</dd>
      </div>
    </dl>
  );
}

function CandidateCard({ c, onEdit }: { c: VehicleCandidate; onEdit: () => void }) {
  const diff = Math.round(c.differencePerYear);
  const facts = [c.price !== null ? pounds(c.price) : '', c.monthlyFinance !== null ? `${money(c.monthlyFinance)} a month` : '', fuelLabel(c.fuel), c.rangeMiles !== null ? `${num(c.rangeMiles)} mile range` : ''].filter(Boolean);
  return (
    <Card className="veh-candidate">
      <div className="veh-cardhead">
        <div>
          <h3>{c.name}</h3>
          <p className="veh-meta">{facts.join(' · ')}</p>
        </div>
        <Button size="sm" icon={<Pencil size={16} />} onClick={onEdit}>
          Edit
        </Button>
      </div>
      <p className={diff < 0 ? 'veh-note veh-note--good' : diff > 0 ? 'veh-note veh-note--warning' : 'veh-note'}>
        About <strong>{pounds(c.running.totalPerYear)} a year</strong> to run —{' '}
        {diff === 0 ? 'much the same as now' : diff < 0 ? `${pounds(-diff)} a year less than now` : `${pounds(diff)} a year more than now`}.
      </p>
      <CostLines r={c.running} fuel={c.fuel} />
      {(c.pros || c.cons) && (
        <div className="veh-proscons">
          {c.pros && (
            <div>
              <strong>For</strong>
              <p>{c.pros}</p>
            </div>
          )}
          {c.cons && (
            <div>
              <strong>Against</strong>
              <p>{c.cons}</p>
            </div>
          )}
        </div>
      )}
      {c.link && (
        <a className="veh-extlink" href={c.link} target="_blank" rel="noreferrer noopener">
          <ExternalLink size={16} aria-hidden /> Open the advert
        </a>
      )}
    </Card>
  );
}

export function ReplaceTab({ v, goTo }: { v: VehicleDetail; goTo: (tab: 'finance' | 'mileage') => void }) {
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<CandidateTarget | null>(null);
  const r = v.replacement;
  const hasPlan = r.targetDate !== null || r.budget !== null || r.notes !== '';

  return (
    <div className="veh-grid">
      <div className="veh-col">
        <Card>
          <div className="veh-cardhead">
            <h2>The plan</h2>
            <Button size="sm" icon={<Pencil size={16} />} onClick={() => setEditing(true)}>
              {hasPlan ? 'Edit' : 'Set a plan'}
            </Button>
          </div>
          {!hasPlan ? (
            <p className="veh-quiet">
              When do you expect to change {v.nickname}, and how much will you need? Set a rough date and a budget and Homewick works out what to put aside each month.{' '}
              {!v.finance && (
                <>
                  If it is on finance,{' '}
                  <button type="button" className="veh-linkbtn" onClick={() => goTo('finance')}>
                    add the details
                  </button>{' '}
                  and the date follows the end of the agreement.
                </>
              )}
            </p>
          ) : (
            <>
              <div className="veh-stats veh-stats--inline">
                <Stat
                  value={r.targetDate ? longDate(r.targetDate) : 'No date yet'}
                  label={r.dateFromFinance && v.finance ? `when the ${FINANCE_LABEL[v.finance.type]} ends` : 'replace it around'}
                  hint={r.monthsLeft !== null ? (r.monthsLeft <= 0 ? 'now' : `${r.monthsLeft} ${r.monthsLeft === 1 ? 'month' : 'months'} away`) : undefined}
                />
                {r.budget !== null && <Stat value={pounds(r.budget)} label="to find" hint={r.savedSoFar ? `${pounds(r.savedSoFar)} saved so far` : undefined} />}
                {r.monthlySaving !== null && r.stillToSave !== null && r.stillToSave > 0 && <Stat value={pounds(r.monthlySaving)} label="a month to put aside" hint={`${pounds(r.stillToSave)} still to save`} />}
                {r.stillToSave === 0 && r.budget !== null && <Stat value="All saved" label="nothing more to put aside" />}
              </div>
              {v.finance?.type === 'pcp' && v.finance.equity !== null && v.finance.equity > 0 && (
                <p className="veh-note veh-note--good">
                  On today’s valuation there could be about <strong>{pounds(v.finance.equity)}</strong> left in {v.nickname} after the final payment, which would count towards this.
                </p>
              )}
              {r.notes && <p className="veh-notes">{r.notes}</p>}
            </>
          )}
        </Card>

        <Card>
          <div className="veh-cardhead">
            <h2>What {v.nickname} costs now</h2>
            <Basis>Estimate</Basis>
          </div>
          <CostLines r={r.current} fuel={v.fuel} />
          <p className="veh-footnote">
            Based on {miles(r.current.annualMiles)} a year ({v.assumptions.annualMiles.label.toLowerCase()}). Tax and insurance come from the key dates; anything not known is left out of the total.
            {v.spending.entries > 0 ? ` What was actually spent in the last 12 months (${pounds(v.spending.total)} logged) is under Miles & costs.` : ''}
          </p>
        </Card>
      </div>

      <div className="veh-col">
        <section className="veh-section" aria-label="Shortlist">
          <SectionTitle
            action={
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setTarget({})}>
                Add a car
              </Button>
            }
          >
            Shortlist
          </SectionTitle>
          {v.candidates.length === 0 ? (
            <p className="veh-quiet">Cars you are thinking about. Add the price, range and running figures for each and Homewick compares what they would cost in a year with what {v.nickname} costs now.</p>
          ) : (
            v.candidates.map((c) => <CandidateCard key={c.id} c={c} onEdit={() => setTarget({ candidate: c })} />)
          )}
        </section>
      </div>

      <PlanEditor v={v} open={editing} onClose={() => setEditing(false)} />
      <CandidateEditor v={v} target={target} onClose={() => setTarget(null)} />
    </div>
  );
}
