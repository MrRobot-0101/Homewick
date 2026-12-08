/**
 * The house module's use of the platform services: the activity log, Recently deleted and search.
 * Everything in "Our home" is for grown-ups, so every line and every deleted record is adults-only
 * (core would treat it so anyway). All calls use `?.`: a bare test app without the platform still works.
 */
import type { Actor } from '../../core/types.js';
import type { HouseCtx } from './common.js';

export interface Change {
  field: string;
  from: string | null;
  to: string | null;
}

/** One line in the household activity log. `summary` is plain words, without the person's name. */
export function logActivity(
  ctx: HouseCtx,
  actor: Actor,
  entry: { action: string; recordType: string; recordId: string | null; summary: string; changes?: Change[]; url?: string | null },
): void {
  try {
    ctx.app.services.activity?.record({ module: 'house', adultOnly: true, ...entry, actor });
  } catch (err) {
    ctx.app.log.warn({ err }, 'house: could not write to the activity log');
  }
}

/**
 * Hand a deleted record to Recently deleted. Returns true when it was kept there, in which case its
 * files stay until it is purged (the record type's `purge` removes them); false when there is no
 * Recently deleted (a bare test app), and the caller removes the files straight away.
 */
export function keepDeleted(ctx: HouseCtx, actor: Actor, item: { recordType: string; recordId: string; title: string; snapshot: unknown }): boolean {
  const trash = ctx.app.services.trash;
  if (!trash) return false;
  trash.put({ ...item, actor, adultOnly: true });
  return true;
}

/** Remove the files of records that were not kept in Recently deleted. */
export function removeFilesLater(ctx: HouseCtx, kept: boolean, ownerType: string, ids: string[]): void {
  if (kept) return;
  for (const id of ids) ctx.app.services.attachments?.removeFor(ownerType, id);
}

/** Remove files for good (from a purge). */
export function removeFiles(ctx: HouseCtx, ownerType: string, ids: string[]): void {
  for (const id of ids) ctx.app.services.attachments?.removeFor(ownerType, id);
}

/**
 * Before/after lines for the fields that changed. `fields` maps a property to its label and how to
 * show a value (return null for "not set"). Leave out anything sensitive.
 */
type FieldSpec = readonly [string, (v: unknown) => string | null];
export function changesOf(before: object, after: object, fields: Readonly<Record<string, FieldSpec>>): Change[] {
  const out: Change[] = [];
  const a0 = before as Record<string, unknown>;
  const b0 = after as Record<string, unknown>;
  for (const [key, spec] of Object.entries(fields)) {
    if (!spec) continue;
    const [label, show] = spec;
    const a = show(a0[key]);
    const b = show(b0[key]);
    if (a !== b) out.push({ field: label, from: a, to: b });
  }
  return out;
}

export const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : v === null || v === undefined || v === '' ? null : String(v));
export const gbp = (v: unknown): string | null =>
  typeof v === 'number' && Number.isFinite(v) ? `£${v.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}` : null;
export const yesNo = (v: unknown): string | null => (v === true || v === 1 ? 'yes' : v === false || v === 0 ? 'no' : null);
