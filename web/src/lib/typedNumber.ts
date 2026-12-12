/**
 * A number someone typed into a form, as people actually type them: "£1,250.50", "12.50" —
 * and "12,50", which on many keyboards (and in much of Europe) means twelve pounds fifty, not
 * one thousand two hundred and fifty.
 *
 * - "£" and spaces are ignored.
 * - A comma followed by just one or two digits at the end is a decimal comma: "12,50" → 12.5,
 *   "1.234,56" → 1234.56.
 * - Otherwise commas must sit between groups of three digits ("1,250", "12,345.67"); anything
 *   else ("1,2345", "12,5,0") is a typing mistake rather than a guess.
 *
 * Returns null when nothing was typed and NaN when it is not a number.
 */
export function parseTypedNumber(raw: string): number | null {
  let t = raw.replace(/[£\s ]/g, '');
  if (t === '') return null;
  const decimalComma = /^(-?)(\d{1,3}(?:\.\d{3})+|\d*),(\d{1,2})$/.exec(t);
  if (decimalComma) t = `${decimalComma[1]}${decimalComma[2].replace(/\./g, '') || '0'}.${decimalComma[3]}`;
  else if (t.includes(',')) {
    if (!/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(t)) return Number.NaN;
    t = t.replace(/,/g, '');
  }
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : Number.NaN;
}
