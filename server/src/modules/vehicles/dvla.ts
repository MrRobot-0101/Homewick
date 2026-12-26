/**
 * DVLA Vehicle Enquiry Service (free key from DVLA's developer portal).
 *
 *   POST https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles
 *   headers: x-api-key, Content-Type: application/json      body: { "registrationNumber": "AB12CDE" }
 *   200 → { registrationNumber, taxStatus, taxDueDate, motStatus, motExpiryDate, make, colour, fuelType,
 *           yearOfManufacture, monthOfFirstRegistration, typeApproval, … }      400 bad number · 404 not found · 429 too many requests
 *
 * `lookupVehicle` never throws: every failure comes back as `{ ok: false, reason, message }`.
 */
import type { DvlaLookup, VehicleFuel } from '@homewick/shared';
import { isRealDate } from './dates.js';
import { readCapped } from './fuelprices.js';
import { looksLikeNiRegistration, motRules, typeFromApproval } from './mot.js';
import type { FetchLike } from './octopus.js';

export const DVLA_URL = 'https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles';
const TIMEOUT_MS = 8_000;
/** One vehicle's details are well under this. */
const MAX_BODY_BYTES = 64 * 1024;

/** "ab12 cde" → "AB12CDE". Empty when there is nothing usable. */
export const normaliseRegistration = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
export const looksLikeRegistration = (reg: string): boolean => /^(?=.*[A-Z])[A-Z0-9]{2,8}$/.test(reg) || /^\d{1,4}[A-Z]{1,3}$/.test(reg);

const titleCase = (s: string): string =>
  s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 && /^[a-z]+$/.test(w) && !/[aeiou]/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');

/** DVLA's fuel names in our terms. It does not tell a plug-in hybrid from any other hybrid. */
export function fuelFrom(dvla: unknown): VehicleFuel | null {
  if (typeof dvla !== 'string') return null;
  const f = dvla.toUpperCase();
  if (f.includes('HYBRID')) return 'hybrid';
  if (f.includes('ELECTRIC')) return 'electric';
  if (f.includes('DIESEL')) return 'diesel';
  if (f.includes('PETROL')) return 'petrol';
  return null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const date = (v: unknown): string | null => (isRealDate(v) ? v : null);

const fail = (reason: Extract<DvlaLookup, { ok: false }>['reason'], message: string): DvlaLookup => ({ ok: false, reason, message });

export async function lookupVehicle(fetch: FetchLike, apiKey: string, rawRegistration: string): Promise<DvlaLookup> {
  const registration = normaliseRegistration(rawRegistration);
  if (!apiKey) return fail('no-key', 'DVLA look-up is not set up yet.');
  if (!looksLikeRegistration(registration)) return fail('bad-registration', "That doesn't look like a registration number.");
  let res: Response;
  try {
    res = await fetch(DVLA_URL, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ registrationNumber: registration }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return fail('unavailable', "Couldn't reach DVLA just now. You can fill the details in by hand and try again later.");
  }
  if (res.status === 400) return fail('bad-registration', "DVLA didn't recognise that as a registration number.");
  if (res.status === 404) return fail('not-found', 'DVLA has no vehicle with that registration. Check it for typos.');
  if (res.status === 401 || res.status === 403) return fail('key-rejected', 'DVLA turned the key down. Check it has been typed in correctly.');
  if (res.status === 429) return fail('busy', 'DVLA is busy (too many look-ups). Try again in a little while.');
  if (!res.ok) return fail('unavailable', 'DVLA is not answering properly just now. Try again later.');
  let body: unknown;
  try {
    body = JSON.parse(await readCapped(res, MAX_BODY_BYTES));
  } catch {
    return fail('unavailable', 'DVLA sent back something unreadable. Try again later.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('unavailable', 'DVLA sent back something unreadable. Try again later.');
  const b = body as Record<string, unknown>;
  const year = typeof b.yearOfManufacture === 'number' && b.yearOfManufacture > 1900 && b.yearOfManufacture < 2200 ? Math.round(b.yearOfManufacture) : null;
  const firstRegistered = typeof b.monthOfFirstRegistration === 'string' && /^\d{4}-\d{2}$/.test(b.monthOfFirstRegistration) ? b.monthOfFirstRegistration : null;
  const motExpiryDate = date(b.motExpiryDate);
  const typeApproval = text(b.typeApproval);
  const vehicleType = typeFromApproval(typeApproval);
  // Before an MOT is on record: the first one from the rules (where the vehicle is registered and what it is).
  const rules = motRules({ jurisdiction: looksLikeNiRegistration(registration) ? 'ni' : 'gb', vehicleType: vehicleType ?? 'car', firstRegistered, year }, new Date().toISOString().slice(0, 10));
  return {
    ok: true,
    registration,
    make: titleCase(text(b.make) ?? ''),
    colour: titleCase(text(b.colour) ?? ''),
    fuel: fuelFrom(b.fuelType),
    year,
    taxStatus: text(b.taxStatus),
    taxDueDate: date(b.taxDueDate),
    motStatus: text(b.motStatus),
    motExpiryDate,
    firstRegistered,
    // DVLA only gives the month of first registration, so this is the earliest the first MOT could be.
    firstMotEstimate: !motExpiryDate ? rules.firstMotDue : null,
    typeApproval,
    vehicleType,
  };
}
