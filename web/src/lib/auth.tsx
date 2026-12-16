import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthStatus, Member, SessionRole } from '@homewick/shared';
import { api, ApiRequestError } from './api';
import { outbox } from './outbox';
import { clearOfflineData } from '../pwa';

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
  logout(): Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

const STATUS_KEY = 'homewick-auth-status';
/** Whether this browser was trusted at the last check (so private caches are cleared once when that ends). */
let hadTrust = true;

/** Whose changes the offline outbox holds: the member, or the wall display. */
export function outboxOwner(status: AuthStatus | undefined): string | null {
  const s = status?.session;
  if (!s) return null;
  if (s.member) return s.member.id;
  return s.role === 'display' ? `display:${s.display?.id ?? ''}` : null;
}

/** True when a session that was signed in has ended or been replaced by someone else (not on first load). */
export function sessionEnded(previous: string | null | undefined, next: string | null): boolean {
  return previous !== undefined && previous !== null && previous !== next;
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
      if (hadTrust) void clearOfflineData();
      hadTrust = false;
      return status;
    }
    hadTrust = true;
    try {
      localStorage.setItem(STATUS_KEY, JSON.stringify(status));
    } catch {
      /* storage full or unavailable — offline start just won't work */
    }
    return status;
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 0) {
      const cached = localStorage.getItem(STATUS_KEY);
      if (cached) return JSON.parse(cached) as AuthStatus;
    }
    throw err;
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
  const q = useQuery({ queryKey: ['auth-status'], queryFn: fetchStatus, staleTime: 60_000 });

  const owner = outboxOwner(q.data);
  useEffect(() => outbox.setOwner(owner), [owner]);

  // Whatever way a session ends (signed out elsewhere, removed by an admin, a different person signing in on this
  // screen), what was kept for the last person goes: the page's copies and the offline caches.
  const forgetPrivateData = () => {
    qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth-status' });
    void clearOfflineData();
  };
  const lastOwner = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (q.data === undefined) return;
    if (sessionEnded(lastOwner.current, owner)) forgetPrivateData();
    lastOwner.current = owner;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, q.data]);

  useEffect(() => {
    const on = () => {
      forgetPrivateData();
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
    async logout() {
      await api.post('/api/auth/logout');
      // Changes still waiting on this device were theirs; the sign-out screen has said they will be lost.
      if (owner) await outbox.discardOwner(owner);
      localStorage.removeItem(STATUS_KEY);
      qc.clear();
      await q.refetch();
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
