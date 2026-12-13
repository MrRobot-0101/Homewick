/**
 * Who may see a record, from its `Visibility`. One rule for the activity log, recently deleted and search,
 * so an area only has to describe a record once.
 *
 *   adminOnly   only admins
 *   adultOnly   admins and adults
 *   hiddenFrom  never these members (a surprise present), never a child, never a wall display
 *   memberIds   only these members (a private document); never a wall display
 *
 * Areas that are grown-ups only throughout (money, house, vehicles, renewals) are treated as adultOnly
 * even if a caller forgot to say so: a safety net, never a loosening.
 */
import type { FastifyRequest } from 'fastify';
import type { ID, SessionRole, Visibility } from '@homewick/shared';
import type { Actor } from '../types.js';

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}

/** Areas whose records are for grown-ups only, whatever the record says. */
export const ADULT_AREAS: ReadonlySet<string> = new Set(['money', 'house', 'vehicles', 'renewals']);

/** A Visibility with every field present and clean (ids de-duplicated, strings only). */
export function normaliseVisibility(v: Visibility, module?: string): Required<Visibility> {
  const ids = (x: unknown): ID[] => (Array.isArray(x) ? [...new Set(x.filter((i): i is string => typeof i === 'string' && i.length > 0))] : []);
  return {
    adminOnly: v.adminOnly === true,
    adultOnly: v.adultOnly === true || v.adminOnly === true || (module !== undefined && ADULT_AREAS.has(module)),
    hiddenFrom: ids(v.hiddenFrom),
    memberIds: ids(v.memberIds),
  };
}

const isGrownUp = (role: SessionRole) => role === 'admin' || role === 'adult';

/** May `viewer` see something with this visibility? `module` turns on the adults-only safety net. */
export function canSee(v: Visibility, viewer: Viewer, module?: string): boolean {
  const n = normaliseVisibility(v, module);
  if (n.adminOnly && viewer.role !== 'admin') return false;
  if (n.adultOnly && !isGrownUp(viewer.role)) return false;
  if (viewer.role === 'display') {
    // A wall display is seen by everyone: anything private to or hidden from someone stays off it.
    if (n.hiddenFrom.length || n.memberIds.length) return false;
    return true;
  }
  if (!viewer.memberId) return false;
  // A surprise is the grown-ups' secret: children never see anything hidden from someone.
  if (viewer.role === 'child' && n.hiddenFrom.length) return false;
  if (n.hiddenFrom.includes(viewer.memberId)) return false;
  if (n.memberIds.length && !n.memberIds.includes(viewer.memberId)) return false;
  return true;
}

/** Restricted in any way at all (children only see what the whole household may see). */
export const isRestricted = (v: Visibility, module?: string): boolean => {
  const n = normaliseVisibility(v, module);
  return n.adminOnly || n.adultOnly || n.hiddenFrom.length > 0 || n.memberIds.length > 0;
};

/** Who did something, from a request or stated outright. */
export function actorOf(actor: Actor | undefined | null): { memberId: ID | null; viaDisplay: boolean } {
  if (!actor) return { memberId: null, viaDisplay: false };
  if ('raw' in actor && 'headers' in actor) {
    const auth = (actor as FastifyRequest).auth;
    return { memberId: auth?.memberId ?? null, viaDisplay: auth?.role === 'display' };
  }
  const a = actor as { memberId: ID | null; viaDisplay?: boolean };
  return { memberId: a.memberId ?? null, viaDisplay: a.viaDisplay === true };
}

export const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });
