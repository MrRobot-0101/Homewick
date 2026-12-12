import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import clsx from 'clsx';
import type { ID, Medicine, MedicineInput, MedicineSchedule } from '@hearth/shared';
import { Button, Field, IconButton, Modal, Select, Switch, TextArea, TextInput, confirmDialog } from '../../ui';
import { numberFrom, todayIso } from '../pets/format';
import { medicinesApi, useMedicinesAction } from './api';

const SCHEDULES: { value: MedicineSchedule; label: string }[] = [
  { value: 'daily', label: 'At set times' },
  { value: 'as-needed', label: 'Only when needed' },
];
/** Monday first, as people read a week; stored as 0 = Sunday … 6 = Saturday. */
const WEEK: { day: number; short: string; long: string }[] = [
  { day: 1, short: 'Mon', long: 'Monday' },
  { day: 2, short: 'Tue', long: 'Tuesday' },
  { day: 3, short: 'Wed', long: 'Wednesday' },
  { day: 4, short: 'Thu', long: 'Thursday' },
  { day: 5, short: 'Fri', long: 'Friday' },
  { day: 6, short: 'Sat', long: 'Saturday' },
  { day: 0, short: 'Sun', long: 'Sunday' },
];

/** Add or change a medicine. Everything comes from the label or the prescription: Homewick suggests nothing. */
export function MedicineEditor({ memberId, whose, med, onClose }: { memberId: ID; whose: string; med?: Medicine; onClose: () => void }) {
  const act = useMedicinesAction();
  const text = (n: number | null | undefined) => (n !== null && n !== undefined ? String(n) : '');
  const [name, setName] = useState(med?.name ?? '');
  const [strength, setStrength] = useState(med?.strength ?? '');
  const [dose, setDose] = useState(med?.dose ?? '');
  const [instructions, setInstructions] = useState(med?.instructions ?? '');
  const [prescriber, setPrescriber] = useState(med?.prescriber ?? '');
  const [schedule, setSchedule] = useState<MedicineSchedule>(med?.schedule ?? 'daily');
  const [times, setTimes] = useState<string[]>(med?.times.length ? med.times : ['']);
  const [weekdays, setWeekdays] = useState<number[]>(med?.weekdays ?? []);
  const [minHours, setMinHours] = useState(text(med?.minHoursBetween));
  const [maxPer24h, setMaxPer24h] = useState(text(med?.maxPer24h));
  const [startDate, setStartDate] = useState(med?.startDate ?? todayIso());
  const [endDate, setEndDate] = useState(med?.endDate ?? '');
  const [stock, setStock] = useState(text(med?.stock));
  const [lowStockAt, setLowStockAt] = useState(text(med?.lowStockAt));
  const [active, setActive] = useState(med?.active ?? true);
  const [more, setMore] = useState(Boolean(med && (med.stock !== null || med.prescriber)));
  const [tried, setTried] = useState(false);

  const hoursN = numberFrom(minHours);
  const maxN = numberFrom(maxPer24h);
  const stockN = numberFrom(stock);
  const lowN = numberFrom(lowStockAt);
  const whole = (n: number | null, min: number, max: number) => n !== null && Number.isInteger(n) && n >= min && n <= max;
  const filledTimes = times.filter(Boolean);
  const errors = {
    name: name.trim() ? null : 'Say what it is called, as on the label',
    times:
      schedule === 'daily' && (times.some((t) => !/^\d\d:\d\d$/.test(t)) || new Set(filledTimes).size !== filledTimes.length)
        ? 'Pick a time for each dose, from the label or the prescription (each time once)'
        : null,
    start: startDate ? null : 'Pick a date',
    end: endDate && endDate < startDate ? 'The last day cannot be before the first' : null,
    hours: minHours.trim() && (hoursN === null || hoursN < 0.25 || hoursN > 168) ? 'Hours, like 4 or 0.5' : null,
    max: maxPer24h.trim() && !whole(maxN, 1, 48) ? 'A whole number, like 4' : null,
    stock: stock.trim() && !whole(stockN, 0, 100000) ? 'A whole number' : null,
    low: lowStockAt.trim() && !whole(lowN, 0, 100000) ? 'A whole number' : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) {
      if (errors.stock || errors.low) setMore(true);
      return;
    }
    const input: MedicineInput = {
      name: name.trim(),
      strength: strength.trim(),
      dose: dose.trim(),
      instructions: instructions.trim(),
      prescriber: prescriber.trim(),
      schedule,
      times: schedule === 'daily' ? [...times].sort() : [],
      weekdays: schedule === 'daily' && weekdays.length < 7 ? [...weekdays].sort() : [],
      minHoursBetween: schedule === 'as-needed' && minHours.trim() ? hoursN : null,
      maxPer24h: schedule === 'as-needed' && maxPer24h.trim() ? maxN : null,
      startDate,
      endDate: endDate || null,
      stock: stock.trim() ? stockN : null,
      lowStockAt: lowStockAt.trim() ? lowN : null,
      active,
    };
    act.mutate(() => (med ? medicinesApi.update(med.id, input) : medicinesApi.create(memberId, input)), { onSuccess: onClose });
  };

  const remove = async () => {
    if (!med) return;
    const ok = await confirmDialog({
      title: `Delete ${med.name}?`,
      body: 'It goes to Recently deleted with its log, and can be put back from there for a while. To keep it here, pause it instead.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) act.mutate(() => medicinesApi.remove(med.id), { onSuccess: onClose });
  };

  const toggleDay = (d: number) => setWeekdays(weekdays.includes(d) ? weekdays.filter((x) => x !== d) : [...weekdays, d]);

  return (
    <Modal
      open
      onClose={onClose}
      title={med ? `Edit ${med.name}` : `Add to ${whose} medicines`}
      footer={
        <>
          {med && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="meds-editor-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="meds-editor-form" className="pets-form" onSubmit={submit} noValidate>
        <p className="pets-hint">Copy everything from the label or the prescription. Homewick keeps track; it doesn&rsquo;t give medical advice and never suggests a dose.</p>
        <Field label="Medicine" error={tried ? errors.name : undefined}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus={!med} />
        </Field>
        <div className="pets-form__row">
          <Field label="Strength or form" hint="“10 mg tablet”">
            <TextInput value={strength} onChange={(e) => setStrength(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Dose" hint="“1 tablet”, as the label says">
            <TextInput value={dose} onChange={(e) => setDose(e.target.value)} maxLength={80} />
          </Field>
        </div>
        <Field label="When is it taken?">
          <Select value={schedule} onChange={(e) => setSchedule(e.target.value as MedicineSchedule)}>
            {SCHEDULES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>

        {schedule === 'daily' && (
          <>
            <div className="pets-fieldset">
              <span className="h-field__label">Times of day</span>
              {times.map((t, i) => (
                <div key={i} className="pets-inline">
                  <TextInput type="time" aria-label={`Dose ${i + 1} time`} value={t} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
                  {times.length > 1 && (
                    <IconButton label={`Remove dose ${i + 1} time`} onClick={() => setTimes(times.filter((_, j) => j !== i))}>
                      <X size={18} />
                    </IconButton>
                  )}
                </div>
              ))}
              {tried && errors.times && <span className="h-field__error">{errors.times}</span>}
              {times.length < 8 && (
                <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={() => setTimes([...times, ''])}>
                  Another time
                </Button>
              )}
            </div>
            <div className="pets-fieldset" role="group" aria-labelledby="meds-days-label">
              <span className="h-field__label" id="meds-days-label">
                Which days?
              </span>
              <div className="meds-days">
                {WEEK.map((d) => (
                  <button
                    key={d.day}
                    type="button"
                    className={clsx('h-chip h-chip--clickable', weekdays.includes(d.day) && 'is-selected')}
                    aria-pressed={weekdays.includes(d.day)}
                    aria-label={d.long}
                    onClick={() => toggleDay(d.day)}
                  >
                    {d.short}
                  </button>
                ))}
              </div>
              <span className="h-field__hint">{weekdays.length === 0 || weekdays.length === 7 ? 'None picked: every day' : 'Only on the days picked'}</span>
            </div>
          </>
        )}

        {schedule === 'as-needed' && (
          <>
            <h3 className="pets-form__head">Limits from the label</h3>
            <p className="pets-hint">These apply to everyone. Leave a box empty if the label doesn&rsquo;t say.</p>
            <div className="pets-form__row">
              <Field label="Hours between doses" hint="At least" error={tried ? errors.hours : undefined}>
                <TextInput inputMode="decimal" value={minHours} onChange={(e) => setMinHours(e.target.value)} />
              </Field>
              <Field label="Most in 24 hours" hint="Doses" error={tried ? errors.max : undefined}>
                <TextInput inputMode="numeric" value={maxPer24h} onChange={(e) => setMaxPer24h(e.target.value)} />
              </Field>
            </div>
          </>
        )}

        <div className="pets-form__row">
          <Field label="First day" error={tried ? errors.start : undefined}>
            <TextInput type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
          <Field label="Last day" hint="Empty if it carries on" error={tried ? errors.end : undefined}>
            <TextInput type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>

        <Field label="Instructions" hint="Optional">
          <TextArea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="With food" maxLength={500} />
        </Field>

        {!more ? (
          <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
            Stock and prescriber
          </Button>
        ) : (
          <>
            <div className="pets-form__row">
              <Field label="How many doses left?" hint="Counts down as doses are taken" error={tried ? errors.stock : undefined}>
                <TextInput inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value)} />
              </Field>
              <Field label="Say it’s running low at" error={tried ? errors.low : undefined}>
                <TextInput inputMode="numeric" value={lowStockAt} onChange={(e) => setLowStockAt(e.target.value)} />
              </Field>
            </div>
            <Field label="Prescriber or pharmacy" hint="Optional">
              <TextInput value={prescriber} onChange={(e) => setPrescriber(e.target.value)} maxLength={200} placeholder="Dr Patel, High Street Pharmacy" />
            </Field>
          </>
        )}
        {med && <Switch checked={active} onChange={setActive} label="Currently taken" description="Switch off to pause it and its reminders" />}
      </form>
    </Modal>
  );
}
