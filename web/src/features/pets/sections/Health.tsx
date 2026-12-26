import { useState, type FormEvent } from 'react';
import { Minus, Pencil, Plus, Trash2, TrendingDown, TrendingUp } from 'lucide-react';
import type { ID, PetHealthNote, PetHealthNoteInput, PetHealthType, PetProfile } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Card, Field, IconButton, Modal, SectionTitle, Select, TextArea, TextInput, confirmDialog, toast } from '../../../ui';
import { PlusBadge, PlusButton, PlusLock } from '../../../lib/licence';
import { petsApi, usePetsAction } from '../api';
import { HEALTH_TYPES, dayLabel, healthMeta, kilos, numberFrom, shortDate, todayIso } from '../format';
import { WeightChart } from '../WeightChart';

export function HealthSection({ profile }: { profile: PetProfile }) {
  const { isAdult } = useAuth();
  const act = usePetsAction();
  const { pet, weights, weightTrend: trend, health } = profile;
  const [weighing, setWeighing] = useState(false);
  const [note, setNote] = useState<PetHealthNote | 'new' | null>(null);
  const [allWeights, setAllWeights] = useState(false);
  const newestFirst = [...weights].reverse();
  const listed = allWeights ? newestFirst : newestFirst.slice(0, 5);

  const removeWeight = async (id: ID, label: string) => {
    if (!(await confirmDialog({ title: `Remove ${label}?`, confirmLabel: 'Remove', danger: true }))) return;
    act.mutate(() => petsApi.deleteWeight(id));
  };

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <PlusLock feature="pets.advanced">
                {(locked) => (
                  <Button size="sm" icon={<Plus size={16} />} onClick={() => setWeighing(true)} disabled={locked}>
                    Add weight {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            ) : undefined
          }
        >
          Weight
        </SectionTitle>
        <Card>
          {weights.length === 0 ? (
            <p className="pets-quiet">No weights yet.</p>
          ) : (
            <>
              <div className="pets-weight">
                <div>
                  <span className="pets-weight__value">{kilos(weights[weights.length - 1].kg)}</span>
                  <span className="muted">on {dayLabel(weights[weights.length - 1].date)}</span>
                </div>
                {trend && (
                  <p className="pets-weight__trend">
                    {trend.direction === 'up' ? <TrendingUp size={18} aria-hidden /> : trend.direction === 'down' ? <TrendingDown size={18} aria-hidden /> : <Minus size={18} aria-hidden />}
                    {trend.direction === 'steady'
                      ? `Steady since ${shortDate(trend.previousDate)}`
                      : `${trend.direction === 'up' ? 'Up' : 'Down'} ${kilos(Math.abs(trend.changeKg))} (${Math.abs(trend.changePct)}%) since ${shortDate(trend.previousDate)}`}
                  </p>
                )}
              </div>
              {weights.length >= 2 ? <WeightChart weights={weights} petName={pet.name} /> : <p className="pets-hint">Add another weigh-in to see a chart.</p>}
              <table className="pets-table">
                <caption className="sr-only">{pet.name}'s weigh-ins, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Weight</th>
                    <th scope="col">Note</th>
                    {isAdult && (
                      <th scope="col">
                        <span className="sr-only">Remove</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {listed.map((w) => (
                    <tr key={w.id}>
                      <td>{dayLabel(w.date)}</td>
                      <td className="tabular">{kilos(w.kg)}</td>
                      <td className="pets-table__note">{w.note}</td>
                      {isAdult && (
                        <td className="pets-table__act">
                          <IconButton label={`Remove the weight from ${dayLabel(w.date)}`} size="sm" onClick={() => void removeWeight(w.id, `${kilos(w.kg)} on ${dayLabel(w.date)}`)}>
                            <Trash2 size={15} />
                          </IconButton>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {weights.length > 5 && (
                <Button size="sm" variant="ghost" onClick={() => setAllWeights((v) => !v)}>
                  {allWeights ? 'Show fewer' : `Show all ${weights.length}`}
                </Button>
              )}
            </>
          )}
        </Card>
      </div>

      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setNote('new')}>
                Add note
              </Button>
            ) : undefined
          }
        >
          Health history
        </SectionTitle>
        {health.length === 0 ? (
          <Card>
            <p className="pets-quiet">Nothing noted yet.</p>
          </Card>
        ) : (
          <ol className="pets-timeline">
            {health.map((h) => {
              const meta = healthMeta(h.type);
              return (
                <li key={h.id} className="pets-timeline__item">
                  <span className="pets-timeline__dot" aria-hidden>
                    {meta.emoji}
                  </span>
                  <div className="pets-timeline__body">
                    <div className="pets-timeline__head">
                      <div>
                        <strong>{h.title}</strong>
                        <span className="muted">
                          {dayLabel(h.date)} · {meta.label}
                        </span>
                      </div>
                      {isAdult && (
                        <IconButton label={`Edit ${h.title}`} onClick={() => setNote(h)}>
                          <Pencil size={18} />
                        </IconButton>
                      )}
                    </div>
                    {h.notes && <p className="pets-prose">{h.notes}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {weighing && <WeightSheet petId={pet.id} petName={pet.name} onClose={() => setWeighing(false)} />}
      {note && <HealthNoteEditor petId={pet.id} petName={pet.name} note={note === 'new' ? undefined : note} onClose={() => setNote(null)} />}
    </div>
  );
}

function WeightSheet({ petId, petName, onClose }: { petId: ID; petName: string; onClose: () => void }) {
  const act = usePetsAction();
  const [kg, setKg] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const n = numberFrom(kg);
  const kgError = n !== null && n > 0 && n <= 2000 ? null : 'A weight in kilograms, like 12.4';
  const dateError = !date ? 'Pick a date' : date > todayIso() ? 'That day has not happened yet' : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (kgError || dateError) return;
    act.mutate(() => petsApi.createWeight(petId, { kg: n!, date, note: note.trim() }), { onSuccess: () => (toast('Weight added', 'success'), onClose()) });
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Weigh ${petName}`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="pets.advanced" variant="primary" type="submit" form="pets-weight-form" loading={act.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="pets-weight-form" className="pets-form" onSubmit={submit} noValidate>
        <div className="pets-form__row">
          <Field label="Weight (kg)" error={tried ? kgError : undefined}>
            <TextInput inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} placeholder="12.4" autoFocus />
          </Field>
          <Field label="Date" error={tried ? dateError : undefined}>
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Note" hint="Optional">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </Field>
      </form>
    </Modal>
  );
}

function HealthNoteEditor({ petId, petName, note, onClose }: { petId: ID; petName: string; note?: PetHealthNote; onClose: () => void }) {
  const act = usePetsAction();
  const [title, setTitle] = useState(note?.title ?? '');
  const [type, setType] = useState<PetHealthType>(note?.type ?? 'illness');
  const [date, setDate] = useState(note?.date ?? todayIso());
  const [notes, setNotes] = useState(note?.notes ?? '');
  const [tried, setTried] = useState(false);
  const titleError = title.trim() ? null : 'Give it a short title';
  const dateError = date ? null : 'Pick a date';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (titleError || dateError) return;
    const input: PetHealthNoteInput = { title: title.trim(), type, date, notes: notes.trim() };
    act.mutate(() => (note ? petsApi.updateHealthNote(note.id, input) : petsApi.createHealthNote(petId, input)), { onSuccess: onClose });
  };
  const remove = async () => {
    if (!note) return;
    if (!(await confirmDialog({ title: `Delete "${note.title}"?`, confirmLabel: 'Delete', danger: true }))) return;
    act.mutate(() => petsApi.deleteHealthNote(note.id), { onSuccess: onClose });
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={note ? 'Edit note' : `Health note for ${petName}`}
      footer={
        <>
          {note && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-health-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-health-form" className="pets-form" onSubmit={submit} noValidate>
        <Field label="What happened?" error={tried ? titleError : undefined}>
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Limping after the park" maxLength={160} autoFocus={!note} />
        </Field>
        <div className="pets-form__row">
          <Field label="Kind">
            <Select value={type} onChange={(e) => setType(e.target.value as PetHealthType)}>
              {HEALTH_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date" error={tried ? dateError : undefined}>
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} />
        </Field>
      </form>
    </Modal>
  );
}
