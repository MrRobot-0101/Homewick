/**
 * "Time to leave" planning. Pure: give it the clock, who is where, what is on
 * and where those things are, and it says who should be nudged right now.
 */
import type { EventOccurrence, ID, IsoDateTime, TravelMode } from '@homewick/shared';
import { estimateTravel, haversineM, leaveAtFor, normaliseText, type LatLng } from './geo.js';

/** How far ahead the job looks for events. */
export const LEAVE_LOOKAHEAD_MS = 3 * 60 * 60_000;
/** Journeys shorter than this are not worth a nudge. */
export const LEAVE_MIN_TRAVEL_MIN = 5;
/** The nudge may go out this long before the ideal moment (the job ticks once a minute)… */
export const LEAVE_EARLY_MS = 30_000;
/** …or this long after it, if the member's position only became known late. */
export const LEAVE_LATE_MS = 10 * 60_000;
/** Within this distance of the destination a member counts as already there. */
export const ALREADY_THERE_M = 200;

/** Where an event's free-text location turned out to be. */
export interface ResolvedDestination extends LatLng {
  name: string;
  /** Set when the destination is a saved place. */
  placeId: ID | null;
  radiusM: number | null;
  /** False when only the surrounding town could be found. */
  precise: boolean;
}

/** Town-level matches are too vague to time a journey shorter than this (straight-line km). */
export const IMPRECISE_MIN_KM = 4;

export interface LeaveMember extends LatLng {
  memberId: ID;
  /** The saved place they are currently at, if any. */
  placeId: ID | null;
  mode: TravelMode;
}

export interface LeaveNudge {
  /** Dedupe key: one nudge per member per occurrence. */
  key: string;
  memberId: ID;
  eventId: ID;
  occurrenceId: string;
  title: string;
  start: IsoDateTime;
  leaveAt: IsoDateTime;
  minutes: number;
  distanceKm: number;
  mode: TravelMode;
  destinationName: string;
}

export const leaveKey = (memberId: ID, occurrenceId: string) => `leave-now:${memberId}:${occurrenceId}`;

/** Key used for the `destinations` map handed to `planLeaveNow`. */
export const destinationKey = (location: string) => normaliseText(location);

/** Is this member already at (or as good as at) the destination? */
export function isAtDestination(member: Pick<LeaveMember, 'latitude' | 'longitude' | 'placeId'>, dest: ResolvedDestination): boolean {
  if (dest.placeId && member.placeId === dest.placeId) return true;
  return haversineM(member, dest) <= Math.max(ALREADY_THERE_M, dest.radiusM ?? 0);
}

/**
 * Travel for a member to a destination: null when it cannot be judged, zero
 * minutes when they are already there.
 */
export function travelTo(member: Pick<LeaveMember, 'latitude' | 'longitude' | 'placeId' | 'mode'>, dest: ResolvedDestination): { distanceKm: number; minutes: number } | null {
  if (isAtDestination(member, dest)) return { distanceKm: 0, minutes: 0 };
  const straightKm = haversineM(member, dest) / 1000;
  if (!dest.precise && straightKm < IMPRECISE_MIN_KM) return null;
  return estimateTravel(straightKm, member.mode);
}

export interface LeavePlanInput {
  now: Date;
  /** Sharing members with a recent position. */
  members: readonly LeaveMember[];
  /** Occurrences in the look-ahead window (extra ones are filtered out here). */
  occurrences: readonly EventOccurrence[];
  /** Resolved destinations keyed by `destinationKey(event.location)`; null/missing = unknown. */
  destinations: ReadonlyMap<string, ResolvedDestination | null>;
  /** Keys (`leaveKey`) already nudged. */
  alreadySent: ReadonlySet<string>;
}

/**
 * Who needs a "time to leave" nudge at `now`: timed events with a known
 * location starting within three hours, involving the member (no members =
 * everyone), where the member is not already there, the journey is at least
 * five minutes, and now is the moment to set off — once per occurrence.
 */
export function planLeaveNow(input: LeavePlanInput): LeaveNudge[] {
  const nowMs = input.now.getTime();
  const nudges: LeaveNudge[] = [];

  for (const occ of input.occurrences) {
    if (occ.allDay || !occ.location?.trim()) continue;
    const startMs = Date.parse(occ.occurrenceStart);
    if (!Number.isFinite(startMs) || startMs <= nowMs || startMs > nowMs + LEAVE_LOOKAHEAD_MS) continue;
    const dest = input.destinations.get(destinationKey(occ.location));
    if (!dest) continue;

    for (const member of input.members) {
      if (occ.memberIds.length > 0 && !occ.memberIds.includes(member.memberId)) continue;
      const key = leaveKey(member.memberId, occ.occurrenceId);
      if (input.alreadySent.has(key) || nudges.some((n) => n.key === key)) continue;

      const travel = travelTo(member, dest);
      if (!travel || travel.minutes < LEAVE_MIN_TRAVEL_MIN) continue;
      const leaveAt = leaveAtFor(startMs, travel.minutes);
      const leaveMs = leaveAt.getTime();
      if (nowMs < leaveMs - LEAVE_EARLY_MS || nowMs > leaveMs + LEAVE_LATE_MS) continue;

      nudges.push({
        key,
        memberId: member.memberId,
        eventId: occ.id,
        occurrenceId: occ.occurrenceId,
        title: occ.title,
        start: new Date(startMs).toISOString(),
        leaveAt: leaveAt.toISOString(),
        minutes: travel.minutes,
        distanceKm: travel.distanceKm,
        mode: member.mode,
        destinationName: dest.name,
      });
    }
  }
  return nudges;
}
