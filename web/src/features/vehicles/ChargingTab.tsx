import { useEffect, useState, type FormEvent } from 'react';
import { useFeature } from '../../lib/licence';
import { ApiRequestError } from '../../lib/api';
import { Link } from 'react-router-dom';
import { ChevronRight, Plus, Zap } from 'lucide-react';
import type { ChargeEntry, ChargePlan, VehicleDetail } from '@hearth/shared';
import { Button, Card, Field, Modal, SectionTitle, SegmentedControl, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct, useChargingSetup, usePlan, usePrices } from './api';
import { BatteryCard } from './BatteryCard';
import { dateLabel, duration, isDate, monthLabel, num, parseNum, pence2, rate, str, todayIso } from './format';
import { NumField, Stat } from './parts';
import { PriceChart, pricesVary } from './PriceChart';

const isClock = (text: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

/** Tonight's plan, with the three numbers behind it open to "what if". */
function PlanCard({ v }: { v: VehicleDetail }) {
  const save = useAct(calls.update);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(String(v.targetPercent));
  const [readyBy, setReadyBy] = useState(v.readyBy);
  useEffect(() => setTo(String(v.targetPercent)), [v.targetPercent]);
  useEffect(() => setReadyBy(v.readyBy), [v.readyBy]);

  const fromN = parseNum(from);
  const toN = parseNum(to);
  const fromOk = fromN === null || (!Number.isNaN(fromN) && fromN >= 0 && fromN <= 100);
  const toOk = toN !== null && !Number.isNaN(toN) && toN >= 1 && toN <= 100;
  const readyOk = isClock(readyBy);
  const valid = fromOk && toOk && readyOk;
  const changed = from !== '' || toN !== v.targetPercent || readyBy !== v.readyBy;
  const ev = useFeature('vehicles.evCharging').access === 'full';
  const query = usePlan(v.id, { current: fromN, target: toN, readyBy }, ev && valid && changed);
  const plan: ChargePlan | null = valid && changed ? (query.data ?? v.tonight) : v.tonight;
  const setup = useChargingSetup(plan?.status === 'no-prices').data;
  if (!plan) return null;
  // The overnight rate is in but not the daytime one: ask only for what is missing.
  const onlyDaytimeMissing = plan.status === 'no-prices' && setup?.mode === 'overnight' && setup.offPeakRate !== null && setup.effectiveStandardRate === null;

  if (plan.status === 'not-plug-in') {
    return (
      <Card>
        <div className="veh-cardhead">
          <h2>Charging plan</h2>
        </div>
        <p className="veh-quiet">Add the battery size in the car’s details to plan charging.</p>
      </Card>
    );
  }

  const usualChanged = valid && (toN !== v.targetPercent || readyBy !== v.readyBy);
  const w = plan.window;

  return (
    <Card className="veh-plan">
      <div className="veh-cardhead">
        <h2>{from === '' ? 'Tonight' : 'What if'}</h2>
      </div>
      <p className="veh-plan__headline">{plan.headline}</p>
      {plan.detail && !onlyDaytimeMissing && <p className="veh-meta">{plan.detail}</p>}
      {/* Advice is only as good as the battery level it starts from. */}
      {plan.readingNote && <p className={plan.reading === 'stale' || plan.reading === 'missing' ? 'veh-note veh-note--warning' : 'veh-footnote'}>{plan.readingNote}</p>}

      {plan.status === 'no-prices' && (
        <Link to="/vehicles/charging" className="veh-entry veh-entry--todo">
          <span className="veh-entry__icon">
            <Zap size={20} aria-hidden />
          </span>
          <span className="veh-entry__text">
            <strong>{onlyDaytimeMissing ? 'Add your daytime price too' : 'Tell Homewick what you pay for electricity'}</strong>
            <span>{onlyDaytimeMissing ? `Homewick has your overnight rate (${rate(setup!.offPeakRate!)} a unit).` : 'Then it can cost a charge and find the cheapest time'}</span>
          </span>
          <ChevronRight size={18} aria-hidden className="veh-card__go" />
        </Link>
      )}

      {w && (
        <div className="veh-stats veh-stats--inline">
          <Stat value={`${w.startLabel}–${w.endLabel}`} label={plan.flatRate ? 'if you start now' : 'cheapest time'} hint={`${duration(plan.hours)} on the charger`} />
          {w.cost < -0.005 ? (
            // Half-hourly prices can dip below zero: then the supplier pays you to charge.
            <Stat value={pence2(-w.cost)} label="paid to you for the charge" hint={`${plan.energyKwh} kWh, with you paid about ${rate(Math.abs(Math.round(w.averageRate * 10) / 10))} a unit`} />
          ) : (
            <Stat value={pence2(Math.max(0, w.cost))} label="for the charge" hint={`${plan.energyKwh} kWh at about ${rate(Math.round(w.averageRate * 10) / 10)} a unit`} />
          )}
          {!plan.flatRate && plan.saving !== null && plan.costNow !== null && plan.saving >= 0.01 && <Stat value={pence2(plan.saving)} label="less than charging now" hint={`${pence2(plan.costNow)} if you started now`} />}
        </div>
      )}
      {plan.finishesLate && <p className="veh-note veh-note--warning">Even starting now it will not quite be done by {readyBy} — it will carry on a little past that.</p>}
      {plan.pricesEstimated && <p className="veh-footnote">Part of this uses today’s prices until tomorrow’s are out.</p>}

      <form className="veh-whatif" onSubmit={(e) => e.preventDefault()} noValidate>
        <NumField
          label="From"
          value={from}
          onChange={setFrom}
          after="%"
          decimal={false}
          placeholder={plan.status === 'typical' || v.battery?.percent == null ? '30' : String(Math.round(v.battery.percent))}
          error={fromOk ? null : '0 to 100'}
        />
        <NumField label="Up to" value={to} onChange={setTo} after="%" decimal={false} error={toOk ? null : '1 to 100'} />
        <Field label="Ready by" error={readyOk ? null : 'A time'}>
          <TextInput type="time" value={readyBy} onChange={(e) => setReadyBy(e.target.value)} />
        </Field>
      </form>
      <div className="veh-row-actions">
        {changed && (
          <Button
            variant="ghost"
            onClick={() => {
              setFrom('');
              setTo(String(v.targetPercent));
              setReadyBy(v.readyBy);
            }}
          >
            Back to tonight
          </Button>
        )}
        {usualChanged && (
          <Button
            loading={save.isPending}
            onClick={() => save.mutate({ id: v.id, patch: { targetPercent: toN!, readyBy } }, { onSuccess: () => toast(`From now on: ${toN}% by ${readyBy}`, 'success'), onError: toastError })}
          >
            Make {toN}% by {readyBy} the usual
          </Button>
        )}
      </div>
      <p className="veh-footnote">
        {plan.status === 'typical' && from === '' ? 'The battery level is not known, so this is a typical top-up from 30%.' : 'Change the numbers to try something different.'}
      </p>
    </Card>
  );
}

type ChargeTarget = { entry?: ChargeEntry };

function ChargeEditor({ v, target, onClose }: { v: VehicleDetail; target: ChargeTarget | null; onClose: () => void }) {
  const add = useAct(calls.addCharge);
  const update = useAct(calls.updateCharge);
  const remove = useAct(calls.removeCharge);
  const entry = target?.entry;
  const [kwh, setKwh] = useState('');
  const [cost, setCost] = useState('');
  const [location, setLocation] = useState<'home' | 'public'>('home');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!target) return;
    setKwh(str(entry?.kwh));
    setCost(entry && !entry.costEstimated ? str(entry.cost) : '');
    setLocation(entry?.location ?? 'home');
    setDate(entry?.date ?? todayIso());
    setNote(entry?.note ?? '');
    setShowErrors(false);
  }, [target, entry]);

  if (!target) return null;
  const kwhN = parseNum(kwh);
  const costN = parseNum(cost);
  const errors = {
    kwh: kwhN === null || Number.isNaN(kwhN) || kwhN <= 0 || kwhN > 500 ? 'The units (kWh) the charger says went in' : null,
    cost: Number.isNaN(costN) || (costN !== null && costN < 0) ? 'An amount in pounds' : null,
    date: !isDate(date) || date > todayIso() ? 'A date up to today' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);
  const homeRate = v.charging?.homeRate ?? null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const send = (confirmed: boolean) => {
      const input = { kwh: kwhN!, cost: costN, location, date, note, ...(confirmed ? { confirmed } : {}) };
      const done = {
        onSuccess: () => (toast('Saved', 'success'), onClose()),
        onError: async (err: unknown) => {
          // More than the battery holds: ask "is this right?" rather than saving it quietly.
          if (err instanceof ApiRequestError && err.code === 'check_charge') {
            if (await confirmDialog({ title: 'Is this right?', body: err.message, confirmLabel: 'The number is right', cancelLabel: 'Check it' })) send(true);
            return;
          }
          toastError(err);
        },
      };
      if (entry) update.mutate({ id: v.id, chargeId: entry.id, patch: input }, done);
      else add.mutate({ id: v.id, input }, done);
    };
    send(false);
  };
  const del = async () => {
    if (!entry) return;
    if (!(await confirmDialog({ title: 'Delete this charge?', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ id: v.id, chargeId: entry.id }, { onSuccess: () => (toast('Deleted'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={entry ? 'Charge' : 'Log a charge'}
      footer={
        <>
          {entry && (
            <Button variant="ghost" className="veh-danger" onClick={() => void del()}>
              Delete
            </Button>
          )}
          <span className="veh-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-charge" loading={add.isPending || update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-charge" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-fieldset">
          <span className="h-field__label">Where?</span>
          <SegmentedControl
            options={[
              { value: 'home', label: 'At home' },
              { value: 'public', label: 'Public charger' },
            ]}
            value={location}
            onChange={setLocation}
          />
        </div>
        <div className="veh-form__row">
          <NumField label="Energy added" value={kwh} onChange={setKwh} after="kWh" placeholder="32" error={err('kwh')} />
          <NumField
            label="Cost"
            value={cost}
            onChange={setCost}
            before="£"
            error={err('cost')}
            hint={location === 'home' ? (homeRate !== null ? `Leave empty and Homewick uses your home rate (${rate(homeRate)} a unit).` : 'Optional') : 'What the charger took'}
          />
        </div>
        <div className="veh-form__row">
          <Field label="Date" error={err('date')}>
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Note">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Services on the M5" />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

function ChargeLog({ v }: { v: VehicleDetail }) {
  const [target, setTarget] = useState<ChargeTarget | null>(null);
  const [showAll, setShowAll] = useState(false);
  const months = v.charging?.months ?? [];
  const shown = showAll ? v.charges : v.charges.slice(0, 6);
  return (
    <section className="veh-section" aria-label="Charging log">
      <SectionTitle
        action={
          <Button size="sm" icon={<Plus size={16} />} onClick={() => setTarget({})}>
            Log a charge
          </Button>
        }
      >
        Charging log
      </SectionTitle>
      {v.charges.length === 0 ? (
        <p className="veh-quiet">Nothing logged yet.</p>
      ) : (
        <>
          {months.length > 0 && (
            <Card padded={false}>
              <table className="veh-table">
                <thead>
                  <tr>
                    <th scope="col">Month</th>
                    <th scope="col">Charges</th>
                    <th scope="col">kWh</th>
                    <th scope="col">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {months.slice(0, 6).map((m) => (
                    <tr key={m.month}>
                      <th scope="row">{monthLabel(m.month)}</th>
                      <td>{m.sessions}</td>
                      <td>{num(m.kwh)}</td>
                      <td>
                        {pence2(m.cost)}
                        {m.publicCost > 0 && <small> · {pence2(m.publicCost)} public</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <Card padded={false}>
            <ul className="veh-rows">
              {shown.map((c) => (
                <li key={c.id} className="veh-row">
                  <button type="button" className="veh-row__main" onClick={() => setTarget({ entry: c })}>
                    <span className="veh-row__text">
                      <strong>
                        {c.kwh} kWh{c.cost !== null ? ` · ${c.costEstimated ? 'about ' : ''}${pence2(c.cost)}` : ''}
                      </strong>
                      <span>{[dateLabel(c.date), c.location === 'home' ? 'At home' : 'Public charger', c.note].filter(Boolean).join(' · ')}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden className="veh-card__go" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          {v.charges.length > 6 && (
            <Button variant="ghost" onClick={() => setShowAll((s) => !s)}>
              {showAll ? 'Show fewer' : `Show all ${v.charges.length}`}
            </Button>
          )}
        </>
      )}
      <ChargeEditor v={v} target={target} onClose={() => setTarget(null)} />
    </section>
  );
}

export function ChargingTab({ v }: { v: VehicleDetail }) {
  const setup = useChargingSetup().data;
  const prices = usePrices(setup?.ready ?? false).data;
  const c = v.charging;
  const window = v.tonight?.window ?? null;

  return (
    <div className="veh-grid">
      <div className="veh-col">
        <PlanCard v={v} />
        {setup?.ready && prices && pricesVary(prices) && (
          <Card>
            <div className="veh-cardhead">
              <h2>Electricity prices</h2>
            </div>
            <PriceChart slots={prices} window={window} />
            <p className="veh-footnote">
              The next 24 hours, half hour by half hour{window ? '. The coloured bars are tonight’s planned charge' : ''}.
              {prices.some((p) => p.estimated) ? ' Paler bars are stand-ins until the real prices are published.' : ''}
            </p>
          </Card>
        )}
        <BatteryCard v={v} />
      </div>

      <div className="veh-col">
        {c && (c.costPerMile !== null || c.averageMonthlyHomeCost !== null) && (
          <Card>
            <div className="veh-cardhead">
              <h2>What it costs to run</h2>
            </div>
            <div className="veh-stats veh-stats--inline">
              {c.costPerMile !== null && <Stat value={`${rate(Math.round(c.costPerMile * 10) / 10)}`} label="a mile" hint={c.homeRate !== null ? `charging at home at ${rate(c.homeRate)} a unit` : undefined} />}
              {c.weeklyCost !== null && <Stat value={pence2(c.weeklyCost)} label="a typical week" hint={`${num(c.weeklyMiles)} miles`} />}
              {c.averageMonthlyHomeCost !== null && <Stat value={pence2(c.averageMonthlyHomeCost)} label="a month at home" hint={c.averageFromLog ? 'averaged from your charging log' : 'estimated from your mileage'} />}
            </div>
          </Card>
        )}
        <ChargeLog v={v} />
        <Link to="/vehicles/charging" className="veh-entry">
          <span className="veh-entry__icon">
            <Zap size={20} aria-hidden />
          </span>
          <span className="veh-entry__text">
            <strong>Electricity for charging</strong>
            <span>What you pay, cheaper overnight hours, and the evening reminder</span>
          </span>
          <ChevronRight size={18} aria-hidden className="veh-card__go" />
        </Link>
      </div>
    </div>
  );
}
