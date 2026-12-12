import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, Pencil } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { ApiRequestError } from '../../lib/api';
import { PlusBadge, usePlusLocked } from '../../lib/licence';
import { Button, EmptyState, LoadingBlock, Page } from '../../ui';
import { useTrip } from './api';
import { BookingsTab } from './BookingsTab';
import { BudgetTab } from './BudgetTab';
import { IdeasTab } from './IdeasTab';
import { ItineraryTab } from './ItineraryTab';
import { OverviewTab } from './OverviewTab';
import { PackingTab } from './PackingTab';
import { LoadError, People, TripCover } from './parts';
import { TripEditor } from './TripEditor';

/** /trips/:id/* — one trip: its cover and countdown, then a tab for each part of it. */
export function TripPage() {
  const { id = '' } = useParams();
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  const query = useTrip(id);
  const [editing, setEditing] = useState(false);
  const locked = usePlusLocked('trips.manage');
  const trip = query.data;

  if (query.isPending) {
    return (
      <Page className="trips">
        <LoadingBlock label="Loading the trip…" />
      </Page>
    );
  }
  if (!trip) {
    const gone = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Page className="trips">
        {gone ? (
          <EmptyState
            icon="🧭"
            title="That trip isn’t here any more"
            body="It may have been deleted."
            action={
              <Button variant="primary" onClick={() => navigate('/trips')}>
                Back to trips
              </Button>
            }
          />
        ) : (
          <LoadError what="the trip" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </Page>
    );
  }

  const toPack = trip.packing.total - trip.packing.packed;
  const tabs = [
    { to: '', label: 'Overview', end: true },
    { to: 'plan', label: 'Plan' },
    { to: 'bookings', label: 'Bookings', count: trip.bookings.length },
    { to: 'ideas', label: 'Ideas', count: trip.ideas.length },
    { to: 'packing', label: 'Packing', count: toPack },
    ...(isAdult ? [{ to: 'budget', label: 'Budget' }] : []),
  ];

  return (
    <Page className="trips trips-trip">
      <div className="trips-topbar">
        <Link to="/trips" className="trips-back">
          <ChevronLeft size={18} aria-hidden /> All trips
        </Link>
        {isAdult && (
          <Button size="sm" variant="ghost" icon={<Pencil size={16} />} onClick={() => setEditing(true)} disabled={locked}>
            Edit {locked && <PlusBadge />}
          </Button>
        )}
      </div>

      <TripCover trip={trip} heading="h1">
        <People ids={trip.travellerIds} size={30} unassigned={trip.unassigned} />
      </TripCover>

      <nav className="trips-tabs" aria-label="Parts of this trip">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => (isActive ? 'is-active' : undefined)}>
            {tab.label}
            {tab.count ? <span className="trips-tabs__count">{tab.count}</span> : null}
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={<OverviewTab trip={trip} onEdit={() => setEditing(true)} />} />
        <Route path="plan" element={<ItineraryTab trip={trip} />} />
        <Route path="bookings" element={<BookingsTab trip={trip} />} />
        <Route path="ideas" element={<IdeasTab trip={trip} />} />
        <Route path="packing" element={<PackingTab trip={trip} />} />
        {isAdult && <Route path="budget" element={<BudgetTab trip={trip} />} />}
        <Route path="*" element={<Navigate to={`/trips/${trip.id}`} replace />} />
      </Routes>

      <TripEditor open={editing} trip={trip} onClose={() => setEditing(false)} />
    </Page>
  );
}
