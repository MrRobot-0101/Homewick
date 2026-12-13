/**
 * MOT rules: when a vehicle's first MOT falls due, by where it is registered, what sort of vehicle
 * it is and when it was first registered. Pure; no dates are invented where the rules are not clear.
 *
 *  - Great Britain (DVSA): cars, motorcycles, light vans (up to 3,500 kg) and motor caravans need
 *    their first MOT by the third anniversary of first registration.
 *  - Northern Ireland (DVA): cars and motorcycles at four years.
 *  - Vehicles built or first registered more than 40 years ago may not need one (historic vehicles,
 *    as long as they have not been substantially changed). Homewick says "may", never "does not".
 *  - Anything else (goods vehicles over 3,500 kg, taxis, buses, NI vans…) differs: Homewick says
 *    "check the official guidance" rather than guess.
 *
 * Which date wins: DVLA's MOT expiry beats a worked-out date, and a worked-out date beats nothing.
 */
import type { IsoDate, MotJurisdiction, VehicleType } from '@homewick/shared';
import { addMonths, isRealDate } from './dates.js';

export const VEHICLE_TYPES = ['car', 'van', 'motorcycle', 'motorhome', 'other'] as const;
export const JURISDICTIONS = ['gb', 'ni'] as const;

export const GUIDANCE = {
  gb: { label: 'Getting an MOT (GOV.UK)', url: 'https://www.gov.uk/getting-an-mot' },
  ni: { label: 'Vehicle testing in Northern Ireland (nidirect)', url: 'https://www.nidirect.gov.uk/information-and-services/motoring/mots-and-vehicle-testing' },
  historic: { label: 'Historic (classic) vehicles (GOV.UK)', url: 'https://www.gov.uk/historic-vehicles' },
} as const;

const TYPE_WORDS: Record<VehicleType, string> = { car: 'car', van: 'light van', motorcycle: 'motorcycle', motorhome: 'motor caravan', other: 'vehicle' };
const PLACE: Record<MotJurisdiction, string> = { gb: 'Great Britain', ni: 'Northern Ireland' };

/** Years from first registration to the first MOT, or null where Homewick should not guess. */
export function firstMotYears(jurisdiction: MotJurisdiction, type: VehicleType): number | null {
  if (jurisdiction === 'gb') return type === 'other' ? null : 3;
  return type === 'car' || type === 'motorcycle' ? 4 : null;
}

/** "2023-06" or "2023-06-14" → the first registration as a date (the 1st when only the month is known). */
export function registrationDate(firstRegistered: string | null): { date: IsoDate; dayKnown: boolean } | null {
  if (!firstRegistered) return null;
  if (isRealDate(firstRegistered)) return { date: firstRegistered, dayKnown: true };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(firstRegistered)) return { date: `${firstRegistered}-01`, dayKnown: false };
  return null;
}

/** A Northern Ireland registration: up to three letters including an I or a Z, then up to four digits ("ABZ 1234"). */
export const looksLikeNiRegistration = (reg: string): boolean => /^[A-Z]{1,3}\d{1,4}$/.test(reg) && /[IZ]/.test(reg.replace(/\d/g, ''));

/** What DVLA's type approval says the vehicle is ("M1" car, "N1" light van, "L…" motorcycle). Null when not clear. */
export function typeFromApproval(typeApproval: unknown): VehicleType | null {
  if (typeof typeApproval !== 'string') return null;
  const t = typeApproval.trim().toUpperCase();
  if (t === 'M1') return 'car';
  if (t === 'N1') return 'van';
  if (/^L\d/.test(t)) return 'motorcycle';
  if (/^(M2|M3|N2|N3|O\d|T\d)/.test(t)) return 'other';
  return null;
}

export interface MotRules {
  /** The first MOT worked out from the first registration (null when the rules or the facts do not allow it). */
  firstMotDue: IsoDate | null;
  /** 40 years or more since first registration (or manufacture). */
  historic: boolean;
  /** Homewick cannot be sure for this vehicle: point at the official guidance. */
  checkGuidance: boolean;
  /** The rule in plain words. */
  rule: string;
  guidance: { label: string; url: string }[];
}

/**
 * The MOT rules for one vehicle. `year` (of manufacture) stands in for the first registration when
 * judging the 40-year rule, taking the end of that year so that nothing is called historic too early.
 */
export function motRules(v: { jurisdiction: MotJurisdiction; vehicleType: VehicleType; firstRegistered: string | null; year: number | null }, today: IsoDate): MotRules {
  const reg = registrationDate(v.firstRegistered);
  const born = reg?.date ?? (v.year ? `${v.year}-12-31` : null);
  const guidance: { label: string; url: string }[] = [GUIDANCE[v.jurisdiction]];
  const historic = born !== null && addMonths(born, 40 * 12) <= today;
  if (historic) {
    return {
      firstMotDue: null,
      historic: true,
      checkGuidance: true,
      rule: `It was first registered more than 40 years ago, so it may not need an MOT as a historic vehicle — as long as it has not been substantially changed. Check ${v.jurisdiction === 'ni' ? 'nidirect' : 'GOV.UK'} before you rely on that.`,
      guidance: [...guidance, GUIDANCE.historic],
    };
  }
  const years = firstMotYears(v.jurisdiction, v.vehicleType);
  if (years === null) {
    return {
      firstMotDue: null,
      historic: false,
      checkGuidance: true,
      rule: `The rules for ${v.vehicleType === 'other' ? 'this kind of vehicle' : `a ${TYPE_WORDS[v.vehicleType]}`} in ${PLACE[v.jurisdiction]} differ, so Homewick does not work the date out. Check ${v.jurisdiction === 'ni' ? 'nidirect' : 'GOV.UK'} for when it needs testing.`,
      guidance,
    };
  }
  const rule = `In ${PLACE[v.jurisdiction]} a ${TYPE_WORDS[v.vehicleType]}'s first MOT is due ${years} years after it was first registered, then every year.`;
  if (!reg) return { firstMotDue: null, historic: false, checkGuidance: false, rule: `${rule} Add the date it was first registered (on the V5C) to work it out.`, guidance };
  const firstMotDue = addMonths(reg.date, years * 12);
  return {
    firstMotDue,
    historic: false,
    checkGuidance: false,
    rule: reg.dayKnown ? rule : `${rule} Only the month of first registration is known, so this is the earliest it could be — the V5C has the exact day.`,
    guidance,
  };
}

/** The words for where an MOT date came from. */
export const BASIS_LABEL = { dvla: 'From DVLA', calculated: 'Worked out from first registration', manual: 'Entered by you' } as const;
