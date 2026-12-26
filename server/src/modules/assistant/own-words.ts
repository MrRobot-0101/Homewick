/**
 * Whether everything a tool is about to write came from the person themselves. Words are compared one by one,
 * without capitals or punctuation, with what they typed in the message being answered.
 */

/** Joining words: they do not count. */
const JOINING = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'on', 'at', 'in', 'with', 'from', 'by', 'my', 'our', 'some']);

const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
const DAY_OF_MONTH = '(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?';
const YEAR = '(?:19|20)\\d{2}';

/**
 * Dates and times do not count: only real ones, so that other figures still do. "March" and "may" are ordinary words
 * too, so they only go along with a day or a year.
 */
const WHEN: RegExp[] = [
  /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:t(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?\b/g,
  /\b(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)(?:\s*[ap]\.?m\b\.?)?/g,
  /\b(?:1[0-2]|0?[1-9])(?:\.[0-5]\d)?\s*[ap]\.?m\b\.?/g,
  new RegExp(`\\b${DAY_OF_MONTH}\\s+(?:of\\s+)?${MONTH}\\b(?:\\s+${YEAR}\\b)?`, 'g'),
  new RegExp(`\\b${MONTH}\\s+(?:${DAY_OF_MONTH}|${YEAR})\\b`, 'g'),
  /\b(?:3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)\b/g,
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|january|february|april|june|july|august|september|october|november|december|today|tonight|tomorrow|yesterday|noon|midday|midnight|morning|afternoon|evening|o'clock)\b/g,
];

export function words(text: string): string[] {
  let t = text.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
  for (const when of WHEN) t = t.replace(when, ' ');
  return t.replace(/'s\b/g, '').replace(/'/g, '').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

type Input = Record<string, unknown>;
const record = (v: unknown): Input => (v && typeof v === 'object' ? (v as Input) : {});

/**
 * The words each adding tool writes where others can read them. Everything else in its input names something that
 * already exists, or is a date, a time or a number.
 */
const WRITTEN: Record<string, (input: Input) => unknown[]> = {
  // Items that are not a list cannot be read, so they are not the person's words (false stands for that).
  add_list_items: (i) => (Array.isArray(i.items) ? i.items.flatMap((x) => [record(x).text, record(x).quantity, record(x).notes]) : [false]),
  create_event: (i) => [i.title, i.location, i.description],
  add_meal_request: (i) => [i.meal, i.note],
  add_to_trip: (i) => [i.name, i.notes, i.link],
  add_gift_idea: (i) => [i.name, i.shop, i.link, i.notes],
  mark_home_job_done: (i) => [i.who, i.notes],
  create_place_reminder: (i) => [i.text],
  // Not words, but whose name a tick goes in and which chore it is: asked for by the person, or not.
  complete_chore: (i) => [i.chore, i.member],
};

/** `rest` without any whole run of `name`. */
function without(rest: string[], name: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < rest.length; ) {
    if (name.every((w, j) => rest[i + j] === w)) i += name.length;
    else out.push(rest[i++]);
  }
  return out;
}

export function onlyOwnWords(
  tool: string,
  input: unknown,
  known: {
    /** What the person wrote in the message being answered. */
    said: readonly string[];
    /** The family's names: any part of one does not count. */
    family: readonly string[];
    /** Names of calendar categories and lists: a whole one does not count. */
    names: readonly string[];
  },
): boolean {
  const written = WRITTEN[tool];
  if (!written) return false;
  const own = new Set([...known.said, ...known.family].flatMap(words));
  const names = known.names.map(words).filter((n) => n.length > 0).sort((a, b) => b.length - a.length);
  return written(record(input)).every((value) => {
    if (value === undefined || value === null) return true;
    if (typeof value !== 'string') return false;
    return names.reduce(without, words(value)).every((w) => JOINING.has(w) || own.has(w));
  });
}
