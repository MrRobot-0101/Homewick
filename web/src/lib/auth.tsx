import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AuthStatus, Member, SessionRole } from '@homewick/shared';
import { api, ApiRequestError } from './api';
import { outbox } from './outbox';
import { dropUnsent, forgetRememberedChoices, setSessionOwner } from './sessionOwner';
import { clearOfflineData, setAppBadge } from '../pwa';
import { cancelAllReminders } from '../native/reminders';
import { confirmDialog, toast } from '../ui';

interface AuthValue {
  status: AuthStatus;
  /** The signed-in member; null for a wall display or when signed out. */
  me: Member | null;
  role: SessionRole | null;
  isAdmin: boolean;
  /** Admin or adult. */
  isAdult: boolean;
  isDisplay: boolean;
  refresh(): Promise<unknown>;
  /** `forget`: also stop trusting this device (lost, sold or handed on). */
  logout(opts?: { forget?: boolean }): Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

const STATUS_KEY = 'homewick-auth-status';
/** Whether this browser was trusted at the last check (so private caches are cleared once when that ends). */
let hadTrust = true;
/** Nothing has been heard from the server since the page was loaded. */
let firstAnswer = true;

/** Whose changes the offline outbox holds: the member, or the wall display. */
export function outboxOwner(status: AuthStatus | undefined): string | null {
  const s = status?.session;
  if (!s) return null;
  if (s.member) return s.member.id;
  return s.role === 'display' ? `display:${s.display?.id ?? ''}` : null;
}

/** Whose session, and with which role: what is on screen and kept here was read for this and nothing else. */
export function keptFor(status: AuthStatus | undefined): string {
  return `${outboxOwner(status) ?? ''}:${status?.session?.role ?? ''}`;
}

/** True when a session that was signed in has ended or been replaced by someone else (not on first load). */
export function sessionEnded(previous: string | null | undefined, next: string | null): boolean {
  return previous !== undefined && previous !== null && previous !== next;
}

/** The last answer about who was signed in, kept for starting up with no connection. */
function storedStatus(): AuthStatus | undefined {
  try {
    const raw = localStorage.getItem(STATUS_KEY);
    return raw ? (JSON.parse(raw) as AuthStatus) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What was kept for whoever has been using this browser goes: offline copies, shown notifications, form choices and,
 * in the Android app, reminders.
 */
async function forgetKeptData(): Promise<void> {
  forgetRememberedChoices();
  setAppBadge(0);
  void cancelAllReminders();
  await clearOfflineData({ notifications: true }).catch(() => undefined);
}

/** The same person with a new role: what was read with the old one goes. A child also keeps none of the rest. */
async function forgetOldRole(role: SessionRole | undefined): Promise<void> {
  if (role === 'child') await forgetKeptData();
  else await clearOfflineData().catch(() => undefined);
}

/** Queues and dialogs that live outside the page follow whoever is signed in. */
function follow(owner: string | null): void {
  outbox.setOwner(owner);
  setSessionOwner(owner);
}

/** This browser is not trusted (any more): nothing stays on it, changes still waiting to be sent included. */
async function discardUnsent(): Promise<void> {
  dropUnsent(null);
  if (await outbox.discardAll()) toast('This device is no longer trusted. Changes waiting to send were removed.');
}

/**
 * Who am I? When the phone is offline (no signal in the supermarket) fall back to the
 * last answer we had, so the installed app still opens with its cached data. The next
 * successful request replaces it, and a revoked session is caught as soon as we're online.
 */
async function fetchStatus(): Promise<AuthStatus> {
  try {
    const status = await api.get<AuthStatus>('/api/auth/status');
    if (status.setupComplete && status.device?.status !== 'approved') {
      // Not (or no longer) a trusted device: forget everything kept here for offline use.
      try {
        localStorage.removeItem(STATUS_KEY);
      } catch {
        /* unavailable */
      }
      follow(null);
      if (hadTrust) {
        void forgetKeptData();
        void discardUnsent();
      }
      hadTrust = false;
      return status;
    }
    hadTrust = true;
    const stored = storedStatus();
    const before = outboxOwner(stored);
    const now = outboxOwner(status);
    // Ended or taken over since the last look, perhaps while the app was closed. With nobody signed in when the
    // page loads, there is nobody to keep anything for. (Changes waiting to be sent stay for their own person.)
    if (sessionEnded(before, now) || (firstAnswer && now === null)) void forgetKeptData();
    // The same person with a different role may no longer see what was kept.
    else if (before !== null && stored?.session?.role !== status.session?.role) void forgetOldRole(status.session?.role);
    firstAnswer = false;
    follow(now);
    try {
      localStorage.setItem(STATUS_KEY, JSON.stringify(status));
    } catch {
      /* storage full or unavailable — offline start just won't work */
    }
    return status;
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 0) {
      const cached = storedStatus();
      if (cached) {
        follow(outboxOwner(cached));
        return cached;
      }
    }
    throw err;
  }
}

/**
 * Changes still on their way when a session ends must not write what was on screen back into the app when they
 * finish (a failed "mark as read" puts the old list back, for one): what would run then is detached.
 */
function detachPendingChanges(qc: QueryClient): void {
  for (const m of qc.getMutationCache().getAll()) {
    if (m.state.status !== 'pending') continue;
    m.setOptions({ ...m.options, onSuccess: undefined, onError: undefined, onSettled: undefined });
    // A component still on screen hands its callbacks back each time it draws: this change takes no more.
    m.setOptions = () => undefined;
  }
}

export function AuthProvider({
  children,
  fallback,
  failed,
}: {
  children: ReactNode;
  fallback: ReactNode;
  /** Shown instead of an endless "Loading…" when Homewick can't be reached and nothing is cached. */
  failed?: (retry: () => void, error: unknown) => ReactNode;
}) {
  const qc = useQueryClient();

  /** The page's copies of what was read so far, and what changes still on their way would write back. */
  const dropScreenData = () => {
    detachPendingChanges(qc);
    qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth-status' });
  };

  // Whatever way a session ends (signed out elsewhere, removed by an admin, a different person signing in on this
  // screen), what was kept for the last person goes, and so it does when their role changes. The page's copies go
  // before the new answer is handed on, so no screen can draw them for somebody else.
  const readStatus = async () => {
    const status = await fetchStatus();
    const before = qc.getQueryData<AuthStatus>(['auth-status']);
    const was = outboxOwner(before);
    if (was !== null && keptFor(before) !== keptFor(status)) {
      await (was === outboxOwner(status) ? forgetOldRole(status.session?.role) : forgetKeptData());
      // Last, with nothing awaited after it: a screen cannot read the old answers back in between.
      dropScreenData();
    }
    return status;
  };
  const q = useQuery({ queryKey: ['auth-status'], queryFn: readStatus, staleTime: 60_000 });

  const owner = outboxOwner(q.data);
  useEffect(() => outbox.setOwner(owner), [owner]);

  useEffect(() => {
    const on = () => {
      dropScreenData();
      void forgetKeptData();
      void qc.invalidateQueries({ queryKey: ['auth-status'] });
    };
    window.addEventListener('homewick:unauthenticated', on);
    return () => window.removeEventListener('homewick:unauthenticated', on);
  }, [qc]);

  if (!q.data) return <>{q.isError && !q.isFetching && failed ? failed(() => void q.refetch(), q.error) : fallback}</>;
  const role = q.data.session?.role ?? null;
  const value: AuthValue = {
    status: q.data,
    me: q.data.session?.member ?? null,
    role,
    isAdmin: role === 'admin',
    isAdult: role === 'admin' || role === 'adult',
    isDisplay: role === 'display',
    refresh: () => q.refetch(),
    async logout(opts) {
      let endedAlready = false;
      try {
        await api.post('/api/auth/logout', opts);
      } catch (err) {
        // Signed out already (from the list of devices, or from somewhere else): still tidy up here.
        if (!(err instanceof ApiRequestError && err.status === 401)) throw err;
        endedAlready = true;
      }
      // Stop sending before the session's things go.
      follow(null);
      // Changes and uploads still waiting on this device were theirs; the sign-out screen has said they will be lost.
      if (owner) {
        dropUnsent(owner);
        await outbox.discardOwner(owner);
      }
      detachPendingChanges(qc);
      localStorage.removeItem(STATUS_KEY);
      void forgetKeptData();
      qc.clear();
      const after = await q.refetch();
      // The server turned the request down, so nothing was forgotten. Unless the device is untrusted by now anyway, say so.
      if (endedAlready && opts?.forget && (after.data?.device?.status ?? 'approved') === 'approved') {
        void confirmDialog({
          title: 'This device was not forgotten',
          body: 'You had already been signed out, so it is still trusted. A family admin has to remove it in Settings → Trusted devices.',
          confirmLabel: 'OK',
        });
      }
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
