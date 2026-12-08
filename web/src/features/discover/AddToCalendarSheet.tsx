import { useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { addDays, parseISO } from 'date-fns';
import { CalendarPlus, MapPin } from 'lucide-react';
import type { CalendarEvent, EventInput, ID } from '@hearth/shared';
import { api } from '../../lib/api';
import { useCategories, useMembers } from '../../lib/hooks';
import { Button, Field, MemberPicker, Modal, Select, Switch, TextInput, toastError } from '../../ui';
import { showActionToast } from './actionToast';
import { pickCategory, type CalendarDraft } from './drafts';
import { isIsoDate, shortDay, toIso } from './format';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Small confirm sheet: tweak the details, then save it as a calendar event. */
export function AddToCalendarSheet({ draft, onClose }: { draft: CalendarDraft | null; onClose: () => void }) {
  if (!draft) return null;
  return <Sheet key={draft.key} draft={draft} onClose={onClose} />;
}

function Sheet({ draft, onClose }: { draft: CalendarDraft; onClose: () => void }) {
  const formId = useId();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const members = useMembers();
  const categories = useCategories();

  const [title, setTitle] = useState(draft.title);
  const [date, setDate] = useState(draft.date);
  const [endDate, setEndDate] = useState(draft.endDate);
  const [allDay, setAllDay] = useState(draft.allDay);
  const [startTime, setStartTime] = useState(draft.startTime);
  const [endTime, setEndTime] = useState(draft.endTime);
  // For a couple's idea, start with the grown-ups ticked when there are children in the house too.
  // (Derived until someone taps, because the member list may still be loading.)
  const [memberChoice, setMemberChoice] = useState<ID[] | null>(null);
  const suggestedMembers = useMemo(() => {
    if (draft.audience !== 'couple') return [];
    const adults = members.filter((m) => m.role !== 'child');
    return adults.length > 0 && adults.length < members.length ? adults.map((m) => m.id) : [];
  }, [members, draft.audience]);
  const memberIds = memberChoice ?? suggestedMembers;
  // Until someone chooses, follow the best match among the family's categories (they may still be loading).
  const [categoryChoice, setCategoryChoice] = useState<string | null>(null);
  const suggestedCategory = useMemo(() => pickCategory(categories, draft.categoryHints), [categories, draft.categoryHints]);
  const categoryId = categoryChoice ?? suggestedCategory ?? '';

  const titleError = title.trim() ? null : 'Give it a name';
  const dateError = isIsoDate(date) ? null : 'Pick a date';
  const timeError = allDay || (TIME_RE.test(startTime) && TIME_RE.test(endTime)) ? null : 'Set a start and finish time';
  const untilError = allDay && isIsoDate(date) && endDate && (!isIsoDate(endDate) || endDate < date) ? 'Must be on or after the start date' : null;
  const overnight = !allDay && !timeError && endTime <= startTime;

  const save = useMutation({
    mutationFn: () => {
      let input: EventInput;
      if (allDay) {
        input = { title: title.trim(), start: date, end: isIsoDate(endDate) && endDate > date ? endDate : date, allDay: true };
      } else {
        // The browser is in the household timezone, so local wall-clock → UTC instant is a plain Date conversion.
        const start = new Date(`${date}T${startTime}:00`);
        const endDay = endTime <= startTime ? toIso(addDays(parseISO(date), 1)) : date;
        const end = new Date(`${endDay}T${endTime}:00`);
        input = { title: title.trim(), start: start.toISOString(), end: end.toISOString(), allDay: false };
      }
      input.memberIds = memberIds;
      input.categoryId = categoryId || null;
      if (draft.location) input.location = draft.location;
      if (draft.description) input.description = draft.description;
      return api.post<CalendarEvent>('/api/events', input);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['events'] });
      qc.invalidateQueries({ queryKey: ['discover', 'free-days'] });
      const day = date;
      onClose();
      showActionToast({
        message: `Added to the calendar for ${shortDay(day).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())}`,
        actionLabel: 'View',
        onAction: () => navigate(`/calendar?date=${day}`),
        duration: 6000,
      });
    },
    onError: toastError,
  });

  const [tried, setTried] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (titleError || dateError || timeError || untilError || save.isPending) return;
    save.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Add to calendar"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending} icon={<CalendarPlus size={18} />}>
            Add to calendar
          </Button>
        </>
      }
    >
      <form id={formId} className="dsc-sheet" onSubmit={submit} noValidate>
        <Field label="Title" error={tried ? titleError : null}>
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoComplete="off" />
        </Field>

        {draft.location && (
          <p className="dsc-sheet__where muted">
            <MapPin size={16} aria-hidden="true" />
            <span>{draft.location}</span>
          </p>
        )}

        <div className="dsc-sheet__row">
          <Field label={allDay ? 'From' : 'Date'} error={tried ? dateError : null}>
            <TextInput
              type="date"
              value={date}
              required
              onChange={(e) => {
                const next = e.target.value;
                // Keep a multi-day stay the same length when the start moves.
                if (isIsoDate(next) && isIsoDate(date) && isIsoDate(endDate)) {
                  const span = Math.max(0, Math.round((parseISO(endDate).getTime() - parseISO(date).getTime()) / 86_400_000));
                  setEndDate(toIso(addDays(parseISO(next), span)));
                }
                setDate(next);
              }}
            />
          </Field>
          {allDay && (
            <Field label="Until" error={untilError}>
              <TextInput type="date" value={endDate} min={isIsoDate(date) ? date : undefined} onChange={(e) => setEndDate(e.target.value || date)} />
            </Field>
          )}
        </div>

        <Switch checked={allDay} onChange={setAllDay} label="All day" />

        {!allDay && (
          <div className="dsc-sheet__row">
            <Field label="Starts" error={tried ? timeError : null}>
              <TextInput type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
            </Field>
            <Field label="Finishes" hint={overnight ? 'Next day' : undefined}>
              <TextInput type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
            </Field>
          </div>
        )}

        {members.length > 1 && (
          <div className="h-field" role="group" aria-label="Who's going">
            <span className="h-field__label">Who's going</span>
            <MemberPicker multiple value={memberIds} onChange={setMemberChoice} />
            <span className="h-field__hint">{memberIds.length === 0 ? 'Nobody picked — it goes in for the whole family.' : 'Tap again to remove someone.'}</span>
          </div>
        )}

        {categories.length > 0 && (
          <Field label="Category">
            <Select value={categoryId} onChange={(e) => setCategoryChoice(e.target.value)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </form>
    </Modal>
  );
}
