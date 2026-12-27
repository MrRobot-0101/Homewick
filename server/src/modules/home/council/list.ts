/**
 * The list of councils the optional helper (uk-bin-collection) can look up.
 *
 * The helper ships a file, `uk_bin_collection/tests/input.json`, with one entry
 * per council: its display name, the address its lookup starts from, which of
 * postcode / house number / UPRN it uses, and a note for people setting it up.
 * `councilsFromInputJson` turns that file into the shape Homewick uses. It runs
 * in two places:
 *
 *  - `server/scripts/build-councils.ts` writes the snapshot `councils.json`
 *    that is committed next to this file (so the picker works on a server
 *    that has no helper installed);
 *  - at runtime, when a helper is installed and its input.json can be found on
 *    disk, the list is read from there instead, so a newer helper brings its
 *    newer list with it. Only the JSON file is read — no helper code is run.
 *
 * input.json also carries a real example address for every council (it is the
 * helper's test fixture). None of that is kept: example UPRNs, postcodes and
 * house numbers are dropped, and where one is baked into a web address it is
 * replaced by a slot ("{uprn}") or by XXXXXXXX.
 */
import fs from 'node:fs';
import type { CouncilFields } from '@homewick/shared';

/** A helper council as stored in councils.json. */
export interface CouncilEntry {
  /** The helper's name for the council, e.g. "ExampleCouncil". Letters, digits and underscores only. */
  id: string;
  name: string;
  aliases: string[];
  fields: CouncilFields;
  /**
   * The web address handed to the helper. Either fixed, or with slots —
   * {uprn}, {postcode}, {postcode+}, {postcode-}, {houseNumber} — that are
   * filled from the household's own details. Empty when the household has to
   * paste their own address (`fields.url`).
   */
  url: string;
  /** With `fields.url`: the pattern to show, e.g. "https://…/property/XXXXXXXX". */
  urlTemplate: string | null;
  /** The helper must not fetch `url` itself first (its `--skip_get_url` switch). */
  skipGetUrl: boolean;
  /** The council's site only works in a real browser (the helper's `--web_driver`). */
  needsBrowser: boolean;
  note: string;
}

export const COUNCIL_ID = /^[A-Za-z0-9_]+$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A run of four or more X is where the helper's own guide says "put yours here". */
const X_RUN = /X{4,}/;
/** Eight or more digits in a row in a web address is somebody's property reference. */
const LONG_NUMBER = /(?<![A-Za-z0-9])\d{8,}(?![A-Za-z0-9])/g;

/** Swap every spelling of an example value found in a web address for a slot. */
function putSlot(url: string, example: string, slots: [spelling: string, slot: string][]): string {
  let out = url;
  for (const [spelling, slot] of slots) {
    if (spelling.length < 3) continue; // "1", "23": far too short to tell apart from the rest of the address
    out = out.replace(new RegExp(escapeRe(spelling), 'gi'), slot);
  }
  return example ? out : url;
}

/** Blank out the parts of an address that identify one particular household. */
function scrubOwnAddress(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname
      .split('/')
      .map((seg) => (/\d{5,}/.test(seg) ? 'XXXXXXXX' : seg))
      .join('/');
    const query = [...u.searchParams.entries()].map(([k, v]) => `${k}=${/\d{5,}/.test(v) ? 'XXXXXXXX' : encodeURIComponent(v)}`).join('&');
    return `${u.origin}${path}${query ? `?${query}` : ''}`;
  } catch {
    return url.replace(/\d{5,}/g, 'XXXXXXXX');
  }
}

/** A sentence about how the look-up works inside, which helps nobody fill the form in. */
const HOW_IT_IS_MADE = /\b(?:API|JSON|backend|endpoint|Cloudflare|Turnstile|headless|override|azurewebsites|PremiseID)\b/i;

/**
 * The helper's notes are written for people typing commands. Reword the bits
 * that would mean nothing in a settings screen; leave everything else alone.
 */
export function tidyNote(input: string): string {
  let note = input
    .replace(/�|ï¿½/g, ' – ')
    .replace(/^BREAKING CHANGE:[^.]*\.\s*/i, '')
    .replace(/\s*This (?:parser|scraper) requires a Selenium web ?driver\.?/gi, '')
    .replace(/\s*Requires Selenium\.?/gi, '')
    .replace(/\s*No Selenium needed\.?/gi, '')
    .replace(/;?\s*Selenium is not required/gi, '')
    .replace(/No UPRN or Selenium web ?driver needed/gi, 'No UPRN needed')
    .replace(/in their respective arguments, both wrapped in quotes/gi, 'in their boxes')
    .replace(/from the CLI or API server on a desktop/gi, 'on a desktop computer')
    .replace(/\busing Selenium\b/gi, 'in a browser')
    .replace(/,? but you can pass it in double quotes/gi, '')
    .replace(/\s*,?\s*\(?(?:both )?wrapped in double quotes(?: and with a space)?\)?/gi, '')
    .replace(/(?:in|as) the `-n` parameter/gi, 'in the house number box')
    .replace(/\bin `-p`/gi, 'in the postcode box')
    .replace(/`house_number` parameter/gi, 'house number box')
    .replace(/`postcode` parameter/gi, 'postcode box')
    .replace(/`uprn` parameter/gi, 'UPRN box')
    .replace(/\b(house number|postcode|uprn) parameter\b/gi, (_m, what: string) => `${what.toLowerCase() === 'uprn' ? 'UPRN' : what} box`)
    .replace(/in their respective parameters/gi, 'in their boxes')
    .replace(/\bas parameters\b/gi, '')
    .replace(/\bparameters\b/gi, 'boxes')
    .replace(/\bparameter\b/gi, 'box')
    .replace(/replace the URL in the command/gi, 'paste that web address here')
    .replace(/\bthis (?:parser|scraper|integration|script)\b/gi, 'this lookup')
    .replace(/\bThe (?:parser|scraper)\b/g, 'The lookup')
    .replace(/(^|[.!?]\s+)Pass\b/g, '$1Enter')
    .replace(/\bURL\b/g, 'web address')
    .replace(/\s+([.,])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  note = note
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !HOW_IT_IS_MADE.test(sentence))
    .join(' ');
  if (note.length > 900) note = `${note.slice(0, 899).trimEnd()}…`;
  return note;
}

/** One input.json entry → a council, or null when it is not usable. */
function councilFromEntry(id: string, raw: unknown): CouncilEntry | null {
  if (!COUNCIL_ID.test(id) || !isRecord(raw)) return null;
  const name = str(raw.wiki_name) || id;
  const exampleUrl = str(raw.url);
  if (!/^https?:\/\//i.test(exampleUrl)) return null;

  const fields: CouncilFields = {
    postcode: 'postcode' in raw,
    houseNumber: 'house_number' in raw || 'paon' in raw,
    uprn: 'uprn' in raw,
    url: false,
  };
  const hasAddressBox = fields.postcode || fields.houseNumber || fields.uprn;

  const override = str(raw.wiki_command_url_override);
  let url = '';
  let urlTemplate: string | null = null;

  if (X_RUN.test(override)) {
    // The household pastes the address of their own bin-day page.
    fields.url = true;
    urlTemplate = override;
  } else {
    const uprn = str(raw.uprn);
    const postcode = str(raw.postcode).toUpperCase();
    const house = str(raw.house_number) || str(raw.paon);
    let u = exampleUrl;
    if (uprn.length >= 5) u = putSlot(u, uprn, [[uprn, '{uprn}']]);
    if (postcode.includes(' ')) {
      u = putSlot(u, postcode, [
        [postcode.replace(' ', '%20'), '{postcode}'],
        [postcode.replace(' ', '+'), '{postcode+}'],
        [postcode.replace(' ', ''), '{postcode-}'],
      ]);
    }
    if (house.length >= 6) u = putSlot(u, house, [[encodeURIComponent(house), '{houseNumber}']]);
    // Anything long and numeric that is left is still the example household's.
    if (fields.uprn) u = u.replace(LONG_NUMBER, '{uprn}');

    LONG_NUMBER.lastIndex = 0;
    if (!hasAddressBox || LONG_NUMBER.test(u)) {
      fields.url = true;
      urlTemplate = scrubOwnAddress(u.replace(/\{[a-zA-Z+-]+\}/g, 'XXXXXXXX'));
    } else {
      url = u;
    }
    LONG_NUMBER.lastIndex = 0;
  }

  const aliases = Array.isArray(raw.supported_councils) ? raw.supported_councils.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map((a) => a.trim()) : [];

  return {
    id,
    name,
    aliases,
    fields,
    url,
    urlTemplate,
    skipGetUrl: raw.skip_get_url === true,
    needsBrowser: typeof raw.web_driver === 'string' && raw.web_driver.trim() !== '',
    note: tidyNote(str(raw.wiki_note)),
  };
}

/** The helper's input.json (already parsed) → councils, sorted by name. Unusable entries are skipped. */
export function councilsFromInputJson(doc: unknown): CouncilEntry[] {
  if (!isRecord(doc)) return [];
  const out: CouncilEntry[] = [];
  for (const [id, raw] of Object.entries(doc)) {
    const council = councilFromEntry(id, raw);
    if (council) out.push(council);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || a.id.localeCompare(b.id));
}

/** Checks a parsed councils.json; anything that is not a well-formed entry is dropped. */
export function parseSnapshot(doc: unknown): CouncilEntry[] {
  const list = isRecord(doc) && Array.isArray(doc.councils) ? doc.councils : [];
  const out: CouncilEntry[] = [];
  for (const c of list) {
    if (!isRecord(c) || typeof c.id !== 'string' || !COUNCIL_ID.test(c.id) || typeof c.name !== 'string' || !isRecord(c.fields)) continue;
    out.push({
      id: c.id,
      name: c.name,
      aliases: Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : [],
      fields: { postcode: c.fields.postcode === true, houseNumber: c.fields.houseNumber === true, uprn: c.fields.uprn === true, url: c.fields.url === true },
      url: typeof c.url === 'string' ? c.url : '',
      urlTemplate: typeof c.urlTemplate === 'string' ? c.urlTemplate : null,
      skipGetUrl: c.skipGetUrl === true,
      needsBrowser: c.needsBrowser === true,
      note: typeof c.note === 'string' ? c.note : '',
    });
  }
  return out;
}

let snapshot: CouncilEntry[] | null = null;
let snapshotRelease = '';

/** The committed snapshot (councils.json next to this file). */
export function snapshotCouncils(): CouncilEntry[] {
  if (!snapshot) {
    try {
      const doc: unknown = JSON.parse(fs.readFileSync(new URL('./councils.json', import.meta.url), 'utf8'));
      snapshot = parseSnapshot(doc);
      snapshotRelease = isRecord(doc) && typeof doc.version === 'string' ? doc.version : '';
    } catch {
      snapshot = [];
    }
  }
  return snapshot;
}

/** The helper release the committed snapshot was made from ("0.173.9"), '' if unknown. */
export function snapshotVersion(): string {
  snapshotCouncils();
  return snapshotRelease;
}

const installedCache = new Map<string, { mtimeMs: number; councils: CouncilEntry[] }>();

/**
 * The list from an installed helper's input.json, or null when the file is
 * missing, unreadable or holds suspiciously little (then the snapshot is used).
 */
export function installedCouncils(inputJsonPath: string | null): CouncilEntry[] | null {
  if (!inputJsonPath) return null;
  try {
    const stat = fs.statSync(inputJsonPath);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    const cached = installedCache.get(inputJsonPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.councils;
    const councils = councilsFromInputJson(JSON.parse(fs.readFileSync(inputJsonPath, 'utf8')));
    if (councils.length < 20) return null;
    installedCache.set(inputJsonPath, { mtimeMs: stat.mtimeMs, councils });
    return councils;
  } catch {
    return null;
  }
}

/**
 * The address to hand the helper for a council: the household's own (when the
 * council wants one pasted) or the council's, with any slots filled in.
 */
export function helperUrl(council: CouncilEntry, input: { postcode: string; houseNumber: string; uprn: string; url: string }): string {
  if (council.fields.url) return input.url;
  return council.url.replace(/\{(uprn|postcode|postcode\+|postcode-|houseNumber)\}/g, (_m, slot: string) => {
    switch (slot) {
      case 'uprn':
        return encodeURIComponent(input.uprn);
      case 'postcode':
        return encodeURIComponent(input.postcode);
      case 'postcode+':
        return encodeURIComponent(input.postcode).replace(/%20/g, '+');
      case 'postcode-':
        return encodeURIComponent(input.postcode.replace(/\s+/g, ''));
      default:
        return encodeURIComponent(input.houseNumber);
    }
  });
}
