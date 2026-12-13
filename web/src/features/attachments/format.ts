import type { Attachment, SessionRole } from '@homewick/shared';

/** What the file picker offers by default: pictures, PDFs and common documents. */
export const DEFAULT_ACCEPT = 'image/*,application/pdf,text/plain,.pdf,.txt,.csv,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp';

/** The server refuses anything bigger, so don't spend mobile data finding out. */
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_LABEL_LENGTH = 40;

// Keep in step with GROWN_UP_AREAS and PAPERWORK in server/src/modules/attachments/index.ts.
const GROWN_UP_AREAS = ['house.', 'money.', 'vehicles.', 'renewals.'];
const PAPERWORK = ['trips.booking', 'pets.appointment', 'pets.insurance'];

/** Booking, vet and insurance paperwork: grown-ups only, unless a grown-up shares one file with the children. */
export const isPaperwork = (ownerType: string): boolean => PAPERWORK.some((p) => ownerType.startsWith(p));

/**
 * Whether this person can see a record's files at all. The server decides for real
 * (and refuses the rest); this only saves asking for something we know will be refused.
 * Children do ask for paperwork: they get the files a grown-up has shared with them.
 */
export function canSeeFiles(role: SessionRole | null, ownerType: string): boolean {
  if (!role || role === 'display') return false;
  if (GROWN_UP_AREAS.some((p) => ownerType.startsWith(p))) return role === 'admin' || role === 'adult';
  return true;
}

export const isImage = (a: Pick<Attachment, 'mime' | 'thumbUrl'>): boolean => a.mime.startsWith('image/') && a.thumbUrl !== null;

/** "840 KB", "1.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return '1 KB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export type FileFamily = 'image' | 'pdf' | 'sheet' | 'slides' | 'text' | 'doc';

export function familyOf(mime: string): FileFamily {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/csv' || /spreadsheet|ms-excel/.test(mime)) return 'sheet';
  if (/presentation|ms-powerpoint/.test(mime)) return 'slides';
  if (mime.startsWith('text/')) return 'text';
  return 'doc';
}

const FAMILY_LABEL: Record<FileFamily, string> = { image: 'Photo', pdf: 'PDF', sheet: 'Spreadsheet', slides: 'Slides', text: 'Text', doc: 'Document' };
/** A word for what the file is: "PDF", "Spreadsheet", "Photo". */
export const kindLabel = (mime: string): string => FAMILY_LABEL[familyOf(mime)];

/** Split "Boiler receipt.pdf" into ["Boiler receipt", ".pdf"]. */
export function splitName(name: string): [string, string] {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,10})$/.exec(name);
  return m && m[1] ? [m[1], m[2]] : [name, ''];
}

/** The short tag shown on a file tile: "PDF", "DOCX". */
export function extTag(name: string): string {
  return splitName(name)[1].slice(1, 6).toUpperCase();
}
