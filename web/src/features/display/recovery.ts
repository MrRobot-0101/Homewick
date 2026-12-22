/** Keep automatic kiosk recovery bounded and reject proxy/login HTML masquerading as health. */
export async function displayServerHealthy(request: typeof fetch = fetch): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await request('/api/health', {
      cache: 'no-store', redirect: 'error', credentials: 'same-origin', signal: controller.signal,
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return false;
    const body = await response.json();
    // "hearth" until the server switches its API name to "homewick"; either is a Homewick server.
    return body?.ok === true && (body?.name === 'homewick' || body?.name === 'hearth');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Six hours maximum between housekeeping refreshes; keep the early morning refresh too. */
export function displayRefreshDelay(now: Date, jitter: number): number {
  const next = new Date(now);
  next.setHours(4, 0, 0, 0);
  if (next.getTime() <= now.getTime() + 60_000) next.setDate(next.getDate() + 1);
  return Math.min(6 * 60 * 60_000, next.getTime() - now.getTime()) + Math.max(0, Math.min(10 * 60_000, jitter));
}

export function recoveryAllowed(last: number, now: number): boolean {
  return !Number.isFinite(last) || last <= 0 || last > now || now - last >= 5 * 60_000;
}

const RECOVERY_KEY = 'homewick:display-recovery';

/**
 * Reload the page to recover from a failure, but never in a loop: only while the server answers, and not within five
 * minutes of the last time. False when it may not reload (yet). `wanted` is asked last, just before it does.
 */
export async function reloadToRecover(wanted: () => boolean = () => true, reload: () => void = () => window.location.reload()): Promise<boolean> {
  try {
    const last = Number(sessionStorage.getItem(RECOVERY_KEY) || 0);
    if (!recoveryAllowed(last, Date.now()) || !(await displayServerHealthy()) || !wanted()) return false;
    // Saved before reloading, so a failure that lasts cannot spin.
    sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
  } catch {
    return false; // Storage blocked: leave it to the button rather than loop.
  }
  reload();
  return true;
}

export interface AutoReloadParts {
  /** Nobody is touching the screen, and nothing is open on it. */
  idle(): boolean;
  healthy(): Promise<boolean>;
  /** Let a waiting new version take over; false when none is waiting. */
  activateUpdate(): boolean;
  reload(): void;
  /** How long until the routine refresh. */
  refreshDelay: number;
}

/**
 * Reloads a real kiosk for its routine refresh and for a new version, but only while it is idle and the server is
 * healthy; otherwise it looks again a minute later. A new version is first told to take over, and the page reloads
 * once it has: a reload on its own does not reliably switch versions.
 */
export function autoReload({ idle, healthy, activateUpdate, reload, refreshDelay }: AutoReloadParts) {
  const refreshAt = Date.now() + refreshDelay;
  let updateWaiting = false;
  let newVersion = false;
  let asked = false;
  let checking = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void attempt(), delay);
  };
  const wanted = () => updateWaiting || newVersion || Date.now() >= refreshAt;
  const attempt = async () => {
    if (stopped || checking) return;
    checking = true;
    const ready = idle() && (await healthy().catch(() => false)) && !stopped && idle();
    checking = false;
    if (stopped) return;
    if (ready && wanted()) {
      const announced = updateWaiting;
      updateWaiting = false;
      // Ask once only: a version that never takes over must not keep the display from its routine refresh, or keep it
      // reloading. One that was announced but is not waiting has already taken over.
      if (!newVersion && !asked && activateUpdate()) asked = true;
      else if (newVersion || announced || Date.now() >= refreshAt) {
        stopped = true;
        reload();
        return;
      }
    }
    schedule(wanted() ? 60_000 : refreshAt - Date.now());
  };
  schedule(refreshDelay);
  return {
    /** A new version is installed and waiting. */
    updateReady: () => {
      updateWaiting = true;
      asked = false;
      schedule(1000);
    },
    /** A new version has taken over; this page is still the old one. */
    versionChanged: () => {
      newVersion = true;
      schedule(1000);
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
