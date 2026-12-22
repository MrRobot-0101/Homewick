/**
 * Who may use Ember. Checked on the server at every entry point (chat, conversations, preferences,
 * briefings, notifications, confirmations, the wall display), never only in the app.
 *
 *   - Household switch off: Ember is off for everyone, everywhere.
 *   - Children: off unless an admin has approved that child (also after upgrading from 0.5).
 *   - Grown-ups: on by default (Settings → Ember can switch that, or one person, off).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EmberConfig, EmberToolGroup, ID, Role } from '@homewick/shared';
import { forbidden } from '../../core/util.js';
import type { EmberStore } from './ember-store.js';
import type { PolicyAudience } from './tool-policy.js';
import { upgradeEmber } from './upgrade.js';

export interface EmberAccess {
  allowed: boolean;
  child: boolean;
  /** Why not, in words for the person. */
  reason: string | null;
  localOnly: boolean;
  dailyMessages: number | null;
  groups: EmberToolGroup[] | null;
}

export const HOUSEHOLD_OFF = 'Ember is switched off in this household.';
export const CHILD_OFF = 'Ember needs a grown-up to switch it on for you first.';
export const MEMBER_OFF = 'Ember is switched off for you. An admin can change that in Settings → Ember.';

/** Only these roles get a grown-up's Ember. Anything else, a role this version does not know included, is treated as a child. */
export const isGrownUp = (role: unknown): boolean => role === 'admin' || role === 'adult';

export function accessFor(ember: EmberStore, config: EmberConfig, memberId: ID, role: Role): EmberAccess {
  const child = !isGrownUp(role);
  const row = ember.access(memberId);
  const base = { child, localOnly: row?.localOnly ?? false, dailyMessages: row?.dailyMessages ?? null, groups: row?.groups ?? null };
  if (!config.enabled) return { ...base, allowed: false, reason: HOUSEHOLD_OFF };
  if (child) return row?.enabled && row.approvedBy ? { ...base, allowed: true, reason: null } : { ...base, allowed: false, reason: CHILD_OFF };
  const on = row ? row.enabled : config.access.adultsByDefault;
  return on ? { ...base, allowed: true, reason: null } : { ...base, allowed: false, reason: MEMBER_OFF };
}

export const policyFor = (access: EmberAccess, config: EmberConfig): PolicyAudience => ({ child: access.child, config, groups: access.groups });

/** The signed-in member allowed to use Ember, or a 403 (wall displays have no member and never chat). */
export function requireEmber(app: FastifyInstance, ember: EmberStore, req: FastifyRequest): { memberId: ID; role: Role; access: EmberAccess; config: EmberConfig } {
  const auth = req.auth;
  if (!auth || auth.role === 'display' || !auth.memberId) throw forbidden('Ember keeps this for family members — open Homewick on a phone');
  const role = (app.getMember(auth.memberId)?.role ?? auth.role) as Role;
  upgradeEmber(app, ember);
  const config = ember.config();
  const access = accessFor(ember, config, auth.memberId, role);
  if (!access.allowed) throw forbidden(access.reason ?? MEMBER_OFF);
  return { memberId: auth.memberId, role, access, config };
}

/**
 * For a reply already on its way: is the person it is for still signed in, in the same role and allowed to use Ember?
 * False when any of that has changed or cannot be read, so the reply stops rather than reach someone else.
 */
export function sameAudience(app: FastifyInstance, ember: EmberStore, sessionId: ID, who: { memberId: ID; role: Role }): boolean {
  try {
    const session = app.db.prepare('SELECT role, member_id FROM sessions WHERE id = ?').get(sessionId) as { role: string; member_id: string | null } | undefined;
    if (!session || session.role === 'display' || session.member_id !== who.memberId) return false;
    const role = app.getMember(who.memberId)?.role;
    return role === who.role && accessFor(ember, ember.config(), who.memberId, role).allowed;
  } catch {
    return false;
  }
}

/** For background work (briefings, nudges): may Ember act for this member right now? */
export function emberAllowedFor(app: FastifyInstance, ember: EmberStore, memberId: ID): boolean {
  const member = app.getMember(memberId);
  if (!member) return false;
  return accessFor(ember, ember.config(), memberId, member.role as Role).allowed;
}
