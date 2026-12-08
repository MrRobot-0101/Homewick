import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { BucketPage } from './BucketPage';
import { ComingUpPage } from './ComingUpPage';
import { DateNightsPage } from './DateNightsPage';
import { FormerPage } from './FormerPage';
import { GiftsPage } from './GiftsPage';
import { OccasionPage } from './OccasionPage';
import { WishlistsPage } from './WishlistsPage';
import './occasions.css';

/**
 * Occasions — birthdays, anniversaries and Christmas with their countdowns; gift ideas, budgets
 * and who has bought what (never shown to the person a present is for — the server sees to that);
 * everyone's wishlist; date nights for free evenings; and the family bucket list.
 */
export default function OccasionsFeature() {
  const { isAdult } = useAuth();
  return (
    <Routes>
      <Route index element={<ComingUpPage />} />
      <Route path="o/:id" element={<OccasionPage />} />
      <Route path="gifts" element={<GiftsPage />} />
      <Route path="wishlists" element={<WishlistsPage />} />
      {isAdult && <Route path="dates" element={<DateNightsPage />} />}
      {isAdult && <Route path="former" element={<FormerPage />} />}
      <Route path="bucket" element={<BucketPage />} />
      <Route path="*" element={<Navigate to="/occasions" replace />} />
    </Routes>
  );
}
