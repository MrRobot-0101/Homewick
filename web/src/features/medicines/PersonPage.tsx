import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { Download, PackagePlus, Pencil, Plus, ShieldCheck, Undo2 } from 'lucide-react';
import type { Medicine, MedicinePerson } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap, useTimeFormatter } from '../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SectionTitle, TextInput, toast } from '../../ui';
import { dayLabel, numberFrom, shortDate } from '../pets/format';
import { BackLink, LoadError, Pill, type Tone } from '../pets/parts';
import { medicinesApi, useMedicinePerson, useMedicinesAction } from './api';
import { useLogDose } from './doses';
import { MedicineEditor } from './Editor';
import { limitsText, MedicineNote, usePeopleWords, useScheduleText } from './parts';
import { SettingsCard } from './Settings';

const STATUS: Record<Medicine['status'], { label: string; tone: Tone }> = {
  active: { label: 'Current', tone: 'good' },
  upcoming: { label: 'Not started', tone: 'quiet' },
  finished: { label: 'Finished', tone: 'quiet' },
  paused: { label: 'Paused', tone: 'quiet' },
};

/** One person's medicines: the full list, their log, and their settings (carers, reminders). */
export function PersonPage() {
  const { memberId = '' } = useParams();
  const q = useMedicinePerson(memberId);
  const members = useMemberMap();
  const { isMe, whose } = usePeopleWords();
  const [editing, setEditing] = useState<Medicine | 'new' | null>(null);
  const member = members.get(memberId);
  const title = isMe(memberId) ? 'Your medicines' : `${member?.name ?? 'Their'}’s medicines`;

  if (q.isLoading) return <Page title="Medicines"><LoadingBlock /></Page>;
  if (q.error || !q.data) {
    const missing = q.error instanceof ApiRequestError && q.error.status === 404;
    return (
      <Page title="Medicines" className="meds">
        <BackLink to="/medicines">Medicines</BackLink>
        {missing ? <EmptyState icon="💊" title="Nothing to show" body="These medicines are not shared with you." /> : <LoadError what="medicines" error={q.error} onRetry={() => void q.refetch()} />}
      </Page>
    );
  }
  const person: MedicinePerson = q.data;
  const current = person.medicines.filter((m) => m.status === 'active' || m.status === 'upcoming');
  const past = person.medicines.filter((m) => m.status === 'finished' || m.status === 'paused');

  return (
    <Page
      title={title}
      className="meds"
      actions={
        person.canManage ? (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
            Add a medicine
          </Button>
        ) : undefined
      }
    >
      <BackLink to="/medicines">Medicines</BackLink>
      <MedicineNote />

      {person.medicines.length === 0 ? (
        <Card>
          <EmptyState
            icon="💊"
            title="No medicines yet"
            body={
              person.canManage
                ? 'Add a medicine with the dose and times from the label or the prescription. Homewick never suggests a dose.'
                : 'Ask a grown-up to add the medicines you take.'
            }
          />
        </Card>
      ) : (
        <>
          <SectionTitle>Current</SectionTitle>
          {current.length ? current.map((m) => <MedicineCard key={m.id} med={m} person={person} whose={whose(memberId)} onEdit={person.canManage ? () => setEditing(m) : undefined} />) : <p className="pets-quiet">Nothing current.</p>}
          {past.length > 0 && (
            <>
              <SectionTitle>Finished or paused</SectionTitle>
              {past.map((m) => (
                <MedicineCard key={m.id} med={m} person={person} whose={whose(memberId)} onEdit={person.canManage ? () => setEditing(m) : undefined} />
              ))}
            </>
          )}
        </>
      )}

      <SettingsCard person={person} />

      <Card className="meds-export">
        <div>
          <strong>Keep a copy</strong>
          <p className="pets-hint">Download {whose(memberId)} medicines and every log, to keep or to show a pharmacist.</p>
        </div>
        <a className="h-btn h-btn--secondary h-btn--md" href={medicinesApi.exportUrl(memberId)} download>
          <Download size={18} aria-hidden /> Download
        </a>
      </Card>

      {editing && <MedicineEditor memberId={memberId} whose={whose(memberId)} med={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}

function MedicineCard({ med, person, whose, onEdit }: { med: Medicine; person: MedicinePerson; whose: string; onEdit?: () => void }) {
  const clock = useTimeFormatter();
  const schedule = useScheduleText();
  const { nameOf } = usePeopleWords();
  const logger = useLogDose({ inline: true });
  const [refilling, setRefilling] = useState(false);
  const status = STATUS[med.status];
  const limits = med.schedule === 'as-needed' ? limitsText(med) : null;
  const course = med.endDate ? `${shortDate(med.startDate)} – ${shortDate(med.endDate)}` : med.status === 'upcoming' ? `Starts ${dayLabel(med.startDate)}` : null;
  const target = { medicineId: med.id, name: med.name, whose, schedule: med.schedule, canOverride: person.canOverride };
  const own = whose === 'your';
  const moreLabel = med.schedule === 'as-needed' ? (own ? 'Had it earlier…' : 'Given earlier…') : 'Tick off a dose…';

  return (
    <Card className="pets-med meds-med">
      <div className="pets-med__head">
        <div className="pets-med__titles">
          <strong>{med.name}</strong>
          <span className="muted">{[med.strength, med.dose, schedule(med)].filter(Boolean).join(' · ')}</span>
        </div>
        <Pill tone={status.tone}>{status.label}</Pill>
        {onEdit && (
          <IconButton label={`Edit ${med.name}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
        )}
      </div>
      {med.instructions && <p className="pets-prose">{med.instructions}</p>}
      {med.schedule === 'as-needed' && (
        <p className={limits ? 'pets-limits' : 'pets-limits pets-limits--none'}>
          <ShieldCheck size={16} aria-hidden /> <span>{limits ?? 'No limits typed in from the label. Homewick still stops the same dose being logged twice by accident.'}</span>
        </p>
      )}
      <div className="pets-med__facts">
        {med.nextAllowedAt && Date.parse(med.nextAllowedAt) > Date.now() && (
          <span>
            <Pill tone="warning">Next dose allowed at {clock(med.nextAllowedAt)}</Pill>
          </span>
        )}
        {course && <span>{course}</span>}
        {med.prescriber && <span>{med.prescriber}</span>}
        {med.stock !== null && (
          <span>
            {med.stock} left {med.lowStock && <Pill tone="warning">Running low</Pill>}
          </span>
        )}
      </div>
      <div className="meds-med__actions">
        {/* Action words, and the visible words first in what a screen reader or voice control hears. */}
        {person.canLog && med.status === 'active' && med.schedule === 'as-needed' && (
          <Button variant="primary" className="meds-take" onClick={() => logger.log(target)} disabled={logger.busy} aria-label={`${own ? 'I’ve had it' : 'Given now'}: ${whose} ${med.name}`}>
            {own ? 'I’ve had it' : 'Given now'}
          </Button>
        )}
        {person.canLog && med.status === 'active' && (
          <Button onClick={() => logger.more(target)} aria-label={`${moreLabel}: ${whose} ${med.name}, with a time or a note`}>
            {moreLabel}
          </Button>
        )}
        {person.canManage && med.stock !== null && (
          <Button icon={<PackagePlus size={18} />} onClick={() => setRefilling(true)} aria-label={`Add a refill of ${med.name}`}>
            Refill
          </Button>
        )}
      </div>
      {logger.done}
      {med.recentLogs.length > 0 && (
        <ul className="pets-log" aria-label={`Recent logs of ${med.name}`}>
          {med.recentLogs.slice(0, 6).map((l) => (
            <li key={l.id} className={l.status === 'undone' ? 'pets-log__struck' : undefined}>
              <span>
                <span className="pets-log__what">
                  {dayLabel(l.date)} {clock(l.at)}
                  {l.time ? ` (${l.time} dose)` : ''} · {l.status === 'skipped' ? 'skipped' : 'taken'}
                  {l.loggedBy ? `, logged by ${nameOf(l.loggedBy)}` : ''}
                  {l.note ? ` · ${l.note}` : ''}
                </span>
                {l.status === 'undone' && <Pill tone="quiet">Undone</Pill>}
                {l.override && <Pill tone="warning">Past the limits</Pill>}
                {l.override && l.overrideReason && <span className="pets-log__why">“{l.overrideReason}”</span>}
              </span>
              {l.canUndo && (
                <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} className="meds-undo" aria-label={`Undo: ${med.name} ${l.status === 'skipped' ? 'skipped' : 'taken'} at ${clock(l.at)}`} disabled={logger.busy} onClick={() => logger.undo(l, med.name)}>
                  Undo
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {logger.ui}
      {refilling && <RefillSheet med={med} onClose={() => setRefilling(false)} />}
    </Card>
  );
}

function RefillSheet({ med, onClose }: { med: Medicine; onClose: () => void }) {
  const act = useMedicinesAction();
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const n = numberFrom(text);
  const error = n === null || !Number.isInteger(n) || n < 1 || n > 10000 ? 'How many doses, as a whole number' : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (error || n === null) return;
    act.mutate(() => medicinesApi.refill(med.id, n), {
      onSuccess: () => {
        toast(`${med.name}: ${n} added`, 'success');
        onClose();
      },
    });
  };
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={`Refill ${med.name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="meds-refill-form" loading={act.isPending}>
            Add
          </Button>
        </>
      }
    >
      <form id="meds-refill-form" className="pets-form" onSubmit={submit} noValidate>
        <p className="pets-hint">{med.stock} left now.</p>
        <Field label="How many doses did you pick up?" error={tried ? error : undefined}>
          <TextInput inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        </Field>
      </form>
    </Modal>
  );
}
