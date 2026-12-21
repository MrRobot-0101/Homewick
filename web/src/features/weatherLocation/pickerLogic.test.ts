import { describe, expect, it } from 'vitest';
import type { GeocodeOutcome } from '@homewick/shared';
import { canSearch, checkManual, describePosition, explain, initialPicker, nextSearchId, outcomeFromError, pickerReducer, postcodeOffer, roundForWeather, tidyPostcode, type PickerState } from './pickerLogic';

const bristol = { name: 'BS1 4DJ, Bristol', latitude: 51.451327, longitude: -2.597927 };
const ok = (name = bristol.name): GeocodeOutcome => ({ status: 'ok', kind: 'postcode', message: '', results: [{ ...bristol, name }] });

function run(...actions: Parameters<typeof pickerReducer>[1][]): PickerState {
  return actions.reduce(pickerReducer, initialPicker());
}

describe('location picker: searching', () => {
  it('only the latest search may answer; a slow earlier reply is ignored', () => {
    let s = run({ type: 'type', text: 'Bristol' }, { type: 'start', text: 'Bristol' });
    const first = s.latest;
    s = pickerReducer(s, { type: 'start', text: 'Bath' });
    const second = s.latest;
    s = pickerReducer(s, { type: 'reply', id: second, outcome: ok('Bath') });
    s = pickerReducer(s, { type: 'reply', id: first, outcome: { status: 'no-match', kind: 'place', message: '', results: [] } });
    expect(s.outcome?.status).toBe('ok');
    expect(s.outcome?.results[0].name).toBe('Bath');
  });

  it('a reply that arrives after the person edited the text is ignored', () => {
    let s = run({ type: 'type', text: 'BS1 4DJ' }, { type: 'start', text: 'BS1 4DJ' });
    const id = s.latest;
    s = pickerReducer(s, { type: 'type', text: 'BS1 4D' });
    s = pickerReducer(s, { type: 'reply', id, outcome: ok() });
    expect(s.outcome).toBeNull();
    expect(s.searching).toBe(false);
  });

  it('numbers the next search', () => {
    expect(nextSearchId(initialPicker())).toBe(1);
  });

  it('searches only for two or more characters', () => {
    expect(canSearch('a')).toBe(false);
    expect(canSearch(' B ')).toBe(false);
    expect(canSearch('N1')).toBe(true);
  });
});

describe('location picker: the chosen place', () => {
  const chosen = () => run({ type: 'type', text: 'BS1 4DJ' }, { type: 'start', text: 'BS1 4DJ' }, { type: 'reply', id: 1 + 1, outcome: ok() }, { type: 'choose', place: bristol });

  it('is kept while the text is unchanged', () => {
    const s = chosen();
    expect(s.chosen).toEqual(bristol);
    expect(pickerReducer(s, { type: 'type', text: 'BS1 4DJ' }).chosen).toEqual(bristol);
  });

  it('is dropped, with its results, as soon as the text is edited', () => {
    const s = pickerReducer(chosen(), { type: 'type', text: 'BS1 4DJx' });
    expect(s.chosen).toBeNull();
    expect(s.outcome).toBeNull();
    // And typing the old words back does not bring the old choice back.
    expect(pickerReducer(s, { type: 'type', text: 'BS1 4DJ' }).chosen).toBeNull();
  });

  it('is dropped when a new search starts', () => {
    expect(pickerReducer(chosen(), { type: 'start', text: 'Bath' }).chosen).toBeNull();
  });
});

describe('location picker: offering to update the household postcode', () => {
  it('offers a tidy postcode when the search was for a different one', () => {
    expect(postcodeOffer('bs14dj', 'SW1A 1AA')).toBe('BS1 4DJ');
    expect(postcodeOffer('BS1 4DJ', '')).toBe('BS1 4DJ');
  });
  it('offers nothing for the saved postcode, however it is spaced or cased', () => {
    expect(postcodeOffer('sw1a1aa', 'SW1A 1AA')).toBeNull();
    expect(postcodeOffer('SW1A 1AA', ' sw1a  1aa ')).toBeNull();
  });
  it('offers nothing for a town or an outward code', () => {
    expect(postcodeOffer('Bristol', '')).toBeNull();
    expect(postcodeOffer('BS1', '')).toBeNull();
    expect(postcodeOffer(null, '')).toBeNull();
  });
  it('tidies postcodes', () => {
    expect(tidyPostcode(' sw1a1aa ')).toBe('SW1A 1AA');
    expect(tidyPostcode('12 Acorn Road')).toBeNull();
  });
});

describe('location picker: telling failures apart', () => {
  it('says something different for each status, and suggests the manual way when searching cannot help', () => {
    const statuses = ['no-match', 'invalid', 'disabled', 'offline', 'timeout', 'throttled', 'unavailable'] as const;
    const titles = new Set(statuses.map((s) => explain(s).title));
    expect(titles.size).toBe(statuses.length);
    expect(explain('no-match')).toMatchObject({ retry: false, manual: false });
    expect(explain('disabled')).toMatchObject({ retry: false, manual: true });
    for (const s of ['offline', 'timeout', 'throttled', 'unavailable'] as const) expect(explain(s)).toMatchObject({ retry: true, manual: true });
  });
  it('uses the server’s own words where they say more', () => {
    expect(explain('disabled', 'Town search is switched off on this server.').title).toBe('Town search is switched off on this server.');
  });
  it('keeps the plain no-match words, but uses the server’s where it explains the Great Britain place list', () => {
    expect(explain('no-match', 'No match. Check the spelling, or try a postcode.').title).toMatch(/^Nothing found/);
    const gb = 'No match. Check the spelling, or try your postcode. This search covers Great Britain; for anywhere else, enter the position by hand.';
    expect(explain('no-match', gb).title).toBe(gb);
  });
  it('treats no answer at all as offline, and a 429 as throttled', () => {
    expect(outcomeFromError({ status: 0, code: 'offline' }).status).toBe('offline');
    expect(outcomeFromError({ status: 429, code: 'rate_limited' }).status).toBe('throttled');
    expect(outcomeFromError(new Error('boom')).status).toBe('unavailable');
  });
});

describe('location picker: the position typed by hand', () => {
  const input = (latitude: string, longitude: string, label = 'Home') => checkManual({ label, latitude, longitude });

  it('accepts a finite pair in range, and zero', () => {
    expect(input('51.45', '-2.59')).toMatchObject({ ok: true, latitude: 51.45, longitude: -2.59, label: 'Home' });
    expect(input('0', '0')).toMatchObject({ ok: true, latitude: 0, longitude: 0 });
    expect(input('-90', '180').ok).toBe(true);
    expect(input(' 51.5 ', ' -0.1 ').ok).toBe(true);
  });
  it('refuses blanks (which are not zero), words, commas and exponents', () => {
    for (const bad of ['', ' ', 'abc', '51,5', '1e2', 'NaN', 'Infinity', '--1']) {
      expect(input(bad, '0').ok, bad).toBe(false);
      expect(input('0', bad).ok, bad).toBe(false);
    }
  });
  it('refuses a number out of range, and names which one', () => {
    expect(input('90.1', '0').errors.latitude).toBeDefined();
    expect(input('0', '-180.5').errors.longitude).toBeDefined();
    expect(input('0', '-180.5').errors.latitude).toBeUndefined();
  });
  it('needs a name and refuses an over-long one', () => {
    expect(input('1', '1', '  ').errors.label).toBeDefined();
    expect(input('1', '1', 'x'.repeat(161)).ok).toBe(false);
    expect(input('1', '1', '  My   house ').label).toBe('My house');
  });
  it('gives no numbers when anything is wrong, so half a pair can never be used', () => {
    expect(input('51', 'x')).toMatchObject({ ok: false, latitude: null, longitude: null });
  });
});

describe('location picker: a device position', () => {
  it('is kept to about a kilometre', () => {
    expect(roundForWeather(51.451327)).toBe(51.45);
    expect(roundForWeather(-2.597927)).toBe(-2.6);
    expect(describePosition(51.45, -2.6)).toBe('51.45° N, 2.60° W');
  });
});
