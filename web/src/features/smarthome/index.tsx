import { Navigate, Route, Routes } from 'react-router-dom';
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
  return (
    <Routes>
      <Route index element={<Dashboard />} />
      <Route path="setup" element={<Setup />} />
      <Route path="access" element={<Access />} />
      <Route path="*" element={<Navigate to="/smarthome" replace />} />
    </Routes>
  );
}
