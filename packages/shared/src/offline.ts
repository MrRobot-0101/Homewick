/**
 * Offline saving: the contract between the web app's outbox and the server.
 *
 * A change made with no connection is kept on the device and sent later. Every request the outbox
 * sends carries a client-made id in `X-Homewick-Request-Id`; the server remembers the answer it gave
 * to that id for a while, so a request that is sent twice (say, after a time-out where the server
 * did get it) is only ever applied once. A repeat is answered with the remembered response and the
 * header `X-Homewick-Replayed: 1`.
 *
 * An edit made offline says what the fields looked like when the person changed them (`base`).
 * If someone else has changed one of those fields since, the server keeps their version and answers
 * `409 edit_conflict` with an `EditConflictError`, so the app can show what did not apply.
 *
 * Both are optional: a request without them behaves exactly as before.
 */
import type { ApiError, ID, ListItem, ListItemInput } from './index.js';

/** Request header: a client-made id (16–64 letters, digits, `-` or `_`), new for every change. */
export const REQUEST_ID_HEADER = 'X-Homewick-Request-Id';
/** The same header from web apps before 0.8.7 (still accepted by the server). */
export const LEGACY_REQUEST_ID_HEADER = 'X-Hearth-Request-Id';
/** Response header on an answer the server is repeating for a request id it has already seen. */
export const REPLAYED_HEADER = 'X-Homewick-Replayed';
/** What a request id must look like. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/**
 * Request header: whose change this is (a member id, or `display:<id>`). A change kept on a device, or a file waiting
 * to upload, carries it, so the server never applies it as somebody who has signed in there since: that request is
 * answered `401 signed_in_changed` and the change keeps waiting for its own person.
 */
export const CHANGE_OWNER_HEADER = 'X-Homewick-Change-Owner';
/** The error code of that answer. */
export const SIGNED_IN_CHANGED = 'signed_in_changed';
/** How long the server remembers a request id (the outbox may hold a change for a while). */
export const REQUEST_ID_KEEP_DAYS = 14;

/** One field two people changed at the same time. */
export interface EditConflictField {
  field: string;
  /** What it was when this person started their change. */
  base: unknown;
  /** What this person wanted it to be. */
  yours: unknown;
  /** What it is on the server now (kept). */
  theirs: unknown;
}

export interface EditConflict {
  /** e.g. `list.item`. */
  recordType: string;
  recordId: ID;
  fields: EditConflictField[];
  /** The record as it is on the server now, in its usual API shape. */
  current: unknown;
}

/** The body of `409 edit_conflict`. Nothing in the request was applied. */
export interface EditConflictError extends ApiError {
  error: 'edit_conflict';
  conflict: EditConflict;
}

/** `409 request_in_progress`: the same request id is being handled right now; try again shortly. */
export const REQUEST_IN_PROGRESS = 'request_in_progress';

/* ───────────────────────────── Lists ───────────────────────────── */

/** The fields of a list item an edit can be checked against. Ticking (`done`) and order are never conflicts. */
export type ListItemBase = Partial<Pick<ListItem, 'text' | 'quantity' | 'section' | 'notes' | 'assigneeId' | 'dueDate'>>;

/** `PATCH /api/lists/:id/items/:itemId` body. `base`, when given, turns on the conflict check for those fields. */
export type ListItemPatch = Partial<ListItemInput> & { base?: ListItemBase };
