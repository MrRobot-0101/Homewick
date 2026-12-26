import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ID, TripCountry, TripDetail, TripInput, TripStatus, TripSummary } from '@homewick/shared';
import { PlusButton } from '../../lib/licence';
import { Button, ColorPicker, EmojiPicker, Field, MemberPicker, Modal, SegmentedControl, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCountries, useCreateTrip, useUpdateTrip } from './api';
import { isDate, STATUS_LABEL, TRIP_EMOJI, TRIP_TIME_ZONES } from './format';
import { Group } from './parts';

interface Draft {
  name: string;
  emoji: string;
  destination: string;
  /** A country from the list, '' for none, or OTHER with the name typed in `otherCountry`. */
  country: string;
  otherCountry: string;
  startDate: string;
  endDate: string;
  memberIds: ID[];
  status: TripStatus;
  color: string;
  notes: string;
  /** '' = the same as home. */
  timezone: string;
}

const OTHER = '__other__';

const blank = (): Draft => ({
  name: '',
  emoji: '🏖️',
  destination: '',
  country: '',
  otherCountry: '',
  startDate: '',
  endDate: '',
  memberIds: [],
  status: 'planned',
  color: '#2F7F86',
  notes: '',
  timezone: '',
});

const norm = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The listed country a name means, by name or alias ("Tenerife" → Spain); null when Homewick does not know it. */
export function matchCountry(text: string, countries: TripCountry[]): TripCountry | null {
  const key = norm(text);
  if (!key) return null;
  return countries.find((c) => norm(c.name) === key || c.aliases.some((a) => norm(a) === key)) ?? null;
}

const fromTrip = (t: TripSummary, countries: TripCountry[]): Draft => {
  const listed = countries.find((c) => norm(c.name) === norm(t.country));
  return {
    name: t.name,
    emoji: t.emoji,
    destination: t.destination,
    country: !t.country ? '' : listed ? listed.name : OTHER,
    otherCountry: listed ? '' : t.country,
    startDate: t.startDate ?? '',
    endDate: t.endDate ?? '',
    memberIds: t.memberIds,
    status: t.status,
    color: t.color,
    notes: t.notes,
    timezone: t.timezone ?? '',
  };
};

const STATUSES: TripStatus[] = ['idea', 'planned', 'booked', 'done'];

/** Add a trip, or edit one. `trip` undefined = new. */
export function TripEditor({ open, trip, onClose }: { open: boolean; trip?: TripDetail | TripSummary; onClose: () => void }) {
  const navigate = useNavigate();
  const create = useCreateTrip();
  const update = useUpdateTrip();
  const countriesQuery = useCountries();
  const countries = countriesQuery.data ?? [];
  const [draft, setDraft] = useState<Draft>(blank);
  const [showErrors, setShowErrors] = useState(false);
  // What has been chosen by hand since the sheet opened.
  const [statusTouched, setStatusTouched] = useState(false);
  const [peopleTouched, setPeopleTouched] = useState(false);

  // Filled in when the sheet opens (or once the country list arrives) — never again while it is
  // open, so someone ticking a packing item elsewhere does not wipe what is being typed here.
  const tripId = trip?.id ?? null;
  const countriesReady = countriesQuery.data !== undefined;
  useEffect(() => {
    if (!open) return;
    setDraft(trip ? fromTrip(trip, countries) : blank());
    setShowErrors(false);
    setStatusTouched(false);
    setPeopleTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tripId, countriesReady]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const errors = {
    name: draft.name.trim() ? null : 'Give the trip a name',
    startDate: draft.startDate && !isDate(draft.startDate) ? 'That is not a date' : !draft.startDate && draft.endDate ? 'Add the day you leave too' : null,
    endDate: draft.endDate && !isDate(draft.endDate) ? 'That is not a date' : draft.startDate && draft.endDate && draft.endDate < draft.startDate ? 'This is before you leave' : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const saving = create.isPending || update.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (invalid) return;
    const input: TripInput = {
      name: draft.name.trim(),
      emoji: draft.emoji,
      destination: draft.destination.trim(),
      country: (draft.country === OTHER ? draft.otherCountry : draft.country).trim(),
      timezone: draft.timezone || null,
      startDate: draft.startDate || null,
      endDate: draft.startDate ? draft.endDate || draft.startDate : null,
      memberIds: draft.memberIds,
      // A new trip with no dates and nothing chosen is an idea for now.
      status: !trip && !statusTouched && !draft.startDate ? 'idea' : draft.status,
      color: draft.color,
      notes: draft.notes.trim(),
    };
    if (trip) {
      // Who is going is sent only when it was chosen here: a trip with nobody left on it is not one for everyone.
      const { memberIds, ...others } = input;
      update.mutate(
        { id: trip.id, patch: peopleTouched ? input : others },
        {
          onSuccess: () => {
            toast('Trip saved', 'success');
            onClose();
          },
          onError: toastError,
        },
      );
    } else {
      create.mutate(input, {
        onSuccess: (saved) => {
          toast(`${saved.name} added`, 'success');
          onClose();
          navigate(`/trips/${saved.id}`);
        },
        onError: toastError,
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={trip ? 'Edit trip' : 'Plan a trip'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="trips.manage" variant="primary" type="submit" form="trips-trip-form" loading={saving}>
            {trip ? 'Save' : 'Add trip'}
          </PlusButton>
        </>
      }
    >
      <form id="trips-trip-form" className="trips-form" onSubmit={submit} noValidate>
        <Field label="What shall we call it?" error={showErrors && errors.name}>
          <TextInput value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Summer in Portugal" autoFocus={!trip} maxLength={80} />
        </Field>
        <Group label="Pick a picture">
          <EmojiPicker value={draft.emoji} onChange={(emoji) => set({ emoji })} options={TRIP_EMOJI.includes(draft.emoji) ? TRIP_EMOJI : [draft.emoji, ...TRIP_EMOJI]} />
        </Group>
        <div className="trips-form__row">
          <Field label="Where to?">
            <TextInput value={draft.destination} onChange={(e) => set({ destination: e.target.value })} placeholder="Albufeira" maxLength={80} />
          </Field>
          <Field label="Country">
            <Select value={draft.country} onChange={(e) => set({ country: e.target.value })}>
              <option value="">Not decided yet</option>
              {countries.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
              <option value={OTHER}>Somewhere else…</option>
            </Select>
          </Field>
        </div>
        {draft.country === OTHER && <OtherCountry value={draft.otherCountry} countries={countries} onChange={(otherCountry) => set({ otherCountry })} />}
        <div className="trips-form__row">
          <Field label="Leaving" error={showErrors && errors.startDate}>
            <TextInput
              type="date"
              value={draft.startDate}
              onChange={(e) => {
                const startDate = e.target.value;
                // Keep the end sensible as the start moves.
                // Dates for an idea that had none make it a plan, shown below where it can be changed back.
                const wasIdea = trip?.status === 'idea' && !trip.startDate && !statusTouched;
                set({ startDate, endDate: draft.endDate && draft.endDate < startDate ? startDate : draft.endDate, ...(wasIdea ? { status: startDate ? 'planned' : 'idea' } : {}) });
              }}
            />
          </Field>
          <Field label="Coming home" error={showErrors && errors.endDate}>
            <TextInput type="date" value={draft.endDate} min={draft.startDate || undefined} onChange={(e) => set({ endDate: e.target.value })} />
          </Field>
        </div>
        <Field label="Time zone there">
          <Select value={draft.timezone} onChange={(e) => set({ timezone: e.target.value })}>
            <option value="">Same as home</option>
            {draft.timezone && !TRIP_TIME_ZONES.some((z) => z.value === draft.timezone) && <option value={draft.timezone}>{draft.timezone}</option>}
            {TRIP_TIME_ZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </Select>
        </Field>
        <Group label="Who’s going?" hint={trip?.unassigned && !peopleTouched ? 'Nobody is named at the moment. Pick who’s going.' : draft.memberIds.length ? undefined : 'Blank means the whole family'}>
          <MemberPicker
            multiple
            value={draft.memberIds}
            onChange={(memberIds) => {
              setPeopleTouched(true);
              set({ memberIds });
            }}
          />
        </Group>
        <Group label="How far along is it?">
          <SegmentedControl
            size="sm"
            options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            value={draft.status}
            onChange={(status) => {
              setStatusTouched(true);
              set({ status });
            }}
          />
        </Group>
        <Group label="Colour">
          <ColorPicker value={draft.color} onChange={(color) => set({ color })} />
        </Group>
        <Field label="Notes">
          <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={3} placeholder="Anything worth remembering" maxLength={4000} />
        </Field>
      </form>
    </Modal>
  );
}

/** A country typed in by hand: says whether Homewick recognises it for passport checks. */
function OtherCountry({ value, countries, onChange }: { value: string; countries: TripCountry[]; onChange: (value: string) => void }) {
  const match = matchCountry(value, countries);
  const hint = !value.trim()
    ? 'An island or region is fine'
    : match
      ? `Passport checks use ${match.name}`
      : 'Not recognised, so passports can’t be checked';
  return (
    <Field label="Which country?" hint={hint}>
      <TextInput value={value} onChange={(e) => onChange(e.target.value)} placeholder="Tenerife" maxLength={60} autoFocus />
    </Field>
  );
}
