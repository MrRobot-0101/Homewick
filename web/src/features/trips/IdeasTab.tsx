import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { CalendarPlus, ExternalLink, Heart, Pencil, Plus } from 'lucide-react';
import type { TripDetail, TripIdea, TripIdeaInput } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Button, confirmDialog, EmptyState, Field, IconButton, Modal, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { PlusBadge, PlusButton, PlusLock, usePlusLocked } from '../../lib/licence';
import { useCreateIdea, useDeleteIdea, useHeartIdea, usePromoteIdea, useUpdateIdea } from './api';
import { dayLabel, isDate, linkHost, money, parseAmount } from './format';
import { dayOptions } from './ItineraryTab';
import { People, Pill } from './parts';
import { safeHref } from '../../lib/safeLink';

/** Add an idea, or change one. */
function IdeaEditor({ trip, target, onClose }: { trip: TripDetail; target: { idea?: TripIdea } | null; onClose: () => void }) {
  const create = useCreateIdea();
  const update = useUpdateIdea();
  const remove = useDeleteIdea();
  // Rough costs are money: only grown-ups see or set them.
  const { isAdult } = useAuth();
  const [draft, setDraft] = useState({ title: '', url: '', cost: '', notes: '' });
  const [showErrors, setShowErrors] = useState(false);
  const idea = target?.idea;

  // Filled in once, when the sheet opens: a background refresh must not wipe what is being typed.
  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    setDraft(target.idea ? { title: target.idea.title, url: target.idea.url, cost: target.idea.cost === null ? '' : String(target.idea.cost), notes: target.idea.notes } : { title: '', url: '', cost: '', notes: '' });
  }, [target]);

  if (!target) return null;
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const cost = isAdult ? parseAmount(draft.cost) : null;
  const errors = { title: draft.title.trim() ? null : 'Give the idea a name', cost: cost !== null && Number.isNaN(cost) ? 'Just the number, like 40' : null };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (errors.title || errors.cost) return;
    const input: TripIdeaInput = { title: draft.title.trim(), url: draft.url.trim(), notes: draft.notes.trim(), ...(isAdult ? { cost } : {}) };
    const done = { onSuccess: () => (toast(idea ? 'Saved' : 'Idea added', 'success'), onClose()), onError: toastError };
    if (idea) update.mutate({ tripId: trip.id, id: idea.id, patch: input }, done);
    else create.mutate({ tripId: trip.id, input }, done);
  };

  const del = async () => {
    if (!idea) return;
    if (!(await confirmDialog({ title: `Delete “${idea.title}”?`, body: idea.plannedDate ? 'It stays on the plan — only the idea goes.' : undefined, confirmLabel: 'Delete idea', danger: true }))) return;
    remove.mutate({ tripId: trip.id, id: idea.id }, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={idea ? 'Change the idea' : 'Something to do'}
      footer={
        <>
          {idea && (
            <Button variant="ghost" className="trips-footer-left trips-danger__delete" onClick={del} loading={remove.isPending}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="trips.manage" variant="primary" type="submit" form="trips-idea-form" loading={create.isPending || update.isPending}>
            {idea ? 'Save' : 'Add idea'}
          </PlusButton>
        </>
      }
    >
      <form id="trips-idea-form" className="trips-form" onSubmit={submit} noValidate>
        <Field label="What’s the idea?" error={showErrors && errors.title}>
          <TextInput value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Water park" autoFocus={!idea} maxLength={120} />
        </Field>
        <div className="trips-form__row">
          <Field label="Link">
            <TextInput value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://" inputMode="url" maxLength={600} />
          </Field>
          {isAdult && (
            <Field label="Roughly how much?" error={showErrors && errors.cost} hint="For everyone, in pounds">
              <span className="trips-money">
                <span aria-hidden>£</span>
                <TextInput value={draft.cost} onChange={(e) => set({ cost: e.target.value })} inputMode="decimal" aria-label="Rough cost in pounds" />
              </span>
            </Field>
          )}
        </div>
        <Field label="Notes">
          <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} placeholder="Why it looks good, when it’s open…" maxLength={2000} />
        </Field>
      </form>
    </Modal>
  );
}

/** Choose the day an idea goes on. */
function PromoteSheet({ trip, idea, onClose }: { trip: TripDetail; idea: TripIdea | null; onClose: () => void }) {
  const promote = usePromoteIdea();
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');

  // Only when the sheet opens for an idea: the trip refreshing underneath (someone ticking a
  // packing item) must not reset the day being picked.
  const ideaId = idea?.id ?? null;
  useEffect(() => {
    if (!idea) return;
    setDate(idea.plannedDate ?? trip.itinerary.find((d) => d.dayNumber)?.date ?? trip.startDate ?? '');
    setTime(trip.planItems.find((p) => p.id === idea.planItemId)?.time ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideaId]);

  if (!idea) return null;
  const options = dayOptions(trip, date);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!isDate(date)) return toast('Pick a day first', 'error');
    promote.mutate(
      { tripId: trip.id, id: idea.id, input: { date, time: time || null } },
      { onSuccess: () => (toast(`On the plan for ${dayLabel(date)}`, 'success'), onClose()), onError: toastError },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={idea.plannedDate ? 'Move it to another day' : 'Put it on the plan'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="trips.manage" variant="primary" type="submit" form="trips-promote-form" loading={promote.isPending}>
            {idea.plannedDate ? 'Move' : 'Add to the plan'}
          </PlusButton>
        </>
      }
    >
      <form id="trips-promote-form" className="trips-form" onSubmit={submit}>
        <p>
          <strong>{idea.title}</strong>
        </p>
        <Field label="Which day?">
          {options.length > 0 ? (
            <Select value={date} onChange={(e) => setDate(e.target.value)}>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          ) : (
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          )}
        </Field>
        <Field label="Time" hint="Leave blank for any time">
          <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

/** Things we might do: everyone can add and heart; grown-ups put the favourites on a day. */
export function IdeasTab({ trip }: { trip: TripDetail }) {
  const locked = usePlusLocked('trips.manage');
  const { me, isAdult } = useAuth();
  const heart = useHeartIdea(me?.id ?? null);
  const [editor, setEditor] = useState<{ idea?: TripIdea } | null>(null);
  const [promoting, setPromoting] = useState<TripIdea | null>(null);

  // Most wanted first; ties stay in the order they were added. The order is fixed while the tab is open, so tapping a
  // heart never moves the list under the next tap; it re-sorts the next time the tab is opened. New ideas go last.
  const order = useRef<string[] | null>(null);
  const ideas = useMemo(() => {
    const ranked = [...trip.ideas].sort((a, b) => b.hearts.length - a.hearts.length || a.createdAt.localeCompare(b.createdAt));
    if (!order.current) order.current = ranked.map((i) => i.id);
    const seen = order.current;
    for (const i of ranked) if (!seen.includes(i.id)) seen.push(i.id);
    return [...trip.ideas].sort((a, b) => seen.indexOf(a.id) - seen.indexOf(b.id));
  }, [trip.ideas]);

  // The sheets stay in one place whether or not there are ideas, so that they are not started afresh when the
  // first one arrives or the last one goes.
  return (
    <>
      {ideas.length === 0 ? (
        <EmptyState
          icon="💡"
          title="What shall we do there?"
          action={
            <PlusLock feature="trips.manage">
              {(locked) => (
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                  Add an idea {locked && <PlusBadge />}
                </Button>
              )}
            </PlusLock>
          }
        />
      ) : (
        <div className="trips-ideas">
          <div className="trips-tabbar">
            <p className="muted">Tap the heart to shortlist.</p>
            <PlusLock feature="trips.manage">
              {(locked) => (
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                  Add an idea {locked && <PlusBadge />}
                </Button>
              )}
            </PlusLock>
          </div>
          <div className="trips-idea-list">
            {ideas.map((idea) => {
              const mine = me ? idea.hearts.includes(me.id) : false;
              const canEdit = isAdult || idea.createdBy === me?.id;
              return (
                <article key={idea.id} className={clsx('trips-idea', idea.plannedDate && 'is-planned')}>
                  <button
                    type="button"
                    className={clsx('trips-heart', mine && 'is-on')}
                    aria-pressed={mine}
                    aria-label={`${idea.hearts.length}: heart ${idea.title}`}
                    onClick={() => heart.mutate({ tripId: trip.id, id: idea.id, on: !mine }, { onError: toastError })}
                  >
                    <Heart size={22} fill={mine ? 'currentColor' : 'none'} aria-hidden />
                    <span className="tabular">{idea.hearts.length}</span>
                  </button>
                  <div className="trips-idea__text">
                    <div className="trips-idea__head">
                      <strong>{idea.title}</strong>
                      {canEdit && (
                        <IconButton label={`Edit ${idea.title}`} size="sm" onClick={() => setEditor({ idea })}>
                          <Pencil size={16} />
                        </IconButton>
                      )}
                    </div>
                    {idea.notes && <p className="trips-notes">{idea.notes}</p>}
                    <div className="trips-idea__meta">
                      {idea.cost !== null && <Pill>about {money(idea.cost)}</Pill>}
                      {idea.plannedDate && <Pill tone="good">On the plan · {dayLabel(idea.plannedDate)}</Pill>}
                      {idea.url && (
                        <a href={safeHref(idea.url)} target="_blank" rel="noopener noreferrer" className="trips-idea__link">
                          <ExternalLink size={14} aria-hidden /> {linkHost(idea.url)}
                          <span className="sr-only">(opens in a new tab)</span>
                        </a>
                      )}
                    </div>
                    <div className="trips-idea__foot">
                      <People ids={idea.hearts} size={22} />
                      {isAdult && (
                        // Marked once, on “Add an idea” above: with a mark in here it does not fit a small phone.
                        <Button size="sm" icon={<CalendarPlus size={16} />} disabled={locked} onClick={() => setPromoting(idea)}>
                          {idea.plannedDate ? 'Move day' : 'Add to plan'}
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
      <IdeaEditor trip={trip} target={editor} onClose={() => setEditor(null)} />
      <PromoteSheet trip={trip} idea={promoting} onClose={() => setPromoting(null)} />
    </>
  );
}
