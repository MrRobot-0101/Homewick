import { Navigate, Route, Routes } from 'react-router-dom';
import { DocumentsPage } from './DocumentsPage';
import { LandingPage } from './LandingPage';
import { TripPage } from './TripPage';
import './trips.css';

/**
 * Holidays and trips: the countdown to the next one, bookings and confirmations, a shared
 * day-by-day plan, ideas everyone can vote on, packing lists, passport checks and a budget.
 * Everything is for the whole family except the money, which only grown-ups see
 * (the server refuses children there too).
 */
export default function TripsFeature() {
  return (
    <Routes>
      <Route index element={<LandingPage />} />
      <Route path="documents" element={<DocumentsPage />} />
      <Route path=":id/*" element={<TripPage />} />
      <Route path="*" element={<Navigate to="/trips" replace />} />
    </Routes>
  );
}
