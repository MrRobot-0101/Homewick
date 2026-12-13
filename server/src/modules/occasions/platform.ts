/**
 * The occasions area's use of the household platform: the activity log, Recently deleted and search.
 *
 * Every call is made with `?.` and never allowed to break the request that caused it. Every line, deleted
 * item and search hit carries the same Visibility as the record it is about: a present is hidden from the
 * person it is for and from anyone it is kept from; activity lines never carry a present's name, a price,
 * a budget figure or a note's text.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, Visibility } from '@homewick/shared';
import type { PlatformServices } from '../../core/types.js';
import { jsonStrings } from './state.js';

export const MODULE = 'occasions';

type ActivityEntry = Parameters<NonNullable<PlatformServices['activity']>['record']>[0];
type TrashHandler = Parameters<NonNullable<PlatformServices['trash']>['handler']>[1];
type TrashItem = Parameters<NonNullable<PlatformServices['trash']>['put']>[0];

/** One line in the household activity log (when the platform is there). */
export function activity(app: FastifyInstance, entry: Omit<ActivityEntry, 'module'>): void {
  try {
    app.services.activity?.record({ module: MODULE, ...entry });
  } catch (err) {
    app.log.warn({ err }, 'occasions: could not write to the activity log');
  }
}

/**
 * Where an activity line about an occasion points, and its record id. A family member's birthday has their member
 * id in its own id, and the activity log is history that outlives them: those lines point at Occasions instead.
 */
export const occasionLink = (occasionId: ID): string => (occasionId.startsWith('birthday-m-') ? '/occasions' : `/occasions/o/${occasionId}`);
export const occasionRef = (occasionId: ID): ID | null => (occasionId.startsWith('birthday-m-') ? null : occasionId);

/** Keep a deleted record in Recently deleted. Returns false when there is no Recently deleted (so files go at once). */
export function toTrash(app: FastifyInstance, item: TrashItem): boolean {
  const trash = app.services.trash;
  if (!trash) return false;
  try {
    trash.put(item);
    return true;
  } catch (err) {
    app.log.warn({ err }, 'occasions: could not keep a deleted record');
    return false;
  }
}

/** The minimal shape of a present row the visibility needs. */
export interface GiftVisibilityRow {
  recipient_type: string;
  recipient_id: string;
  hidden_from: string;
  hide_from_children: number;
}

/**
 * Who may see something about a present outside its own pages (activity, Recently deleted, search):
 * never the person it is for, nor anyone it is kept from; grown-ups only when it is kept from the children.
 * (Core never shows children anything hidden from someone, so in practice presents are for grown-ups there.)
 */
export function giftVisibility(...rows: GiftVisibilityRow[]): Visibility {
  const hidden = new Set<ID>();
  let adultOnly = false;
  for (const r of rows) {
    if (r.recipient_type === 'member') hidden.add(r.recipient_id);
    for (const id of jsonStrings(r.hidden_from)) hidden.add(id);
    if (r.hide_from_children === 1) adultOnly = true;
  }
  return { adultOnly, hiddenFrom: [...hidden] };
}

/* ─────────────────────────── Wiring (Recently deleted + search) ─────────────────────────── */

export interface TrashRegistration {
  recordType: string;
  handler: Omit<TrashHandler, 'module'>;
}

const wiring = new WeakMap<FastifyInstance, () => void>();

/**
 * Register the area's Recently-deleted handlers and search provider with the platform. Called at start-up;
 * tests that put stand-in platform services in place afterwards call `wirePlatform(app)` again.
 */
export function setUpPlatform(app: FastifyInstance, trash: TrashRegistration[], search: Parameters<NonNullable<PlatformServices['search']>['provider']>[1]): void {
  const wire = () => {
    for (const t of trash) app.services.trash?.handler(t.recordType, { module: MODULE, ...t.handler });
    app.services.search?.provider(MODULE, search);
  };
  wiring.set(app, wire);
  wire();
}

export function wirePlatform(app: FastifyInstance): void {
  wiring.get(app)?.();
}
