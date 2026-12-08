import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, CircleCheck, HardDrive, Server, Smartphone } from 'lucide-react';
import { PRODUCT } from '@hearth/shared';
import pkg from '../../../package.json';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { homewickNative } from '../../native';
import { confirmDialog, Logo } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { CopyLink, Notice, Panel, Pill } from './components';
import { ROLE_LABEL } from './ProfileSection';

const APP_VERSION: string = pkg.version;

/** Only inside the Hearth Android app: which server it is connected to, and the way back to its address screen. */
function ThisApp() {
  const native = homewickNative();
  if (!native) return null;
  const headerNames = native.accessHeaderNames ?? [];

  const change = async () => {
    const ok = await confirmDialog({
      title: 'Change server or access header?',
      body: (
        <>
          The app goes back to its address screen, where you can enter a different Homewick address{headerNames.length > 0 ? ' or correct the access header' : ' or add an access header'}. Reminders
          already scheduled on this phone are cancelled until you connect again. Nothing on the server changes.
        </>
      ),
      confirmLabel: 'Go to the address screen',
    });
    if (ok) await native.changeServer();
  };

  return (
    <SettingsSection title="This app" description="The Homewick app on this phone, and the server it opens.">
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
            <span className="muted">Opens the app's address screen</span>
          </span>
          <ChevronRight size={18} aria-hidden />
        </button>
      </Panel>
    </SettingsSection>
  );
}

/** App name and version, a pointer to the phone install help, and how backups work. */
export function AboutSection() {
  const { me, status } = useAuth();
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
            Your family's hub, running on your own server.{' '}
            <a href={PRODUCT.url} target="_blank" rel="noreferrer">
              {PRODUCT.domain}
            </a>
          </p>
          <p className="muted set-about__formerly">Formerly {PRODUCT.formerName}. Only the name and look have changed: your family's information, sign-ins, calendar links and devices carry on as before.</p>
          <div className="set-about__pills">
            <Pill tone="accent">Version {APP_VERSION}</Pill>
            {health.isSuccess && (
              <Pill tone="success" icon={<CircleCheck size={14} />}>
                Server connected
              </Pill>
            )}
            {health.isError && <Pill tone="danger">Can't reach the server</Pill>}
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

      <ThisApp />

      <SettingsSection title="On your phone" description="Homewick can sit on your home screen and open full-screen, like any other app.">
        <Panel flush>
          <Link to="/settings/about/install" className="set-linkrow">
            <span className="set-linkrow__icon">
              <Smartphone size={20} />
            </span>
            <span className="set-linkrow__text">
              <strong>How to install it on a phone</strong>
              <span className="muted">Steps for Android, iPhone and iPad</span>
            </span>
            <ChevronRight size={18} aria-hidden />
          </Link>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Backups" description="Homewick keeps everything at home, so looking after a copy is up to you.">
        <Panel>
          <div className="set-prose">
            <p>
              Everything — events, lists, chores, settings and every photo — lives in one folder on the computer that runs Homewick: its <strong>data folder</strong>. Unless it was moved
              when Homewick was installed (the <code>DATA_DIR</code> setting), it is the folder called <code>data</code> inside the Homewick folder. It holds the database, <code>hearth.db</code>,
              and a <code>photos</code> folder.
            </p>
            <ul className="set-bullets">
              <li>To back up, copy the whole data folder somewhere safe — another disk, or a cloud drive you trust.</li>
              <li>For a clean copy, stop Homewick first, or copy at a quiet time when nobody is using it.</li>
              <li>To restore, put the folder back where it was and start Homewick again.</li>
            </ul>
          </div>
        </Panel>
        <Notice tone="warning" icon={<HardDrive size={18} />} title="There is no cloud copy">
          If that computer is lost or its disk fails and there's no backup, the family's calendar and photos go with it. A copy once a week is plenty for most families.
        </Notice>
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

const GUIDES: { platform: Platform; title: string; intro: string; steps: string[] }[] = [
  {
    platform: 'android',
    title: 'Android',
    intro: 'Use Chrome.',
    steps: [
      'Open Homewick in Chrome, using the address above, and sign in.',
      'Tap the ⋮ menu at the top right.',
      'Tap "Add to Home screen", then "Install".',
      'Open Homewick from its new icon. When it asks, allow notifications so reminders can reach you.',
    ],
  },
  {
    platform: 'ios',
    title: 'iPhone and iPad',
    intro: "Use Safari — other browsers on iPhone can't install apps.",
    steps: [
      'Open Homewick in Safari, using the address above, and sign in.',
      'Tap the Share button (the square with an arrow pointing up).',
      'Scroll down and tap "Add to Home Screen", then "Add".',
      'Open Homewick from its new icon. Notifications only work when it is opened this way.',
    ],
  },
  {
    platform: 'other',
    title: 'Computer',
    intro: 'Chrome and Edge can install Homewick as its own window.',
    steps: ['Open Homewick in Chrome or Edge.', 'Click the install icon at the right-hand end of the address bar, or choose "Install Homewick" from the browser menu.'],
  },
];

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
        <Notice tone="success" icon={<CircleCheck size={18} />} title="Already installed here">
          You're using the installed app on this device. The steps below are for setting up another one.
        </Notice>
      )}

      <SettingsSection title="Homewick's address" description="Type this into the phone's browser. The phone needs to be able to reach your Homewick server — usually that means being on the home Wi-Fi.">
        <Panel>
          <CopyLink url={window.location.origin} label="Homewick's address" />
          <p className="set-hint">
            {isAdmin ? (
              <>
                Quicker still: make an invite in <Link to="/settings/family">Family</Link> and scan its QR code with the phone. That opens Homewick and signs the person in, all in one go.
              </>
            ) : (
              'Quicker still: ask a family admin for an invite link or QR code. It opens Homewick and signs you in, all in one go.'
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

      {!secure && (
        <Notice tone="warning" title="This address isn't secure (https)">
          Over plain http, phones can still add a home-screen shortcut, but they won't treat Homewick as a full app and notifications won't work. Putting Homewick behind an https address fixes both.
        </Notice>
      )}
    </>
  );
}
