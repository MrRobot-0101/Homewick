import { Fragment, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { keptFor, useAuth } from './lib/auth';
import { lazyPart } from './lib/lazyPart';
import { useRealtime } from './lib/realtime';
import { useAppearanceSync } from './lib/theme';
import { AppShell } from './shell/AppShell';
import { JoinPage, LoginPage, NewDevicePage, PinUpdatePage, SetPinPage, SetupPage } from './features/auth/AuthPages';
import { ParentPinHost } from './features/auth/ParentPin';
import { LoadingBlock } from './ui';
import { takeLandingNotification } from './pwa/opened';

import { AreaGate } from './shell/areas';
const Home = lazyPart(() => import('./features/home'));
const Calendar = lazyPart(() => import('./features/calendar'));
const Lists = lazyPart(() => import('./features/lists'));
const Chores = lazyPart(() => import('./features/chores'));
const Photos = lazyPart(() => import('./features/photos'));
const Discover = lazyPart(() => import('./features/discover'));
const Assistant = lazyPart(() => import('./features/assistant'));
const Renewals = lazyPart(() => import('./features/renewals'));
const Occasions = lazyPart(() => import('./features/occasions'));
const Pets = lazyPart(() => import('./features/pets'));
const Medicines = lazyPart(() => import('./features/medicines'));
const Trips = lazyPart(() => import('./features/trips'));
const House = lazyPart(() => import('./features/house'));
const Money = lazyPart(() => import('./features/money'));
const Vehicles = lazyPart(() => import('./features/vehicles'));
const Meals = lazyPart(() => import('./features/meals'));
const Smarthome = lazyPart(() => import('./features/smarthome'));
const AttachmentsDemo = lazyPart(() => import('./features/attachments/Demo'));
const FilePage = lazyPart(() => import('./features/attachments/FilePage'));
const Settings = lazyPart(() => import('./features/settings'));
const Search = lazyPart(() => import('./features/search'));
import { readJoinCode } from './lib/joinCode';
import { cameFromStart } from './lib/startSite';
import { BackToStart, StartJoinPage } from './features/auth/StartJoinPage';
import { DisplayRecoveryBoundary } from './features/display/DisplayRecoveryBoundary';
const Display = lazyPart(() => import('./features/display'));

// Opened by tapping a notification: take its id out of the address before the router reads it.
takeLandingNotification();

export function App() {
  const { status, isDisplay } = useAuth();
  const { pathname } = useLocation();
  const signedIn = Boolean(status.session);
  useRealtime(signedIn);
  useAppearanceSync();

  // An invite or PIN reset link works whoever was signed in on this browser before.
  if (pathname === '/join' && (!signedIn || readJoinCode() !== null)) return <JoinPage />;
  // A wall display sent by start.homewick.app with its ticket (Homewick Cloud).
  if (pathname === '/display/join') return <StartJoinPage />;
  if (!status.setupComplete) return <SetupPage />;
  // A device the household has not approved sees nothing but how to ask (the server sends nothing else).
  // ...and one it sent that this household does not trust (any more): back there for a new code, not this page's own.
  if (!signedIn && cameFromStart()) return <BackToStart />;
  if (!signedIn) return status.device?.status === 'approved' && status.device.kind !== 'display' ? <LoginPage /> : <NewDevicePage />;
  if (status.session?.mustSetPin) return <SetPinPage />;
  if (status.session?.pinUpdate) return <PinUpdatePage />;

  return (
    <Suspense fallback={<LoadingBlock />}>
      {/* Somebody else signing in (from another tab, or a link), or a new role, starts every screen again: nothing half-typed or on show carries over. */}
      <Fragment key={keptFor(status)}>
        <ParentPinHost />
        <Routes>
          <Route path="/display" element={<DisplayRecoveryBoundary kiosk={isDisplay}><Display /></DisplayRecoveryBoundary>} />
          {isDisplay ? (
            <Route path="*" element={<Navigate to="/display" replace />} />
          ) : (
            <Route element={<AppShell />}>
              <Route index element={<Home />} />
              <Route path="calendar/*" element={<Calendar />} />
              <Route path="lists/*" element={<AreaGate module="lists"><Lists /></AreaGate>} />
              <Route path="chores/*" element={<AreaGate module="chores"><Chores /></AreaGate>} />
              <Route path="photos/*" element={<AreaGate module="photos"><Photos /></AreaGate>} />
              <Route path="discover/*" element={<AreaGate module="discover"><Discover /></AreaGate>} />
              <Route path="assistant/*" element={<Assistant />} />
              <Route path="renewals/*" element={<AreaGate module="renewals"><Renewals /></AreaGate>} />
              <Route path="occasions/*" element={<AreaGate module="occasions"><Occasions /></AreaGate>} />
              <Route path="pets/*" element={<AreaGate module="pets"><Pets /></AreaGate>} />
              <Route path="medicines/*" element={<AreaGate module="medicines"><Medicines /></AreaGate>} />
              <Route path="trips/*" element={<AreaGate module="trips"><Trips /></AreaGate>} />
              <Route path="house/*" element={<AreaGate module="house"><House /></AreaGate>} />
              <Route path="money/*" element={<AreaGate module="money"><Money /></AreaGate>} />
              <Route path="vehicles/*" element={<AreaGate module="vehicles"><Vehicles /></AreaGate>} />
              <Route path="meals/*" element={<AreaGate module="meals"><Meals /></AreaGate>} />
              <Route path="smarthome/*" element={<AreaGate module="smarthome"><Smarthome /></AreaGate>} />
              {import.meta.env.DEV && <Route path="dev/attachments" element={<AttachmentsDemo />} />}
              <Route path="files/:id" element={<FilePage />} />
              <Route path="settings/*" element={<Settings />} />
              <Route path="search" element={<Search />} />
              <Route path="share-target" element={<Navigate to="/photos?shared=1" replace />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          )}
        </Routes>
      </Fragment>
    </Suspense>
  );
}
