import { useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, ShieldCheck, X } from 'lucide-react';
import { format } from 'date-fns';
import type { ID, PetMedSchedule, PetMedication, PetMedicationInput, PetProfile } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings, useTimeFormatter } from '../../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, MemberPicker, Modal, SectionTitle, Select, Switch, TextArea, TextInput, confirmDialog } from '../../../ui';
import { petsApi, usePetsAction } from '../api';
import { NO_LIMITS_TEXT, dayLabel, daysFromToday, limitsText, numberFrom, quantityText, relativeDays, scheduleLabel, shortDate, todayIso } from '../format';
import { DoseLog, useGiveDose } from '../doses';
import { Pill, Who, type Tone } from '../parts';
import { DoseRow } from '../TodayBoard';

const STATUS: Record<PetMedication['status'], { label: string; tone: Tone }> = {
  active: { label: 'Current', tone: 'good' },
  upcoming: { label: 'Not started', tone: 'quiet' },
  finished: { label: 'Finished', tone: 'quiet' },
  paused: { label: 'Paused', tone: 'quiet' },
};

export function MedicationSection({ profile }: { profile: PetProfile }) {
  const { isAdult, me } = useAuth();
  const { pet, medications, dosesToday } = profile;
  const [editing, setEditing] = useState<PetMedication | 'new' | null>(null);
  const current = medications.filter((m) => m.status === 'active' || m.status === 'upcoming');
  const canGive = isAdult || (!!me && pet.childrenCan.medicateIds.includes(me.id));
  const past = medications.filter((m) => m.status === 'finished' || m.status === 'paused');

  if (medications.length === 0) {
    return (
      <>
        <EmptyState
          icon="💊"
          title={`No medicine for ${pet.name}`}
          body={
            isAdult
              ? "Add tablets with their times, or flea and worming treatments that come round every month or so, with the limits from your vet's instructions. Homewick reminds whoever gives them, stops a dose being given twice, and keeps a log."
              : 'Nothing to give at the moment.'
          }
          action={
            isAdult ? (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
                Add a medicine or treatment
              </Button>
            ) : undefined
          }
        />
        {editing && <MedEditor petId={pet.id} petName={pet.name} onClose={() => setEditing(null)} />}
      </>
    );
  }

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <SectionTitle>Today</SectionTitle>
        <Card>
          {dosesToday.length ? (
            <ul className="pets-rows">
              {dosesToday.map((d) => (
                <DoseRow key={`${d.medicationId}:${d.date}:${d.time ?? ''}`} dose={d} showPet={false} />
              ))}
            </ul>
          ) : (
            <p className="pets-quiet">Nothing to give today.</p>
          )}
        </Card>
        {!canGive && <p className="pets-hint">Only grown-ups, and children they have named, can tick medicine as given for {pet.name}.</p>}
      </div>
      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
                Add
              </Button>
            ) : undefined
          }
        >
          Medicines and treatments
        </SectionTitle>
        {current.map((m) => (
          <MedCard key={m.id} med={m} petName={pet.name} canGive={canGive} onEdit={isAdult ? () => setEditing(m) : undefined} />
        ))}
        {current.length === 0 && <p className="pets-quiet">Nothing current.</p>}
        {past.length > 0 && (
          <>
            <SectionTitle>Finished or paused</SectionTitle>
            {past.map((m) => (
              <MedCard key={m.id} med={m} petName={pet.name} canGive={false} onEdit={isAdult ? () => setEditing(m) : undefined} />
            ))}
          </>
        )}
      </div>
      {editing && <MedEditor petId={pet.id} petName={pet.name} med={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function MedCard({ med, petName, canGive, onEdit }: { med: PetMedication; petName: string; canGive: boolean; onEdit?: () => void }) {
  const tf = useSettings()?.timeFormat;
  const clock = useTimeFormatter();
  const giveDose = useGiveDose();
  const status = STATUS[med.status];
  const dated = med.schedule === 'every-n-days' || med.schedule === 'monthly';
  const overdue = dated && med.dueInDays !== null && med.dueInDays < 0;
  const course = med.endDate ? `${shortDate(med.startDate)} – ${shortDate(med.endDate)}` : med.status === 'upcoming' ? `Starts ${dayLabel(med.startDate)}` : null;
  const limits = limitsText(med);
  const usual = med.doseQuantity !== null ? quantityText(med.doseQuantity, med.unit) : '';
  const nextDay = med.nextAllowedAt ? format(new Date(med.nextAllowedAt), 'yyyy-MM-dd') : null;

  return (
    <Card className="pets-med">
      <div className="pets-med__head">
        <div className="pets-med__titles">
          <strong>{med.name}</strong>
          <span className="muted">{[med.dose || usual, scheduleLabel(med, tf)].filter(Boolean).join(' · ')}</span>
        </div>
        <Pill tone={status.tone}>{status.label}</Pill>
        {onEdit && (
          <IconButton label={`Edit ${med.name}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
        )}
      </div>
      {med.instructions && <p className="pets-prose">{med.instructions}</p>}
      <p className={limits ? 'pets-limits' : 'pets-limits pets-limits--none'}>
        <ShieldCheck size={16} aria-hidden /> <span>{limits ?? NO_LIMITS_TEXT}</span>
      </p>
      <div className="pets-med__facts">
        {dated && med.nextDue && (
          <span>
            Next due <strong>{dayLabel(med.nextDue)}</strong> <Pill tone={overdue ? 'danger' : med.dueInDays! <= 3 ? 'warning' : 'quiet'}>{relativeDays(med.dueInDays!)}</Pill>
          </span>
        )}
        {med.nextAllowedAt && nextDay && (
          <span>
            <Pill tone="warning">
              Next dose allowed from {daysFromToday(nextDay) === 0 ? '' : `${dayLabel(nextDay)} `}
              {clock(med.nextAllowedAt)}
            </Pill>
          </span>
        )}
        {course && <span>{course}</span>}
        {med.giverId && (
          <span>
            Usually given by <Who memberId={med.giverId} />
          </span>
        )}
        {med.stock !== null && (
          <span>
            {med.stock} left {med.lowStock && <Pill tone="warning">Time to reorder</Pill>}
          </span>
        )}
      </div>
      {canGive && med.status === 'active' && med.schedule !== 'daily' && (
        <Button
          icon={<Check size={18} />}
          loading={giveDose.busy}
          onClick={() =>
            giveDose.give({ medicationId: med.id, name: med.name, petName, unit: med.unit, doseQuantity: med.doseQuantity, askQuantity: med.maxPerDose !== null && med.doseQuantity === null })
          }
        >
          {med.schedule === 'as-needed' ? 'Given just now' : 'Given today'}
        </Button>
      )}
      <DoseLog med={med} />
      {giveDose.ui}
    </Card>
  );
}

const SCHEDULES: { value: PetMedSchedule; label: string }[] = [
  { value: 'daily', label: 'Every day, at set times' },
  { value: 'every-n-days', label: 'Every few days' },
  { value: 'monthly', label: 'Every month or more (flea, worming)' },
  { value: 'as-needed', label: 'Only when needed' },
];

function MedEditor({ petId, petName, med, onClose }: { petId: ID; petName: string; med?: PetMedication; onClose: () => void }) {
  const act = usePetsAction();
  const text = (n: number | null | undefined) => (n !== null && n !== undefined ? String(n) : '');
  const [name, setName] = useState(med?.name ?? '');
  const [dose, setDose] = useState(med?.dose ?? '');
  const [instructions, setInstructions] = useState(med?.instructions ?? '');
  const [schedule, setSchedule] = useState<PetMedSchedule>(med?.schedule ?? 'daily');
  // No times, intervals or amounts of Hearth's own: everything comes from the vet's instructions.
  const [times, setTimes] = useState<string[]>(med?.times.length ? med.times : ['']);
  const [intervalDays, setIntervalDays] = useState(text(med?.intervalDays));
  const [intervalMonths, setIntervalMonths] = useState(text(med?.intervalMonths));
  const [startDate, setStartDate] = useState(med?.startDate ?? todayIso());
  const [endDate, setEndDate] = useState(med?.endDate ?? '');
  const [giverId, setGiverId] = useState<ID | null>(med?.giverId ?? null);
  const [stock, setStock] = useState(text(med?.stock));
  const [lowStockAt, setLowStockAt] = useState(text(med?.lowStockAt));
  const [unit, setUnit] = useState(med?.unit ?? '');
  const [doseQuantity, setDoseQuantity] = useState(text(med?.doseQuantity));
  const [maxPerDose, setMaxPerDose] = useState(text(med?.maxPerDose));
  const [minHours, setMinHours] = useState(text(med?.minHoursBetween));
  const [maxDoses, setMaxDoses] = useState(text(med?.maxDoses));
  const [maxDosesHours, setMaxDosesHours] = useState(text(med?.maxDosesHours));
  const [active, setActive] = useState(med?.active ?? true);
  const [more, setMore] = useState(Boolean(med && (med.stock !== null || med.giverId)));
  const [tried, setTried] = useState(false);

  const days = numberFrom(intervalDays);
  const stockN = numberFrom(stock);
  const lowN = numberFrom(lowStockAt);
  const qtyN = numberFrom(doseQuantity);
  const perDoseN = numberFrom(maxPerDose);
  const hoursN = numberFrom(minHours);
  const maxN = numberFrom(maxDoses);
  const windowN = numberFrom(maxDosesHours);
  const whole = (n: number | null, min: number, max: number) => n !== null && Number.isInteger(n) && n >= min && n <= max;
  const positive = (t: string, n: number | null) => !t.trim() || (n !== null && n > 0 && n <= 10000);
  const errors = {
    name: name.trim() ? null : 'Say what it is called',
    times: schedule === 'daily' && times.some((t) => !/^\d\d:\d\d$/.test(t)) ? 'Pick a time for each dose, as the vet said' : null,
    days: schedule === 'every-n-days' && !whole(days, 1, 730) ? 'A whole number of days, from 1' : null,
    months: schedule === 'monthly' && !intervalMonths ? 'Choose how often' : null,
    start: startDate ? null : 'Pick a date',
    end: endDate && endDate < startDate ? 'The last day cannot be before the first' : null,
    stock: stock.trim() && !whole(stockN, 0, 100000) ? 'A whole number' : null,
    low: lowStockAt.trim() && !whole(lowN, 0, 100000) ? 'A whole number' : null,
    qty: !positive(doseQuantity, qtyN) ? 'A number, like 1 or 2.5' : null,
    perDose: !positive(maxPerDose, perDoseN) ? 'A number, like 1 or 2.5' : qtyN !== null && perDoseN !== null && qtyN > perDoseN ? 'Less than the usual amount' : null,
    hours: minHours.trim() && (hoursN === null || hoursN < 0.25 || hoursN > 168) ? 'Hours, like 4 or 0.5' : null,
    window:
      (maxDoses.trim() || maxDosesHours.trim()) && !(whole(maxN, 1, 48) && windowN !== null && windowN >= 1 && windowN <= 720)
        ? 'Fill in both: how many doses, in how many hours'
        : null,
  };
  const noLimits = !minHours.trim() && !maxDoses.trim() && !maxPerDose.trim();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) {
      if (errors.stock || errors.low) setMore(true);
      return;
    }
    const input: PetMedicationInput = {
      name: name.trim(),
      dose: dose.trim(),
      instructions: instructions.trim(),
      schedule,
      times: schedule === 'daily' ? times : [],
      intervalDays: schedule === 'every-n-days' ? days : null,
      intervalMonths: schedule === 'monthly' ? Number(intervalMonths) : null,
      startDate,
      endDate: endDate || null,
      giverId,
      stock: stock.trim() ? stockN : null,
      lowStockAt: lowStockAt.trim() ? lowN : null,
      unit: unit.trim(),
      doseQuantity: doseQuantity.trim() ? qtyN : null,
      maxPerDose: maxPerDose.trim() ? perDoseN : null,
      minHoursBetween: minHours.trim() ? hoursN : null,
      maxDoses: maxDoses.trim() ? maxN : null,
      maxDosesHours: maxDoses.trim() ? windowN : null,
      active,
    };
    act.mutate(() => (med ? petsApi.updateMedication(med.id, input) : petsApi.createMedication(petId, input)), { onSuccess: onClose });
  };
  const remove = async () => {
    if (!med) return;
    if (
      !(await confirmDialog({
        title: `Delete ${med.name}?`,
        body: 'It goes to Recently deleted with its log, and can be put back from there for a while. To keep it here, pause it instead.',
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    act.mutate(() => petsApi.deleteMedication(med.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={med ? `Edit ${med.name}` : `Medicine for ${petName}`}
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
          <Button variant="primary" type="submit" form="pets-med-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-med-form" className="pets-form" onSubmit={submit} noValidate>
        <p className="pets-hint">Copy everything from the vet&rsquo;s instructions or the label. Homewick never suggests a dose.</p>
        <div className="pets-form__row">
          <Field label="Medicine or treatment" error={tried ? errors.name : undefined}>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus={!med} />
          </Field>
          <Field label="Dose, in words" hint="As the label says">
            <TextInput value={dose} onChange={(e) => setDose(e.target.value)} maxLength={80} />
          </Field>
        </div>
        <Field label="How often?">
          <Select value={schedule} onChange={(e) => setSchedule(e.target.value as PetMedSchedule)}>
            {SCHEDULES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>

        {schedule === 'daily' && (
          <div className="pets-fieldset">
            <span className="h-field__label">Times of day</span>
            {times.map((t, i) => (
              <div key={i} className="pets-inline">
                <TextInput type="time" aria-label={`Dose ${i + 1} time`} value={t} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
                {times.length > 1 && (
                  <IconButton label="Remove this time" onClick={() => setTimes(times.filter((_, j) => j !== i))}>
                    <X size={18} />
                  </IconButton>
                )}
              </div>
            ))}
            {tried && errors.times && <span className="h-field__error">{errors.times}</span>}
            {times.length < 6 && (
              <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={() => setTimes([...times, ''])}>
                Another time
              </Button>
            )}
          </div>
        )}
        {schedule === 'every-n-days' && (
          <Field label="Every how many days?" error={tried ? errors.days : undefined}>
            <TextInput inputMode="numeric" value={intervalDays} onChange={(e) => setIntervalDays(e.target.value)} />
          </Field>
        )}
        {schedule === 'monthly' && (
          <Field label="How often?" hint="The next one is counted from the day it was last given" error={tried ? errors.months : undefined}>
            <Select value={intervalMonths} onChange={(e) => setIntervalMonths(e.target.value)}>
              <option value="">Choose…</option>
              {[1, 2, 3, 4, 6, 12].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? 'Every month' : n === 12 ? 'Once a year' : `Every ${n} months`}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {schedule !== 'as-needed' && (
          <div className="pets-form__row">
            <Field label={schedule === 'daily' ? 'First day' : 'First one due'} error={tried ? errors.start : undefined}>
              <TextInput type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="Last day" hint="Leave empty if it carries on" error={tried ? errors.end : undefined}>
              <TextInput type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
          </div>
        )}

        <h3 className="pets-form__head">Limits from the vet</h3>
        <p className="pets-hint">These apply to everyone, grown-ups too. Leave a box empty if the vet didn&rsquo;t say.</p>
        <div className="pets-form__row">
          <Field label="Counted in" hint="tablet, ml, pipette…">
            <TextInput value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={30} />
          </Field>
          <Field label="Usual amount a dose" error={tried ? errors.qty : undefined}>
            <TextInput inputMode="decimal" value={doseQuantity} onChange={(e) => setDoseQuantity(e.target.value)} />
          </Field>
        </div>
        <div className="pets-form__row">
          <Field label="Most in one dose" error={tried ? errors.perDose : undefined}>
            <TextInput inputMode="decimal" value={maxPerDose} onChange={(e) => setMaxPerDose(e.target.value)} />
          </Field>
          <Field label="Hours between doses" hint="At least" error={tried ? errors.hours : undefined}>
            <TextInput inputMode="decimal" value={minHours} onChange={(e) => setMinHours(e.target.value)} />
          </Field>
        </div>
        <div className="pets-fieldset">
          <span className="h-field__label">At most</span>
          <div className="pets-inline pets-inline--words">
            <TextInput inputMode="numeric" aria-label="How many doses at most" value={maxDoses} onChange={(e) => setMaxDoses(e.target.value)} />
            <span>doses in</span>
            <TextInput inputMode="decimal" aria-label="In how many hours" value={maxDosesHours} onChange={(e) => setMaxDosesHours(e.target.value)} />
            <span>hours</span>
          </div>
          {tried && errors.window && <span className="h-field__error">{errors.window}</span>}
        </div>
        {noLimits && <p className="pets-limits pets-limits--none">{NO_LIMITS_TEXT} Homewick will still stop the same dose being ticked twice.</p>}

        <Field label="Instructions">
          <TextArea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="With food. Hide it in a bit of cheese." maxLength={500} />
        </Field>

        {!more ? (
          <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
            More options
          </Button>
        ) : (
          <>
            <div className="pets-fieldset">
              <span className="h-field__label">Who usually gives it?</span>
              <MemberPicker value={giverId} onChange={setGiverId} />
              <span className="h-field__hint">They get the reminders. Nobody picked = all the grown-ups.</span>
            </div>
            <div className="pets-form__row">
              <Field label="How many left?" hint="Counts down as doses are ticked" error={tried ? errors.stock : undefined}>
                <TextInput inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value)} />
              </Field>
              <Field label="Remind to reorder at" error={tried ? errors.low : undefined}>
                <TextInput inputMode="numeric" value={lowStockAt} onChange={(e) => setLowStockAt(e.target.value)} />
              </Field>
            </div>
          </>
        )}
        {med && <Switch checked={active} onChange={setActive} label="Currently being given" description="Switch off to pause it and its reminders" />}
      </form>
    </Modal>
  );
}
