/**
 * The parts of the bridge that make the web app feel at home inside the
 * Android shell: the hardware back button, system bar colours, external links,
 * sharing, deep links, and a way back to the "connect" screen.
 */
import { accessHeadersActive } from './accessHeaders';
import { PREF, plugins, prefRemove, prefSet, warn } from './capacitor';
import { cancelAllReminders } from './reminders';

/* ───────── Navigation ───────── */

/**
 * Go to an in-app path without reloading the page. React Router listens for
 * `popstate`, so pushing an entry and announcing it is enough.
 */
export function openInApp(target: string): void {
  try {
    const url = new URL(target, window.location.origin);
    if (url.origin !== window.location.origin) {
      openExternal(url.href);
      return;
    }
    const path = url.pathname + url.search + url.hash;
    if (path === window.location.pathname + window.location.search + window.location.hash) return;
    const current = window.history.state as { idx?: unknown } | null;
    const idx = typeof current?.idx === 'number' ? current.idx + 1 : undefined;
    const state = { usr: null, key: Math.random().toString(36).slice(2, 10), ...(idx === undefined ? {} : { idx }) };
    window.history.pushState(state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  } catch (err) {
    warn('in-app navigation failed', err);
    try {
      window.location.assign(target);
    } catch {
      /* nothing more to try */
    }
  }
}

/** Open another site in the phone's browser (a Custom Tab), keeping Homewick where it is. */
export function openExternal(href: string): void {
  const browser = plugins().Browser;
  if (browser) {
    browser.open({ url: href }).catch((err) => warn('could not open the browser', err));
    return;
  }
  // No Browser plugin: a plain navigation makes the shell hand the link to Android.
  window.location.href = href;
}

function isExternalHttp(url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== window.location.origin;
}

/** Calendar feeds are public, token-addressed files — the phone's browser/calendar app should take them. */
function isHandOff(url: URL): boolean {
  return url.origin === window.location.origin && url.pathname.startsWith('/ical/');
}

/** Links to other sites open in the system browser instead of replacing Homewick inside the app. */
export function interceptExternalLinks(): void {
  document.addEventListener(
    'click',
    (event) => {
      try {
        if (event.defaultPrevented || event.button !== 0) return;
        const target = event.target as Element | null;
        const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return;
        const url = new URL(anchor.href, window.location.href);
        if (!isExternalHttp(url) && !isHandOff(url)) return;
        event.preventDefault();
        openExternal(url.href);
      } catch (err) {
        warn('link handling failed', err);
      }
    },
    true,
  );

  // window.open('https://elsewhere…') — same treatment. Everything else goes to the original.
  try {
    const original = window.open.bind(window);
    window.open = (url?: string | URL, target?: string, features?: string): WindowProxy | null => {
      try {
        if (url) {
          const parsed = new URL(String(url), window.location.href);
          if (isExternalHttp(parsed) || isHandOff(parsed)) {
            openExternal(parsed.href);
            return null;
          }
        }
      } catch {
        /* fall through to the original */
      }
      return original(url, target, features);
    };
  } catch (err) {
    warn('could not wrap window.open', err);
  }
}

/* ───────── Back button ───────── */

/**
 * Android back: close an open dialog, else go back in history, else put the
 * app in the background (never an accidental exit).
 *
 * Any feature can take over a back press by listening for the cancelable
 * `homewick:native-back` event on `window` and calling `preventDefault()`.
 */
export function handleBackButton(): void {
  const app = plugins().App;
  if (!app) return;
  void Promise.resolve(
    app.addListener('backButton', (e) => {
      try {
        const custom = new Event('homewick:native-back', { cancelable: true });
        if (!window.dispatchEvent(custom)) return;

        // The UI kit's Modal closes on Escape.
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
          return;
        }

        if (e?.canGoBack) window.history.back();
        else void app.minimizeApp();
      } catch (err) {
        warn('back button handling failed', err);
      }
    }),
  ).catch((err) => warn('could not listen for the back button', err));
}

/* ───────── System bars follow the theme ───────── */

function hexColour(value: string): string | null {
  const v = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase();
  return /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null;
}

function applySystemBars(): void {
  try {
    const root = document.documentElement;
    const dark = root.dataset.theme === 'dark';
    // Capacitor's naming: 'DARK' = light icons for a dark background, 'LIGHT' = dark icons for a light one.
    const style = dark ? 'DARK' : 'LIGHT';
    const p = plugins();
    p.SystemBars?.setStyle({ style }).catch(() => undefined);
    p.StatusBar?.setStyle({ style }).catch(() => undefined);
    // Only has an effect before Android 15; from 15 on the app draws edge to edge and the page's own background shows.
    const bg = hexColour(getComputedStyle(root).getPropertyValue('--bg'));
    if (bg) p.StatusBar?.setBackgroundColor({ color: bg }).catch(() => undefined);
  } catch (err) {
    warn('could not style the system bars', err);
  }
}

export function followTheme(): void {
  applySystemBars();
  try {
    new MutationObserver(applySystemBars).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
  } catch (err) {
    warn('could not watch the theme', err);
  }
}

/* ───────── Sharing ───────── */

/** Android WebViews have no Web Share API; provide `navigator.share` through the native share sheet. */
export function polyfillShare(): void {
  const share = plugins().Share;
  if (!share || typeof navigator.share === 'function') return;
  try {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data?: ShareData): Promise<void> => {
        await share.share({
          ...(data?.title ? { title: data.title, dialogTitle: data.title } : {}),
          ...(data?.text ? { text: data.text } : {}),
          ...(data?.url ? { url: new URL(data.url, window.location.href).href } : {}),
        });
      },
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: (data?: ShareData): boolean => !data?.files?.length && Boolean(data?.title || data?.text || data?.url),
    });
  } catch (err) {
    warn('could not provide navigator.share', err);
  }
}

/* ───────── Changing server ───────── */

/**
 * Forget the saved Homewick address and return to the app's connect screen.
 * Reminders scheduled for this household are cancelled first. Pass `connectTo`
 * to have the connect screen try that address (or invite link) straight away.
 * With no `connectTo`, saved access headers are kept: the connect screen shows them
 * (values hidden) so they can be kept, corrected or removed, and they are still only
 * sent to the address they were entered for. With `connectTo` (a different server) they
 * are removed, so nothing saved for this household travels to the new address. The
 * connect screen only fills the new address in; it does not connect by itself.
 */
export async function changeServer(connectTo?: string): Promise<void> {
  const p = plugins();
  try {
    await cancelAllReminders();
    if (connectTo) {
      await prefRemove(PREF.headers);
      await prefRemove(PREF.headersOrigin);
      await prefSet(PREF.pendingConnect, connectTo);
    }
    await prefRemove(PREF.serverUrl);
    if (p.HomewickShell) {
      await p.HomewickShell.restart({});
      return;
    }
    // Should not happen (the plugin ships with the app). Closing lets the next launch show the connect screen.
    await p.App?.exitApp();
  } catch (err) {
    warn('could not change server', err);
  }
}

/* ───────── Deep links ───────── */

let lastDeepLink = { url: '', at: 0 };

/**
 * `homewick://connect?url=<Homewick address or invite link>` and
 * `homewick://open?path=/calendar` — from a QR code, a message, or another app.
 */
function handleDeepLink(raw: string): void {
  const now = Date.now();
  if (raw === lastDeepLink.url && now - lastDeepLink.at < 5_000) return;
  lastDeepLink = { url: raw, at: now };

  let link: URL;
  try {
    link = new URL(raw);
  } catch {
    return;
  }
  if (link.protocol !== 'homewick:') return;

  const path = link.searchParams.get('path');
  if (path && path.startsWith('/') && !path.startsWith('//')) {
    openInApp(path);
    return;
  }

  const wanted = link.searchParams.get('url');
  if (!wanted) return;
  let target: URL;
  try {
    target = new URL(/^https?:\/\//i.test(wanted) ? wanted : `https://${wanted}`);
  } catch {
    return;
  }
  if (target.origin === window.location.origin) {
    openInApp(target.pathname + target.search + target.hash);
    return;
  }
  // A link for a different Homewick than the one this app is connected to.
  if (window.confirm(switchQuestion(target.host))) {
    void changeServer(target.href);
  }
}

/** What the "switch to another Homewick" question says: plainly what will happen. */
export function switchQuestion(host: string): string {
  return `This link is for a different Homewick (${host}).\n\nIf you carry on, this app disconnects from your own Homewick, forgets any saved access header and stops reminders on this phone. It then shows the address screen with ${host} filled in. Nothing is sent to ${host} until you press Connect there.\n\nOnly carry on if you trust whoever sent this link.\n\nDisconnect and go to the address screen?`;
}

export function listenForDeepLinks(): void {
  const app = plugins().App;
  if (!app) return;
  // The link that launched the app is replayed to the first listener, so this covers cold starts too.
  void Promise.resolve(
    app.addListener('appUrlOpen', (e) => {
      try {
        if (typeof e?.url === 'string') handleDeepLink(e.url);
      } catch (err) {
        warn('deep link handling failed', err);
      }
    }),
  ).catch((err) => warn('could not listen for deep links', err));
}

/* ───────── "Can't reach Homewick" ───────── */

const HEALTH_TIMEOUT_MS = 8_000;
const FAILURES_BEFORE_BANNER = 3;

async function serverAnswers(): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    // Any HTTP answer means the server is there; only a network failure counts as unreachable.
    await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function showBanner(): HTMLElement {
  const existing = document.getElementById('homewick-native-unreachable');
  if (existing) return existing;

  const banner = document.createElement('div');
  banner.id = 'homewick-native-unreachable';
  banner.className = 'hn-banner';
  banner.setAttribute('role', 'alert');

  const text = document.createElement('p');
  text.className = 'hn-banner__text';
  const strong = document.createElement('strong');
  strong.textContent = "Can't reach Homewick";
  text.append(strong, ` at ${window.location.host}. Check your Wi-Fi or VPN.`);

  const actions = document.createElement('div');
  actions.className = 'hn-banner__actions';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'hn-banner__btn hn-banner__btn--primary';
  retry.textContent = 'Retry';
  retry.addEventListener('click', () => window.location.reload());
  const change = document.createElement('button');
  change.type = 'button';
  change.className = 'hn-banner__btn';
  const withHeaders = accessHeadersActive();
  change.textContent = withHeaders ? 'Change server or header' : 'Change server';
  change.addEventListener('click', () => {
    const question = withHeaders
      ? 'Go back to the address screen to change the address or header?'
      : 'Disconnect and enter a different address?';
    if (window.confirm(question)) void changeServer();
  });
  actions.append(retry, change);

  banner.append(text, actions);
  document.body.appendChild(banner);
  return banner;
}

/**
 * The app shell can load from the service worker's cache while the server
 * itself is unreachable (new IP address, VPN off…), which would otherwise leave
 * someone stuck with no way to point the app elsewhere. After a few failed
 * health checks a small banner offers Retry and Change server; it goes away by
 * itself once the server answers again.
 */
export function watchReachability(): void {
  let failures = 0;
  let timer = 0;

  const schedule = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void check(), ms);
  };

  const check = async (): Promise<void> => {
    try {
      if (document.visibilityState !== 'visible') return;
      if (await serverAnswers()) {
        failures = 0;
        document.getElementById('homewick-native-unreachable')?.remove();
        schedule(5 * 60_000);
        return;
      }
      failures += 1;
      if (failures >= FAILURES_BEFORE_BANNER) showBanner();
      schedule(failures < FAILURES_BEFORE_BANNER ? 4_000 : 15_000);
    } catch (err) {
      warn('reachability check failed', err);
    }
  };

  schedule(1_500);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(500);
  });
  window.addEventListener('online', () => schedule(500));
  window.addEventListener('offline', () => schedule(500));
}
