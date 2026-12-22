import { useState, type FormEvent } from 'react';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import type { VehicleDetail } from '@homewick/shared';
import { PlusButton } from '../../lib/licence';
import { Button, Card, Field, IconButton, SectionTitle, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { ApiRequestError } from '../../lib/api';
import { calls, useAct } from './api';
import { isDate, longDate, miles, money, monthLabel, monthShort, num, parseNum, todayIso } from './format';
import { Bars, NumField, Stat, type Bar } from './parts';
import { RunningCosts } from './RunningCosts';

function QuickAdd({ v }: { v: VehicleDetail }) {
  const add = useAct(calls.addReading);
  const [text, setText] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = parseNum(text);
    if (n === null || Number.isNaN(n) || n < 0 || !Number.isInteger(n)) return setError('The number on the odometer, in whole miles');
    if (!isDate(date) || date > todayIso()) return setError('The date cannot be in the future');
    setError(null);
    const send = (confirmed: boolean) =>
      add.mutate(
        { id: v.id, input: { miles: n, date, note, ...(confirmed ? { confirmed } : {}) } },
        {
          onSuccess: () => {
            toast('Reading saved', 'success');
            setText('');
            setNote('');
            setDate(todayIso());
            setMore(false);
          },
          onError: async (err) => {
            // Far above the last reading: ask, as a lower one is.
            if (err instanceof ApiRequestError && err.code === 'check_reading') {
              if (await confirmDialog({ title: 'Is this right?', body: err.message, confirmLabel: 'The number is right', cancelLabel: 'Check it' })) send(true);
              return;
            }
            // The server explains a reading that goes backwards; show it by the box rather than as a passing message.
            setError(err instanceof Error ? err.message : 'Something went wrong');
          },
        },
      );
    send(false);
  };

  return (
    <Card>
      <form className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-quickadd">
          <NumField
            label="What does the odometer say?"
            value={text}
            onChange={setText}
            after="miles"
            decimal={false}
            placeholder={v.mileage.estimatedNow !== null ? `about ${num(v.mileage.estimatedNow)}` : '12345'}
            error={error}
          />
          <PlusButton feature="vehicles.manage" variant="primary" type="submit" icon={<Plus size={18} />} loading={add.isPending}>
            Add
          </PlusButton>
        </div>
        <button type="button" className="veh-toggle" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          <ChevronRight size={18} aria-hidden className={clsx(more && 'is-open')} /> A different day, or a note
        </button>
        {more && (
          <div className="veh-form__row">
            <Field label="Date">
              <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Note">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="After the trip to Cornwall" />
            </Field>
          </div>
        )}
      </form>
    </Card>
  );
}

export function MileageTab({ v }: { v: VehicleDetail }) {
  const remove = useAct(calls.removeReading);
  const [showAll, setShowAll] = useState(false);
  const readings = showAll ? v.odometer : v.odometer.slice(0, 6);
  const m = v.mileage;
  const allowance = v.finance?.mileage ?? null;

  const bars: Bar[] = m.months.map((month, i) => ({
    key: month.month,
    label: monthLabel(month.month),
    value: month.miles,
    readout: month.miles === null ? 'No readings' : miles(month.miles),
    strong: true,
    tick: i % 2 === (m.months.length - 1) % 2 ? monthShort(month.month) : undefined,
  }));
  const haveMonths = m.months.some((x) => x.miles !== null && x.miles > 0);
  const known = m.months.filter((x) => x.miles !== null);
  const total = known.reduce((sum, x) => sum + (x.miles ?? 0), 0);

  const del = async (readingId: string, label: string) => {
    if (!(await confirmDialog({ title: 'Delete this reading?', body: label, confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ id: v.id, readingId }, { onSuccess: () => toast('Deleted'), onError: toastError });
  };

  return (
    <div className="veh-grid">
      <div className="veh-col">
        <QuickAdd v={v} />

        {m.latest ? (
          <Card className="veh-stats">
            <Stat value={num(m.latest.miles)} label="miles on the clock" hint={`on ${longDate(m.latest.date)}`} />
            <Stat value={m.projectedAnnual !== null ? num(m.projectedAnnual) : '—'} label="miles a year" hint={m.projectedAnnual === null ? 'needs a second reading' : m.rough ? 'a rough figure so far' : 'at the rate you are driving'} />
            <Stat value={m.projectedAnnual !== null ? num(m.projectedAnnual / 12) : '—'} label="miles a month" hint="on average" />
          </Card>
        ) : (
          <p className="veh-quiet">
            No readings yet.
          </p>
        )}

        {haveMonths && (
          <Card>
            <div className="veh-cardhead">
              <h2>Miles each month</h2>
            </div>
            <Bars
              bars={bars}
              ariaLabel={`Miles driven in each of the last 12 months: ${known.map((x) => `${monthLabel(x.month)} ${x.miles}`).join(', ')}`}
              summary={
                <>
                  <strong>{miles(total)}</strong> <span>over the last {known.length} {known.length === 1 ? 'month' : 'months'} with readings</span>
                </>
              }
              topLabel={(max) => num(max)}
            />
          </Card>
        )}

        {allowance && v.finance && (
          <Card className="veh-allowance">
            <div className="veh-cardhead">
              <h2>Mileage allowance</h2>
            </div>
            <p>
              <strong>{miles(v.finance.annualMileage ?? 0)} a year</strong>, so {miles(allowance.allowedAtEnd)} by the end.
            </p>
            {allowance.projectedAtEnd === null ? (
              <p className="veh-quiet">Add two readings to track this.</p>
            ) : allowance.excessMiles ? (
              <p className="veh-note veh-note--warning">
                At this rate it will show about <strong>{miles(allowance.projectedAtEnd)}</strong> at the end: around {miles(allowance.excessMiles)} over
                {allowance.excessCharge !== null ? (
                  <>
                    , which could cost about <strong>{money(allowance.excessCharge)}</strong> if you hand the car back
                  </>
                ) : null}
                .
              </p>
            ) : (
              <p className="veh-note veh-note--good">
                At this rate it will show about <strong>{miles(allowance.projectedAtEnd)}</strong> at the end, with about {miles(allowance.allowedAtEnd - allowance.projectedAtEnd)} to spare.
              </p>
            )}
            {m.estimatedNow !== null && (
              <p className="veh-meta">
                By today the allowance would be {miles(allowance.allowedByNow)}; the car is at about {miles(m.estimatedNow)}.
              </p>
            )}
          </Card>
        )}
      </div>

      <div className="veh-col">
        <section className="veh-section" aria-label="Readings">
          <SectionTitle>Readings</SectionTitle>
          {v.odometer.length === 0 ? (
            <p className="veh-quiet">None yet.</p>
          ) : (
            <Card padded={false}>
              <ul className="veh-rows">
                {readings.map((r) => (
                  <li key={r.id} className="veh-row veh-row--plain">
                    <span className="veh-row__text">
                      <strong className="tabular">{miles(r.miles)}</strong>
                      <span>{[longDate(r.date), r.note].filter(Boolean).join(' · ')}</span>
                    </span>
                    <IconButton label={`Delete the reading of ${longDate(r.date)}`} onClick={() => void del(r.id, `${miles(r.miles)} on ${longDate(r.date)}`)}>
                      <Trash2 size={18} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {v.odometer.length > 6 && (
            <Button variant="ghost" onClick={() => setShowAll((x) => !x)}>
              {showAll ? 'Show fewer' : `Show all ${v.odometer.length}`}
            </Button>
          )}
          {m.years.length > 0 && (
            <dl className="veh-years">
              {m.years.map((y) => (
                <div key={y.year}>
                  <dt>{y.year}</dt>
                  <dd className="tabular">{miles(y.miles)}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <RunningCosts v={v} />
      </div>
    </div>
  );
}
