/**
 * Attachments: files (receipts, manuals, booking confirmations, vaccination cards) attached to
 * any record in any module. The owner is named by a free-form `ownerType` ("house.item",
 * "trips.booking", "pets.record"…) plus the record's id.
 *
 *   GET    /api/attachments?ownerType=…&ownerId=…        → Attachment[]
 *   GET    /api/attachments/counts?ownerType=…           → Record<ownerId, number>  (for paperclip badges on a list)
 *   POST   /api/attachments   (multipart: ownerType, ownerId, label?, one or more "file" parts) → Attachment[]
 *   GET    /api/attachments/:id                          → Attachment
 *   PATCH  /api/attachments/:id   AttachmentPatch        → Attachment
 *   DELETE /api/attachments/:id                          → { ok: true }  (goes to Recently deleted with its file)
 *   GET    /api/attachments/:id/file[?download=1]        → the file (session cookie required; GPS removed from
 *                                                            pictures unless the uploader chose to keep it)
 *   GET    /api/attachments/:id/thumb                    → small JPEG preview (images only, no metadata)
 *
 *   GET    /api/storage                (admins)          → StorageUsage
 *   PUT    /api/storage/quota          (admins)          StorageQuotaInput → StorageUsage
 *
 * Owner types starting "house.", "money.", "vehicles." or "renewals." are adults-only.
 * Booking, vet and pet-insurance paperwork ("trips.booking", "pets.appointment", "pets.insurance") is
 * adults-only too, file by file: a grown-up can switch `childrenCanSee` on for one safe document.
 * Wall displays cannot read attachments at all.
 * Files of an area the household has switched off answer 404, and a module may add record-level rules
 * (server: `app.services.attachments.guard`) so that, say, a present's receipt never reaches its recipient.
 */
import type { ID, IsoDateTime } from './index.js';

export interface Attachment {
  id: ID;
  ownerType: string;
  ownerId: ID;
  /** File name shown to people (editable). */
  name: string;
  mime: string;
  /** Bytes. */
  size: number;
  /** Optional short description, e.g. "Receipt" or "Instruction manual". */
  label: string | null;
  uploadedBy: ID | null;
  createdAt: IsoDateTime;
  /** Path to the file itself. */
  url: string;
  /** Path to a small preview image, when there is one. */
  thumbUrl: string | null;
  /**
   * For booking, vet and pet-insurance paperwork (adults-only by default): a grown-up has chosen to let
   * children see this one file. Always false elsewhere.
   */
  childrenCanSee?: boolean;
  /** A picture whose uploader chose to keep its location (GPS) when it is opened or downloaded. Off by default. */
  keepLocation?: boolean;
}

/** PATCH /api/attachments/:id */
export interface AttachmentPatch {
  name?: string;
  label?: string | null;
  /** Grown-ups only, and only on booking, vet and pet-insurance paperwork. Recorded in the activity log. */
  childrenCanSee?: boolean;
  /** Pictures only; only the person who added the file (or an admin, when they have left). */
  keepLocation?: boolean;
}

/* ───────────────────────── Household storage ───────────────────────── */

/** One line of the storage breakdown. */
export interface StorageUsageLine {
  /** Area key ("photos", "house", "trips"…) or member id (null = someone who has left, or Homewick itself). */
  key: string | null;
  /** Plain words for an area ("Photos", "Our home"); null for a person (the app shows their name). */
  label: string | null;
  bytes: number;
  files: number;
}

/** GET /api/storage (admins): what the family's files take up. */
export interface StorageUsage {
  /** Household limit in bytes; null = no limit (the default). */
  quotaBytes: number | null;
  /** A limit set by whoever runs this Homewick: the household's own limit cannot be higher than this or removed. Absent or null when there is none. */
  operatorQuotaBytes?: number | null;
  /** Files and photos in use (what counts towards the limit). */
  usedBytes: number;
  /** Deleted files still kept in Recently deleted (not counted towards the limit). */
  deletedBytes: number;
  /** Used / quota, 0–1+; null when there is no limit. */
  fraction: number | null;
  /** True at 90% of the limit or more. */
  warning: boolean;
  /** True when the limit has been reached: new uploads are refused. */
  full: boolean;
  /** Biggest first. */
  byArea: StorageUsageLine[];
  /** Biggest first. */
  byMember: StorageUsageLine[];
  /** Largest single file Homewick takes, in bytes (40 MB). */
  maxFileBytes: number;
}

/** PUT /api/storage/quota (admins). null removes the limit. */
export interface StorageQuotaInput {
  quotaBytes: number | null;
}
