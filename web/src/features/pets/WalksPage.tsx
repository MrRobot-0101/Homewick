import { useState, type FormEvent } from 'react';
import { addDays, format, parseISO, startOfWeek } from 'date-fns';
import { ChevronLeft, ChevronRight, Clock, Plus, X } from 'lucide-react';
import type { PetWalkSlot } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SectionTitle, TextInput, toast } from '../../ui';
import { petsApi, usePetsAction, useWalkWeek } from './api';
import { WEEKDAYS, shortDate, todayIso } from './format';
import { BackLink, LoadError, PetAvatar, Pill } from './parts';
import { RotaGrid } from './RotaGrid';
import { WalkRow } from './TodayBoard';

/** /pets/walks — this week's walks day by day (tick, swap), then the usual week for each pet. */
export function WalksPage() {
  const { isAdult } = useAuth();
  const settings = useSettings();
  const [offset, setOffset] = useState(0);
  const [editingSlots, setEditingSlots] = useState(false);
  const weekStart = format(addDays(startOfWeek(parseISO(todayIso()), { weekStartsOn: settings?.weekStartsOn ?? 1 }), offset * 7), 'yyyy-MM-dd');
  const query = useWalkWeek(weekStart);
  const week = query.data;
  const today = todayIso();

  if (!week) {
    return (
      <Page className="pets" title="Walking rota">
        <BackLink to="/pets">Pets</BackLink>
        {query.isPending ? <LoadingBlock /> : <LoadError what="the walking rota" error={query.error} onRetry={() => void query.refetch()} />}
      </Page>
    );
  }

  const end = format(addDays(parseISO(week.start), 6), 'yyyy-MM-dd');
  const many = week.pets.length > 1;

  return (
    <Page className="pets pets-walks">
      <BackLink to="/pets">Pets</BackLink>
      <header className="h-page__header">
        <div className="h-page__titles">
          <h1>Walking rota</h1>
          <p className="muted">Who is walking whom, and what has been done.</p>
        </div>
        {isAdult && week.pets.length > 0 && (
          <div className="h-page__actions">
            <Button icon={<Clock size={18} />} onClick={() => setEditingSlots(true)}>
              Walk times
            </Button>
          </div>
        )}
      </header>

      {week.pets.length === 0 ? (
        <EmptyState
          icon="🦮"
          title="Nobody to walk yet"
          body={isAdult ? 'Walks are switched on for dogs when you add them. For any other pet, open its page, choose Edit and switch on "Walking rota".' : 'A grown-up can switch walks on for a pet.'}
        />
      ) : (
        <div className="pets-cols">
          <div className="pets-col">
            <div className="pets-weeknav">
              <IconButton label="Previous week" variant="solid" onClick={() => setOffset((o) => o - 1)}>
                <ChevronLeft size={20} />
              </IconButton>
              <div className="pets-weeknav__label">
                <strong>{offset === 0 ? 'This week' : offset === 1 ? 'Next week' : offset === -1 ? 'Last week' : `${shortDate(week.start)} – ${shortDate(end)}`}</strong>
                {Math.abs(offset) <= 1 && (
                  <span className="muted">
                    {shortDate(week.start)} – {shortDate(end)}
                  </span>
                )}
              </div>
              {offset !== 0 && (
                <Button size="sm" variant="ghost" onClick={() => setOffset(0)}>
                  Today
                </Button>
              )}
              <IconButton label="Next week" variant="solid" onClick={() => setOffset((o) => o + 1)}>
                <ChevronRight size={20} />
              </IconButton>
            </div>

            {week.days.map((day) => (
              <Card key={day.date} className={day.date === today ? 'pets-day pets-day--today' : 'pets-day'}>
                <h3 className="pets-day__head">
                  {WEEKDAYS[day.weekday]} <span className="muted">{shortDate(day.date)}</span>
                  {day.date === today && <Pill tone="accent">Today</Pill>}
                </h3>
                {day.walks.length ? (
                  <ul className="pets-rows">
                    {day.walks.map((w) => (
                      <WalkRow key={`${w.petId}:${w.slotId ?? w.walk?.id}`} walk={w} showPet={many} showDate />
                    ))}
                  </ul>
                ) : (
                  <p className="pets-quiet">No walks planned.</p>
                )}
              </Card>
            ))}
          </div>

          <div className="pets-col">
            <SectionTitle>The usual week</SectionTitle>
            {week.pets.map((p) => (
              <Card key={p.id}>
                <h3 className="pets-rota__title">
                  <PetAvatar pet={p} size="sm" /> {p.name}
                </h3>
                <RotaGrid petId={p.id} petName={p.name} slots={week.slots} rota={week.rota} editable={isAdult} />
              </Card>
            ))}
            <p className="pets-hint">
              {isAdult ? 'Tap a square to choose who walks. ' : ''}Swapping a walk with the arrows changes just that one day. Whoever is down gets a reminder a quarter of an hour before.
            </p>
          </div>
        </div>
      )}
      {editingSlots && <SlotsEditor slots={week.slots} onClose={() => setEditingSlots(false)} />}
    </Page>
  );
}

/** The times of day walks happen at, shared by every pet. */
function SlotsEditor({ slots, onClose }: { slots: PetWalkSlot[]; onClose: () => void }) {
  const act = usePetsAction();
  const [rows, setRows] = useState<{ id?: string; name: string; time: string }[]>(slots.map((s) => ({ ...s })));
  const [tried, setTried] = useState(false);
  const bad = rows.some((r) => !r.name.trim() || !/^\d\d:\d\d$/.test(r.time));
  const removed = slots.filter((s) => !rows.some((r) => r.id === s.id));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (bad || rows.length === 0) return;
    act.mutate(() => petsApi.saveSlots({ slots: rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), time: r.time })) }), { onSuccess: () => (toast('Walk times saved', 'success'), onClose()) });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Walk times"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-slots-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-slots-form" className="pets-form" onSubmit={submit} noValidate>
        <p className="muted">These are the walks of the day, for every pet. The reminder goes out a quarter of an hour before each one.</p>
        {rows.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className="pets-inline">
            <Field label={i === 0 ? 'Name' : undefined}>
              <TextInput aria-label="Walk name" value={r.name} maxLength={40} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="After school" />
            </Field>
            <Field label={i === 0 ? 'Time' : undefined}>
              <TextInput type="time" aria-label="Walk time" value={r.time} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} />
            </Field>
            <IconButton label={`Remove ${r.name || 'this walk time'}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <X size={18} />
            </IconButton>
          </div>
        ))}
        {tried && bad && <span className="h-field__error">Each walk needs a name and a time.</span>}
        {removed.length > 0 && <p className="pets-hint">Removing {removed.map((s) => s.name).join(' and ')} also clears it from the usual week. Walks already done are kept.</p>}
        {rows.length < 6 && (
          <Button variant="ghost" icon={<Plus size={16} />} onClick={() => setRows([...rows, { name: '', time: '15:30' }])}>
            Another walk time
          </Button>
        )}
      </form>
    </Modal>
  );
}
