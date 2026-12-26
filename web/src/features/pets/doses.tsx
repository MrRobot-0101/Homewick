/**
 * Giving, correcting and striking off medicine doses. The server holds every rule (the vet's limits, one
 * record per scheduled dose, the double-tap guard) for everyone, grown-ups included; these screens explain
 * its answers and let a grown-up knowingly add an extra dose or put a record right, with a reason.
 */
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { format } from 'date-fns';
import { Pencil, Undo2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { ID, IsoDate, PetDose, PetDoseInput, PetMedication } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, Field, IconButton, MemberPicker, Modal, SegmentedControl, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useStepUp } from '../auth/StepUpDialog';
import { minutesAt } from '../display/time';
import { petsApi, usePetsAction } from './api';
import { dayLabel, dayOf, doseSlot, numberFrom, plusDays, quantityText, todayIso } from './format';
import { Pill, Who } from './parts';
import { pathId } from '../../lib/apiPath';

/** Minutes from now until "HH:mm" today at home (negative once it has passed). */
function minutesUntil(time: string, zone?: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m - minutesAt(Date.now(), zone);
}
/** "2 hours", "1½ hours", "75 minutes". */
const earlyText = (mins: number): string => (mins < 90 ? `${mins} minutes` : `${Math.round(mins / 30) / 2} hours`.replace('.5', '½'));

/**
 * A list left open since another day still shows that day's doses, and a tick there is recorded for that day at
 * the dose's time, so ask first. After "No", today's list is the place to tick a dose given now. True to go ahead.
 */
export async function confirmDoseDay(dose: { time?: string | null; date?: IsoDate; name: string; petName: string }, zone?: string): Promise<boolean> {
  const today = todayIso(zone);
  if (!dose.time || !dose.date || dose.date === today) return true;
  const yesterday = dose.date === plusDays(today, -1);
  return confirmDialog({
    title: 'This list is from another day',
    body: `Did ${dose.petName} have ${dose.name} ${yesterday ? 'yesterday' : `on ${dayLabel(dose.date)}`} at ${dose.time}? If you are giving it now, choose “No” and tick it on today’s list.`,
    confirmLabel: yesterday ? 'Yes, yesterday' : 'Yes, that day',
    cancelLabel: 'No',
  });
}

/** What the "Given" button needs to know about the dose. */
export interface GiveTarget {
  medicationId: ID;
  name: string;
  petName: string;
  /** The slot of a daily medicine. */
  time?: string | null;
  /** The day of that slot: an early tick is only queried for today's. */
  date?: string;
  unit: string;
  doseQuantity: number | null;
  /** The vet set a most-per-dose but no usual amount: ask how much. */
  askQuantity: boolean;
  /** On a wall display: who may give it (the step-up offers only them). */
  giverIds?: ID[];
}

/**
 * `give(target)` records a dose. On the wall display it asks who is giving it (PIN); when the dose has
 * already been given it says by whom, and a grown-up may knowingly record another (still within the limits).
 */
export function useGiveDose(): { give: (target: GiveTarget) => void | Promise<void>; busy: boolean; ui: ReactNode } {
  const { isAdult, isDisplay } = useAuth();
  const qc = useQueryClient();
  const stepUp = useStepUp();
  const zone = useSettings()?.timezone;
  const [asking, setAsking] = useState<GiveTarget | null>(null);
  const [busy, setBusy] = useState(false);

  const send = useCallback(
    async (target: GiveTarget, extra: PetDoseInput = {}): Promise<void> => {
      const body: PetDoseInput = { ...doseSlot(target), ...extra };
      setBusy(true);
      try {
        const done = await stepUp.run({ title: `Give ${target.petName} ${target.name}`, memberIds: target.giverIds }, (client) =>
          client.post<PetMedication>(`/api/pets/medications/${pathId(target.medicationId)}/given`, body),
        );
        if (done !== undefined) toast(`${target.name} marked as given`, 'success');
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === 'quantity_needed') {
          setAsking(target);
        } else if (err instanceof ApiRequestError && (err.code === 'already_given' || err.code === 'double_tap')) {
          // Somebody got there first. A grown-up on their own phone may still mean to record another dose.
          if (isAdult && !isDisplay && !extra.override) {
            const again = await confirmDialog({
              title: err.code === 'already_given' ? 'Already given' : 'Given a moment ago',
              body: `${err.message} Only record it if ${target.petName} really had an extra dose. The vet's limits still apply.`,
              confirmLabel: 'Record another dose',
              cancelLabel: 'Leave it',
            });
            if (again) {
              setBusy(false);
              await send(target, { ...extra, override: true });
              return;
            }
          } else {
            toast(err.message, 'info');
          }
        } else {
          toastError(err);
        }
      } finally {
        setBusy(false);
        void qc.invalidateQueries({ queryKey: ['pets'] });
      }
    },
    [stepUp, isAdult, isDisplay, qc],
  );

  const give = useCallback(
    async (target: GiveTarget) => {
      if (!(await confirmDoseDay(target, zone))) {
        void qc.invalidateQueries({ queryKey: ['pets'] });
        return;
      }
      // No limits from the vet to stop it, but an hour or more before the time is worth a gentle word.
      const early = target.time && target.date === todayIso() ? minutesUntil(target.time, zone) : 0;
      if (early >= 60) {
        const ok = await confirmDialog({
          title: `That's ${earlyText(early)} early`,
          body: `${target.petName}'s ${target.name} is due at ${target.time}. Give it now anyway?`,
          confirmLabel: 'Give it now',
          cancelLabel: 'Wait',
        });
        if (!ok) return;
      }
      if (target.askQuantity) setAsking(target);
      else void send(target);
    },
    [send, zone, qc],
  );

  const ui = (
    <>
      {asking && (
        <QuantitySheet
          target={asking}
          onClose={() => setAsking(null)}
          onGive={(quantity) => {
            const t = asking;
            setAsking(null);
            void send(t, { quantity });
          }}
        />
      )}
      {stepUp.dialog}
    </>
  );
  return { give, busy, ui };
}

function QuantitySheet({ target, onClose, onGive }: { target: GiveTarget; onClose: () => void; onGive: (quantity: number) => void }) {
  const [text, setText] = useState(target.doseQuantity !== null ? String(target.doseQuantity) : '');
  const [tried, setTried] = useState(false);
  const n = numberFrom(text);
  const error = n === null || n <= 0 ? 'Say how much was given' : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!error && n !== null) onGive(n);
  };
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={`How much ${target.name}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-qty-form">
            Given
          </Button>
        </>
      }
    >
      <form id="pets-qty-form" className="pets-form" onSubmit={submit} noValidate>
        <Field label={target.unit ? `Amount (${target.unit})` : 'Amount'} hint="As the vet said for this dose" error={tried ? error : undefined}>
          <TextInput inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        </Field>
      </form>
    </Modal>
  );
}

/* ───────────────────────────────── The log ───────────────────────────────── */

const STATUS_PILL: Record<PetDose['status'], { label: string; tone: 'quiet' | 'warning' } | null> = {
  given: null,
  voided: { label: 'Struck off', tone: 'warning' },
  corrected: { label: 'Corrected', tone: 'quiet' },
};

/** Who gave a dose: their name, "Former member" once they have left, or "Someone" (the wall display). */
export function DoseGiver({ givenBy, former }: { givenBy: ID | null; former: boolean }) {
  return <Who memberId={givenBy} fallback={former ? 'Former member' : 'Someone'} />;
}

/** The recent doses of a medicine, struck-off and corrected ones included (never deleted). */
export function DoseLog({ med, limit = 6 }: { med: PetMedication; limit?: number }) {
  const { me, isAdult } = useAuth();
  const clock = useTimeFormatter();
  const act = usePetsAction();
  const [fixing, setFixing] = useState<PetDose | null>(null);
  if (med.recentDoses.length === 0) return null;
  return (
    <>
      <ul className="pets-log" aria-label={`When ${med.name} was given`}>
        {med.recentDoses.slice(0, limit).map((d) => {
          const pill = STATUS_PILL[d.status];
          return (
            <li key={d.id} className={d.status !== 'given' ? 'pets-log__struck' : undefined}>
              <span>
                <span className="pets-log__what">
                  {dayLabel(d.date)} {clock(d.givenAt)} · <DoseGiver givenBy={d.givenBy} former={d.byFormerMember} />
                  {d.quantity !== null ? ` · ${quantityText(d.quantity, med.unit)}` : ''}
                  {d.note ? ` · ${d.note}` : ''}
                </span>{' '}
                {pill && <Pill tone={pill.tone}>{pill.label}</Pill>}
                {d.override && <Pill tone="warning">Extra dose</Pill>}
                {d.corrects && d.status === 'given' && <Pill tone="quiet">Corrected entry</Pill>}
                {d.correction && (
                  <span className="pets-log__why">
                    {d.correction.reason ? `“${d.correction.reason}” — ` : ''}
                    <Who memberId={d.correction.by} fallback="Former member" />, {dayLabel(dayOf(d.correction.at))} {clock(d.correction.at)}
                  </span>
                )}
              </span>
              {d.status === 'given' && isAdult && (
                <IconButton label="Correct or strike off this dose" size="sm" onClick={() => setFixing(d)}>
                  <Pencil size={15} />
                </IconButton>
              )}
              {d.status === 'given' && !isAdult && (d.canTakeBack ?? (d.givenBy !== null && d.givenBy === me?.id)) && (
                <IconButton label="Take this dose back" size="sm" onClick={() => act.mutate(() => petsApi.undoGiven(d.id))}>
                  <Undo2 size={15} />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
      {fixing && <DoseFixSheet dose={fixing} med={med} onClose={() => setFixing(null)} />}
    </>
  );
}

/** Grown-ups put a recorded dose right: correct who, when or how much — or strike it off — always with a reason. */
export function DoseFixSheet({ dose, med, onClose }: { dose: PetDose; med: PetMedication; onClose: () => void }) {
  const act = usePetsAction();
  const [mode, setMode] = useState<'correct' | 'void'>('correct');
  const [reason, setReason] = useState('');
  const [when, setWhen] = useState(format(new Date(dose.givenAt), "yyyy-MM-dd'T'HH:mm"));
  const [amount, setAmount] = useState(dose.quantity !== null ? String(dose.quantity) : '');
  const [giver, setGiver] = useState<ID | null>(dose.givenBy);
  const [tried, setTried] = useState(false);
  const n = numberFrom(amount);
  const errors = {
    reason: reason.trim() ? null : 'Say why',
    when: mode === 'correct' && (!when || Number.isNaN(Date.parse(when))) ? 'Pick when it was given' : null,
    amount: mode === 'correct' && amount.trim() && (n === null || n <= 0) ? 'A number, like 1 or 2.5' : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    if (mode === 'void') {
      act.mutate(() => petsApi.voidDose(dose.id, { reason: reason.trim() }), {
        onSuccess: () => {
          toast('Dose struck off', 'success');
          onClose();
        },
      });
      return;
    }
    act.mutate(
      () =>
        petsApi.correctDose(dose.id, {
          reason: reason.trim(),
          givenAt: new Date(when).toISOString(),
          quantity: amount.trim() ? n : null,
          ...(giver !== dose.givenBy ? { memberId: giver } : {}),
        }),
      {
        onSuccess: () => {
          toast('Dose corrected', 'success');
          onClose();
        },
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${med.name}: ${dayLabel(dose.date)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={mode === 'void' ? 'danger' : 'primary'} type="submit" form="pets-fix-form" loading={act.isPending}>
            {mode === 'void' ? 'Strike it off' : 'Save correction'}
          </Button>
        </>
      }
    >
      <form id="pets-fix-form" className="pets-form" onSubmit={submit} noValidate>
        <SegmentedControl
          options={[
            { value: 'correct', label: 'Correct it' },
            { value: 'void', label: 'It wasn’t given' },
          ]}
          value={mode}
          onChange={setMode}
        />
        <p className="pets-hint">
          {mode === 'void'
            ? 'It stops counting, stock goes back up, and it stays on the log struck off.'
            : 'The original stays on the log. The vet’s limits still apply.'}
        </p>
        {mode === 'correct' && (
          <>
            <div className="pets-form__row">
              <Field label="Given at" error={tried ? errors.when : undefined}>
                <TextInput type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
              </Field>
              <Field label={med.unit ? `Amount (${med.unit})` : 'Amount'} hint="Leave empty if not known" error={tried ? errors.amount : undefined}>
                <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
            </div>
            <div className="pets-fieldset">
              <span className="h-field__label">Given by</span>
              <MemberPicker value={giver} onChange={setGiver} />
            </div>
          </>
        )}
        <Field label="Reason" error={tried ? errors.reason : undefined}>
          <TextArea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={mode === 'void' ? 'Ticked by mistake' : 'Ticked late — it was given at 8'} />
        </Field>
      </form>
    </Modal>
  );
}
