/**
 * Edit conflicts: an edit made offline must not quietly overwrite a newer change by someone else.
 *
 * The client sends, next to the fields it is changing, what those fields looked like when the person
 * changed them (`base`). For each field: if the server's value still equals `base`, nobody else has
 * touched it and the edit applies; if it already equals the new value, both people made the same
 * change; otherwise two people changed the same field and the server keeps its own version.
 * Fields the edit does not touch never conflict, so a tick from someone else never blocks a rename.
 *
 * `fieldConflicts` is the rule; `editConflict` builds the `409 edit_conflict` error (`EditConflictError`
 * in `@homewick/shared`). A request without `base` is applied as before.
 */
import type { EditConflict, EditConflictField } from '@homewick/shared';
import { HttpError } from './util.js';

const same = (a: unknown, b: unknown): boolean => {
  const norm = (v: unknown) => (v === undefined ? null : typeof v === 'string' ? v.trim() : v);
  return norm(a) === norm(b);
};

/**
 * The fields where `change` and the server's `current` record disagree about a value that moved on since `base`.
 * A `hidden` field with something in it always disagrees: the asker has not seen it, and the answer must not depend
 * on what it says.
 */
export function fieldConflicts<T extends object>(current: T, change: Partial<T>, base: Partial<T>, fields: readonly (keyof T & string)[], hidden: readonly string[] = []): EditConflictField[] {
  const out: EditConflictField[] = [];
  for (const field of fields) {
    if (change[field] === undefined || !Object.prototype.hasOwnProperty.call(base, field)) continue;
    const theirs = current[field];
    const unseen = hidden.includes(field) && !same(theirs, null) && !same(theirs, '');
    if (!unseen && (same(theirs, base[field]) || same(theirs, change[field]))) continue;
    out.push({ field, base: base[field] ?? null, yours: change[field] ?? null, theirs: theirs ?? null });
  }
  return out;
}

/** A `409 edit_conflict` carrying the clashing fields and the record as it is now, or null when the edit can apply. */
export function editConflict<T extends object>(opts: {
  recordType: string;
  recordId: string;
  current: T;
  change: Partial<T>;
  base: Partial<T> | undefined;
  fields: readonly (keyof T & string)[];
  message: string;
  /** Text fields the asker may not read: a clash on one is still refused, but the answer leaves out what it says. */
  hidden?: readonly (keyof T & string)[];
}): HttpError | null {
  if (!opts.base) return null;
  const hidden: readonly string[] = opts.hidden ?? [];
  const fields = fieldConflicts(opts.current, opts.change, opts.base, opts.fields, hidden);
  if (!fields.length) return null;
  const conflict: EditConflict = {
    recordType: opts.recordType,
    recordId: opts.recordId,
    fields: fields.map((f) => (hidden.includes(f.field) ? { ...f, theirs: null } : f)),
    current: { ...opts.current, ...Object.fromEntries(hidden.map((f) => [f, ''])) },
  };
  return new HttpError(409, 'edit_conflict', opts.message, { conflict });
}
