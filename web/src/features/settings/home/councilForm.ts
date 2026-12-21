/**
 * The logic behind the council set-up form, kept apart from the screen so it can be tested:
 * which boxes a council asks for, what clears when something changes, whether Check can be pressed,
 * and how a reply that arrives after the household has moved on is recognised and ignored.
 *
 * What a council needs comes from its capability (packages/shared/src/council.ts), the same table the
 * server enforces, so the form never asks for a box the server would drop or leaves one out it needs.
 */
import {
  completedPath,
  fieldsToShow,
  normalisePostcode,
  validateCouncilInput,
  type CouncilCapability,
  type CouncilConnectionPlus,
  type CouncilFieldSlot,
  type CouncilFieldSpec,
  type CouncilListItem,
  type CouncilLookupInput,
} from '@homewick/shared';

export interface CouncilForm {
  postcode: string;
  houseNumber: string;
  uprn: string;
  url: string;
  /** The label of an address picked from a list. Kept for display only. */
  addressLabel: string;
}

export const EMPTY_FORM: CouncilForm = { postcode: '', houseNumber: '', uprn: '', url: '', addressLabel: '' };

/** The host in a council's address template ("https://…/waste/XXXXXXX"), which a pasted address has to be on. */
export function hostOfTemplate(template: string | null): string | null {
  try {
    return template ? new URL(template).hostname : null;
  } catch {
    return null;
  }
}

/**
 * What to start the form with. A saved connection's details are offered back only for the same council, and only when
 * Homewick can still stand behind them: a connection held for confirmation starts empty, so an uncertain value is never
 * quietly confirmed by pressing Check.
 */
export function formFromConnection(connection: CouncilConnectionPlus | null | undefined, councilId: string | null): CouncilForm {
  if (!connection || !councilId || connection.councilId !== councilId) return EMPTY_FORM;
  if (connection.review?.held) return { ...EMPTY_FORM, postcode: '', houseNumber: '', uprn: '', url: connection.url };
  return { postcode: connection.postcode, houseNumber: connection.houseNumber, uprn: connection.uprn, url: connection.url, addressLabel: connection.addressLabel };
}

export interface FieldLayout {
  /** Boxes every way of identifying the property needs. */
  required: CouncilFieldSpec[];
  /** Boxes of which any one complete set will do ("fill in one of the next two"). Empty when there is only one way. */
  alternatives: CouncilFieldSpec[];
}

/** Which boxes to show, split into the ones always needed and the ones where the household chooses. */
export function layoutFor(cap: CouncilCapability): FieldLayout {
  const shown = fieldsToShow(cap);
  if (cap.paths.length < 2) return { required: shown, alternatives: [] };
  const inEvery = (key: string) => cap.paths.every((p) => p.keys.includes(key));
  return { required: shown.filter((f) => inEvery(f.key)), alternatives: shown.filter((f) => !inEvery(f.key)) };
}

/** The box a chosen address fills in (a resolver's result), or null when this council has no address search. */
export function searchTargetSlot(cap: CouncilCapability): CouncilFieldSlot | null {
  const target = cap.search && cap.fields.find((f) => f.key === cap.search!.target);
  return target ? target.slot : null;
}

export interface EditResult {
  form: CouncilForm;
  /** The list of addresses found for the old postcode no longer applies. */
  clearAddresses: boolean;
  /** What a check or look-up found belongs to the old details: drop it (and any reply still on its way). */
  clearResults: boolean;
}

/**
 * Typing in a box. Anything the household had chosen or been shown for the old details is dropped: a selected property
 * never survives a change to the postcode it was chosen for, and results never outlive the details they were found for.
 */
export function editForm(cap: CouncilCapability, form: CouncilForm, slot: CouncilFieldSlot | 'addressLabel', value: string): EditResult {
  if (form[slot] === value) return { form, clearAddresses: false, clearResults: false };
  const next: CouncilForm = { ...form, [slot]: value };
  const target = searchTargetSlot(cap);
  let clearAddresses = false;
  if (slot === 'postcode' && target) {
    next[target] = '';
    next.addressLabel = '';
    clearAddresses = true;
  } else if (slot === target) {
    next.addressLabel = ''; // a typed value is no longer "the address that was picked"
  }
  return { form: next, clearAddresses, clearResults: true };
}

/** Choosing an address from a list: its ID goes in the box the council consumes, with its label for display. */
export function chooseAddress(cap: CouncilCapability, form: CouncilForm, address: { id: string; label: string }): CouncilForm {
  const target = searchTargetSlot(cap);
  return target ? { ...form, [target]: address.id, addressLabel: address.label } : form;
}

/** Changing council starts afresh (or from what is saved for that same council). */
export function formForCouncil(current: { councilId: string | null; form: CouncilForm }, nextId: string, connection: CouncilConnectionPlus | null | undefined): { form: CouncilForm; reset: boolean } {
  if (current.councilId === nextId) return { form: current.form, reset: false };
  return { form: formFromConnection(connection, nextId), reset: true };
}

const slotsOf = (cap: CouncilCapability): CouncilFieldSlot[] => [...new Set(cap.fields.map((f) => f.slot))];

/** Only the boxes this council uses go to the server (it drops the rest anyway: this keeps the request small and honest). */
export function lookupInput(council: Pick<CouncilListItem, 'id' | 'capability'>, form: CouncilForm): CouncilLookupInput {
  const input: CouncilLookupInput = { councilId: council.id };
  for (const slot of slotsOf(council.capability)) input[slot] = form[slot];
  if (form.addressLabel && searchTargetSlot(council.capability)) input.addressLabel = form.addressLabel;
  return input;
}

/** Can Check be pressed? True once one complete way of identifying the property has something in every box. */
export function canCheck(cap: CouncilCapability, form: CouncilForm): boolean {
  return completedPath(cap, form) !== null;
}

/** Has anything been typed into a box this council uses? (Check stays out of reach until it has; a half-filled form gets told what is missing.) */
export function hasInput(cap: CouncilCapability, form: CouncilForm): boolean {
  return fieldsToShow(cap).some((f) => form[f.slot].trim() !== '');
}

/** Problems found before anything is sent, by box. Null when the details are acceptable. The server checks again. */
export function localProblems(council: Pick<CouncilListItem, 'capability' | 'urlTemplate'>, form: CouncilForm): Partial<Record<CouncilFieldSlot, string>> | null {
  const checked = validateCouncilInput(council.capability, form, { urlHost: hostOfTemplate(council.urlTemplate) });
  if (checked.ok) return null;
  const out: Partial<Record<CouncilFieldSlot, string>> = {};
  for (const [slot, message] of Object.entries(checked.errors)) out[slot as CouncilFieldSlot] = message.charAt(0).toUpperCase() + message.slice(1);
  return out;
}

/** The household's saved postcode, offered as a one-tap fill when it is a usable postcode and not already in the box. */
export function offeredPostcode(saved: string | undefined | null, current: string): string | null {
  const normal = normalisePostcode(saved ?? '');
  if (!normal) return null;
  return normalisePostcode(current) === normal ? null : normal;
}

/* ─────────────────────────────── Late replies ─────────────────────────────── */

export interface RequestGate {
  /** Starts a request: every earlier one is now stale. */
  next(): number;
  /** The household changed something the pending requests were about. */
  cancel(): void;
  isCurrent(id: number): boolean;
}

export function createRequestGate(): RequestGate {
  let current = 0;
  return {
    next: () => ++current,
    cancel: () => void ++current,
    isCurrent: (id) => id === current,
  };
}

export type Gated<T> = { stale: boolean; ok: true; value: T } | { stale: boolean; ok: false; error: unknown };

/** Run a request; the result says whether it is still the one the screen is waiting for. Never rejects. */
export async function runGated<T>(gate: RequestGate, run: () => Promise<T>): Promise<Gated<T>> {
  const id = gate.next();
  try {
    const value = await run();
    return { stale: !gate.isCurrent(id), ok: true, value };
  } catch (error) {
    return { stale: !gate.isCurrent(id), ok: false, error };
  }
}

/* ─────────────────────────────── The journey ─────────────────────────────── */

/** Where the set-up screen is: the postcode first, then the council found, then the property, then the dates. */
export type JourneyStep = 'postcode' | 'confirm' | 'council' | 'details' | 'bins';

/** Does this council ask for nothing but the postcode and the house name or number? Then only the house is asked for. */
export function asksPostcodeAndHouse(cap: CouncilCapability): boolean {
  const { required, alternatives } = layoutFor(cap);
  return alternatives.length === 0 && required.length === 2 && required.some((f) => f.slot === 'postcode') && required.some((f) => f.slot === 'houseNumber');
}

/**
 * Plain words for a council that looks a property up by a reference number, or null when it does not. Nobody is expected
 * to know what a UPRN is: the screen says it is a number for the property and points at the links that find it.
 */
export function referenceIntro(cap: CouncilCapability): string | null {
  const ids = cap.fields.filter((f) => f.kind === 'uprn' || f.kind === 'usrn' || f.kind === 'local_reference' || f.kind === 'premise_id' || f.kind === 'pid');
  if (ids.length === 0) return null;
  return ids.length > 1
    ? 'This council finds your property by reference numbers rather than by address. They are not part of your address: each box below says where to find its number.'
    : 'This council finds your property by a reference number rather than by address. It is a number just for your property, not part of your address. The box below says where to find it.';
}

/** The postcode as the postcode step would send it, or null when it is not a usable postcode yet. */
export const postcodeToIdentify = (typed: string): string | null => normalisePostcode(typed);

/** A reply to "which council?" is only used when it is for the postcode now in the box. */
export function identifyIsFor(result: { postcode: string } | null, typed: string): boolean {
  return result !== null && result.postcode === normalisePostcode(typed);
}
