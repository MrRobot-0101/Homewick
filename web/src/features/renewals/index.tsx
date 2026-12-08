import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, Page } from '../../ui';
import { DetailPage } from './DetailPage';
import { EnergyPage } from './EnergyPage';
import { ListPage } from './ListPage';
import './renewals.css';

/**
 * Renewals & bills — insurance, the MOT, energy deals and anything else that
 * comes round. Money matters are for the grown-ups: children (and the shared
 * display) get a friendly note instead, and the server refuses them anyway.
 */
export default function RenewalsFeature() {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  if (!isAdult) {
    return (
      <Page title="Renewals" className="rnw">
        <EmptyState
          icon="🧾"
          title="This bit is for the grown-ups"
          body="Insurance, bills and renewals live here — the boring-but-important stuff. Nothing you need to worry about!"
          action={
            <Button variant="primary" onClick={() => navigate('/')}>
              Back to Today
            </Button>
          }
        />
      </Page>
    );
  }
  return (
    <Routes>
      <Route index element={<ListPage />} />
      <Route path="energy" element={<EnergyPage />} />
      <Route path=":id" element={<DetailPage />} />
      <Route path="*" element={<Navigate to="/renewals" replace />} />
    </Routes>
  );
}
