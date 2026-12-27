import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronRight, CircleCheck, HardDrive, Server, Smartphone } from 'lucide-react';
import { PRODUCT, type BackupOverview } from '@homewick/shared';
import pkg from '../../../package.json';
import { api } from '../../lib/api';
import { useSettings } from '../../lib/hooks';
import { useAuth } from '../../lib/auth';
import { homewickNative } from '../../native';
import { confirmDialog, Logo } from '../../ui';
import { UpdateCheckSettings } from '../admin/UpdateCheckSettings';
import { SettingsSection } from './SettingsSection';
import { CopyLink, Notice, Panel, Pill } from './components';
import { ROLE_LABEL } from './ProfileSection';

const APP_VERSION: string = pkg.version;

/** Only inside the Homewick Android app: which server it is connected to, and the way back to its address screen. */
function ThisApp() {
  const native = homewickNative();
  if (!native) return null;
  const headerNames = native.accessHeaderNames ?? [];

  const change = async () => {
    const ok = await confirmDialog({
      title: 'Change server or access header?',
      body: 'Reminders on this phone stop until you connect again.',
      confirmLabel: 'Go to the address screen',
    });
    if (ok) await native.changeServer();
  };

  return (
    <SettingsSection title="This app">
      <Panel>
        <dl className="set-facts">
          <div className="set-facts__row">
            <dt>Connected to</dt>
            <dd className="set-facts__mono">{window.location.origin}</dd>
          </div>
          {headerNames.length > 0 && (
            <div className="set-facts__row">
              <dt>{headerNames.length === 1 ? 'Access header' : 'Access headers'}</dt>
              <dd className="set-facts__mono">{headerNames.join(', ')}</dd>
            </div>
          )}
        </dl>
      </Panel>
      <Panel flush>
        <button type="button" className="set-linkrow" onClick={() => void change()}>
          <span className="set-linkrow__icon">
            <Server size={20} />
          </span>
          <span className="set-linkrow__text">
            <strong>Change server or access header</strong>
          </span>
          <ChevronRight size={18} aria-hidden />
        </button>
      </Panel>
    </SettingsSection>
  );
}

/** What is true about nightly backups. Only an admin can ask the server, so others are told who looks after them. */
export function BackupsNote({ isAdmin }: { isAdmin: boolean }) {
  // The same key as the Backups page, so the two never disagree.
  const q = useQuery({ queryKey: ['settings', 'backups'], queryFn: () => api.get<BackupOverview>('/api/admin/backups'), enabled: isAdmin });
  const nightly = isAdmin ? q.data?.settings.enabled : undefined;
  return (
    <p>
      {nightly === undefined ? 'An admin looks after backups.' : nightly ? 'Backed up every night.' : 'Nightly backups are switched off.'}
      {isAdmin && <> See <Link to="/settings/backups">Backups</Link>.</>}
    </p>
  );
}

/** App name and version, a pointer to the phone install help, and how backups work. */
export function AboutSection() {
  const { me, status, isAdmin } = useAuth();
  const cloud = useSettings()?.integrationStatus?.providedByCloud ?? true;
  // Not tied to a realtime topic: this only asks "is the server answering?".
  const health = useQuery({ queryKey: ['settings', 'health'], queryFn: () => api.get<{ ok: boolean }>('/api/health'), retry: false, staleTime: 30_000 });

  return (
    <>
      <div className="set-about">
        <div className="set-about__text">
          <h2 className="set-about__title">
            <Logo variant="full" byline size={64} label={PRODUCT.fullName} className="set-about__logo" />
          </h2>
          <p className="set-about__tagline">{PRODUCT.tagline}</p>
          <p className="muted">
            <a href={PRODUCT.url} target="_blank" rel="noopener noreferrer">
              {PRODUCT.domain}
            </a>
          </p>
          <div className="set-about__pills">
            <Pill tone="accent">Version {APP_VERSION}</Pill>
            {health.isSuccess && (
              <Pill tone="success" icon={<CircleCheck size={14} />}>
                Connected
              </Pill>
            )}
            {health.isError && <Pill tone="danger">Can't reach Homewick</Pill>}
          </div>
        </div>
      </div>

      <SettingsSection title="This hub">
        <Panel>
          <dl className="set-facts">
            <div className="set-facts__row">
              <dt>Household</dt>
              <dd>{status.householdName}</dd>
            </div>
            {me && (
              <div className="set-facts__row">
                <dt>Signed in as</dt>
                <dd>
                  {me.name} ({ROLE_LABEL[me.role].toLowerCase()})
                </dd>
              </div>
            )}
            <div className="set-facts__row">
              <dt>Address</dt>
              <dd className="set-facts__mono">{window.location.origin}</dd>
            </div>
          </dl>
        </Panel>
      </SettingsSection>

      {isAdmin && <UpdateCheckSettings />}

      <ThisApp />

      <SettingsSection title="On your phone">
        <Panel flush>
          <Link to="/settings/about/install" className="set-linkrow">
            <span className="set-linkrow__icon">
              <Smartphone size={20} />
            </span>
            <span className="set-linkrow__text">
              <strong>How to install it on a phone</strong>
            </span>
            <ChevronRight size={18} aria-hidden />
          </Link>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Sources and acknowledgements">
        <Panel flush>
          <Link to="/settings/about/sources" className="set-linkrow">
            <span className="set-linkrow__icon">
              <BookOpen size={20} />
            </span>
            <span className="set-linkrow__text">
              <strong>Whose information Homewick uses</strong>
            </span>
            <ChevronRight size={18} aria-hidden />
          </Link>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Backups">
        <Panel>
          <div className="set-prose">
            <BackupsNote isAdmin={isAdmin} />
          </div>
        </Panel>
        {isAdmin && !cloud && (
          <Notice tone="info" icon={<HardDrive size={18} />} title="For whoever runs the server">
            Copy the backups to another disk now and then.
          </Notice>
        )}
      </SettingsSection>
    </>
  );
}

/* ───────── Phone install help (/settings/about/install) ───────── */

type Platform = 'android' | 'ios' | 'other';

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  // iPadOS reports itself as a Mac; the touch points give it away.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return 'other';
}

function isInstalled(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

const GUIDES: { platform: Platform; title: string; intro?: string; steps: string[] }[] = [
  {
    platform: 'android',
    title: 'Android',
    steps: ['In Chrome, open the address above and sign in.', 'Menu ⋮ → "Add to Home screen" → "Install".'],
  },
  {
    platform: 'ios',
    title: 'iPhone and iPad',
    intro: 'Safari only.',
    steps: ['In Safari, open the address above and sign in.', 'Share → "Add to Home Screen" → "Add".', 'Open it from the new icon to get notifications.'],
  },
  {
    platform: 'other',
    title: 'Computer',
    steps: ['In Chrome or Edge, click the install icon in the address bar.'],
  },
];

const HTTPS_GUIDE = 'https://github.com/MrRobot-0101/Homewick/blob/main/docs/INSTALL.md#https-needed-for-phones';

export function InstallHelp() {
  const { isAdmin } = useAuth();
  const platform = detectPlatform();
  const installed = isInstalled();
  const secure = window.isSecureContext;
  // On a phone or tablet, the guide for the device in hand comes first.
  const guides = platform === 'other' ? GUIDES : [...GUIDES].sort((a, b) => Number(b.platform === platform) - Number(a.platform === platform));

  return (
    <>
      {installed && (
        <Notice tone="success" icon={<CircleCheck size={18} />} title="Already installed here" />
      )}

      {!secure && (
        <Notice tone="warning" title="This address isn't secure (http)">
          Over http, phones can't install Homewick and notifications won't work.
          {isAdmin && (
            <>
              {' '}
              Others on your network could also read PINs and sign-ins. Homewick keeps working here, but an https address is safer.{' '}
              <a href={HTTPS_GUIDE} target="_blank" rel="noopener noreferrer">
                How to set one up
              </a>
            </>
          )}
        </Notice>
      )}

      <SettingsSection title="Homewick's address" description="Open it in the phone's browser, on the home Wi-Fi.">
        <Panel>
          <CopyLink url={window.location.origin} label="Homewick's address" />
          <p className="set-hint">
            {isAdmin ? (
              <>
                Quicker: scan an invite QR code from <Link to="/settings/family">Family</Link>.
              </>
            ) : (
              'Quicker: ask a family admin for an invite QR code.'
            )}
          </p>
        </Panel>
      </SettingsSection>

      {guides.map((g) => (
        <SettingsSection key={g.platform} title={g.title} description={g.intro} actions={g.platform === platform && platform !== 'other' ? <Pill tone="info">This device</Pill> : undefined}>
          <Panel>
            <ol className="set-steps">
              {g.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </Panel>
        </SettingsSection>
      ))}
    </>
  );
}
