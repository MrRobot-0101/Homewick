import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { BookUser, ChevronRight, Luggage, Plus, Wallet } from 'lucide-react';
import type { TripSummary } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Button, EmptyState, LoadingBlock, Page, SectionTitle } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useNextTrip, useTravelDocuments, useTrips } from './api';
import { dateRange, deadlineLine, documentName, nightsLabel, STATUS_LABEL, timeLeft, useToday } from './format';
import { DayEntry, LevelIcon, LoadError, People, Pill, TripCover, tripStyle } from './parts';
import { TripEditor } from './TripEditor';

/** The little facts under the countdown: packing, payments, passports. */
function HeroFacts({ trip, adult }: { trip: TripSummary; adult: boolean }) {
  const toPack = trip.packing.total - trip.packing.packed;
  const mine = trip.packing.mine;
  const nextDeadline = trip.deadlines[0];
  const problems = trip.documentWarnings.filter((w) => w.level === 'problem').length;
  const others = trip.documentWarnings.length - problems;
  return (
    <ul className="trips-facts">
      <li>
        <Luggage size={18} aria-hidden />
        <span>
          {trip.packing.total === 0
            ? 'No packing list yet'
            : toPack === 0
              ? 'Everything is packed'
              : mine && !adult
                ? `${mine.total - mine.packed} of your things still to pack`
                : `${toPack} still to pack`}
        </span>
      </li>
      {adult && nextDeadline && (
        <li className={clsx(nextDeadline.daysLeft !== null && nextDeadline.daysLeft <= 14 && 'is-warning')}>
          <Wallet size={18} aria-hidden />
          <span>
            {deadlineLine(nextDeadline)}
            {trip.deadlines.length > 1 && ` (+${trip.deadlines.length - 1} more)`}
          </span>
        </li>
      )}
      {trip.documentWarnings.length > 0 && (
        <li className={clsx(problems > 0 ? 'is-danger' : 'is-warning')}>
          <LevelIcon level={problems > 0 ? 'problem' : 'check'} size={18} />
          <span>{trip.documentWarnings.length === 1 ? trip.documentWarnings[0].title : problems > 0 ? `${problems} ${problems === 1 ? 'passport needs' : 'passports need'} sorting${others ? `, ${others} to check` : ''}` : `${others} passports to check`}</span>
        </li>
      )}
    </ul>
  );
}

function TripRow({ trip }: { trip: TripSummary }) {
  const where = [trip.destination, trip.country].filter(Boolean).join(', ');
  return (
    <Link to={`/trips/${trip.id}`} className={clsx('trips-row', `trips-row--${trip.phase}`)} style={tripStyle(trip.color)}>
      <span className="trips-row__emoji" aria-hidden>
        {trip.emoji}
      </span>
      <span className="trips-row__text">
        <strong>{trip.name}</strong>
        <span>{[where, trip.startDate ? dateRange(trip.startDate, trip.endDate) : null, trip.startDate ? nightsLabel(trip.nights) : null].filter(Boolean).join(' · ') || 'No dates yet'}</span>
      </span>
      <span className="trips-row__end">
        {trip.phase === 'upcoming' && trip.daysUntil !== null ? (
          <span className="trips-row__sleeps">
            <strong>{trip.daysUntil}</strong> {trip.daysUntil === 1 ? 'sleep' : 'sleeps'}
          </span>
        ) : trip.phase === 'idea' ? (
          <Pill>{trip.startDate ? STATUS_LABEL.idea : 'No dates'}</Pill>
        ) : null}
        <People ids={trip.memberIds} size={22} unassigned={trip.unassigned} />
        <ChevronRight size={18} aria-hidden className="trips-row__go" />
      </span>
    </Link>
  );
}

/** The way in to passports: one line saying whether anything needs attention. */
function DocumentsEntry({ adult }: { adult: boolean }) {
  const today = useToday();
  const docs = useTravelDocuments().data ?? [];
  const members = useMembers();
  const { me } = useAuth();
  const worst = [...docs].filter((d) => d.status === 'expired' || d.status === 'renew-soon').sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0))[0];
  const passports = docs.filter((d) => d.type === 'passport').length;
  let line: string;
  if (worst?.expiryDate) {
    const owner = worst.memberId === me?.id ? 'Your' : `${members.find((m) => m.id === worst.memberId)?.name ?? 'Someone'}’s`;
    line = `${owner} ${worst.type === 'passport' ? 'passport' : documentName(worst)}: ${timeLeft(worst.expiryDate, today).toLowerCase()}`;
  }
  else if (passports) line = adult ? `${passports} ${passports === 1 ? 'passport' : 'passports'} saved — all with plenty of time left` : 'Your passport has plenty of time left';
  else line = adult ? 'Save everyone’s passport dates' : 'A grown-up can add your passport here';
  return (
    <Link to="/trips/documents" className={clsx('trips-docsentry', worst && (worst.status === 'expired' ? 'is-danger' : 'is-warning'))}>
      <span className="trips-docsentry__icon" aria-hidden>
        <BookUser size={22} />
      </span>
      <span className="trips-docsentry__text">
        <strong>Passports and documents</strong>
        <span>{line}</span>
      </span>
      <ChevronRight size={20} aria-hidden />
    </Link>
  );
}

/** /trips — the next trip with its countdown, then everything else. */
export function LandingPage() {
  const { isAdult } = useAuth();
  const trips = useTrips();
  const next = useNextTrip();
  const [adding, setAdding] = useState(false);

  const all = trips.data;
  const hero = next.data?.trip ?? null;
  const groups = useMemo(() => {
    const rest = (all ?? []).filter((t) => t.id !== hero?.id);
    return {
      upcoming: rest.filter((t) => t.phase === 'upcoming' || t.phase === 'now'),
      ideas: rest.filter((t) => t.phase === 'idea'),
      past: rest.filter((t) => t.phase === 'past'),
    };
  }, [all, hero?.id]);

  return (
    <Page
      title="Trips"
      subtitle="Holidays, days out and everything that goes with them"
      className="trips"
      actions={
        isAdult && (
          <PlusLock feature="trips.manage">
            {(locked) => (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)} disabled={locked}>
                Plan a trip {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        )
      }
    >
      {trips.isPending || next.isPending ? (
        <LoadingBlock label="Loading your trips…" />
      ) : trips.isError || !all ? (
        <LoadError what="your trips" error={trips.error} onRetry={() => void trips.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState
          icon="🧳"
          title="Where shall we go?"
          body={
            isAdult
              ? 'Add your next holiday, or just an idea.'
              : 'No trips yet. Ask a grown-up to add the next holiday.'
          }
          action={
            isAdult && (
              <PlusLock feature="trips.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)} disabled={locked}>
                    Plan a trip {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            )
          }
        />
      ) : (
        <>
          {hero && (
            // Named by its contents, which start with the trip's name (an aria-label would hide the rest of what it shows).
            <Link to={`/trips/${hero.id}`} className="trips-hero">
              <TripCover trip={hero}>
                <People ids={hero.travellerIds} size={30} unassigned={hero.unassigned} />
              </TripCover>
              {next.data && next.data.todayEntries.length > 0 && (
                <div className="trips-hero__today">
                  <h3>Today on holiday</h3>
                  {next.data.todayEntries.map((entry) => (
                    <DayEntry key={entry.key} entry={entry} />
                  ))}
                </div>
              )}
              <HeroFacts trip={hero} adult={isAdult} />
            </Link>
          )}

          <DocumentsEntry adult={isAdult} />

          {groups.upcoming.length > 0 && (
            <section className="trips-section" aria-label="Coming up">
              <SectionTitle>{hero ? 'After that' : 'Coming up'}</SectionTitle>
              <div className="trips-rows">
                {groups.upcoming.map((t) => (
                  <TripRow key={t.id} trip={t} />
                ))}
              </div>
            </section>
          )}
          {groups.ideas.length > 0 && (
            <section className="trips-section" aria-label="Ideas">
              <SectionTitle>Ideas</SectionTitle>
              <div className="trips-rows">
                {groups.ideas.map((t) => (
                  <TripRow key={t.id} trip={t} />
                ))}
              </div>
            </section>
          )}
          {groups.past.length > 0 && (
            <section className="trips-section" aria-label="Past trips">
              <SectionTitle>Been there</SectionTitle>
              <div className="trips-rows">
                {groups.past.map((t) => (
                  <TripRow key={t.id} trip={t} />
                ))}
              </div>
            </section>
          )}
          {!hero && groups.upcoming.length === 0 && isAdult && (
            <p className="trips-quiet">Nothing booked at the moment. Give one of your ideas some dates, or plan something new.</p>
          )}
        </>
      )}

      <TripEditor open={adding} onClose={() => setAdding(false)} />
    </Page>
  );
}
