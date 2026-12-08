import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { ContactsPage } from './ContactsPage';
import { EmergencyPage } from './EmergencyPage';
import { InventoryPage } from './InventoryPage';
import { MaintenancePage } from './MaintenancePage';
import { MortgagePage } from './MortgagePage';
import { MovingFamilyPage, MovingPage } from './MovingPage';
import { OverviewPage } from './OverviewPage';
import { ProjectPage, ProjectsPage } from './ProjectsPage';
import { UtilitiesPage } from './UtilitiesPage';
import './house.css';

/**
 * "Our home" — the inventory, maintenance, the mortgage, bills and meters, trusted tradespeople
 * and projects. All of it is for the grown-ups, except one page: who to ring in an emergency
 * and where the stopcock is, which everyone at home can read, and the family's view of a move once
 * the grown-ups share it. Children land straight on the emergency page (and the server refuses them
 * everything else anyway).
 */
export default function HouseFeature() {
  const { isAdult } = useAuth();
  if (!isAdult) {
    return (
      <Routes>
        <Route path="emergency" element={<EmergencyPage />} />
        <Route path="moving/family" element={<MovingFamilyPage />} />
        <Route path="*" element={<Navigate to="/house/emergency" replace />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route index element={<OverviewPage />} />
      <Route path="inventory" element={<InventoryPage />} />
      <Route path="maintenance" element={<MaintenancePage />} />
      <Route path="mortgage" element={<MortgagePage />} />
      <Route path="utilities" element={<UtilitiesPage />} />
      <Route path="contacts" element={<ContactsPage />} />
      <Route path="emergency" element={<EmergencyPage />} />
      <Route path="projects" element={<ProjectsPage />} />
      <Route path="projects/:id" element={<ProjectPage />} />
      <Route path="moving" element={<MovingPage />} />
      <Route path="moving/family" element={<MovingFamilyPage />} />
      <Route path="*" element={<Navigate to="/house" replace />} />
    </Routes>
  );
}
