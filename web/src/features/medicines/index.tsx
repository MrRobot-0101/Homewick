import { Navigate, Route, Routes } from 'react-router-dom';
import { useSettings } from '../../lib/hooks';
import { setHouseholdZone } from '../pets/format';
import { PersonPage } from './PersonPage';
import { TodayPage } from './TodayPage';
import '../pets/pets.css';
import './medicines.css';

/**
 * Medicines — what people in the household take, when, and a log of every dose. A grown-up's medicines are
 * seen only by them and the grown-ups they choose; a child's by the child and the grown-ups. The server
 * enforces all of it; these screens only show what it sends.
 */
export default function MedicinesFeature() {
  setHouseholdZone(useSettings()?.timezone);
  return (
    <Routes>
      <Route index element={<TodayPage />} />
      <Route path="person/:memberId" element={<PersonPage />} />
      <Route path="*" element={<Navigate to="/medicines" replace />} />
    </Routes>
  );
}
