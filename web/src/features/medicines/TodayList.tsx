import { Check, MoreHorizontal, Undo2 } from 'lucide-react';
import clsx from 'clsx';
import { format } from 'date-fns';
import type { ID, IsoDate, MedicineAsNeeded, MedicineDoseDue, MedicineLog, MedicinesTodayPerson } from '@homewick/shared';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, IconButton } from '../../ui';
import { dayLabel, timeLabel, todayIso } from '../pets/format';
import { Pill } from '../pets/parts';
import type { useLogDose } from './doses';
import { usePeopleWords } from './parts';

type Logger = ReturnType<typeof useLogDose>;

const STATE: Record<MedicineDoseDue['state'], { label: string; tone: 'good' | 'warning' | 'accent' | 'quiet' }> = {
  upcoming: { label: 'Later today', tone: 'quiet' },
  due: { label: 'Due now', tone: 'accent' },
  late: { label: 'Not logged yet', tone: 'warning' },
  taken: { label: 'Taken', tone: 'good' },
  skipped: { label: 'Skipped', tone: 'quiet' },
};

/** One person's doses for today: a big "Taken" for each, and who logged what. */
export function PersonToday({ person, date, logger, latestLogs, showAsNeeded = true, only }: { person: MedicinesTodayPerson; date?: IsoDate; logger: Logger; latestLogs?: Map<ID, MedicineLog>; showAsNeeded?: boolean; only?: (d: MedicineDoseDue) => boolean }) {
  const doses = only ? person.doses.filter(only) : person.doses;
  const asNeeded = showAsNeeded ? person.asNeeded : [];
  if (!doses.length && !asNeeded.length) return null;
  return (
    <ul className="meds-doses">
      {doses.map((d) => (
        <DoseRow key={`${d.medicineId}:${d.time}`} dose={d} date={date} person={person} logger={logger} />
      ))}
      {asNeeded.map((a) => (
        <AsNeededRow key={a.medicineId} med={a} person={person} logger={logger} latest={latestLogs?.get(a.medicineId) ?? null} />
      ))}
    </ul>
  );
}

function DoseRow({ dose, date, person, logger }: { dose: MedicineDoseDue; date?: IsoDate; person: MedicinesTodayPerson; logger: Logger }) {
  const tf = useSettings()?.timeFormat;
  const clock = useTimeFormatter();
  const { nameOf, whose } = usePeopleWords();
  const state = STATE[dose.state];
  const label = `${whose(dose.memberId)} ${dose.name}, ${timeLabel(dose.time, tf)}`;
  const target = { medicineId: dose.medicineId, name: dose.name, whose: whose(dose.memberId), schedule: 'daily' as const, time: dose.time, date, canOverride: person.canOverride };
  const open = dose.state !== 'taken' && dose.state !== 'skipped';
  const log = dose.log;
  return (
    <li className={clsx('meds-dose', `is-${dose.state}`)}>
      <span className="meds-dose__time">{timeLabel(dose.time, tf)}</span>
      <span className="meds-dose__text">
        <strong>
          {dose.name} {dose.strength && <span className="meds-dose__strength">{dose.strength}</span>}
        </strong>
        {(dose.dose || dose.instructions) && <span>{[dose.dose, dose.instructions].filter(Boolean).join(' · ')}</span>}
        <span className="meds-dose__state">
          <Pill tone={state.tone}>{state.label}</Pill>
          {log && (
            <span>
              {clock(log.at)}
              {log.loggedBy ? `, logged by ${nameOf(log.loggedBy)}` : ''}
              {log.note ? ` · ${log.note}` : ''}
            </span>
          )}
        </span>
      </span>
      <span className="meds-dose__actions">
        {open && person.canLog && (
          <>
            <Button variant={dose.state === 'upcoming' ? 'secondary' : 'primary'} className="meds-take" icon={<Check size={20} strokeWidth={2.5} />} aria-label={`Taken: ${label}`} disabled={logger.busy} onClick={() => logger.log(target)}>
              Taken
            </Button>
            <IconButton label={`Other ways to log ${label}`} onClick={() => logger.more(target)}>
              <MoreHorizontal size={20} />
            </IconButton>
          </>
        )}
        {open && !person.canLog && <span className="meds-locked">Ask a grown-up to log it</span>}
        {log?.canUndo && (
          <Button variant="ghost" icon={<Undo2 size={18} />} aria-label={`Undo the log of ${label}`} disabled={logger.busy} onClick={() => logger.undo(log, dose.name)}>
            Undo
          </Button>
        )}
      </span>
    </li>
  );
}

function AsNeededRow({ med, person, logger, latest }: { med: MedicineAsNeeded; person: MedicinesTodayPerson; logger: Logger; latest: MedicineLog | null }) {
  const clock = useTimeFormatter();
  const { whose } = usePeopleWords();
  const label = `${whose(med.memberId)} ${med.name}`;
  const target = { medicineId: med.medicineId, name: med.name, whose: whose(med.memberId), schedule: 'as-needed' as const, canOverride: person.canOverride };
  const waiting = med.nextAllowedAt !== null && Date.parse(med.nextAllowedAt) > Date.now();
  const nextDay = med.nextAllowedAt ? format(new Date(med.nextAllowedAt), 'yyyy-MM-dd') : null;
  const undoable = latest && latest.canUndo && latest.status !== 'undone' ? latest : null;
  return (
    <li className={clsx('meds-dose', waiting ? 'is-waiting' : 'is-ready')}>
      <span className="meds-dose__time meds-dose__time--prn">As needed</span>
      <span className="meds-dose__text">
        <strong>
          {med.name} {med.strength && <span className="meds-dose__strength">{med.strength}</span>}
        </strong>
        {(med.dose || med.instructions) && <span>{[med.dose, med.instructions].filter(Boolean).join(' · ')}</span>}
        <span className="meds-dose__state">
          {waiting && med.nextAllowedAt ? (
            <Pill tone="warning">
              Next allowed at {nextDay && nextDay !== todayIso() ? `${dayLabel(nextDay)} ` : ''}
              {clock(med.nextAllowedAt)}
            </Pill>
          ) : (
            <Pill tone="good">Can be taken now</Pill>
          )}
          <span>
            {med.maxPer24h !== null ? `${med.takenLast24h} of ${med.maxPer24h} in the last 24 hours` : `${med.takenLast24h} in the last 24 hours`}
            {med.lastTakenAt ? ` · last at ${clock(med.lastTakenAt)}` : ''}
          </span>
        </span>
      </span>
      <span className="meds-dose__actions">
        {person.canLog ? (
          <>
            <Button variant={waiting ? 'secondary' : 'primary'} className="meds-take" icon={<Check size={20} strokeWidth={2.5} />} aria-label={`Taken: ${label}`} disabled={logger.busy} onClick={() => logger.log(target)}>
              Taken
            </Button>
            <IconButton label={`Other ways to log ${label}`} onClick={() => logger.more(target)}>
              <MoreHorizontal size={20} />
            </IconButton>
          </>
        ) : (
          <span className="meds-locked">Ask a grown-up to log it</span>
        )}
        {undoable && (
          <Button variant="ghost" icon={<Undo2 size={18} />} aria-label={`Undo the last log of ${label}`} disabled={logger.busy} onClick={() => logger.undo(undoable, med.name)}>
            Undo
          </Button>
        )}
      </span>
    </li>
  );
}
