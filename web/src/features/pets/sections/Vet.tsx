import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CalendarPlus, CalendarX, Pencil, Phone, Plus } from 'lucide-react';
import type { ID, PetAppointment, PetAppointmentInput, PetProfile, PetRecord, PetRecordInput, PetRecordKind } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Card, Field, IconButton, Modal, SectionTitle, SegmentedControl, Switch, TextArea, TextInput, confirmDialog, toast } from '../../../ui';
import { AttachmentCount, Attachments } from '../../attachments/Attachments';
import { petsApi, usePetsAction } from '../api';
import { RECORD_KINDS, dayLabel, daysFromToday, numberFrom, pounds, relativeDays, timeLabel, todayIso } from '../format';
import { Pill } from '../parts';

export function VetSection({ profile }: { profile: PetProfile }) {
  const { isAdult, isDisplay } = useAuth();
  const tf = useSettings()?.timeFormat;
  const qc = useQueryClient();
  const act = usePetsAction();
  const { pet, appointments, records } = profile;
  const [appt, setAppt] = useState<{ appointment?: PetAppointment; outcome?: boolean; followUpOf?: PetAppointment } | null>(null);
  const [record, setRecord] = useState<PetRecord | 'new' | null>(null);
  const [params, setParams] = useSearchParams();

  // The follow-up reminder links here with ?book=<visit>: open the booking straight away.
  const book = params.get('book');
  useEffect(() => {
    if (!book) return;
    const earlier = appointments.find((a) => a.id === book);
    if (isAdult && earlier && !earlier.followUpBookedAs) setAppt({ followUpOf: earlier });
    setParams((p) => (p.delete('book'), p), { replace: true });
  }, [book, appointments, isAdult, setParams]);

  const today = todayIso();
  const upcoming = appointments.filter((a) => !a.done && a.date >= today);
  const unanswered = appointments.filter((a) => !a.done && a.date < today);
  const history = appointments.filter((a) => a.done);

  // The server makes the event (in the household's time zone) and keeps it in step from then on.
  const addToCalendar = (a: PetAppointment) =>
    act.mutate(() => petsApi.addToCalendar(a.id), {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ['events'] });
        toast(`Added to the calendar for ${dayLabel(a.date)}`, 'success');
      },
    });
  const takeOffCalendar = (a: PetAppointment) =>
    act.mutate(() => petsApi.removeFromCalendar(a.id), {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ['events'] });
        toast('Taken off the calendar');
      },
    });

  const apptRow = (a: PetAppointment, kind: 'upcoming' | 'unanswered' | 'history') => {
    const days = daysFromToday(a.date);
    // A follow-up still to book (the server says which visit, if any, answers it).
    const needsFollowUp = a.done && a.followUpDate !== null && a.followUpBookedAs === null && daysFromToday(a.followUpDate) >= -14;
    return (
      <li key={a.id} className="pets-entry">
        <div className="pets-entry__head">
          <span className="pets-entry__icon">🩺</span>
          <div className="pets-entry__text">
            <strong>{a.reason || 'Vet appointment'}</strong>
            <span className="muted">
              {dayLabel(a.date)}
              {a.time ? ` at ${timeLabel(a.time, tf)}` : ''}
              {a.vet ? ` · ${a.vet}` : ''}
            </span>
          </div>
          {kind === 'upcoming' && <Pill tone={days <= 1 ? 'accent' : days <= 7 ? 'warning' : 'quiet'}>{relativeDays(days)}</Pill>}
          {!isDisplay && <AttachmentCount ownerType="pets.appointment" ownerId={a.id} />}
          {isAdult && (
            <IconButton label="Edit appointment" onClick={() => setAppt({ appointment: a })}>
              <Pencil size={18} />
            </IconButton>
          )}
        </div>
        {a.notes && <p className="pets-prose">{a.notes}</p>}
        {a.done && (a.outcome || a.cost !== null || a.followUpDate) && (
          <dl className="pets-entry__facts">
            {a.outcome && (
              <div>
                <dt>How it went</dt>
                <dd className="pets-prose">{a.outcome}</dd>
              </div>
            )}
            {a.cost !== null && (
              <div>
                <dt>Cost</dt>
                <dd>{pounds(a.cost)}</dd>
              </div>
            )}
            {a.followUpDate && (
              <div>
                <dt>Follow-up</dt>
                <dd>
                  {dayLabel(a.followUpDate)} ({a.followUpBookedAs ? 'booked' : relativeDays(daysFromToday(a.followUpDate))})
                </dd>
              </div>
            )}
          </dl>
        )}
        {isAdult && (kind !== 'history' || needsFollowUp) && (
          <div className="pets-entry__actions">
            {kind === 'unanswered' && (
              <Button variant="primary" size="sm" onClick={() => setAppt({ appointment: a, outcome: true })}>
                How did it go?
              </Button>
            )}
            {needsFollowUp && (
              <Button variant="primary" size="sm" icon={<CalendarPlus size={16} />} onClick={() => setAppt({ followUpOf: a })}>
                Book the follow-up
              </Button>
            )}
            {kind === 'upcoming' &&
              (a.eventId ? (
                <>
                  <span className="pets-incal">
                    <CalendarCheck size={16} aria-hidden /> In the calendar
                  </span>
                  <Button size="sm" variant="ghost" icon={<CalendarX size={16} />} loading={act.isPending} onClick={() => takeOffCalendar(a)}>
                    Take off the calendar
                  </Button>
                </>
              ) : (
                <Button size="sm" icon={<CalendarPlus size={16} />} loading={act.isPending} onClick={() => addToCalendar(a)}>
                  Add to calendar
                </Button>
              ))}
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setAppt({})}>
                Add appointment
              </Button>
            ) : undefined
          }
        >
          Appointments
        </SectionTitle>
        {pet.vet.phone && (
          <a href={`tel:${pet.vet.phone.replace(/[^\d+]/g, '')}`} className="pets-callvet">
            <Phone size={18} aria-hidden />
            <span>
              <strong>Call {pet.vet.name || 'the vet'}</strong>
              <span>{pet.vet.phone}</span>
            </span>
          </a>
        )}
        {appointments.length === 0 ? (
          <Card>
            <p className="pets-quiet">
              No vet visits yet. {isAdult ? 'Add the next appointment and Homewick reminds everyone the day before and on the day.' : 'A grown-up can add the next appointment.'}
            </p>
          </Card>
        ) : (
          <>
            {unanswered.length > 0 && (
              <Card padded={false}>
                <ul className="pets-entries">{unanswered.map((a) => apptRow(a, 'unanswered'))}</ul>
              </Card>
            )}
            {upcoming.length > 0 ? (
              <Card padded={false}>
                <ul className="pets-entries">{upcoming.map((a) => apptRow(a, 'upcoming'))}</ul>
              </Card>
            ) : (
              unanswered.length === 0 && (
                <Card>
                  <p className="pets-quiet">Nothing booked.</p>
                </Card>
              )
            )}
            {history.length > 0 && (
              <>
                <SectionTitle>Past visits</SectionTitle>
                <Card padded={false}>
                  <ul className="pets-entries">{history.map((a) => apptRow(a, 'history'))}</ul>
                </Card>
              </>
            )}
          </>
        )}
      </div>

      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setRecord('new')}>
                Add record
              </Button>
            ) : undefined
          }
        >
          Vaccinations and treatments
        </SectionTitle>
        {records.length === 0 ? (
          <Card>
            <p className="pets-quiet">
              No records yet. {isAdult ? 'Add each vaccination with the date the next one is due — reminders go out 30 and 7 days before, and on the day. You can attach the certificate too.' : ''}
            </p>
          </Card>
        ) : (
          <Card padded={false}>
            <ul className="pets-entries">
              {records.map((r) => (
                <li key={r.id} className="pets-entry">
                  <div className="pets-entry__head">
                    <span className="pets-entry__icon">{RECORD_KINDS.find((k) => k.value === r.kind)?.emoji}</span>
                    <div className="pets-entry__text">
                      <strong>{r.name}</strong>
                      <span className="muted">
                        Given {dayLabel(r.dateGiven)}
                        {r.vet ? ` · ${r.vet}` : ''}
                        {r.batch ? ` · batch ${r.batch}` : ''}
                      </span>
                    </div>
                    {!isDisplay && <AttachmentCount ownerType="pets.record" ownerId={r.id} />}
                    {isAdult && (
                      <IconButton label={`Edit ${r.name}`} onClick={() => setRecord(r)}>
                        <Pencil size={18} />
                      </IconButton>
                    )}
                  </div>
                  {r.nextDue && !r.superseded && (
                    <p className="pets-entry__line">
                      Next due {dayLabel(r.nextDue)}
                      {r.dueInDays !== null && <Pill tone={r.dueInDays < 0 ? 'danger' : r.dueInDays <= 30 ? 'warning' : 'good'}>{r.dueInDays < 0 ? `Due ${relativeDays(r.dueInDays)}` : relativeDays(r.dueInDays)}</Pill>}
                    </p>
                  )}
                  {r.notes && <p className="pets-prose">{r.notes}</p>}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      {appt && <AppointmentEditor petId={pet.id} petName={pet.name} defaultVet={pet.vet.name} appointment={appt.appointment} outcome={appt.outcome} followUpOf={appt.followUpOf} onClose={() => setAppt(null)} />}
      {record && <RecordEditor petId={pet.id} petName={pet.name} defaultVet={pet.vet.name} record={record === 'new' ? undefined : record} onClose={() => setRecord(null)} />}
    </div>
  );
}

function AppointmentEditor({
  petId,
  petName,
  defaultVet,
  appointment: a,
  outcome: askOutcome,
  followUpOf,
  onClose,
}: {
  petId: ID;
  petName: string;
  defaultVet: string;
  appointment?: PetAppointment;
  outcome?: boolean;
  /** Booking the follow-up of this earlier visit. */
  followUpOf?: PetAppointment;
  onClose: () => void;
}) {
  const act = usePetsAction();
  const [date, setDate] = useState(a?.date ?? followUpOf?.followUpDate ?? '');
  const [time, setTime] = useState(a?.time ?? '');
  const [reason, setReason] = useState(a?.reason ?? (followUpOf ? (followUpOf.reason ? `Follow-up: ${followUpOf.reason}` : 'Follow-up') : ''));
  const [vet, setVet] = useState(a?.vet ?? followUpOf?.vet ?? defaultVet);
  const [notes, setNotes] = useState(a?.notes ?? '');
  const [done, setDone] = useState(Boolean(askOutcome) || (a?.done ?? false));
  const [outcome, setOutcome] = useState(a?.outcome ?? '');
  const [cost, setCost] = useState(a?.cost !== null && a?.cost !== undefined ? String(a.cost) : '');
  const [followUp, setFollowUp] = useState(a?.followUpDate ?? '');
  const [tried, setTried] = useState(false);

  const costN = numberFrom(cost);
  const errors = {
    date: date ? null : 'Pick a date',
    cost: cost.trim() && (costN === null || costN < 0) ? 'An amount in pounds, like 45 or 45.50' : null,
    followUp: followUp && date && followUp <= date ? 'The follow-up should be after this visit' : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: PetAppointmentInput = {
      date,
      time: time || null,
      reason: reason.trim(),
      vet: vet.trim(),
      notes: notes.trim(),
      done,
      outcome: done ? outcome.trim() : '',
      cost: done && cost.trim() ? costN : null,
      followUpDate: done && followUp ? followUp : null,
      ...(followUpOf ? { followUpOf: followUpOf.id } : {}),
    };
    // A visit on the calendar is moved (or taken off, when deleted) by the server.
    act.mutate(() => (a ? petsApi.updateAppointment(a.id, input) : petsApi.createAppointment(petId, input)), {
      onSuccess: () => (toast(a ? 'Saved' : followUpOf ? 'Follow-up booked' : 'Appointment added', 'success'), onClose()),
    });
  };
  const remove = async () => {
    if (!a) return;
    if (!(await confirmDialog({ title: 'Delete this appointment?', body: a.eventId ? 'It comes off the calendar too.' : undefined, confirmLabel: 'Delete', danger: true }))) return;
    act.mutate(() => petsApi.deleteAppointment(a.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={askOutcome ? 'How did it go?' : a ? 'Edit appointment' : followUpOf ? `Book ${petName}'s follow-up` : `Vet appointment for ${petName}`}
      footer={
        <>
          {a && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-appt-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-appt-form" className="pets-form" onSubmit={submit} noValidate>
        {followUpOf && (
          <p className="pets-hint">
            The follow-up after {followUpOf.reason ? `“${followUpOf.reason}”` : 'the visit'} on {dayLabel(followUpOf.date)}. Once it is booked, the reminder to book it stops.
          </p>
        )}
        {!askOutcome && (
          <>
            <div className="pets-form__row">
              <Field label="Date" error={tried ? errors.date : undefined}>
                <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} autoFocus={!a} />
              </Field>
              <Field label="Time" hint="Optional">
                <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </Field>
            </div>
            <Field label="What for?">
              <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Annual booster" maxLength={200} />
            </Field>
            <Field label="Vet">
              <TextInput value={vet} onChange={(e) => setVet(e.target.value)} placeholder="e.g. the practice name" maxLength={120} />
            </Field>
            <Field label="Notes" hint="Things to ask, what to bring">
              <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
            </Field>
            {a && <Switch checked={done} onChange={setDone} label="This visit has happened" description="Then you can note how it went" />}
          </>
        )}
        {done && (
          <>
            <Field label="How it went">
              <TextArea value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="All fine. Keep an eye on the left ear." maxLength={2000} autoFocus={Boolean(askOutcome)} />
            </Field>
            <div className="pets-form__row">
              <Field label="Cost (£)" error={tried ? errors.cost : undefined}>
                <TextInput inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="45.00" />
              </Field>
              <Field label="Follow-up due" hint="Homewick reminds you to book it" error={tried ? errors.followUp : undefined}>
                <TextInput type="date" value={followUp} min={date || undefined} onChange={(e) => setFollowUp(e.target.value)} />
              </Field>
            </div>
          </>
        )}
      </form>
      {/* Outside the form: the file sheet has its own form, and a submit there must not save this one. */}
      {a && <Attachments ownerType="pets.appointment" ownerId={a.id} title="Invoice and paperwork" compact labels={['Invoice', 'Discharge notes', 'Prescription']} />}
    </Modal>
  );
}

function RecordEditor({ petId, petName, defaultVet, record: r, onClose }: { petId: ID; petName: string; defaultVet: string; record?: PetRecord; onClose: () => void }) {
  const act = usePetsAction();
  const [kind, setKind] = useState<PetRecordKind>(r?.kind ?? 'vaccination');
  const [name, setName] = useState(r?.name ?? '');
  const [dateGiven, setDateGiven] = useState(r?.dateGiven ?? todayIso());
  const [nextDue, setNextDue] = useState(r?.nextDue ?? '');
  const [vet, setVet] = useState(r?.vet ?? defaultVet);
  const [batch, setBatch] = useState(r?.batch ?? '');
  const [notes, setNotes] = useState(r?.notes ?? '');
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState<PetRecord | undefined>(r);

  const errors = {
    name: name.trim() ? null : 'Say what was given',
    dateGiven: dateGiven ? null : 'Pick a date',
    nextDue: nextDue && dateGiven && nextDue < dateGiven ? 'This cannot be before the date it was given' : null,
  };
  const inAYear = () => {
    if (!dateGiven) return;
    const [y, m, d] = dateGiven.split('-');
    setNextDue(`${Number(y) + 1}-${m}-${m === '02' && d === '29' ? '28' : d}`);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: PetRecordInput = { kind, name: name.trim(), dateGiven, nextDue: nextDue || null, vet: vet.trim(), batch: batch.trim(), notes: notes.trim() };
    if (saved) {
      act.mutate(() => petsApi.updateRecord(saved.id, input), { onSuccess: onClose });
    } else {
      // Stay open after the first save so the certificate can be attached straight away.
      act.mutate(() => petsApi.createRecord(petId, input), { onSuccess: (rec) => (toast('Saved — you can add the certificate now', 'success'), setSaved(rec)) });
    }
  };
  const remove = async () => {
    if (!saved) return;
    if (!(await confirmDialog({ title: `Delete ${saved.name}?`, body: 'Any certificate attached to it goes too.', confirmLabel: 'Delete', danger: true }))) return;
    act.mutate(() => petsApi.deleteRecord(saved.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={r ? `Edit ${r.name}` : `Record for ${petName}`}
      footer={
        <>
          {saved && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {saved && !r ? 'Done' : 'Cancel'}
          </Button>
          <Button variant="primary" type="submit" form="pets-record-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-record-form" className="pets-form" onSubmit={submit} noValidate>
        <div className="pets-fieldset">
          <SegmentedControl size="sm" value={kind} onChange={setKind} options={RECORD_KINDS.map((k) => ({ value: k.value, label: k.label }))} />
        </div>
        <Field label="What was given?" error={tried ? errors.name : undefined}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'vaccination' ? 'Annual booster' : 'Worming tablet'} maxLength={120} autoFocus={!r} />
        </Field>
        <div className="pets-form__row">
          <Field label="Date given" error={tried ? errors.dateGiven : undefined}>
            <TextInput type="date" value={dateGiven} max={todayIso()} onChange={(e) => setDateGiven(e.target.value)} />
          </Field>
          <Field label="Next due" hint="Reminders 30 and 7 days before, and on the day" error={tried ? errors.nextDue : undefined}>
            <TextInput type="date" value={nextDue} min={dateGiven || undefined} onChange={(e) => setNextDue(e.target.value)} />
          </Field>
        </div>
        {!nextDue && (
          <Button size="sm" variant="ghost" onClick={inAYear}>
            Next one due in a year
          </Button>
        )}
        <div className="pets-form__row">
          <Field label="Vet">
            <TextInput value={vet} onChange={(e) => setVet(e.target.value)} maxLength={120} />
          </Field>
          <Field label="Batch number">
            <TextInput value={batch} onChange={(e) => setBatch(e.target.value)} maxLength={80} />
          </Field>
        </div>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
      </form>
      <Attachments ownerType="pets.record" ownerId={saved?.id ?? null} title="Certificate" compact accept="image/*,application/pdf" labels={['Vaccination card', 'Certificate']} />
    </Modal>
  );
}
