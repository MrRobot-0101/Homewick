/**
 * Logging a dose: one tap for "taken now", a small sheet for "earlier today", "skipped" and a note. The server
 * holds every rule (one log per scheduled dose, the gap and the most in 24 hours from the label, the double-tap
 * guard); these screens explain its answers and let the person themself or a grown-up carer knowingly log past
 * a limit, with a reason that stays on the record.
 */
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import type { ID, IsoDate, Medicine, MedicineLog, MedicineLogInput, MedicineSchedule } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Check, Undo2 } from 'lucide-react';
import { Button, Field, Modal, SegmentedControl, Select, TextArea, TextInput, toast } from '../../ui';
import { homeInstant, homeWall } from '../calendar/homeTime';
import { timeLabel } from '../pets/format';
import { medicinesApi, useMedicinesAction } from './api';

/** What the "Taken" button needs to know about the dose. */
export interface LogTarget {
  medicineId: ID;
  name: string;
  /** Whose it is, for the sheets' words: "your" or "Sam’s". */
  whose: string;
  schedule: MedicineSchedule;
  /** The scheduled "HH:mm" of a daily dose. */
  time?: string | null;
  /** The day of the list it was tapped on. */
  date?: IsoDate;
  /** The viewer may log past the as-needed limits (with a reason). */
  canOverride: boolean;
  /** For a daily medicine with no `time` given: its times and logs, so the sheet can ask which dose. */
  doses?: Pick<Medicine, 'times' | 'recentLogs'>;
}

/** The times still to be ticked off today, and the one to start on: the first that is due with nothing logged. */
export function doseChoices(med: Pick<Medicine, 'times' | 'recentLogs'>, today: string, now: string): { times: string[]; first: string } {
  const logs = med.recentLogs.filter((l) => l.date === today && l.status !== 'undone');
  const open = med.times.filter((t) => !logs.some((l) => l.time === t && l.status === 'taken'));
  const times = open.length ? open : med.times;
  const untouched = times.filter((t) => !logs.some((l) => l.time === t));
  return { times, first: untouched.find((t) => t <= now) ?? untouched[0] ?? times[0] ?? '' };
}

/** What is sent to log a dose. A scheduled one says which day's list it was on, and is logged while that is still today. */
export function logBody(target: Pick<LogTarget, 'schedule' | 'time' | 'date'>, extra: MedicineLogInput = {}): MedicineLogInput {
  return { ...(target.time ? { time: target.time } : {}), ...(target.schedule === 'daily' && target.date ? { date: target.date } : {}), ...extra };
}

/** "HH:mm" today on the clock at home, as an instant. When the clocks go back and it has passed twice, the later one. */
export function takenInstant(time: string, now: number, zone?: string): Date {
  const { ms, change } = homeInstant({ day: homeWall(now, zone).day, time }, zone);
  return new Date(change === 'twice' && ms + 3_600_000 <= now ? ms + 3_600_000 : ms);
}

const LIMIT_CODES = new Set(['too_soon', 'too_many', 'double_tap']);

/**
 * `inline`: say "done" in a line beside the buttons, with an Undo in words, instead of a toast that would sit over
 * the buttons (for a card with its own logger). `done` is that line; place it under the buttons.
 */
export function useLogDose(opts: { inline?: boolean } = {}): { log: (t: LogTarget, extra?: MedicineLogInput) => void; more: (t: LogTarget) => void; undo: (l: MedicineLog, name: string) => void; busy: boolean; ui: ReactNode; done: ReactNode } {
  const act = useMedicinesAction();
  const clock = useTimeFormatter();
  const [sheet, setSheet] = useState<LogTarget | null>(null);
  const [over, setOver] = useState<{ target: LogTarget; message: string; extra: MedicineLogInput } | null>(null);
  const [last, setLast] = useState<{ text: string; log: MedicineLog | null; name: string } | null>(null);

  const log = useCallback(
    (target: LogTarget, extra: MedicineLogInput = {}) => {
      const body = logBody(target, extra);
      act.mutate(() => medicinesApi.log(target.medicineId, body), {
        onSuccess: (med) => {
          setSheet(null);
          setOver(null);
          const text = body.status === 'skipped' ? `${target.name}: skipped` : `${target.name}: taken`;
          if (!opts.inline) return toast(text, 'success');
          const latest = med.recentLogs.find((l) => l.status !== 'undone') ?? null;
          setLast({ text: latest ? `${text} at ${clock(latest.at)}.` : `${text}.`, log: latest?.canUndo ? latest : null, name: target.name });
        },
        onError: (err) => {
          if (!(err instanceof ApiRequestError)) return false;
          if (LIMIT_CODES.has(err.code) && target.canOverride && !extra.override) {
            setSheet(null);
            setOver({ target, message: err.message, extra: body });
            return true;
          }
          if (err.status === 409) {
            toast(err.message, 'info');
            return true;
          }
          return false;
        },
      });
    },
    [act, clock, opts.inline],
  );

  const undo = useCallback(
    (l: MedicineLog, name: string) =>
      act.mutate(() => medicinesApi.undo(l.id), {
        onSuccess: () => (opts.inline ? setLast({ text: `${name}: undone`, log: null, name }) : toast(`${name}: log undone`, 'success')),
      }),
    [act, opts.inline],
  );

  const done = last ? (
    <p className="meds-done" role="status">
      <Check size={18} aria-hidden />
      <span>{last.text}</span>
      {last.log && (
        <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} aria-label={`Undo: ${last.name}`} disabled={act.isPending} onClick={() => undo(last.log!, last.name)}>
          Undo
        </Button>
      )}
    </p>
  ) : null;

  const ui = (
    <>
      {sheet && (
        <LogSheet
          target={sheet}
          busy={act.isPending}
          onClose={() => setSheet(null)}
          // The sheet stays until the dose is logged, so a note is not lost when it cannot be.
          onLog={(extra) => log(sheet, extra)}
        />
      )}
      {over && (
        <OverrideSheet
          target={over.target}
          message={over.message}
          busy={act.isPending}
          onClose={() => setOver(null)}
          onConfirm={(reason) => log(over.target, { ...over.extra, override: true, reason })}
        />
      )}
    </>
  );
  return { log, more: setSheet, undo, busy: act.isPending, ui, done };
}

/** "Taken earlier today", "Skipped", and a note. */
function LogSheet({ target, busy, onClose, onLog }: { target: LogTarget; busy: boolean; onClose: () => void; onLog: (extra: MedicineLogInput) => void }) {
  const [status, setStatus] = useState<'taken' | 'skipped'>('taken');
  const settings = useSettings();
  const zone = settings?.timezone;
  // Times here are the clock at home, whatever this phone's is set to.
  const [time, setTime] = useState(() => homeWall(Date.now(), zone).time);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [choices] = useState(() => {
    if (target.schedule !== 'daily' || target.time || !target.doses || target.doses.times.length <= 1) return null;
    const home = homeWall(Date.now(), zone);
    return doseChoices(target.doses, home.day, home.time);
  });
  const [dose, setDose] = useState(choices?.first ?? '');
  const timeFormat = settings?.timeFormat;
  const at = /^\d\d:\d\d$/.test(time) ? takenInstant(time, Date.now(), zone) : null;
  const error = !at || Number.isNaN(at.getTime()) ? 'Pick a time today' : at.getTime() > Date.now() + 60_000 ? 'That time has not happened yet' : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (status === 'taken' && error) return;
    onLog({ ...(choices ? { time: dose } : {}), status, ...(status === 'taken' && at ? { at: at.toISOString() } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
  };
  const formId = 'meds-log-form';
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={`${cap(target.whose)} ${target.name}${target.time ? `, ${target.time}` : ''}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {status === 'skipped' ? 'Mark as skipped' : 'Tick off as taken'}
          </Button>
        </>
      }
    >
      <form id={formId} className="pets-form" onSubmit={submit} noValidate>
        {choices && (
          <Field label="Which dose?">
            <Select value={dose} onChange={(e) => setDose(e.target.value)}>
              {choices.times.map((t) => (
                <option key={t} value={t}>
                  {timeLabel(t, timeFormat)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {target.schedule === 'daily' && (
          <SegmentedControl
            options={[
              { value: 'taken', label: 'Taken' },
              { value: 'skipped', label: 'Skipped' },
            ]}
            value={status}
            onChange={setStatus}
          />
        )}
        {status === 'taken' && (
          <Field label="When was it taken?" hint={homeWall(Date.now(), zone).time === homeWall(Date.now()).time ? 'Now, or earlier today' : 'Now, or earlier today, by the time at home'} error={tried ? error : undefined}>
            <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        )}
        <Field label="Note" hint="Optional">
          <TextArea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={status === 'skipped' ? 'Felt sick, will ask the pharmacist' : 'With breakfast'} />
        </Field>
      </form>
    </Modal>
  );
}

/** The server said no (too soon, too many in 24 hours, or just logged): say why, and allow it only with a reason. */
function OverrideSheet({ target, message, busy, onClose, onConfirm }: { target: LogTarget; message: string; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const error = reason.trim() ? null : 'Say why';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!error) onConfirm(reason.trim());
  };
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title="Not yet"
      footer={
        <>
          <Button variant="primary" onClick={onClose}>
            Leave it
          </Button>
          <Button variant="ghost" type="submit" form="meds-override-form" loading={busy}>
            Log it anyway
          </Button>
        </>
      }
    >
      <form id="meds-override-form" className="pets-form" onSubmit={submit} noValidate>
        <p role="alert">{message}</p>
        <p className="pets-hint">
          Only log {target.name} now if a doctor, pharmacist or the label says so. The reason is kept with the dose.
        </p>
        <Field label="Reason" error={tried ? error : undefined}>
          <TextArea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="The GP said a second dose is fine today" />
        </Field>
      </form>
    </Modal>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Taken at 08:02 by Jamie" / "Skipped at 08:10 by you". */
export function useLogText(): (l: MedicineLog, nameOf: (id: ID | null) => string) => string {
  const clock = useTimeFormatter();
  return (l, nameOf) => `${l.status === 'skipped' ? 'Skipped' : 'Taken'} at ${clock(l.at)}${l.loggedBy ? ` · logged by ${nameOf(l.loggedBy)}` : ''}`;
}
