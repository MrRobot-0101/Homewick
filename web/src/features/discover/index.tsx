import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BadgePercent, CalendarDays, Heart, Lightbulb, MapPinned, RefreshCw, Settings2, Sparkles, Tag, Ticket, TicketCheck, Trees, UtensilsCrossed, Wine } from 'lucide-react';
import type { IsoDate } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { lazyPart } from '../../lib/lazyPart';
import { IconButton, LoadingBlock, Page, SegmentedControl, toast, toastError } from '../../ui';
import { ActionToastHost } from './actionToast';
import { AddToCalendarSheet } from './AddToCalendarSheet';
import { Deals } from './Deals';
import type { CalendarDraft } from './drafts';
import { ForYou } from './ForYou';
import { PlanHub } from './plan/PlanHub';
import { PlanView } from './plan/PlanView';
import { DiscoverSettings } from './local/DiscoverSettings';
import { EventDetail } from './local/EventDetail';
import { EventSources } from './local/EventSources';
import { LocalEventsView } from './local/LocalEventsView';
import { PlacesView } from './places/PlacesView';
import { CreditsPage } from './places/CreditsPage';
import { HiddenPlacesPage } from './places/HiddenPlacesPage';
import { oneOf, useUrlState } from './urlState';
import './discover.css';
import './local/local.css';

/*
 * Mount points for the offers sections (owned by the offers work): one route and one default-exported
 * component each. Add a section by adding a line to SECTIONS and a <Route> below.
 */
const ExclusiveOffers = lazyPart(() => import('./offers/ExclusiveOffers'));
const FreeTickets = lazyPart(() => import('./offers/FreeTickets'));

/** Discover's sections, in the family's order. `path` is relative to /discover. */
const SECTIONS: { path: string; label: string; icon: ReactNode }[] = [
  { path: 'plan', label: 'Plan my day', icon: <Sparkles size={16} aria-hidden="true" /> },
  { path: '', label: "What's On", icon: <Ticket size={16} aria-hidden="true" /> },
  { path: 'places', label: 'Places near you', icon: <MapPinned size={16} aria-hidden="true" /> },
  { path: 'days-out', label: 'Days Out', icon: <Trees size={16} aria-hidden="true" /> },
  { path: 'food-drink', label: 'Food & Drink', icon: <UtensilsCrossed size={16} aria-hidden="true" /> },
  { path: 'offers', label: 'Exclusive Offers', icon: <BadgePercent size={16} aria-hidden="true" /> },
  { path: 'free-tickets', label: 'Free Tickets', icon: <TicketCheck size={16} aria-hidden="true" /> },
  { path: 'date-nights', label: 'Date Nights', icon: <Wine size={16} aria-hidden="true" /> },
  { path: 'saved', label: 'Saved', icon: <Heart size={16} aria-hidden="true" /> },
  // "By month", not "Calendar": the family calendar is something else.
  { path: 'calendar', label: 'By month', icon: <CalendarDays size={16} aria-hidden="true" /> },
];

/** Not for a wall display: these are asked for as yourself. */
const MEMBER_SECTIONS = new Set(['plan', 'places']);

type DaysOutView = 'events' | 'ideas' | 'deals';
const DAYS_OUT_VIEWS: readonly DaysOutView[] = ['events', 'ideas', 'deals'];
const DAYS_OUT_OPTIONS = [
  {
    value: 'events' as const,
    label: (
      <span className="dsc-tablabel">
        <Trees size={16} aria-hidden="true" />
        Events
      </span>
    ),
  },
  {
    value: 'ideas' as const,
    label: (
      <span className="dsc-tablabel">
        <Lightbulb size={16} aria-hidden="true" />
        Ideas
      </span>
    ),
  },
  {
    value: 'deals' as const,
    label: (
      <span className="dsc-tablabel">
        <Tag size={16} aria-hidden="true" />
        Deals
      </span>
    ),
  },
];

/** Offers and deals are for grown-ups: a child's account is not shown them (the server sends none either). */
const GROWN_UP_SECTIONS = new Set(['offers', 'free-tickets', 'date-nights']);

/** Days Out: local days out, plus Homewick's weather-and-calendar ideas and the household's deal feeds. */
function DaysOut({ onAdd }: { onAdd: (d: CalendarDraft) => void }) {
  const navigate = useNavigate();
  const { role } = useAuth();
  const child = role === 'child';
  const [params, setParams] = useUrlState();
  const asked = oneOf(params.get('view'), DAYS_OUT_VIEWS, 'events');
  const view = child && asked === 'deals' ? 'events' : asked;
  const showDay = (date: IsoDate) => {
    navigate(`/discover?when=dates&from=${date}&to=${date}`);
    window.scrollTo({ top: 0 });
  };
  return (
    <>
      <div className="dsc-tabs">
        <SegmentedControl options={child ? DAYS_OUT_OPTIONS.filter((o) => o.value !== 'deals') : DAYS_OUT_OPTIONS} value={view} onChange={(next) => setParams({ view: next === 'events' ? null : next }, { push: true })} size="sm" />
      </div>
      {view === 'events' && <LocalEventsView section="days-out" />}
      {view === 'ideas' && <ForYou onAdd={onAdd} onPickDay={showDay} />}
      {view === 'deals' && <Deals />}
    </>
  );
}

/** Old links (?tab=…) from before Discover had sections. */
function LegacyTab() {
  const [params] = useUrlState();
  const tab = params.get('tab');
  if (tab === 'for-you') return <Navigate to="/discover/days-out?view=ideas" replace />;
  if (tab === 'deals') return <Navigate to="/discover/days-out?view=deals" replace />;
  return <Navigate to="/discover" replace />;
}

const sectionLoading = <LoadingBlock label="Loading…" />;

/** Discover — local events from official listings, days out, food and drink, offers and free tickets. */
export default function DiscoverFeature() {
  const qc = useQueryClient();
  const { isAdult, role } = useAuth();
  const location = useLocation();
  const [params] = useUrlState();
  const [draft, setDraft] = useState<CalendarDraft | null>(null);
  const closeSheet = useCallback(() => setDraft(null), []);
  const member = role !== null && role !== 'display';

  const refresh = useMutation({
    mutationFn: () => api.post<{ ok: true }>('/api/discover/refresh'),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['discover'] });
      toast('Refreshed', 'success');
    },
    onError: toastError,
  });

  const legacy = location.pathname.replace(/\/+$/, '') === '/discover' && params.has('tab');
  const daysOut = location.pathname.startsWith('/discover/days-out');

  // On a phone the sections scroll sideways: keep the one being shown in view (only the row moves, never the page).
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = nav.current;
    const link = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !link || row.scrollWidth <= row.clientWidth) return;
    const left = link.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
    if (left < row.scrollLeft || left + link.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, left - (row.clientWidth - link.offsetWidth) / 2);
  }, [location.pathname]);

  return (
    <Page
      className="dsc"
      title="Discover"
      actions={
        <span className="lev-actions">
          {isAdult && daysOut && (
            <IconButton label="Refresh ideas" variant="solid" className={clsx('dsc-refresh', refresh.isPending && 'is-spinning')} disabled={refresh.isPending} onClick={() => refresh.mutate()}>
              <RefreshCw size={20} />
            </IconButton>
          )}
          {member && (
            <NavLink to="/discover/settings" className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" aria-label="Discover settings and calendar links" title="Settings and calendar links">
              <Settings2 size={20} />
            </NavLink>
          )}
        </span>
      }
    >
      <nav className="lev-nav" aria-label="Discover sections" ref={nav}>
        {SECTIONS.filter((s) => (role !== 'child' || !GROWN_UP_SECTIONS.has(s.path)) && (member || !MEMBER_SECTIONS.has(s.path))).map((s) => (
          <NavLink key={s.path} to={s.path ? `/discover/${s.path}` : '/discover'} end className={({ isActive }) => clsx('lev-nav__link', isActive && 'is-active')}>
            {s.icon}
            <span>{s.label}</span>
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={legacy ? <LegacyTab /> : <LocalEventsView section="whats-on" />} />
        <Route path="plan" element={member ? <PlanHub /> : <Navigate to="/discover" replace />} />
        <Route path="plan/:id" element={member ? <PlanView /> : <Navigate to="/discover" replace />} />
        <Route path="places" element={member ? <PlacesView /> : <Navigate to="/discover" replace />} />
        <Route path="places/hidden" element={member ? <HiddenPlacesPage /> : <Navigate to="/discover" replace />} />
        <Route path="credits" element={<CreditsPage />} />
        <Route path="days-out" element={<DaysOut onAdd={setDraft} />} />
        <Route path="food-drink" element={<LocalEventsView section="food-drink" />} />
        <Route
          path="offers"
          element={
            role === 'child' ? (
              <Navigate to="/discover" replace />
            ) : (
              <Suspense fallback={sectionLoading}>
                <ExclusiveOffers />
              </Suspense>
            )
          }
        />
        <Route
          path="free-tickets"
          element={
            role === 'child' ? (
              <Navigate to="/discover" replace />
            ) : (
              <Suspense fallback={sectionLoading}>
                <FreeTickets />
              </Suspense>
            )
          }
        />
        <Route path="date-nights" element={role === 'child' ? <Navigate to="/discover" replace /> : <LocalEventsView section="date-nights" />} />
        <Route path="saved" element={<LocalEventsView section="saved" />} />
        <Route path="calendar" element={<LocalEventsView section="calendar" />} />
        <Route path="event/:id" element={<EventDetail />} />
        <Route path="settings" element={<DiscoverSettings />} />
        <Route path="sources" element={<EventSources />} />
        <Route path="*" element={<Navigate to="/discover" replace />} />
      </Routes>

      <AddToCalendarSheet draft={draft} onClose={closeSheet} />
      <ActionToastHost />
    </Page>
  );
}
