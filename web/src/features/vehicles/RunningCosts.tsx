import { useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { VehicleAssumption, VehicleDetail } from '@hearth/shared';
import { Button, Card, Field, IconButton, SectionTitle, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct } from './api';
import { isDate, longDate, money, num, parseNum, pence2, plugsIn, rate, todayIso } from './format';
import { Basis, MoreOptions, NumField } from './parts';

/** A fill-up of petrol or diesel: what it cost (and, if known, how many litres). */
function AddFillUp({ v }: { v: VehicleDetail }) {
  const add = useAct(calls.addFuel);
  const [cost, setCost] = useState('');
  const [litres, setLitres] = useState('');
  const [date, setDate] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const c = parseNum(cost);
    const l = parseNum(litres);
    if (c === null || Number.isNaN(c) || c <= 0 || c > 1000) return setError('What it cost, in pounds, such as 62.40');
    if (Number.isNaN(l) || (l !== null && (l <= 0 || l > 500))) return setError('Litres, such as 45.2 (or leave it empty)');
    if (!isDate(date) || date > todayIso()) return setError('The date cannot be in the future');
    setError(null);
    add.mutate(
      { id: v.id, input: { cost: c, litres: l, date } },
      {
        onSuccess: () => {
          toast('Fill-up saved', 'success');
          setCost('');
          setLitres('');
          setDate(todayIso());
        },
        onError: (err) => setError(err instanceof Error ? err.message : 'Something went wrong'),
      },
    );
  };

  return (
    <form className="veh-form" onSubmit={submit} noValidate>
      <div className="veh-form__row veh-form__row--3">
        <NumField label="It cost" value={cost} onChange={setCost} before="£" placeholder="62.40" error={error} />
        <NumField label="Litres" value={litres} onChange={setLitres} after="litres" placeholder="Optional" />
        <Field label="Date">
          <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <div className="veh-savebar">
        <Button variant="primary" type="submit" icon={<Plus size={18} />} loading={add.isPending}>
          Add fill-up
        </Button>
      </div>
    </form>
  );
}

function Assumption({ label, a, show }: { label: string; a: VehicleAssumption | null; show: (n: number) => string }) {
  if (!a) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <strong className="tabular">{show(a.value)}</strong> <Basis>{a.label}</Basis>
      </dd>
    </div>
  );
}

/**
 * Running costs: what was actually spent (from the logs), kept apart from Hearth's estimates, and the
 * figures behind every estimate with where each came from. Petrol and diesel cars also get a fill-up log.
 */
export function RunningCosts({ v }: { v: VehicleDetail }) {
  const remove = useAct(calls.removeFuel);
  const [showAll, setShowAll] = useState(false);
  const s = v.spending;
  const a = v.assumptions;
  const burnsFuel = v.fuel !== 'electric';
  const fills = showAll ? v.fuelLog : v.fuelLog.slice(0, 5);

  const del = async (fuelId: string, label: string) => {
    if (!(await confirmDialog({ title: 'Delete this fill-up?', body: `${label}. You can put it back from Recently deleted.`, confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ id: v.id, fuelId }, { onSuccess: () => toast('Deleted'), onError: toastError });
  };

  return (
    <section className="veh-section" aria-label="Running costs">
      <SectionTitle>Running costs</SectionTitle>
      <Card>
        <div className="veh-cardhead">
          <h2>Actually spent</h2>
          <Basis>From what you have logged</Basis>
        </div>
        {s.entries === 0 ? (
          <p className="veh-quiet">Nothing logged in the last 12 months. {burnsFuel ? 'Add fill-ups below, ' : ''}{plugsIn(v.fuel) ? 'log charges on the Charging tab, ' : ''}and add services and repairs to the history to see what this car really costs.</p>
        ) : (
          <dl className="veh-assume">
            {s.fuel > 0 && (
              <div>
                <dt>Fuel</dt>
                <dd className="tabular">{money(s.fuel)}</dd>
              </div>
            )}
            {s.charging > 0 && (
              <div>
                <dt>Charging</dt>
                <dd className="tabular">{money(s.charging)}</dd>
              </div>
            )}
            {s.servicing > 0 && (
              <div>
                <dt>Services, MOTs and repairs</dt>
                <dd className="tabular">{money(s.servicing)}</dd>
              </div>
            )}
            <div>
              <dt>
                <strong>Total</strong>
              </dt>
              <dd className="tabular">
                <strong>{money(s.total)}</strong>
              </dd>
            </div>
          </dl>
        )}
        <p className="veh-footnote">
          {longDate(s.from)} to {longDate(s.to)}.{plugsIn(v.fuel) ? ' Home charges Homewick had to cost itself are left out here: they are estimates.' : ''}
        </p>
      </Card>

      <MoreOptions label="The figures behind the estimates">
        <p className="veh-footnote">Every estimate of what this car costs to run uses these. Change the car’s own figures with Edit at the top, or the household’s under Electricity for charging.</p>
        <dl className="veh-assume">
          <Assumption label="Miles a year" a={a.annualMiles} show={num} />
          <Assumption label="Efficiency" a={a.milesPerKwh} show={(n) => `${n} miles per kWh`} />
          <Assumption label="Fuel economy" a={a.mpg} show={(n) => `${n} mpg`} />
          <Assumption label="Home charger" a={a.chargerKw} show={(n) => `${n} kW`} />
          <Assumption label="Lost while charging" a={a.chargingLossPercent} show={(n) => `${n}%`} />
          <Assumption label="Electricity" a={a.electricityPence} show={(n) => `${rate(n)} a unit`} />
          <Assumption label={v.fuel === 'diesel' ? 'Diesel' : 'Petrol'} a={a.fuelPence} show={(n) => `${rate(n)} a litre`} />
        </dl>
      </MoreOptions>

      {burnsFuel && (
        <Card>
          <div className="veh-cardhead">
            <h2>Fill-ups</h2>
          </div>
          <AddFillUp v={v} />
          {v.fuelLog.length === 0 ? (
            <p className="veh-quiet">None logged yet. After a few, Money uses what you really spend on fuel instead of an estimate.</p>
          ) : (
            <ul className="veh-rows">
              {fills.map((f) => (
                <li key={f.id} className="veh-row veh-row--plain">
                  <span className="veh-row__text">
                    <strong className="tabular">{pence2(f.cost)}</strong>
                    <span>{[longDate(f.date), f.litres !== null ? `${f.litres} litres` : '', f.pencePerLitre !== null ? `${rate(f.pencePerLitre)} a litre` : '', f.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <IconButton label={`Delete the fill-up of ${longDate(f.date)}`} onClick={() => void del(f.id, `${pence2(f.cost)} on ${longDate(f.date)}`)}>
                    <Trash2 size={18} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          {v.fuelLog.length > 5 && (
            <Button variant="ghost" onClick={() => setShowAll((x) => !x)}>
              {showAll ? 'Show fewer' : `Show all ${v.fuelLog.length}`}
            </Button>
          )}
        </Card>
      )}
    </section>
  );
}
