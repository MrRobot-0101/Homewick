import { Navigate, Route, Routes } from 'react-router-dom';
import { useSettings } from '../../lib/hooks';
import { setHouseholdZone } from './format';
import { HomePage } from './HomePage';
import { ProfilePage } from './ProfilePage';
import { WalksPage } from './WalksPage';
import './pets.css';

/**
 * Pets — who has been fed, who is walking the dog, medicine, the vet, vaccinations,
 * insurance, and weight and health history. Everyone can look; children can tick off
 * feeding and walks; the planning and the money are for the grown-ups.
 */
export default function PetsFeature() {
  // Dates on these pages are the household's, wherever the phone happens to be.
  setHouseholdZone(useSettings()?.timezone);
  return (
    <Routes>
      <Route index element={<HomePage />} />
      <Route path="walks" element={<WalksPage />} />
      <Route path=":id" element={<ProfilePage />} />
      <Route path=":id/:tab" element={<ProfilePage />} />
      <Route path="*" element={<Navigate to="/pets" replace />} />
    </Routes>
  );
}
