import { useEffect, useState, type FormEvent } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { ID, TripBooking, TripBookingInput, TripBookingType, TripDetail } from '@homewick/shared';
import { useMembers } from '../../lib/hooks';
import { CostSplitEditor } from '../costs/CostSplitEditor';
import { checkCost, costDraftFrom, costSplitInput, emptyCost, memberRef, type CostDraft, type PersonRef } from '../costs/costModel';
import { PlusButton } from '../../lib/licence';
import { Button, Field, MemberPicker, Modal, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCreateBooking, useUpdateBooking } from './api';
import { BOOKING_TYPES, bookingMeta, isDate, parseAmount } from './format';
import { Group } from './parts';

interface Draft {
  type: TripBookingType;
  title: string;
  provider: string;
  reference: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  place: string;
  fromPlace: string;
  toPlace: string;
  flightNumber: string;
  checkIn: string;
  memberIds: ID[];
  /** Sharing the cost between people, with who has paid. */
  split: CostDraft;
  cost: string;
  paid: string;
  balanceDueDate: string;
  cancelBy: string;
  contactPhone: string;
  contactUrl: string;
  notes: string;
}

/** Which fields each kind of booking shows, and what they are called — so the form stays short. */
interface Shape {
  title: string | null;
  route: boolean;
  number: string | null;
  place: string | null;
  start: [date: string, time: string | null];
  end: [date: string | null, time: string | null] | null;
  reference: string;
}
const SHAPES: Record<TripBookingType, Shape> = {
  flight: { title: null, route: true, number: 'Flight number', place: null, start: ['Departs', 'At'], end: [null, 'Lands at'], reference: 'Booking reference' },
  train: { title: null, route: true, number: 'Train or coach', place: null, start: ['Departs', 'At'], end: [null, 'Arrives at'], reference: 'Booking reference' },
  ferry: { title: null, route: true, number: 'Sailing or ship', place: null, start: ['Departs', 'At'], end: [null, 'Arrives at'], reference: 'Booking reference' },
  accommodation: { title: null, route: false, number: null, place: 'Address', start: ['Check in', 'From'], end: ['Check out', 'By'], reference: 'Booking reference' },
  'car-hire': { title: null, route: false, number: null, place: 'Pick-up place', start: ['Pick up', 'At'], end: ['Return', 'By'], reference: 'Booking reference' },
  transfer: { title: 'What is it?', route: true, number: null, place: null, start: ['Date', 'At'], end: ['Return or collect', 'At'], reference: 'Booking reference' },
  activity: { title: 'What is it?', route: false, number: null, place: 'Where', start: ['Date', 'Starts'], end: [null, 'Until'], reference: 'Booking reference' },
  insurance: { title: null, route: false, number: null, place: null, start: ['Cover starts', null], end: ['Cover ends', null], reference: 'Policy number' },
  other: { title: 'What is it?', route: false, number: null, place: 'Where', start: ['Date', 'At'], end: ['Until', 'At'], reference: 'Booking reference' },
};

const CHECK_IN_CHOICES = [
  { value: '', label: 'No reminder' },
  { value: '24', label: '24 hours before' },
  { value: '48', label: '2 days before' },
  { value: '72', label: '3 days before' },
  { value: '168', label: '7 days before' },
  { value: '720', label: '30 days before' },
];

const amountText = (n: number | null): string => (n === null || n === 0 ? '' : String(n));

function blank(type: TripBookingType, trip: TripDetail): Draft {
  // Somewhere to stay and car hire usually cover the whole trip; most other things start on day one.
  const whole = type === 'accommodation' || type === 'car-hire' || type === 'insurance';
  return {
    type,
    title: '',
    provider: '',
    reference: '',
    startDate: trip.startDate ?? '',
    startTime: '',
    endDate: whole ? (trip.endDate ?? '') : '',
    endTime: '',
    place: '',
    fromPlace: '',
    toPlace: '',
    flightNumber: '',
    checkIn: '',
    memberIds: [],
    split: emptyCost(),
    cost: '',
    paid: '',
    balanceDueDate: '',
    cancelBy: '',
    contactPhone: '',
    contactUrl: '',
    notes: '',
  };
}

const fromBooking = (b: TripBooking): Draft => ({
  type: b.type,
  title: b.title,
  provider: b.provider,
  reference: b.reference,
  startDate: b.startDate ?? '',
  startTime: b.startTime ?? '',
  endDate: b.endDate ?? '',
  endTime: b.endTime ?? '',
  place: b.place,
  fromPlace: b.fromPlace,
  toPlace: b.toPlace,
  flightNumber: b.flightNumber,
  checkIn: b.checkInOpensHours ? String(b.checkInOpensHours) : '',
  memberIds: b.memberIds,
  split: costDraftFrom(b.costSplit),
  cost: amountText(b.cost),
  paid: amountText(b.paid),
  balanceDueDate: b.balanceDueDate ?? '',
  cancelBy: b.cancelBy ?? '',
  contactPhone: b.contactPhone,
  contactUrl: b.contactUrl,
  notes: b.notes,
});

export interface BookingTarget {
  booking?: TripBooking;
}

/** Add or edit a booking. Adding starts with a grid of kinds; each kind shows only the fields it needs. */
export function BookingEditor({ trip, target, onClose, onSaved }: { trip: TripDetail; target: BookingTarget | null; onClose: () => void; onSaved?: (b: TripBooking) => void }) {
  const create = useCreateBooking();
  const update = useUpdateBooking();
  const members = useMembers();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [otherDay, setOtherDay] = useState(false);
  // The two fold-away sections start open when they already hold something.
  const [moneyOpen, setMoneyOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const editing = target?.booking;

  useEffect(() => {
    if (!target) return;
    const b = target.booking;
    setShowErrors(false);
    setDraft(b ? fromBooking(b) : null);
    setOtherDay(Boolean(b?.endDate && b.endDate !== b.startDate));
    setMoneyOpen(Boolean(b && (b.cost !== null || b.paid || b.balanceDueDate || b.cancelBy || b.costSplit)));
    setMoreOpen(Boolean(b && (b.contactPhone || b.contactUrl || b.notes || b.memberIds.length)));
  }, [target]);

  if (!target) return null;
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  if (!draft) {
    return (
      <Modal open onClose={onClose} title="What have you booked?">
        <div className="trips-kinds">
          {BOOKING_TYPES.map((k) => (
            <button key={k.type} type="button" className="trips-kind" onClick={() => setDraft(blank(k.type, trip))}>
              <span className="trips-kind__emoji" aria-hidden>
                {k.emoji}
              </span>
              <span className="trips-kind__label">{k.label}</span>
            </button>
          ))}
        </div>
      </Modal>
    );
  }

  const meta = bookingMeta(draft.type);
  const shape = SHAPES[draft.type];
  // Travel usually lands the same day, so the arrival date stays hidden until it is needed.
  const showEndDate = shape.end !== null && (shape.end[0] !== null || otherDay);
  const endDateLabel = shape.end?.[0] ?? 'Arrives on';
  const cost = parseAmount(draft.cost);
  const paid = parseAmount(draft.paid);
  const dateError = (v: string) => (v && !isDate(v) ? 'That is not a date' : null);
  const errors = {
    startDate: dateError(draft.startDate) ?? (!draft.startDate && draft.endDate && showEndDate ? 'Add this date too' : null),
    endDate: dateError(draft.endDate) ?? (showEndDate && draft.startDate && draft.endDate && draft.endDate < draft.startDate ? 'This is before the start' : null),
    cost: Number.isNaN(cost) ? 'Just the number, like 1200' : null,
    paid: Number.isNaN(paid) ? 'Just the number, like 300' : cost !== null && paid !== null && !Number.isNaN(cost) && paid > cost ? 'More than the total cost' : null,
    balanceDueDate: dateError(draft.balanceDueDate),
    cancelBy: dateError(draft.cancelBy),
    // Splitting needs a cost to split, and the shares have to add up to it.
    split: draft.split.on && cost !== null && !Number.isNaN(cost) && cost > 0 ? checkCost(draft.split, draft.cost).problem : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const moneyInvalid = Boolean(errors.cost || errors.paid || errors.balanceDueDate || errors.cancelBy || errors.split);
  const canSplit = cost !== null && !Number.isNaN(cost) && cost > 0;
  // Everyone the booking is for (or the whole trip), ready to share the cost. A split already saved for the whole
  // trip stays with the people it was saved with.
  const wholeTrip = editing?.costSplit ? trip.memberIds : trip.travellerIds;
  const going: PersonRef[] = (draft.memberIds.length ? draft.memberIds : wholeTrip).flatMap((id) => {
    const m = members.find((x) => x.id === id);
    return m ? [memberRef(m)] : [];
  });
  const balance = cost !== null && !Number.isNaN(cost) ? Math.max(0, cost - (paid && !Number.isNaN(paid) ? paid : 0)) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (moneyInvalid) setMoneyOpen(true);
    if (invalid) return;
    const input: TripBookingInput = {
      type: draft.type,
      // Kinds without a name field are named by the server from the airline, hotel or destination,
      // so the name keeps up when those change.
      title: shape.title ? draft.title.trim() : '',
      provider: draft.provider.trim(),
      reference: draft.reference.trim(),
      startDate: draft.startDate || null,
      startTime: shape.start[1] && draft.startTime ? draft.startTime : null,
      endDate: showEndDate && draft.endDate ? draft.endDate : null,
      endTime: shape.end?.[1] && draft.endTime ? draft.endTime : null,
      place: shape.place ? draft.place.trim() : '',
      fromPlace: shape.route ? draft.fromPlace.trim() : '',
      toPlace: shape.route ? draft.toPlace.trim() : '',
      flightNumber: shape.number ? draft.flightNumber.trim() : '',
      checkInOpensHours: draft.type === 'flight' && draft.checkIn ? Number(draft.checkIn) : null,
      memberIds: draft.memberIds,
      cost,
      paid: paid ?? 0,
      balanceDueDate: draft.balanceDueDate || null,
      cancelBy: draft.cancelBy || null,
      ...(draft.split.on && canSplit ? { costSplit: costSplitInput(draft.split) } : editing?.costSplit ? { costSplit: null } : {}),
      contactPhone: draft.contactPhone.trim(),
      contactUrl: draft.contactUrl.trim(),
      notes: draft.notes.trim(),
    };
    const done = {
      onSuccess: (saved: TripBooking) => {
        toast(editing ? 'Booking saved' : `${saved.title} added`, 'success');
        onClose();
        onSaved?.(saved);
      },
      onError: toastError,
    };
    if (editing) update.mutate({ tripId: trip.id, id: editing.id, patch: input }, done);
    else create.mutate({ tripId: trip.id, input }, done);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={editing ? 'Edit booking' : `${meta.emoji} ${meta.label}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="trips.manage" variant="primary" type="submit" form="trips-booking-form" loading={create.isPending || update.isPending}>
            {editing ? 'Save' : 'Add booking'}
          </PlusButton>
        </>
      }
    >
      <form id="trips-booking-form" className="trips-form" onSubmit={submit} noValidate>
        {!editing && (
          <button type="button" className="trips-kindback" onClick={() => setDraft(null)}>
            <ChevronLeft size={16} aria-hidden /> A different kind of booking
          </button>
        )}

        {shape.title && (
          <Field label={shape.title}>
            <TextInput value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder={draft.type === 'transfer' ? 'Airport parking' : 'Zoomarine tickets'} maxLength={120} autoFocus={!editing} />
          </Field>
        )}
        <div className="trips-form__row">
          <Field label={meta.provider}>
            <TextInput value={draft.provider} onChange={(e) => set({ provider: e.target.value })} placeholder={meta.providerHint} maxLength={80} autoFocus={!editing && !shape.title} />
          </Field>
          <Field label={shape.reference}>
            <TextInput value={draft.reference} onChange={(e) => set({ reference: e.target.value })} maxLength={60} autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
          </Field>
        </div>

        {shape.route && (
          <div className="trips-form__row">
            <Field label="From">
              <TextInput value={draft.fromPlace} onChange={(e) => set({ fromPlace: e.target.value })} placeholder={draft.type === 'flight' ? 'Gatwick' : ''} maxLength={80} />
            </Field>
            <Field label="To">
              <TextInput value={draft.toPlace} onChange={(e) => set({ toPlace: e.target.value })} placeholder={draft.type === 'flight' ? 'Faro' : ''} maxLength={80} />
            </Field>
          </div>
        )}
        {shape.number && (
          <Field label={shape.number}>
            <TextInput value={draft.flightNumber} onChange={(e) => set({ flightNumber: e.target.value })} placeholder={draft.type === 'flight' ? 'EZY8431' : ''} maxLength={20} autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
          </Field>
        )}
        {shape.place && (
          <Field label={shape.place}>
            <TextInput value={draft.place} onChange={(e) => set({ place: e.target.value })} maxLength={200} />
          </Field>
        )}

        <div className="trips-form__row trips-form__row--when">
          <Field label={shape.start[0]} error={showErrors && errors.startDate}>
            <TextInput type="date" value={draft.startDate} onChange={(e) => set({ startDate: e.target.value })} />
          </Field>
          {shape.start[1] && (
            <Field label={shape.start[1]}>
              <TextInput type="time" value={draft.startTime} onChange={(e) => set({ startTime: e.target.value })} />
            </Field>
          )}
        </div>
        {shape.end && (
          <div className="trips-form__row trips-form__row--when">
            {showEndDate && (
              <Field label={endDateLabel} error={showErrors && errors.endDate}>
                <TextInput type="date" value={draft.endDate} min={draft.startDate || undefined} onChange={(e) => set({ endDate: e.target.value })} />
              </Field>
            )}
            {shape.end[1] && (
              <Field label={shape.end[1]}>
                <TextInput type="time" value={draft.endTime} onChange={(e) => set({ endTime: e.target.value })} />
              </Field>
            )}
          </div>
        )}
        {shape.end && shape.end[0] === null && !otherDay && (
          <button type="button" className="trips-linkbtn trips-linkbtn--start" onClick={() => setOtherDay(true)}>
            Arrives on a different day?
          </button>
        )}

        {draft.type === 'flight' && (
          <Field label="Remind us when online check-in opens" hint={draft.checkIn && !draft.startTime ? 'Needs the departure time' : undefined}>
            <Select value={draft.checkIn} onChange={(e) => set({ checkIn: e.target.value })}>
              {CHECK_IN_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <details className="trips-more" open={moneyOpen}>
          <summary onClick={(e) => (e.preventDefault(), setMoneyOpen((o) => !o))}>Cost and payment dates</summary>
          <div className="trips-more__body">
            <div className="trips-form__row">
              <Field label="Total cost" error={showErrors && errors.cost}>
                <span className="trips-money">
                  <span aria-hidden>£</span>
                  <TextInput value={draft.cost} onChange={(e) => set({ cost: e.target.value })} inputMode="decimal" placeholder="0" aria-label="Total cost in pounds" />
                </span>
              </Field>
              <Field label="Paid so far" error={showErrors && errors.paid} hint={balance !== null && balance > 0 ? `£${balance.toLocaleString('en-GB')} still to pay` : undefined}>
                <span className="trips-money">
                  <span aria-hidden>£</span>
                  <TextInput value={draft.paid} onChange={(e) => set({ paid: e.target.value })} inputMode="decimal" placeholder="0" aria-label="Paid so far in pounds" />
                </span>
              </Field>
            </div>
            <div className="trips-form__row">
              <Field label="Balance due by" error={showErrors && errors.balanceDueDate} hint="Reminders 14 days, 3 days and on the day">
                <TextInput type="date" value={draft.balanceDueDate} onChange={(e) => set({ balanceDueDate: e.target.value })} />
              </Field>
              <Field label="Free to cancel until" error={showErrors && errors.cancelBy}>
                <TextInput type="date" value={draft.cancelBy} onChange={(e) => set({ cancelBy: e.target.value })} />
              </Field>
            </div>
            {canSplit && (
              <CostSplitEditor kind="trip" value={draft.split} onChange={(split) => set({ split })} going={going} totalText={draft.cost} showErrors={showErrors} />
            )}
          </div>
        </details>

        <details className="trips-more" open={moreOpen}>
          <summary onClick={(e) => (e.preventDefault(), setMoreOpen((o) => !o))}>Contact, who it’s for and notes</summary>
          <div className="trips-more__body">
            <div className="trips-form__row">
              <Field label="Phone">
                <TextInput type="tel" value={draft.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} maxLength={40} />
              </Field>
              <Field label="Manage booking link">
                <TextInput value={draft.contactUrl} onChange={(e) => set({ contactUrl: e.target.value })} inputMode="url" placeholder="https://" maxLength={600} />
              </Field>
            </div>
            <Group label="Who is it for?" hint={draft.memberIds.length ? undefined : 'Blank means everyone going'}>
              <MemberPicker multiple value={draft.memberIds} onChange={(memberIds) => set({ memberIds })} />
            </Group>
            <Field label="Notes">
              <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} placeholder="Door code, baggage allowance, what to bring…" maxLength={4000} />
            </Field>
          </div>
        </details>

        {!editing && <p className="trips-quiet">Add files after saving.</p>}
      </form>
    </Modal>
  );
}
