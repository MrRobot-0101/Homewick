/**
 * Logging a dose: one tap for "taken now", a small sheet for "earlier today", "skipped" and a note. The server
 * holds every rule (one log per scheduled dose, the gap and the most in 24 hours from the label, the double-tap
 * guard); these screens explain its answers and let the person themself or a grown-up carer knowingly log past
 * a limit, with a reason that stays on the record.
 */
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { format } from 'date-fns';
import type { ID, MedicineLog, MedicineLogInput, MedicineSchedule } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useTimeFormatter } from '../../lib/hooks';
import { Check, Undo2 } from 'lucide-react';
import { Button, Field, Modal, SegmentedControl, TextArea, TextInput, toast } from '../../ui';
import { todayIso } from '../pets/format';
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
  /** The viewer may log past the as-needed limits (with a reason). */
  canOverride: boolean;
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
      const body: MedicineLogInput = { ...(target.time ? { time: target.time } : {}), ...extra };
      act.mutate(() => medicinesApi.log(target.medicineId, body), {
        onSuccess: (med) => {
          setOver(null);
          const text = body.status === 'skipped' ? `${target.name}: marked as skipped` : `${target.name}: ticked off as taken`;
          if (!opts.inline) return toast(text, 'success');
          const latest = med.recentLogs.find((l) => l.status !== 'undone') ?? null;
          setLast({ text: latest ? `${text} at ${clock(latest.at)}.` : `${text}.`, log: latest?.canUndo ? latest : null, name: target.name });
        },
        onError: (err) => {
          if (!(err instanceof ApiRequestError)) return false;
          if (LIMIT_CODES.has(err.code) && target.canOverride && !extra.override) {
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
        onSuccess: () => (opts.inline ? setLast({ text: `${name}: undone. Nothing is ticked off.`, log: null, name }) : toast(`${name}: log undone`, 'success')),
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
          onLog={(extra) => {
            const t = sheet;
            setSheet(null);
            log(t, extra);
          }}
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
  const [time, setTime] = useState(format(new Date(), 'HH:mm'));
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const at = /^\d\d:\d\d$/.test(time) ? new Date(`${todayIso()}T${time}:00`) : null;
  const error = !at || Number.isNaN(at.getTime()) ? 'Pick a time today' : at.getTime() > Date.now() + 60_000 ? 'That time has not happened yet' : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (status === 'taken' && error) return;
    onLog({ status, ...(status === 'taken' && at ? { at: at.toISOString() } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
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
          <Field label="When was it taken?" hint="Now, or earlier today" error={tried ? error : undefined}>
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
  const error = reason.trim() ? null : 'Say why, so everyone who looks after these medicines can see what happened';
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
          Only log {target.whose} {target.name} now if a doctor, pharmacist or the label says it is all right. The reason is kept with the dose.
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
