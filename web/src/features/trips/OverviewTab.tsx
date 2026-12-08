import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CalendarPlus, ChevronRight, ExternalLink, Luggage, Ticket, Trash2, Wallet } from 'lucide-react';
import type { TripDetail } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, confirmDialog, SectionTitle, toast, toastError } from '../../ui';
import { deleteTrip as deleteTripNow, useTripCalendar } from './api';
import { dateLabel, dayLabelLong, deadlineLine, STATUS_LABEL, useToday } from './format';
import { DayEntry, DocumentCheckRow, LevelIcon, People, Pill } from './parts';

/** Things that need doing, each a tap away from where it gets done. */
function ToSort({ trip, adult }: { trip: TripDetail; adult: boolean }) {
  const toPack = trip.packing.total - trip.packing.packed;
  const rows: { key: string; to: string; icon: React.ReactNode; text: string; tone?: 'danger' | 'warning' }[] = [];

  if (adult) {
    for (const d of trip.deadlines) {
      rows.push({
        key: `${d.kind}-${d.bookingId}`,
        to: 'bookings',
        icon: <Wallet size={18} />,
        text: deadlineLine(d),
        tone: d.daysLeft !== null && d.daysLeft < 0 ? 'danger' : d.daysLeft !== null && d.daysLeft <= 14 ? 'warning' : undefined,
      });
    }
  }
  for (const w of trip.documentWarnings) {
    rows.push({ key: `doc-${w.memberId}-${w.type}`, to: '/trips/documents', icon: <LevelIcon level={w.level} size={18} />, text: w.title, tone: w.level === 'problem' ? 'danger' : w.level === 'check' ? 'warning' : undefined });
  }
  if (trip.phase !== 'past') {
    if (trip.packing.total === 0) rows.push({ key: 'pack-start', to: 'packing', icon: <Luggage size={18} />, text: 'Start a packing list' });
    else if (toPack > 0) rows.push({ key: 'pack', to: 'packing', icon: <Luggage size={18} />, text: `${toPack} ${toPack === 1 ? 'thing' : 'things'} still to pack` });
    if (adult && trip.bookings.length === 0) rows.push({ key: 'book', to: 'bookings', icon: <Ticket size={18} />, text: 'Add your bookings and confirmations' });
  }

  if (!rows.length) {
    return trip.phase === 'past' ? null : (
      <Card className="trips-allsorted">
        <span aria-hidden>🎉</span> All sorted — nothing needs doing right now.
      </Card>
    );
  }
  return (
    <section className="trips-section" aria-label="To sort out">
      <SectionTitle>To sort out</SectionTitle>
      <Card padded={false} className="trips-todo">
        {rows.map((row) => (
          <Link key={row.key} to={row.to} className={row.tone ? `trips-todo__row is-${row.tone}` : 'trips-todo__row'}>
            <span className="trips-todo__icon" aria-hidden>
              {row.icon}
            </span>
            <span className="trips-todo__text">{row.text}</span>
            <ChevronRight size={18} aria-hidden />
          </Link>
        ))}
      </Card>
    </section>
  );
}

function TodayCard({ trip }: { trip: TripDetail }) {
  const here = useToday();
  if (trip.phase !== 'now') return null;
  // The date where the trip is (its own time zone), which is what "today" means on holiday.
  const today = trip.localToday ?? here;
  const day = trip.itinerary.find((d) => d.date === today);
  return (
    <section className="trips-section" aria-label="Today on holiday">
      <SectionTitle action={<Link to="plan">Whole plan</Link>}>Today on holiday</SectionTitle>
      <Card className="trips-today">
        <p className="trips-today__date">{dayLabelLong(today)}</p>
        {day && day.entries.length > 0 ? (
          day.entries.map((entry) => <DayEntry key={entry.key} entry={entry} />)
        ) : (
          <p className="muted">Nothing planned for today. A lazy day, or have a look at the ideas.</p>
        )}
      </Card>
    </section>
  );
}

function Passports({ trip, adult, onEdit }: { trip: TripDetail; adult: boolean; onEdit: () => void }) {
  const report = trip.documents;
  // Nothing useful to say to a child whose own passport is not in question.
  if (!adult && report.checks.length === 0) return null;
  if (report.rule === null && !trip.country && trip.phase === 'past') return null;
  return (
    <section className="trips-section" aria-label="Passports">
      <SectionTitle action={<Link to="/trips/documents">{adult ? 'Manage' : 'See yours'}</Link>}>Passports</SectionTitle>
      <Card className={report.known ? 'trips-passports' : 'trips-passports is-unknown'}>
        <p className="trips-passports__rule">{report.ruleSummary}</p>
        {!report.known && adult && (
          <p className="trips-passports__fix">
            <button type="button" className="trips-linkbtn" onClick={onEdit}>
              Choose the country
            </button>{' '}
            and Homewick will check everyone’s passport against its rules.
          </p>
        )}
        {report.checks.length > 0 && (
          <ul className="trips-checks">
            {report.checks.map((check) => (
              <DocumentCheckRow key={`${check.memberId}-${check.type}-${check.documentId ?? ''}`} check={check} />
            ))}
          </ul>
        )}
        {report.note && <p className="trips-passports__note">{report.note}</p>}
        {report.rule !== 'home' && (
          <a className="trips-extlink" href={report.adviceUrl} target="_blank" rel="noopener noreferrer">
            <span>
              <strong>Check the entry rules on GOV.UK</strong>
              <span>Rules change — this is a guide, not a guarantee</span>
            </span>
            <ExternalLink size={18} aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
        {report.rule !== 'home' && report.rulesReviewed && (
          <p className="muted trips-passports__reviewed">
            Homewick’s rules were last checked against {report.rulesSource ?? 'GOV.UK'} on {dateLabel(report.rulesReviewed)}. They cover British passports, and Irish and EU passports only where they travel freely.
          </p>
        )}
      </Card>
    </section>
  );
}

export function OverviewTab({ trip, onEdit }: { trip: TripDetail; onEdit: () => void }) {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  const calendar = useTripCalendar();
  const qc = useQueryClient();

  const onCalendar = Boolean(trip.calendarEventId);
  const addToCalendar = () => calendar.add.mutate(trip.id, { onSuccess: () => toast('Added to the family calendar', 'success'), onError: toastError });
  const removeFromCalendar = () => calendar.remove.mutate(trip.id, { onSuccess: () => toast('Taken off the calendar'), onError: toastError });

  const deleteTrip = async () => {
    const ok = await confirmDialog({
      title: `Delete ${trip.name}?`,
      body: 'Its bookings, files, plan, ideas, packing lists and budget go with it. A grown-up can put it all back from Recently deleted for a while (it comes off the family calendar, though).',
      confirmLabel: 'Delete trip',
      danger: true,
    });
    if (!ok) return;
    // Leave the page first: it would otherwise keep asking for a trip that no longer exists.
    navigate('/trips');
    deleteTripNow(qc, trip).then(() => toast(`${trip.name} deleted`), toastError);
  };

  return (
    <div className="trips-overview">
      <div className="trips-overview__main">
        <TodayCard trip={trip} />
        <ToSort trip={trip} adult={isAdult} />
        <Passports trip={trip} adult={isAdult} onEdit={onEdit} />
      </div>

      <div className="trips-overview__side">
        <section className="trips-section" aria-label="About this trip">
          <SectionTitle>About this trip</SectionTitle>
          <Card className="trips-about">
            <div className="trips-about__row">
              <span className="trips-about__label">Who’s going</span>
              <People ids={trip.travellerIds} names unassigned={trip.unassigned} />
            </div>
            <div className="trips-about__row">
              <span className="trips-about__label">Status</span>
              <Pill tone={trip.status === 'booked' ? 'good' : trip.status === 'idea' ? 'quiet' : 'info'}>{STATUS_LABEL[trip.status]}</Pill>
            </div>
            {trip.notes && (
              <div className="trips-about__row trips-about__row--notes">
                <span className="trips-about__label">Notes</span>
                <p className="trips-notes">{trip.notes}</p>
              </div>
            )}
            {!trip.startDate && isAdult && (
              <p className="muted">
                No dates yet.{' '}
                <button type="button" className="trips-linkbtn" onClick={onEdit}>
                  Add them
                </button>{' '}
                to start the countdown and lay out the days.
              </p>
            )}
            {isAdult && trip.startDate && (
              <div className="trips-about__actions">
                {onCalendar ? (
                  <>
                    <span className="trips-oncal">
                      <CalendarCheck size={18} aria-hidden /> On the family calendar
                    </span>
                    <Button size="sm" variant="ghost" onClick={removeFromCalendar} loading={calendar.remove.isPending}>
                      Take it off
                    </Button>
                  </>
                ) : (
                  <Button icon={<CalendarPlus size={18} />} onClick={addToCalendar} loading={calendar.add.isPending}>
                    Add to the family calendar
                  </Button>
                )}
              </div>
            )}
          </Card>
        </section>

        {isAdult && (
          <div className="trips-danger">
            <Button variant="ghost" icon={<Trash2 size={16} />} onClick={deleteTrip} className="trips-danger__delete">
              Delete this trip
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
