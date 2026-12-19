import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { Copy, ExternalLink, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import type { ID, TripBooking, TripDetail } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Button, confirmDialog, EmptyState, Modal, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { AttachmentCount, Attachments } from '../attachments/Attachments';
import { CostSplitView } from '../costs/CostSplitView';
import { splitWithPaid } from '../costs/costModel';
import { useDeleteBooking, useUpdateBooking } from './api';
import { BookingEditor, type BookingTarget } from './BookingEditor';
import { bookingMeta, dateLabel, dayLabel, inDays, linkHost, money, useToday } from './format';
import { People, Pill } from './parts';
import { safeHref } from '../../lib/safeLink';
import { PhoneLink } from '../demo';

/** "Sat 24 Jul, 06:40 → 09:35" / "Sat 24 Jul → Sat 31 Jul". */
function whenLine(b: TripBooking): string | null {
  if (!b.startDate) return null;
  const start = [dayLabel(b.startDate), b.startTime].filter(Boolean).join(', ');
  if (b.endDate && b.endDate !== b.startDate) return `${start} → ${[dayLabel(b.endDate), b.endTime].filter(Boolean).join(', ')}`;
  return b.endTime ? `${start} → ${b.endTime}` : start;
}

const routeLine = (b: TripBooking): string | null => (b.fromPlace && b.toPlace ? `${b.fromPlace} → ${b.toPlace}` : b.fromPlace || b.toPlace || null);

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied', 'success');
  } catch {
    toast('Could not copy');
  }
}

function MoneyPill({ booking, today }: { booking: TripBooking; today: string }) {
  if (booking.cost === null) return null;
  if (!booking.balance) return <Pill tone="good">Paid</Pill>;
  if (!booking.balanceDueDate) return <Pill tone="warning">{money(booking.balance)} to pay</Pill>;
  const overdue = booking.balanceDueDate < today;
  return <Pill tone={overdue ? 'danger' : 'warning'}>{overdue ? `${money(booking.balance)} overdue` : `${money(booking.balance)} due ${dayLabel(booking.balanceDueDate)}`}</Pill>;
}

function BookingCard({ booking, today, onOpen }: { booking: TripBooking; today: string; onOpen: () => void }) {
  const meta = bookingMeta(booking.type);
  const sub = [booking.provider !== booking.title ? booking.provider : null, booking.flightNumber, routeLine(booking)].filter(Boolean).join(' · ');
  return (
    <button type="button" className="trips-booking" onClick={onOpen}>
      <span className="trips-booking__icon" aria-hidden>
        {meta.emoji}
      </span>
      <span className="trips-booking__text">
        <strong>{booking.title}</strong>
        {sub && <span>{sub}</span>}
        {whenLine(booking) && <span>{whenLine(booking)}</span>}
        <span className="trips-booking__meta">
          {booking.reference && <span className="trips-ref">Ref {booking.reference}</span>}
          <MoneyPill booking={booking} today={today} />
          <AttachmentCount ownerType="trips.booking" ownerId={booking.id} />
        </span>
      </span>
    </button>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="trips-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Everything about one booking, with its confirmation files — the thing to open at the check-in desk. */
function BookingDetail({ trip, booking, onClose, onEdit }: { trip: TripDetail; booking: TripBooking | null; onClose: () => void; onEdit: (b: TripBooking) => void }) {
  const { isAdult } = useAuth();
  const today = useToday();
  const remove = useDeleteBooking();
  const update = useUpdateBooking();
  if (!booking) return null;
  const meta = bookingMeta(booking.type);
  const when = whenLine(booking);
  const route = routeLine(booking);

  const del = async () => {
    if (!(await confirmDialog({ title: `Delete ${booking.title}?`, body: 'Its files go too. It can be restored from Recently deleted for a while.', confirmLabel: 'Delete booking', danger: true }))) return;
    remove.mutate({ tripId: trip.id, id: booking.id }, { onSuccess: () => (toast('Booking deleted'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <>
          <span aria-hidden>{meta.emoji}</span> {booking.title}
        </>
      }
      footer={
        isAdult ? (
          <>
            <Button variant="ghost" className="trips-footer-left trips-danger__delete" icon={<Trash2 size={16} />} onClick={del} loading={remove.isPending}>
              Delete
            </Button>
            <Button icon={<Pencil size={16} />} onClick={() => onEdit(booking)}>
              Edit
            </Button>
          </>
        ) : undefined
      }
    >
      {booking.reference && (
        <div className="trips-refbox">
          <span>
            <span className="trips-refbox__label">{booking.type === 'insurance' ? 'Policy number' : 'Booking reference'}</span>
            <strong className="trips-refbox__value">{booking.reference}</strong>
          </span>
          <Button size="sm" icon={<Copy size={16} />} onClick={() => void copyText(booking.reference)}>
            Copy
          </Button>
        </div>
      )}

      <dl className="trips-facts-grid">
        {booking.provider && booking.provider !== booking.title && <Fact label={meta.provider}>{booking.provider}</Fact>}
        {(route || booking.flightNumber) && <Fact label={booking.type === 'flight' ? 'Flight' : 'Journey'}>{[booking.flightNumber, route].filter(Boolean).join(' · ')}</Fact>}
        {when && <Fact label="When">{when}</Fact>}
        {booking.place && <Fact label="Where">{booking.place}</Fact>}
        {booking.type === 'flight' && booking.checkInOpensHours && (
          <Fact label="Online check-in">
            Opens {booking.checkInOpensHours >= 72 ? `${Math.round(booking.checkInOpensHours / 24)} days` : `${booking.checkInOpensHours} hours`} before
            {booking.startTime ? ` (local time at the airport)` : ''}
          </Fact>
        )}
        <Fact label="Who it’s for">{booking.memberIds.length ? <People ids={booking.memberIds} names size={24} /> : 'Everyone going'}</Fact>
        {booking.cost !== null && (
          <Fact label="Cost">
            {money(booking.cost)}
            {booking.balance ? ` — ${money(booking.paid ?? 0)} paid, ${money(booking.balance)} to pay${booking.balanceDueDate ? ` by ${dateLabel(booking.balanceDueDate)}` : ''}` : ' — paid in full'}
          </Fact>
        )}
        {booking.costSplit && booking.cost !== null && (
          <Fact label="Who has paid">
            <CostSplitView
              split={booking.costSplit}
              total={booking.cost}
              busy={update.isPending}
              onTogglePaid={
                isAdult && !booking.costSplit.shares.some((s) => !s.memberId && !s.guestId)
                  ? (index, paid) => update.mutate({ tripId: trip.id, id: booking.id, patch: { costSplit: splitWithPaid(booking.costSplit!, index, paid) } }, { onError: toastError })
                  : undefined
              }
            />
          </Fact>
        )}
        {booking.cancelBy && (
          <Fact label="Free to cancel until">
            {dateLabel(booking.cancelBy)} <span className="muted">({booking.cancelBy < today ? 'passed' : inDays(Math.round((Date.parse(booking.cancelBy) - Date.parse(today)) / 86_400_000))})</span>
          </Fact>
        )}
        {booking.notes && (
          <Fact label="Notes">
            <span className="trips-notes">{booking.notes}</span>
          </Fact>
        )}
      </dl>

      {(booking.contactPhone || booking.contactUrl) && (
        <div className="trips-contact">
          {booking.contactPhone && (
            <PhoneLink href={`tel:${booking.contactPhone.replace(/[^\d+]/g, '')}`} label="Call" className="trips-contact__btn">
              <Phone size={18} aria-hidden /> {booking.contactPhone}
            </PhoneLink>
          )}
          {booking.contactUrl && (
            <a className="trips-contact__btn" href={safeHref(booking.contactUrl)} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={18} aria-hidden /> {linkHost(booking.contactUrl)}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </div>
      )}

      <Attachments
        ownerType="trips.booking"
        ownerId={booking.id}
        title="Confirmations"
        labels={['Confirmation', 'Ticket', 'Voucher']}
        readOnly={!isAdult}
        emptyHint="No files yet."
      />
    </Modal>
  );
}

/** Bookings and confirmations, in date order. */
export function BookingsTab({ trip }: { trip: TripDetail }) {
  const { isAdult } = useAuth();
  const today = useToday();
  const [params, setParams] = useSearchParams();
  const [openId, setOpenId] = useState<ID | null>(null);
  const [editor, setEditor] = useState<BookingTarget | null>(null);

  // The itinerary links straight to a booking with ?open=<id>.
  const wanted = params.get('open');
  useEffect(() => {
    if (!wanted) return;
    setOpenId(wanted);
    setParams({}, { replace: true });
  }, [wanted, setParams]);

  const open = trip.bookings.find((b) => b.id === openId) ?? null;
  const owed = trip.bookings.reduce((sum, b) => sum + (b.balance ?? 0), 0);
  const total = trip.bookings.reduce((sum, b) => sum + (b.cost ?? 0), 0);

  return (
    <div className="trips-bookings">
      {trip.bookings.length === 0 ? (
        <EmptyState
          icon="🎫"
          title="No bookings yet"
          action={
            isAdult && (
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                    Add a booking {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            )
          }
        />
      ) : (
        <>
          <div className="trips-tabbar">
            <p className="muted">
              {trip.bookings.length} {trip.bookings.length === 1 ? 'booking' : 'bookings'}
              {isAdult && total > 0 && (
                <>
                  {' '}
                  · {money(total)} in all{owed > 0 ? <strong className={clsx('trips-owed')}> · {money(owed)} still to pay</strong> : ' · all paid'}
                </>
              )}
            </p>
            {isAdult && (
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                    Add a booking {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            )}
          </div>
          <div className="trips-booking-list">
            {trip.bookings.map((b) => (
              <BookingCard key={b.id} booking={b} today={today} onOpen={() => setOpenId(b.id)} />
            ))}
          </div>
        </>
      )}

      <BookingDetail
        trip={trip}
        booking={editor ? null : open}
        onClose={() => setOpenId(null)}
        onEdit={(booking) => setEditor({ booking })}
      />
      {/* After adding, open the booking so the confirmation can be attached straight away. */}
      <BookingEditor trip={trip} target={editor} onClose={() => setEditor(null)} onSaved={(saved) => setOpenId(saved.id)} />
    </div>
  );
}
