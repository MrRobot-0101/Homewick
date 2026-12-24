import { useState, type MouseEvent } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Menu, SlidersHorizontal, Star } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../lib/auth';
import { Avatar, Logo, Modal } from '../ui';
import { NotificationBell } from '../features/notifications/NotificationBell';
import { NotificationItemBar } from '../features/notifications/NotificationItemBar';
import { OutboxStatus } from './OutboxStatus';
import { PlusPageNote } from './PlusPageNote';
import { SearchButton } from '../features/search/SearchButton';
import { LocationIndicator, LocationReporter } from '../features/location/LocationReporter';
import { Ember } from '../features/assistant/Ember';
import { useAssistantStatus } from '../features/assistant/data';
import { DemoBadge, useRootClass } from '../features/demo';
import { useAreas } from './areas';
import './shell.css';


/** The household's name is always shown in full: longer names step down in size and wrap instead of being cut off. */
export function householdNameSize(name: string): string | undefined {
  const n = [...name.trim()].length;
  if (n > 44) return 'is-name-xxs';
  if (n > 30) return 'is-name-xs';
  if (n > 18) return 'is-name-sm';
  if (n > 13) return 'is-name-md';
  return undefined;
}

/** Moves keyboard focus past the menus, so the next Tab lands inside the page (the URL hash is left alone). */
function skipToMain(e: MouseEvent<HTMLAnchorElement>) {
  const main = document.getElementById('main');
  if (!main) return;
  e.preventDefault();
  main.focus();
  main.scrollIntoView();
}

export function AppShell() {
  const { me, status, isDisplay } = useAuth();
  const [moreOpen, setMoreOpen] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onAssistant = pathname.startsWith('/assistant');
  // Today carries its own "Ask Ember" action, so the header does not offer a second one there (one default route on the first screen).
  const onToday = pathname === '/';
  // Ember's button only for people who can use it (household on, and a child only once approved).
  const emberStatus = useAssistantStatus(Boolean(me) && !isDisplay);
  const showEmber = !onAssistant && Boolean(me) && !isDisplay && emberStatus.data?.available === true;
  const { groups, tabs, moreGroups, favourites } = useAreas();
  const moreActive = moreGroups.some((g) => g.areas.some((n) => pathname.startsWith(n.to)));
  // Lets the demo badge and the safe-area rules know the shell's navigation is on screen (see demo.css).
  useRootClass('hw-shell');

  return (
    <div className="shell">
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to main content
      </a>
      <aside className="shell__sidebar">
        <div className="shell__brand">
          <Logo variant="full" size={30} />
          <span>{status.householdName}</span>
          <DemoBadge inline />
          <LocationIndicator variant="label" />
        </div>
        <nav className="shell__sidenav" aria-label="Main">
          {groups.map((g) => (
            <div key={g.id} className="shell__sidegroup" role="group" aria-label={g.title}>
              {g.id !== 'everyday' && <span className="shell__sidehead">{g.title}</span>}
              {g.areas.map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => clsx('shell__sidelink', isActive && 'is-active')}>
                  <n.icon size={20} />
                  {n.label}
                  {favourites.includes(n) && <Star size={12} className="shell__sidestar" aria-label="A shortcut of yours" />}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="shell__me">
          <NavLink to="/settings/profile" className="shell__me-link">
            <Avatar member={me} size={36} />
            <span>{me?.name}</span>
          </NavLink>
          {!isDisplay && <SearchButton />}
          <NotificationBell />
        </div>
      </aside>

      <header className="shell__topbar">
        <NavLink to="/" className="shell__topbrand" aria-label={`Today, ${status.householdName}`}>
          <Logo variant="mark" size={30} label={null} />
          <strong className={householdNameSize(status.householdName)}>{status.householdName}</strong>
        </NavLink>
        <div className="shell__topactions">
          {showEmber && !onToday && (
            <button className="shell__ember-top" aria-label="Ask Ember" onClick={() => navigate('/assistant')}>
              <Ember size={34} mood="idle" />
            </button>
          )}
          {/* One copy answers the keyboard shortcut; the sidebar's does. */}
          <LocationIndicator />
          {!isDisplay && <SearchButton shortcuts={false} />}
          <NotificationBell />
          <NavLink to="/settings/profile" aria-label={`My profile, ${status.householdName}`} title={status.householdName} className="shell__me-top">
            <Avatar member={me} size={34} />
          </NavLink>
        </div>
      </header>

      <main className="shell__main" id="main" tabIndex={-1}>
        <NotificationItemBar />
        <OutboxStatus />
        <PlusPageNote />
        <Outlet />
      </main>

      {showEmber && (
        <button className="shell__ember" aria-label="Ask Ember" onClick={() => navigate('/assistant')}>
          <Ember size={52} mood="idle" />
        </button>
      )}

      <nav className="shell__bottomnav" aria-label="Main">
        {tabs.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => clsx('shell__tab', isActive && 'is-active')}>
            <n.icon size={22} />
            <span>{n.label}</span>
          </NavLink>
        ))}
        <button className={clsx('shell__tab', moreActive && 'is-active')} onClick={() => setMoreOpen(true)}>
          <Menu size={22} />
          <span>More</span>
        </button>
      </nav>

      <Modal open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <div className="shell__moregroups">
          {moreGroups.map((g) => (
            <section key={g.id}>
              <h3 className="shell__morehead">{g.title}</h3>
              <div className="shell__more">
                {g.areas.map((n) => (
                  <NavLink key={n.to} to={n.to} className="shell__morelink" onClick={() => setMoreOpen(false)}>
                    <span className="shell__moreicon">
                      <n.icon size={24} />
                    </span>
                    {n.label}
                  </NavLink>
                ))}
              </div>
            </section>
          ))}
          <NavLink to="/settings/layout" className="shell__morecustom" onClick={() => setMoreOpen(false)}>
            <SlidersHorizontal size={18} />
            Choose your shortcuts
          </NavLink>
        </div>
      </Modal>

      <LocationReporter />
    </div>
  );
}
