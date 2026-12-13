/**
 * The one rule for "is this the same bill?" when an area follows a renewal made in another
 * (see `RenewedElsewhere` in types.ts): same subject (the caller filters on that), due within a
 * month of the date that was renewed, and only one of them — a car's name in the title picks
 * between two, then an exact date does. Anything less certain is left alone.
 */
import type { IsoDate } from '@homewick/shared';
import type { RenewedElsewhere } from './types.js';

const MAX_DAYS_APART = 31;
const daysApart = (a: IsoDate, b: IsoDate): number => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

export function pickSameBill<T>(rows: T[], e: RenewedElsewhere, dateOf: (row: T) => IsoDate | null, nameOf: (row: T) => string): T | null {
  let found = rows.filter((r) => {
    const d = dateOf(r);
    // Already on (or past) the new date: it has followed, or was renewed there too.
    return d !== null && d < e.to && daysApart(d, e.from) <= MAX_DAYS_APART;
  });
  if (found.length > 1 && e.hint) {
    const hint = e.hint.trim().toLowerCase();
    // Either way round: "Car insurance — the Octavia" and the car called "Octavia".
    const named = found.filter((r) => {
      const name = nameOf(r).trim().toLowerCase();
      return name !== '' && (name.includes(hint) || hint.includes(name));
    });
    if (named.length) found = named;
  }
  if (found.length > 1) found = found.filter((r) => dateOf(r) === e.from);
  return found.length === 1 ? found[0] : null;
}
