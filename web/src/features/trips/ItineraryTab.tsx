import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import { ExternalLink, Plus } from 'lucide-react';
import type { IsoDate, TripDay, TripDetail, TripPlanItem, TripPlanItemInput } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Button, confirmDialog, EmptyState, Field, Modal, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { PlusBadge, PlusButton, PlusLock } from '../../lib/licence';
import { useCreatePlanItem, useDeletePlanItem, useUpdatePlanItem } from './api';
import { dayLabel, dayLabelLong, isDate, linkHost, useToday } from './format';
import { DayEntry } from './parts';
import { safeHref } from '../../lib/safeLink';

export interface PlanTarget {
  item?: TripPlanItem;
  date?: IsoDate;
}

/**
 * Days to offer in a picker: the trip's own days, plus whichever day is already chosen. None when the plan does not
 * list every day of the trip (no dates yet, or a very long one): the day is then picked from a calendar.
 */
export function dayOptions(trip: TripDetail, chosen?: string): { value: IsoDate; label: string }[] {
  const length = trip.startDate && trip.endDate ? differenceInCalendarDays(parseISO(trip.endDate), parseISO(trip.startDate)) + 1 : 0;
  if (!length || trip.itinerary.filter((d) => d.dayNumber).length !== length) return [];
  const days = trip.itinerary.map((d) => ({ value: d.date, label: d.dayNumber ? `${dayLabel(d.date)} · day ${d.dayNumber}` : dayLabel(d.date) }));
  if (chosen && isDate(chosen) && !days.some((d) => d.value === chosen)) days.push({ value: chosen, label: dayLabel(chosen) });
  return days.sort((a, b) => a.value.localeCompare(b.value));
}

/** Add something to a day, or change it. */
export function PlanItemEditor({ trip, target, onClose }: { trip: TripDetail; target: PlanTarget | null; onClose: () => void }) {
  const create = useCreatePlanItem();
  const update = useUpdatePlanItem();
  const remove = useDeletePlanItem();
  const [draft, setDraft] = useState({ date: '', time: '', title: '', place: '', url: '', notes: '' });
  const [showErrors, setShowErrors] = useState(false);
  const item = target?.item;

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    setDraft(
      target.item
        ? { date: target.item.date, time: target.item.time ?? '', title: target.item.title, place: target.item.place, url: target.item.url, notes: target.item.notes }
        : { date: target.date ?? trip.startDate ?? '', time: '', title: '', place: '', url: '', notes: '' },
    );
    // Only when the sheet opens: a background refresh must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  if (!target) return null;
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const errors = { title: draft.title.trim() ? null : 'Say what is happening', date: isDate(draft.date) ? null : 'Pick a day' };
  const options = dayOptions(trip, draft.date);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (errors.title || errors.date) return;
    const input: TripPlanItemInput = { date: draft.date, time: draft.time || null, title: draft.title.trim(), place: draft.place.trim(), url: draft.url.trim(), notes: draft.notes.trim() };
    const done = { onSuccess: () => (toast(item ? 'Saved' : 'Added to the plan', 'success'), onClose()), onError: toastError };
    if (item) update.mutate({ tripId: trip.id, id: item.id, patch: input }, done);
    else create.mutate({ tripId: trip.id, input }, done);
  };

  const del = async () => {
    if (!item) return;
    if (!(await confirmDialog({ title: `Take “${item.title}” off the plan?`, confirmLabel: 'Take it off', danger: true }))) return;
    remove.mutate({ tripId: trip.id, id: item.id }, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={item ? 'Change the plan' : 'Add to the plan'}
      footer={
        <>
          {item && (
            <Button variant="ghost" className="trips-footer-left trips-danger__delete" onClick={del} loading={remove.isPending}>
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="trips.manage" variant="primary" type="submit" form="trips-plan-form" loading={create.isPending || update.isPending}>
            {item ? 'Save' : 'Add'}
          </PlusButton>
        </>
      }
    >
      <form id="trips-plan-form" className="trips-form" onSubmit={submit} noValidate>
        <Field label="What’s happening?" error={showErrors && errors.title}>
          <TextInput value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Boat trip to the caves" autoFocus={!item} maxLength={120} />
        </Field>
        <div className="trips-form__row">
          <Field label="Day" error={showErrors && errors.date}>
            {options.length > 0 ? (
              <Select value={draft.date} onChange={(e) => set({ date: e.target.value })}>
                {!draft.date && <option value="">Pick a day</option>}
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : (
              <TextInput type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
            )}
          </Field>
          <Field label="Time" hint="Leave blank for any time">
            <TextInput type="time" value={draft.time} onChange={(e) => set({ time: e.target.value })} />
          </Field>
        </div>
        <Field label="Where">
          <TextInput value={draft.place} onChange={(e) => set({ place: e.target.value })} placeholder="Marina de Albufeira" maxLength={200} />
        </Field>
        <Field label="Link">
          <TextInput value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://" inputMode="url" maxLength={600} />
        </Field>
        <Field label="Notes">
          <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} maxLength={2000} />
        </Field>
      </form>
    </Modal>
  );
}

function Day({ trip, day, today, adult, onAdd, onOpen }: { trip: TripDetail; day: TripDay; today: IsoDate; adult: boolean; onAdd: () => void; onOpen: (target: PlanTarget) => void }) {
  const navigate = useNavigate();
  const isToday = day.date === today;
  return (
    <section className={clsx('trips-day', isToday && 'is-today', day.date < today && 'is-past')} id={`day-${day.date}`}>
      <header className="trips-day__head">
        <div>
          <h3>{day.dayNumber ? `Day ${day.dayNumber}` : dayLabel(day.date)}</h3>
          <span>{day.dayNumber ? dayLabelLong(day.date) : day.date < (trip.startDate ?? '') ? 'Before you go' : 'After you’re back'}</span>
        </div>
        {isToday && <span className="trips-day__today">Today</span>}
        {adult && (
          <PlusLock feature="trips.manage">
            {(locked) => (
              <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={onAdd} aria-label={`Add something to ${dayLabel(day.date)}`} disabled={locked}>
                Add {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        )}
      </header>
      {day.entries.length === 0 ? (
        <p className="trips-day__empty">Nothing planned yet</p>
      ) : (
        <div className="trips-day__entries">
          {day.entries.map((entry) => {
            const item = entry.planItemId ? trip.planItems.find((p) => p.id === entry.planItemId) : undefined;
            const tap = item && adult ? () => onOpen({ item }) : entry.bookingId ? () => navigate(`/trips/${trip.id}/bookings?open=${entry.bookingId}`) : undefined;
            return (
              <div key={entry.key} className="trips-day__entry">
                <DayEntry entry={entry} onClick={tap} />
                {entry.url && (
                  <a className="trips-entry__link" href={safeHref(entry.url)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${linkHost(entry.url)} in a new tab`}>
                    <ExternalLink size={18} />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** The shared plan, day by day: bookings land on their days by themselves; anything else is added by hand. */
export function ItineraryTab({ trip }: { trip: TripDetail }) {
  const { isAdult } = useAuth();
  const here = useToday();
  // While away, "today" is the date where the trip is (its own time zone).
  const today = trip.localToday ?? here;
  const [target, setTarget] = useState<PlanTarget | null>(null);

  // Open on today while away.
  useEffect(() => {
    if (trip.phase !== 'now') return;
    document.getElementById(`day-${today}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [trip.phase, trip.id, today]);

  // The sheet stays in one place whether or not the plan has anything on it, so that it is not started afresh
  // when the first thing arrives or the last one goes.
  return (
    <>
      {trip.itinerary.length === 0 ? (
        <EmptyState
          icon="🗺️"
          title="No plan yet"
          body={trip.startDate || !isAdult ? undefined : 'Add dates to lay out each day.'}
          action={
            isAdult && (
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setTarget({})} disabled={locked}>
                    Add something {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            )
          }
        />
      ) : (
        <div className="trips-plan">
          {isAdult && (
            <div className="trips-tabbar">
              <p className="muted">Bookings appear on their days.</p>
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setTarget({ date: trip.phase === 'now' ? today : undefined })} disabled={locked}>
                    Add to the plan {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            </div>
          )}
          <div className="trips-days">
            {trip.itinerary.map((day) => (
              <Day key={day.date} trip={trip} day={day} today={today} adult={isAdult} onAdd={() => setTarget({ date: day.date })} onOpen={setTarget} />
            ))}
          </div>
        </div>
      )}
      <PlanItemEditor trip={trip} target={target} onClose={() => setTarget(null)} />
    </>
  );
}
