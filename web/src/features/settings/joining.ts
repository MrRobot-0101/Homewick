/**
 * How far someone has got with the sign-in link on an admin's screen, worked out from the household's trusted
 * devices (GET /api/security/devices). The link itself is never asked about: it is spent the moment it is used.
 */
import type { ID, TrustedDevice, TrustedDevicesView } from '@homewick/shared';

/** What was there already when the link was made, so only what happens after counts. */
export interface JoinStart {
  requests: ID[];
  signedInOn: ID[];
}

export type JoinStep =
  /** Nobody has used the link yet. */
  | { is: 'waiting' }
  /** Their phone is asking to be let in. */
  | { is: 'asking'; request: TrustedDevice }
  /** Approved on this screen; their phone has yet to notice (it checks every few seconds while Homewick is open). */
  | { is: 'opening' }
  | { is: 'joined'; device: TrustedDevice }
  | { is: 'refused' }
  /** The request ran out, was cancelled on the phone, or was answered by another admin a moment ago. */
  | { is: 'gone' };

/** This person's own phones, tablets and computers that are waiting for an answer. */
export const requestsFor = (view: TrustedDevicesView, memberId: ID): TrustedDevice[] =>
  view.requests.filter((d) => d.kind === 'member' && d.requestedBy?.id === memberId && (d.via === 'invite' || d.via === 'sign-in'));

const signedInOn = (view: TrustedDevicesView, memberId: ID): TrustedDevice[] =>
  view.devices.filter((d) => d.status === 'approved' && d.signedIn.some((m) => m.id === memberId));

export const joinStart = (view: TrustedDevicesView, memberId: ID): JoinStart => ({
  requests: requestsFor(view, memberId).map((d) => d.id),
  signedInOn: signedInOn(view, memberId).map((d) => d.id),
});

/** The request that came in after the link was made, if any. */
export const newRequest = (view: TrustedDevicesView, start: JoinStart, memberId: ID): TrustedDevice | undefined =>
  requestsFor(view, memberId).find((d) => !start.requests.includes(d.id));

/** `seen`: the last new request that was on this screen. `approved`: the requests approved on it. */
export function joinStep(view: TrustedDevicesView, start: JoinStart, memberId: ID, seen: ID | null, approved: readonly ID[]): JoinStep {
  const device = signedInOn(view, memberId).find((d) => !start.signedInOn.includes(d.id));
  if (device) return { is: 'joined', device };
  const request = newRequest(view, start, memberId);
  // An approval is not in the answer until the phone collects it, so one given here a moment ago is not asked for again.
  if (request && !approved.includes(request.id)) return { is: 'asking', request };
  if (!seen) return { is: 'waiting' };
  if (approved.includes(seen)) return { is: 'opening' };
  return { is: view.devices.some((d) => d.id === seen && d.status === 'rejected') ? 'refused' : 'gone' };
}
