/**
 * start.homewick.app (Homewick Cloud): a wall display opens the start site instead of typing this household's address,
 * shows a code, and is sent here once a parent has entered that code (core/trust.ts `startPairing`).
 *
 * - The display arrives at /display/join?from=start#t=<ticket> (the ticket in the fragment, which is never sent to a
 *   server) and collects its credential: `StartJoinPage`.
 * - Afterwards the start site sends it to /display?from=start. If this household no longer trusts it (removed in
 *   Trusted devices), it goes back to the start site, which forgets this household and shows a new code.
 */
import { api } from './api';
import type { StartPairing } from '@homewick/shared';
import { pathId } from './apiPath';

export const START_ORIGIN = 'https://start.homewick.app';
const KEY = 'homewick.fromStart';

/** Called once at start-up: remember (for this tab) that the start site sent us, and tidy the address. */
export function noteFromStart(): void {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.get('from') !== 'start') return;
    sessionStorage.setItem(KEY, '1');
    u.searchParams.delete('from');
    window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  } catch {
    /* private mode without storage: the display shows this household's own pairing instead */
  }
}

export function cameFromStart(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Back to the start site for a new code; it forgets this household for this display. */
export function backToStart(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing to forget */
  }
  window.location.replace(`${START_ORIGIN}/?again=1`);
}

/** The ticket in this page's fragment (#t=...), removed from the address straight away. */
export function takeTicket(): string | null {
  const m = /(?:^#|&)t=([A-Za-z0-9_-]{43})(?:&|$)/.exec(window.location.hash);
  window.history.replaceState(window.history.state, '', window.location.pathname);
  return m ? m[1]! : null;
}

export class StartClaimError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * The parent's browser hands the display its ticket. The household's address goes as this page's Origin, which the
 * start site checks; no cookies are sent. If the start site refuses, the ticket is withdrawn here.
 */
export async function claimStartCode(code: string, pairing: StartPairing): Promise<void> {
  const { deviceId, ticket, householdName, origin } = pairing.start;
  if (origin !== START_ORIGIN) throw new StartClaimError('Unexpected start site.', 'bad_origin');
  let res: Response;
  try {
    res = await fetch(`${START_ORIGIN}/api/claim`, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, ticket, name: householdName }),
    });
  } catch {
    await api.delete(`/api/security/devices/start/${pathId(deviceId)}`).catch(() => undefined);
    throw new StartClaimError('Could not reach start.homewick.app. Check your connection and try again.', 'offline');
  }
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  await api.delete(`/api/security/devices/start/${pathId(deviceId)}`).catch(() => undefined);
  throw new StartClaimError(body.message ?? 'That code was not recognised. Check it and try again.', body.error ?? 'refused');
}
