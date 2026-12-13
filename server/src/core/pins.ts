/**
 * PIN rules and hashing. Enforced here, on the server; the web app only mirrors the lengths for its forms.
 *
 * - Grown-ups (admins and adults, the household's parents): 6 to 12 digits, and not easy to guess: no repeats,
 *   runs or patterns, no birthday of anyone in the household and no obvious date (see `isDatePin`).
 * - Children: optional unless the household asks for them; 4 to 12 digits.
 * - Stored as scrypt hashes with a random salt per PIN (`salt:hash`, hex). Never logged, never kept in plain text.
 * See "PINs" in docs/SECURITY.md.
 */
import crypto from 'node:crypto';
import { PIN_RULES, type Role } from '@homewick/shared';

export { PIN_RULES };

/**
 * scrypt, N = 2^14, r = 8, p = 1 (Node's defaults), 32-byte key, 16-byte salt. PINs are short, so the real
 * protection against guessing is the server's limits on attempts; the slow hash protects a stolen database.
 */
export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pin, Buffer.from(saltHex, 'hex'), 32);
  const want = Buffer.from(hashHex, 'hex');
  return want.length === hash.length && crypto.timingSafeEqual(hash, want);
}

/** Spend the same time as a real check, so an unknown name answers no faster than a wrong PIN. */
const DUMMY = hashPin('000000000000');
export function verifyNothing(pin: string): false {
  verifyPin(pin, DUMMY);
  return false;
}

/** PINs people pick most, beyond the repeats, runs and patterns caught by `isWeakPin`. */
const COMMON_PINS = new Set([
  // 4 digits (children may still use 4)
  '1212', '1004', '2000', '6969', '1122', '1313', '2001', '1010', '2580', '0852', '1379', '1590', '5683', '7410', '1998', '1999',
  '2020', '2021', '2022', '2023', '2024', '2025', '2026', '0007', '1007', '4545', '1984', '2468', '1357', '9731', '8520',
  // 6 digits
  '123456', '654321', '121212', '112233', '123123', '159753', '147258', '123321', '696969', '102030', '101010', '131313',
  '789456', '147852', '258369', '369258', '852963', '963852', '741852', '852741', '159357', '357159', '753951', '951753',
  '123654', '456123', '789123', '123789', '147369', '369147', '246810', '135790', '112358', '314159', '271828', '131415',
  '202020', '212121', '520520', '521521', '110110', '100100', '200200', '000123', '123000', '111222', '112211', '001122',
  '998877', '778899', '445566', '665544', '135246', '142536', '123412', '124578', '147896', '987456', '369852', '258456',
  '159951', '753357', '852456', '456654', '789987', '147741', '258852', '369963', '102938', '019283', '564738', '135791',
  '246802', '199999', '200000', '666666', '868686', '989898', '585858', '252525', '474747', '232323', '181818', '505050',
  // 8 digits
  '12345678', '87654321', '12341234', '11223344', '12121212', '13579135', '11112222', '12344321', '20202020', '01234567',
  '98765432', '24682468', '13571357', '14725836', '74185296', '15935746', '12369874', '11111112', '12312312', '00000001',
]);

/**
 * Easy to guess: a common PIN; one digit repeated (111111); a run with a fixed step up or down, wrapping
 * (123456, 987654, 890123, 135791); a short block repeated (121212, 123123, 12341234); or, from six digits
 * on, two different digits only (112211, 999000).
 */
export function isWeakPin(pin: string): boolean {
  if (COMMON_PINS.has(pin)) return true;
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = new Set(digits.slice(1).map((d, i) => (d - digits[i]! + 10) % 10));
  if (steps.size === 1) return true;
  for (let size = 1; size <= pin.length / 2; size++) {
    if (pin.length % size === 0 && pin === pin.slice(0, size).repeat(pin.length / size)) return true;
  }
  if (pin.length >= 6 && new Set(digits).size <= 2) return true;
  // A palindrome made of a run (123321, 987789) is a common keypad habit.
  if (pin.length >= 6 && pin === [...pin].reverse().join('')) {
    const half = pin.slice(0, pin.length / 2);
    const hs = new Set([...half].slice(1).map((d, i) => (Number(d) - Number(half[i]) + 10) % 10));
    if (hs.size <= 1) return true;
  }
  return false;
}

const isGrownUp = (role: Role) => role !== 'child';

export type PinProblem = { code: 'pin_format' | 'pin_too_short' | 'weak_pin' | 'pin_is_birthday' | 'pin_is_date'; message: string };

const validDay = (y: number, m: number, d: number): boolean => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const fullYear = (y: number): boolean => y >= 1900 && y <= 2099;

/**
 * An obvious date: what a guesser tries straight after the household's birthdays.
 *   - 8 digits that are a whole date with a four-digit year: 15032014, 03152014, 20140315.
 *   - 6 digits that are a month and a four-digit year: 032014, 201403.
 * Six-digit day-month-year dates (150314) are refused only when they are a household birthday: refusing
 * every one of them would rule out about one six-digit PIN in twelve (8%), most of them nobody's date, and the limits on
 * wrong PINs are what stop guessing. The household's own birthdays, in any of these forms, are always refused.
 */
export function isDatePin(pin: string): boolean {
  if (!/^\d+$/.test(pin)) return false;
  const n = (from: number, len: number) => Number(pin.slice(from, from + len));
  if (pin.length === 8) {
    const dmy = fullYear(n(4, 4)) && validDay(n(4, 4), n(2, 2), n(0, 2));
    const mdy = fullYear(n(4, 4)) && validDay(n(4, 4), n(0, 2), n(2, 2));
    const ymd = fullYear(n(0, 4)) && validDay(n(0, 4), n(4, 2), n(6, 2));
    return dmy || mdy || ymd;
  }
  if (pin.length === 6) {
    const my = fullYear(n(2, 4)) && n(0, 2) >= 1 && n(0, 2) <= 12;
    const ym = fullYear(n(0, 4)) && n(4, 2) >= 1 && n(4, 2) <= 12;
    return my || ym;
  }
  return false;
}

/**
 * Why this PIN is not acceptable for someone with this role, or null when it is fine.
 * `birthdays` are the household's birthdays (YYYY-MM-DD): a grown-up's PIN may not be one of them written as digits.
 */
export function pinProblem(pin: string, role: Role, birthdays: readonly (string | null)[] = []): PinProblem | null {
  const min = isGrownUp(role) ? PIN_RULES.grownUpMin : PIN_RULES.childMin;
  if (!/^\d+$/.test(pin) || pin.length > PIN_RULES.max) {
    return { code: 'pin_format', message: `A PIN is ${min} to ${PIN_RULES.max} digits, numbers only.` };
  }
  if (pin.length < min) {
    return isGrownUp(role)
      ? { code: 'pin_too_short', message: `Grown-ups need a PIN of at least ${PIN_RULES.grownUpMin} digits (up to ${PIN_RULES.max}).` }
      : { code: 'pin_too_short', message: `A PIN is at least ${PIN_RULES.childMin} digits.` };
  }
  if (!isGrownUp(role)) return null;
  if (isWeakPin(pin)) {
    return { code: 'weak_pin', message: 'That PIN is too easy to guess. Avoid repeats like 111111, runs like 123456 and patterns like 121212 or 147258.' };
  }
  if (birthdays.some((b) => b && birthdayForms(b).includes(pin))) {
    return { code: 'pin_is_birthday', message: 'That PIN is a birthday in your household, which is easy to guess. Choose another.' };
  }
  if (isDatePin(pin)) {
    return { code: 'pin_is_date', message: 'That PIN looks like a date (a day, month and year, or a month and year), which is easy to guess. Choose another.' };
  }
  return null;
}

/** 2014-03-15 → 150314, 031514, 140315, 15032014, 20140315, 03152014, and with the year first or last as 6 digits (032014, 201403). */
function birthdayForms(iso: string): string[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return [];
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const yy = y.slice(2);
  return [d + mo + yy, mo + d + yy, yy + mo + d, d + mo + y, y + mo + d, mo + d + y, yy + d + mo, mo + y, y + mo];
}

/** Does a PIN someone has just typed (and that matched) meet today's rules? Used to retire PINs saved under older ones. */
export const pinMeetsRules = (pin: string, role: Role, birthdays: readonly (string | null)[] = []): boolean => pinProblem(pin, role, birthdays) === null;
