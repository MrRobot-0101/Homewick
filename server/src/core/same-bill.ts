/**
 * The one rule for "is this the same bill?" when an area follows a renewal made in another
 * (see `RenewedElsewhere` in types.ts): same subject (the caller filters on that), due within a
 * month of the date that was renewed, and only one of them — a car's name in the title picks
 * between two, then an exact date does. A title that names another of the family's cars is another
 * bill, and so is one that another record where the renewal was made is closer to.
 * Anything less certain is left alone.
 */
import type { IsoDate } from '@homewick/shared';
import type { RenewedElsewhere } from './types.js';

const MAX_DAYS_APART = 31;
const daysApart = (a: IsoDate, b: IsoDate): number => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/** The cars named in `text`, as whole words: "Ka" is not named in "Kate's car". */
const carsIn = (text: string, cars: string[]): string[] => {
  const words = (s: string) => ` ${s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
  const all = words(text);
  return cars.filter((c) => words(c) !== '  ' && all.includes(words(c)));
};

/** `cars`: the names of the family's cars, where this area knows them (else those the renewal came with). */
export function pickSameBill<T>(rows: T[], e: RenewedElsewhere, dateOf: (row: T) => IsoDate | null, nameOf: (row: T) => string, cars: string[] = e.cars ?? []): T | null {
  const hinted = carsIn(e.hint ?? '', cars);
  let found = rows.filter((r) => {
    const d = dateOf(r);
    // Already on (or past) the new date: it has followed, or was renewed there too.
    if (d === null || d >= e.to || daysApart(d, e.from) > MAX_DAYS_APART) return false;
    const named = carsIn(nameOf(r), cars);
    return !hinted.length || !named.length || named.some((c) => hinted.includes(c));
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
  if (found.length !== 1) return null;
  const date = dateOf(found[0])!;
  // A date that differs is another bill's when another record beside the renewed one is nearer to it.
  if (date !== e.from && e.otherDates?.some((d) => daysApart(d, date) < daysApart(e.from, date))) return null;
  return found[0];
}
