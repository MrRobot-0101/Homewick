/**
 * The logic behind the weather-location picker, kept apart from the screen so it can be tested on its own.
 *
 * Rules it keeps:
 *  - A search is only sent when the person asks (never as they type), and only a town or postcode is sent.
 *  - Each search has a number. A reply for any search but the latest is ignored, so a slow answer can never
 *    replace a newer one or undo a choice.
 *  - Choosing a result "pins" the text it came from. Editing the text afterwards drops the choice, so the
 *    old position can never be saved under a new label.
 */
import type { GeocodeOutcome, GeocodeResult, GeocodeStatus } from '@homewick/shared';

/** Anything the picker can say went wrong, beyond what the server's statuses cover. */
export type SearchStatus = GeocodeStatus;

export interface PickerState {
  text: string;
  /** The number of the latest search sent; 0 before any. Replies for other numbers are ignored. */
  latest: number;
  searching: boolean;
  /** The text the latest search was for. */
  searchedFor: string | null;
  outcome: GeocodeOutcome | null;
  /** The place the person chose, still waiting for them to confirm it. */
  chosen: GeocodeResult | null;
  /** The text as it was when `chosen` was picked (the choice is valid only while the box still says this). */
  chosenText: string | null;
}

export const initialPicker = (text = ''): PickerState => ({ text, latest: 0, searching: false, searchedFor: null, outcome: null, chosen: null, chosenText: null });

export type PickerAction =
  | { type: 'type'; text: string }
  | { type: 'start'; text: string }
  | { type: 'reply'; id: number; outcome: GeocodeOutcome }
  | { type: 'choose'; place: GeocodeResult }
  | { type: 'reset'; text?: string };

export function pickerReducer(state: PickerState, action: PickerAction): PickerState {
  switch (action.type) {
    case 'type': {
      if (action.text === state.text) return state;
      // Any edit drops a pending choice and results that belonged to the old words, and makes a search still on its way stale.
      const stillMatches = state.chosen !== null && action.text === state.chosenText;
      return { ...state, text: action.text, chosen: stillMatches ? state.chosen : null, chosenText: stillMatches ? state.chosenText : null, outcome: null, searching: false, latest: state.latest + 1, searchedFor: null };
    }
    case 'start':
      return { ...state, latest: state.latest + 1, searching: true, searchedFor: action.text, outcome: null, chosen: null, chosenText: null };
    case 'reply':
      if (action.id !== state.latest) return state;
      return { ...state, searching: false, outcome: action.outcome };
    case 'choose':
      return { ...state, chosen: action.place, chosenText: state.text };
    case 'reset':
      return initialPicker(action.text ?? '');
  }
}

/** The number to give the next search (what `latest` will be after 'start'). */
export const nextSearchId = (state: PickerState): number => state.latest + 1;

/** Only a search worth sending: at least two characters. */
export const canSearch = (text: string): boolean => text.trim().length >= 2;

/* ───────── Postcodes ───────── */

const FULL_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i;

/** "bs14dj" → "BS1 4DJ"; null when the text is not a full postcode. */
export function tidyPostcode(text: string): string | null {
  const m = FULL_POSTCODE.exec(text.trim());
  return m ? `${m[1].toUpperCase()} ${m[2].toUpperCase()}` : null;
}

const squash = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/**
 * The postcode to offer to save as the household's, or null when there is nothing to offer: the search was not for a
 * full postcode, or it is the one already saved.
 */
export function postcodeOffer(searchedFor: string | null, saved: string): string | null {
  const tidy = searchedFor ? tidyPostcode(searchedFor) : null;
  if (!tidy) return null;
  return squash(tidy) === squash(saved) ? null : tidy;
}

/* ───────── Words for each outcome ───────── */

export interface Explanation {
  title: string;
  /** Searching again might work (as opposed to needing a different search, or a different way). */
  retry: boolean;
  /** Suggest entering the position by hand. */
  manual: boolean;
}

/** What to tell the person when a search gave no places, in the app's plain wording. `serverMessage` is used where it says more. */
export function explain(status: GeocodeStatus, serverMessage = ''): Explanation {
  switch (status) {
    case 'ok':
      return { title: '', retry: false, manual: false };
    case 'no-match':
      // Where the place list answered (Great Britain only) the server says so, and that entering the position by hand always works.
      return { title: serverMessage && /by hand/i.test(serverMessage) ? serverMessage : 'Nothing found for that. Check the spelling, or try your postcode.', retry: false, manual: false };
    case 'invalid':
      return { title: serverMessage || 'Type just your town or postcode.', retry: false, manual: false };
    case 'disabled':
      return { title: serverMessage || 'This search is switched off on this server.', retry: false, manual: true };
    case 'offline':
      return { title: 'Homewick could not reach the place search. Check the internet connection and try again.', retry: true, manual: true };
    case 'timeout':
      return { title: 'The place search took too long to answer. Try again in a moment.', retry: true, manual: true };
    case 'throttled':
      return { title: 'The place search is busy. Wait a minute, then try again.', retry: true, manual: true };
    case 'unavailable':
      return { title: 'The place search is not working just now. Try again later, or enter the position by hand.', retry: true, manual: true };
  }
}

/** Turn whatever went wrong asking the server into an outcome the picker understands (no answer at all = offline). */
export function outcomeFromError(err: unknown): GeocodeOutcome {
  const e = err as { status?: number; code?: string } | null;
  if (e?.code === 'offline' || e?.status === 0) return { status: 'offline', results: [], kind: null, message: '' };
  if (e?.status === 429) return { status: 'throttled', results: [], kind: null, message: '' };
  return { status: 'unavailable', results: [], kind: null, message: '' };
}

/* ───────── The position typed in by hand ───────── */

export interface ManualInput {
  label: string;
  latitude: string;
  longitude: string;
}

export interface ManualCheck {
  ok: boolean;
  latitude: number | null;
  longitude: number | null;
  label: string;
  errors: { label?: string; latitude?: string; longitude?: string };
}

/** A decimal number as typed: not blank, no commas, no exponents; zero is a real answer. */
function parseDecimal(text: string): number | null {
  const t = text.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Latitude and longitude as a finite pair in range (0 is fine), with a name to show for it. */
export function checkManual(input: ManualInput): ManualCheck {
  const label = input.label.trim().replace(/\s+/g, ' ');
  const errors: ManualCheck['errors'] = {};
  if (!label) errors.label = 'Give this place a name, like “Home”.';
  else if (label.length > 160) errors.label = 'That name is too long.';
  const latitude = parseDecimal(input.latitude);
  const longitude = parseDecimal(input.longitude);
  if (latitude === null) errors.latitude = input.latitude.trim() ? 'Latitude is a number like 51.45.' : 'Enter the latitude.';
  else if (latitude < -90 || latitude > 90) errors.latitude = 'Latitude is between -90 and 90.';
  if (longitude === null) errors.longitude = input.longitude.trim() ? 'Longitude is a number like -2.59.' : 'Enter the longitude.';
  else if (longitude < -180 || longitude > 180) errors.longitude = 'Longitude is between -180 and 180.';
  const ok = Object.keys(errors).length === 0;
  return { ok, latitude: ok ? latitude : null, longitude: ok ? longitude : null, label, errors };
}

/** A device's position kept to about a kilometre: plenty for weather, and no more precise than it needs to be. */
export const roundForWeather = (n: number): number => Math.round(n * 100) / 100;

/** "51.45° N, 2.59° W" */
export function describePosition(latitude: number, longitude: number): string {
  return `${Math.abs(latitude).toFixed(2)}° ${latitude >= 0 ? 'N' : 'S'}, ${Math.abs(longitude).toFixed(2)}° ${longitude >= 0 ? 'E' : 'W'}`;
}
