import { DemoReadOnly } from '../demo';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, Page } from '../../ui';
import { ChargingSetupPage } from './ChargingSetupPage';
import { ListPage } from './ListPage';
import { VehiclePage } from './VehiclePage';
import './vehicles.css';

/**
 * Vehicles — the family's cars: key dates, mileage, finance, the next car, and for cars that
 * plug in, the battery and the cheapest time to charge. Money matters are for the grown-ups:
 * children (and the shared display) get a friendly note instead, and the server refuses them anyway.
 */
export default function VehiclesFeature() {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  if (!isAdult) {
    return (
      <Page title="Vehicles" className="veh">
        <EmptyState
          icon="🚗"
          title="This bit is for the grown-ups"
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
      <Route path="charging" element={<DemoReadOnly message="Integration settings are read-only in the shared demo."><ChargingSetupPage /></DemoReadOnly>} />
      <Route path=":id" element={<VehiclePage />} />
      <Route path="*" element={<Navigate to="/vehicles" replace />} />
    </Routes>
  );
}
