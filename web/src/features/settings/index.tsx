import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Page } from '../../ui';
import { NotificationSettings } from '../notifications/NotificationSettings';
import { LocationSettings } from '../location/LocationSettings';
import { AssistantSettings } from '../assistant/AssistantSettings';
import { BinsSection, CalendarsSection, DiscoverPrefsSection, SchoolHolidaysSection } from './home';
import { SettingsPageTitleContext } from './SettingsSection';
import { MembershipsSection } from '../discover/offers/MembershipsSection';
import { canOpen, findSection, inChildMenu, SECTION_GROUPS, sectionOn, type SectionDef } from './sections';
import { useModuleEnabled } from '../../shell/areas';
import { NotAvailable } from '../../shell/NotAvailable';
import { AdminOnlyNotice, Notice, useMediaQuery } from './components';
import { ProfileSection } from './ProfileSection';
import { EmberKnowsSection } from './EmberKnowsSection';
import { AppearanceSection } from './AppearanceSection';
import { FamilySection } from './FamilySection';
import { HouseholdSection } from './HouseholdSection';
import { CategoriesSection } from './CategoriesSection';
import { GuestsSection } from '../guests/GuestsSection';
import { DisplaySection } from './DisplaySection';
import { DevicesSection } from './DevicesSection';
import { TrustedDevicesSection } from './TrustedDevicesSection';
import { FeedLinksSection } from './FeedLinksSection';
import { IntegrationsSection } from './IntegrationsSection';
import { ServerDiagnostics } from './ServerDiagnostics';
import { SourcesPage } from './SourcesPage';
import { EmberAdminSection } from '../ember-admin/EmberAdminSection';
import { AboutSection, InstallHelp } from './AboutSection';
import { HelpSection } from './HelpSection';
import { AreasSection } from './AreasSection';
import { LayoutSection } from './LayoutSection';
import { ActivityLog } from '../activity/ActivityLog';
import { RecentlyDeleted } from '../trash/RecentlyDeleted';
import { BackupsSection } from '../admin/BackupsSection';
import { ExportSection } from '../admin/ExportSection';
import { SetupGuide } from '../onboarding/SetupGuide';
import { StorageSection } from '../attachments/StorageSection';
import { LicenceSection } from './LicenceSection';
import { SettingsSearch } from './SettingsSearch';
import { useJumpToSetting } from './jumpToSetting';
import './settings.css';

/** Settings: a grouped menu at /settings, one page per section at /settings/<slug>. */
export default function SettingsFeature() {
  const { pathname } = useLocation();
  const wide = useMediaQuery('(min-width: 900px)');
  const slug = pathname.replace(/^\/settings\/?/, '').split('/')[0] ?? '';
  const atMenu = slug === '';

  // Each section starts at the top, like a fresh page.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  useJumpToSetting();

  // On wide screens the menu sits beside the content, so there is no menu-only page.
  if (atMenu && wide) return <Navigate to="/settings/profile" replace />;

  return (
    <Page className="set">
      <div className={clsx('set-layout', atMenu ? 'set-layout--menu' : 'set-layout--section')}>
        <SettingsMenu atMenu={atMenu} />
        <div className="set-pane">
          <Routes>
            <Route index element={null} />
            <Route path="profile" element={<SectionPage slug="profile"><ProfileSection /></SectionPage>} />
            <Route path="ember-knows" element={<SectionPage slug="ember-knows"><EmberKnowsSection /></SectionPage>} />
            <Route path="appearance" element={<SectionPage slug="appearance"><AppearanceSection /></SectionPage>} />
            <Route path="layout" element={<SectionPage slug="layout"><LayoutSection /></SectionPage>} />
            <Route path="areas" element={<SectionPage slug="areas"><AreasSection /></SectionPage>} />
            <Route path="notifications" element={<SectionPage slug="notifications"><Mounted><NotificationSettings /></Mounted></SectionPage>} />
            <Route path="location" element={<SectionPage slug="location"><Mounted><LocationSettings /></Mounted></SectionPage>} />
            <Route path="ember" element={<SectionPage slug="ember"><Mounted><AssistantSettings /></Mounted></SectionPage>} />
            <Route path="family" element={<SectionPage slug="family"><FamilySection /></SectionPage>} />
            <Route path="household" element={<SectionPage slug="household"><HouseholdSection /></SectionPage>} />
            <Route path="categories" element={<SectionPage slug="categories"><CategoriesSection /></SectionPage>} />
            <Route path="guests" element={<SectionPage slug="guests"><GuestsSection /></SectionPage>} />
            <Route path="calendars" element={<SectionPage slug="calendars"><CalendarsSection /></SectionPage>} />
            <Route path="bins" element={<SectionPage slug="bins"><BinsSection /></SectionPage>} />
            <Route path="school-holidays" element={<SectionPage slug="school-holidays"><SchoolHolidaysSection /></SectionPage>} />
            <Route path="discover" element={<SectionPage slug="discover"><DiscoverPrefsSection /></SectionPage>} />
            <Route path="memberships" element={<SectionPage slug="memberships"><MembershipsSection /></SectionPage>} />
            <Route path="display" element={<SectionPage slug="display"><DisplaySection /></SectionPage>} />
            <Route path="devices" element={<SectionPage slug="devices"><TrustedDevicesSection /><DevicesSection /></SectionPage>} />
            <Route path="feed-links" element={<SectionPage slug="feed-links"><FeedLinksSection /></SectionPage>} />
            <Route path="ember-admin" element={<SectionPage slug="ember-admin"><EmberAdminSection /></SectionPage>} />
            <Route path="integrations" element={<SectionPage slug="integrations"><IntegrationsSection /></SectionPage>} />
            <Route
              path="integrations/diagnostics"
              element={
                <SectionPage slug="integrations" title="Server diagnostics" description="For whoever runs this server." back={{ to: '/settings/integrations', label: 'Integrations' }}>
                  <ServerDiagnostics />
                </SectionPage>
              }
            />
            <Route
              path="about/sources"
              element={
                <SectionPage slug="about" title="Sources and acknowledgements" description="Whose information Homewick uses." back={{ to: '/settings/about', label: 'About Homewick' }}>
                  <SourcesPage />
                </SectionPage>
              }
            />
            <Route path="activity" element={<SectionPage slug="activity"><ActivityLog /></SectionPage>} />
            <Route path="recently-deleted" element={<SectionPage slug="recently-deleted"><RecentlyDeleted /></SectionPage>} />
            <Route path="setup" element={<SectionPage slug="setup"><SetupGuide /></SectionPage>} />
            <Route path="storage" element={<SectionPage slug="storage"><StorageSection /></SectionPage>} />
            <Route path="backups" element={<SectionPage slug="backups"><BackupsSection /></SectionPage>} />
            <Route path="licence" element={<SectionPage slug="licence"><LicenceSection /></SectionPage>} />
            <Route path="export" element={<SectionPage slug="export"><ExportSection /></SectionPage>} />
            <Route path="help" element={<SectionPage slug="help"><HelpSection /></SectionPage>} />
            <Route path="about" element={<SectionPage slug="about"><AboutSection /></SectionPage>} />
            <Route
              path="about/install"
              element={
                <SectionPage slug="about" title="Put Homewick on your phone" description="Add it to your home screen." back={{ to: '/settings/about', label: 'About Homewick' }}>
                  <InstallHelp />
                </SectionPage>
              }
            />
            <Route path="*" element={<Navigate to="/settings" replace />} />
          </Routes>
        </div>
      </div>
    </Page>
  );
}

/* ───────── Menu ───────── */

/** On its own (phones) the menu is the page, so its title is the h1; beside a section, the section's title is. */
function SettingsMenu({ atMenu }: { atMenu: boolean }) {
  const Title = atMenu ? 'h1' : 'h2';
  const Label = atMenu ? 'h2' : 'h3';
  const { isAdmin, isAdult, role, status } = useAuth();
  // Children never see entries they cannot open (decision 15), nor ones they could only look at; grown-ups still
  // see the admin-only ones, locked, so they know they exist and who to ask.
  const enabled = useModuleEnabled();
  const groups = SECTION_GROUPS.map((g) => ({ ...g, sections: (role === 'child' ? g.sections.filter((s) => inChildMenu(s, { isAdmin, isAdult })) : g.sections).filter((s) => sectionOn(s, enabled)) })).filter(
    (g) => g.sections.length > 0,
  );
  const [search, setSearch] = useState('');
  return (
    <nav className="set-menu" aria-label="Settings">
      <header className="set-menu__head">
        <Title className="set-menu__heading">Settings</Title>
        <p className="muted">{status.householdName}</p>
      </header>
      <SettingsSearch text={search} onText={setSearch} />
      {!search.trim() && groups.map((group) => (
        <div className="set-menu__group" key={group.title}>
          <Label className="set-menu__label">{group.title}</Label>
          <ul className="set-menu__list">
            {group.sections.map((s) => {
              const locked = !canOpen(s, { isAdmin, isAdult });
              return (
                <li key={s.slug}>
                  <NavLink to={`/settings/${s.slug}`} className={({ isActive }) => clsx('set-menu__item', isActive && 'is-active', locked && 'is-locked')}>
                    <span className="set-menu__icon">
                      <s.icon size={20} />
                    </span>
                    <span className="set-menu__text">
                      <span className="set-menu__title">{s.title}</span>
                      <span className="set-menu__desc">{locked ? (s.access === 'admin' ? 'Admins only' : 'Grown-ups only') : s.description}</span>
                    </span>
                    {locked ? <Lock size={16} className="set-menu__chev" aria-hidden /> : <ChevronRight size={18} className="set-menu__chev" aria-hidden />}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/* ───────── Section page chrome ───────── */

interface SectionPageProps {
  slug: string;
  children: ReactNode;
  /** Override the registry title/description (sub-pages). */
  title?: string;
  description?: string;
  /** Where the phone back link goes. Defaults to the settings menu. */
  back?: { to: string; label: string };
}

/** Back link (phones), icon + title + one-line description, then the section's panels. Also enforces who may open it. */
function SectionPage({ slug, children, title, description, back = { to: '/settings', label: 'Settings' } }: SectionPageProps) {
  const section = findSection(slug) as SectionDef;
  const { isAdmin, isAdult } = useAuth();
  const allowed = canOpen(section, { isAdmin, isAdult });
  const on = sectionOn(section, useModuleEnabled());
  const heading = title ?? section.title;
  const subPage = back.to !== '/settings';

  useEffect(() => {
    document.title = `${heading} · Settings · Homewick`;
    return () => {
      document.title = 'Homewick';
    };
  }, [heading]);

  return (
    <article className="set-page">
      <Link to={back.to} className={clsx('set-back', subPage && 'set-back--always')}>
        <ChevronLeft size={20} />
        {back.label}
      </Link>
      <header className="set-page__head">
        <span className="set-page__icon" aria-hidden>
          <section.icon size={24} />
        </span>
        <div className="set-page__titles">
          <h1>{heading}</h1>
          <p className="muted">{description ?? section.description}</p>
        </div>
      </header>
      <SettingsPageTitleContext.Provider value={heading}>
        <div className="set-page__body">{!on ? <NotAvailable reason="off" what={section.title} /> : allowed ? children : <LockedSection section={section} />}</div>
      </SettingsPageTitleContext.Provider>
    </article>
  );
}

function LockedSection({ section }: { section: SectionDef }) {
  const members = useMembers();
  if (section.access === 'admin') {
    const what = section.slug === 'display' ? 'set up the wall display' : section.slug === 'integrations' ? 'connect outside services' : 'change this';
    return <AdminOnlyNotice admins={members.filter((m) => m.role === 'admin').map((m) => m.name)} what={what} />;
  }
  return (
    <Notice tone="neutral" icon={<Lock size={18} />} title="Grown-ups only">
      Ask a grown-up if you'd like something changed here.
    </Notice>
  );
}

/**
 * Chrome for a settings component owned by another feature. Bare fields and
 * switches get a card to sit on; a component that brings its own cards or
 * `SettingsSection`s is left alone (see `.set-mounted` in settings.css).
 */
function Mounted({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Marked in script rather than matched with :has(), which older Android WebViews lack.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mark = () => {
      el.classList.toggle('has-cards', el.querySelector('.h-card, .set-section') !== null);
      el.querySelectorAll('.set-section__body').forEach((body) => body.classList.toggle('is-bare', body.querySelector('.h-card') === null));
    };
    mark();
    const watch = new MutationObserver(mark);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={ref} className="set-mounted">
      {children}
    </div>
  );
}
