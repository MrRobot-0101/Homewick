import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, format, isValid, parseISO } from 'date-fns';
import type { Album, AlbumInput, CalendarEvent, EventOccurrence, ID } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Field, Modal, Select, Switch, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCreateAlbum, useUpdateAlbum } from './data';
import { pathId } from '../../lib/apiPath';

interface EventOption {
  id: ID;
  title: string;
  /** Local day of the occurrence we show: the most recent one, else the next. */
  day: string;
  label: string;
}

const today = () => format(new Date(), 'yyyy-MM-dd');

function dayOf(occurrenceStart: string): string | null {
  const d = parseISO(occurrenceStart);
  return isValid(d) ? format(d, 'yyyy-MM-dd') : null;
}

/** Recent and upcoming events an album could belong to (one entry per event, nearest occurrence). */
function useLinkableEvents(enabled: boolean) {
  const now = today();
  const from = format(addDays(new Date(), -60), 'yyyy-MM-dd');
  const to = format(addDays(new Date(), 60), 'yyyy-MM-dd');
  const q = useQuery({
    queryKey: ['events', from, to],
    queryFn: () => api.get<EventOccurrence[]>(`/api/events${qs({ from, to })}`),
    enabled,
    retry: false,
    staleTime: 60_000,
  });

  return useMemo(() => {
    // One entry per event. For something that repeats, the latest time it happened is the
    // one an album is most likely about; failing that, the next time it will.
    const best = new Map<ID, EventOption>();
    for (const occ of q.data ?? []) {
      if (occ.source !== 'local') continue; // feed and birthday events are read-only
      const day = dayOf(occ.occurrenceStart);
      if (!day) continue;
      const seen = best.get(occ.id);
      const better = !seen || (day <= now ? seen.day > now || day > seen.day : seen.day > now && day < seen.day);
      if (better) best.set(occ.id, { id: occ.id, title: occ.title, day, label: `${occ.title} · ${format(parseISO(day), 'EEE d MMM')}` });
    }
    const all = [...best.values()];
    return {
      failed: q.isError,
      recent: all.filter((e) => e.day <= now).sort((a, b) => b.day.localeCompare(a.day)),
      upcoming: all.filter((e) => e.day > now).sort((a, b) => a.day.localeCompare(b.day)),
    };
  }, [q.data, q.isError, now]);
}

/** What the form changed, compared with the album as it was when the form opened. */
function changedSince(opened: Album, input: AlbumInput): Partial<AlbumInput> {
  const patch: Partial<AlbumInput> = { ...input };
  if (patch.title === opened.title.trim()) delete patch.title;
  if (patch.description === opened.description.trim()) delete patch.description;
  if (patch.date === opened.date) delete patch.date;
  if (patch.eventId === opened.eventId) delete patch.eventId;
  return patch;
}

/** Create a new album, or edit an existing one when `album` is given. */
export function AlbumForm({ open, onClose, album, onSaved }: { open: boolean; onClose: () => void; album?: Album; onSaved?: (album: Album) => void }) {
  const editing = Boolean(album);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [description, setDescription] = useState('');
  const [eventId, setEventId] = useState<ID | ''>('');
  const [dateTouched, setDateTouched] = useState(false);
  const [titleTouched, setTitleTouched] = useState(false);
  const [showError, setShowError] = useState(false);
  const [isPrivate, setIsPrivate] = useState(false);
  const [keepLocation, setKeepLocation] = useState(false);
  /** The album as the form opened it: it may be changed somewhere else while the form is open. */
  const [opened, setOpened] = useState(album);
  const { me, isAdult, isAdmin } = useAuth();
  // Privacy is the owner's choice: whoever is making it, or the grown-up who made it (an admin once they
  // have left). A private album is only ever seen by its owner, so seeing one means owning it.
  const owner = !album || album.private ? isAdult : isAdult && (album.createdBy ? album.createdBy === me?.id : isAdmin);

  const create = useCreateAlbum();
  const update = useUpdateAlbum();
  const saving = create.isPending || update.isPending;
  const events = useLinkableEvents(open);

  // Reset the form each time it opens.
  useEffect(() => {
    if (!open) return;
    setOpened(album);
    setTitle(album?.title ?? '');
    setDate(album ? (album.date ?? '') : today());
    setDescription(album?.description ?? '');
    setEventId(album?.eventId ?? '');
    setIsPrivate(Boolean(album?.private));
    setKeepLocation(Boolean(album?.keepLocation));
    setDateTouched(editing);
    setTitleTouched(editing);
    setShowError(false);
    // Only when it opens: a background refetch of the album must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The event this album is already linked to may be outside the recent/upcoming window.
  const known = [...events.recent, ...events.upcoming];
  const linkedOutside = Boolean(album?.eventId) && !known.some((e) => e.id === album?.eventId);
  const linked = useQuery({
    queryKey: ['events', 'one', album?.eventId],
    queryFn: () => api.get<CalendarEvent>(`/api/events/${pathId(album?.eventId)}`),
    enabled: open && linkedOutside,
    retry: false,
  });

  const pickEvent = (id: ID | '') => {
    setEventId(id);
    const ev = known.find((e) => e.id === id);
    if (!ev) return;
    if (!titleTouched || !title.trim()) setTitle(ev.title);
    if (!dateTouched) setDate(ev.day);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setShowError(true);
      return;
    }
    const input: AlbumInput = { title: cleanTitle, description: description.trim(), date: date || null, eventId: eventId || null };
    // Only send the privacy settings when they are changed here, so saving something else never touches them.
    if (owner && isPrivate !== Boolean(opened?.private)) input.private = isPrivate;
    if (owner && isPrivate && keepLocation !== Boolean(opened?.keepLocation)) input.keepLocation = keepLocation;
    try {
      if (album) {
        const saved = await update.mutateAsync({ album, patch: changedSince(opened ?? album, input) });
        toast('Album updated', 'success');
        onSaved?.(saved);
      } else {
        const saved = await create.mutateAsync(input);
        onSaved?.(saved);
      }
      onClose();
    } catch (err) {
      toastError(err);
    }
  };

  const hasEvents = known.length > 0 || linkedOutside;
  const formId = 'ph-album-form';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit album' : 'New album'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saving}>
            {editing ? 'Save' : 'Create album'}
          </Button>
        </>
      }
    >
      <form id={formId} className="ph-form" onSubmit={submit} noValidate>
        <Field label="Title" error={showError && !title.trim() ? 'Give the album a name' : undefined}>
          <TextInput
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleTouched(true);
            }}
            placeholder="Cornwall, half-term"
            maxLength={120}
            autoFocus={!editing}
            enterKeyHint="done"
          />
        </Field>
        <Field label="Date">
          <TextInput
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setDateTouched(true);
            }}
          />
        </Field>
        <Field label="Description">
          <TextArea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Who was there, what you got up to…" maxLength={1000} rows={3} />
        </Field>
        {hasEvents && (
          <Field label="Calendar event">
            <Select value={eventId} onChange={(e) => pickEvent(e.target.value)}>
              <option value="">Not linked</option>
              {linkedOutside && album?.eventId && <option value={album.eventId}>{linked.data?.title ?? 'Linked event'}</option>}
              {events.recent.length > 0 && (
                <optgroup label="Recent">
                  {events.recent.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {events.upcoming.length > 0 && (
                <optgroup label="Coming up">
                  {events.upcoming.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </Field>
        )}
        {owner && (
          <details className="ph-more" open={isPrivate || undefined}>
            <summary>More options</summary>
            <Switch
              checked={isPrivate}
              onChange={(v) => {
                setIsPrivate(v);
                if (!v) setKeepLocation(false);
              }}
              label="Private album"
              description={`Only ${album?.ownerless ? 'admins' : 'you'} can see it, and it never shows on the wall display.`}
            />
            {isPrivate && !album?.ownerless && (
              <Switch
                checked={keepLocation}
                onChange={setKeepLocation}
                label="Keep where photos were taken"
                description="Originals of photos you added keep their location when you download them. Shared albums never do."
              />
            )}
          </details>
        )}
      </form>
    </Modal>
  );
}
