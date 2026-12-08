/**
 * The made-up details the demo household uses where a real one would have a number plate, an address,
 * a phone number or an e-mail address, and the rules that keep each of them from ever belonging to
 * anyone real (checked over the seed and the demo files by demo-fiction.test.ts):
 *
 *  - number plates use the age identifier "00", which the current UK format (since 2001) never issues;
 *  - addresses are on made-up streets in made-up Larkmoor, with postcodes in "LK", which is not a UK
 *    postcode area;
 *  - phone numbers are in Ofcom's ranges kept for drama (01632 960000–960999, 07700 900000–900999);
 *  - e-mail addresses and websites are at example.com, which is reserved for examples.
 */

/** The Robinsons' home. */
export const HOME_POSTCODE = 'LK4 7WB';
export const HOME_ADDRESS = `12 Wrenfield Road, Larkmoor ${HOME_POSTCODE}`;

/** The two cars. */
export const PLATES = { niro: 'LK00 HWK', octavia: 'LK00 OXB' } as const;

/** Current-format UK plate (two letters, two digits, three letters) with the never-issued "00" age identifier. */
export function isUnissuablePlate(plate: string): boolean {
  const m = /^([A-Z]{2})(\d{2}) ?([A-Z]{3})$/.exec(plate.trim().toUpperCase());
  return m !== null && m[2] === '00';
}

/** Ofcom's drama numbers: 01632 960000–960999 (a pretend landline) and 07700 900000–900999 (a pretend mobile). */
export function isDramaNumber(phone: string): boolean {
  const digits = phone.replace(/[^\d+]/g, '').replace(/^\+44/, '0');
  return /^01632960\d{3}$/.test(digits) || /^07700900\d{3}$/.test(digits);
}

/** A postcode in the made-up "LK" area (no such UK postcode area exists). */
export function isFictionalPostcode(postcode: string): boolean {
  return /^LK\d{1,2} ?\d[A-Z]{2}$/.test(postcode.trim().toUpperCase());
}

/** An e-mail address at example.com (or a subdomain of it), reserved for examples. */
export function isExampleEmail(email: string): boolean {
  return /^[^@\s]+@([a-z0-9-]+\.)*example\.com$/i.test(email.trim());
}
