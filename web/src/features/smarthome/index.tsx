import { DemoReadOnly } from '../demo';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useFeature } from '../../lib/licence';
import { EmptyState, Page } from '../../ui';
import { Access } from './Access';
import { Dashboard } from './Dashboard';
import { Setup } from './Setup';
import './smarthome.css';

/**
 * Smart home — the family's friendly front for Home Assistant.
 * Everyone sees the dashboard (the server decides what each person may change);
 * set-up is for a family admin, and "who can use what" for grown-ups; the server refuses everyone else anyway.
 */
export default function SmarthomeFeature() {
  const { access, loading } = useFeature('integrations.homeAssistant');
  // On Free there is nothing to load: a plain lock (the Plus note above the page has the link), never "could not be reached".
  if (!loading && access !== 'full') return <SmartHomeLocked />;
  return (
    <Routes>
      <Route index element={<Dashboard />} />
      <Route path="setup" element={<DemoReadOnly message="Integration settings are read-only in the shared demo."><Setup /></DemoReadOnly>} />
      <Route path="access" element={<DemoReadOnly message="Integration settings are read-only in the shared demo."><Access /></DemoReadOnly>} />
      <Route path="*" element={<Navigate to="/smarthome" replace />} />
    </Routes>
  );
}

export function SmartHomeLocked() {
  return (
    <Page title="Smart home" className="sh">
      <EmptyState icon="🔒" title="Part of Homewick Plus" body="Lights, heating and energy from Home Assistant." />
    </Page>
  );
}

