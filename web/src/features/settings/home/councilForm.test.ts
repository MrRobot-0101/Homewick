import { describe, expect, it } from 'vitest';
import { capabilityFor, type CouncilConnectionPlus, type CouncilListItem } from '@homewick/shared';
import {
  EMPTY_FORM,
  asksPostcodeAndHouse,
  identifyIsFor,
  postcodeToIdentify,
  referenceIntro,
  canCheck,
  hasInput,
  chooseAddress,
  createRequestGate,
  editForm,
  formForCouncil,
  formFromConnection,
  layoutFor,
  localProblems,
  lookupInput,
  offeredPostcode,
  runGated,
  searchTargetSlot,
} from './councilForm';

const fields = (postcode: boolean, houseNumber: boolean, uprn: boolean, url = false) => ({ postcode, houseNumber, uprn, url });
const item = (id: string, f: ReturnType<typeof fields>, over: Partial<CouncilListItem> = {}, needsBrowser = false): CouncilListItem => ({
  id,
  name: id,
  aliases: [],
  provider: 'helper',
  addressSearch: false,
  fields: f,
  urlTemplate: null,
  needsBrowser,
  note: '',
  capability: capabilityFor({ id, fields: f, needsBrowser }),
  ...over,
});
const wyre = item('WyreCouncil', fields(false, false, true));
const crawley = item('CrawleyBoroughCouncil', fields(false, true, true));
const blackpool = item('BlackpoolCouncil', fields(true, true, true));
const gloucester = item('GloucesterCityCouncil', fields(true, true, true), {}, true);
const tamworth = item('TamworthBoroughCouncil', fields(false, false, true));
const fenland = item('FenlandDistrictCouncil', fields(true, false, true));
const newark = item('NewarkAndSherwoodDC', fields(false, false, true));
const generic = item('SomewhereCouncil', fields(true, true, false));
const bromley = item('BromleyBoroughCouncil', fields(false, false, false, true), { urlTemplate: 'https://recyclingservices.bromley.gov.uk/waste/XXXXXXX' });

const labels = (c: CouncilListItem) => {
  const l = layoutFor(c.capability);
  return { required: l.required.map((f) => f.label), either: l.alternatives.map((f) => f.label) };
};

describe('council form: which boxes each council asks for', () => {
  it('asks for exactly what the reviewed table says, with the council’s own labels', () => {
    expect(labels(wyre)).toEqual({ required: ['UPRN'], either: [] });
    expect(labels(crawley)).toEqual({ required: ['UPRN', 'USRN'], either: [] });
    expect(labels(gloucester)).toEqual({ required: ['Postcode', 'UPRN'], either: [] });
    expect(labels(tamworth)).toEqual({ required: ['Property reference (9 digits)'], either: [] });
    expect(labels(fenland)).toEqual({ required: ['Fenland property number (PremiseID)'], either: [] });
    expect(labels(newark)).toEqual({ required: ['Property ID (PID)'], either: [] });
    // Blackpool: a postcode, then a UPRN or a house number.
    expect(labels(blackpool)).toEqual({ required: ['Postcode'], either: ['UPRN', 'House name or number'] });
    // An unreviewed council keeps its old boxes.
    expect(labels(generic)).toEqual({ required: ['Postcode', 'House name or number'], either: [] });
    expect(labels(bromley)).toEqual({ required: ['Web address of your bin-day page'], either: [] });
  });

  it('enables Check only when one complete set of boxes has something in it', () => {
    expect(canCheck(wyre.capability, EMPTY_FORM)).toBe(false);
    expect(canCheck(wyre.capability, { ...EMPTY_FORM, uprn: '100000000001' })).toBe(true);
    expect(canCheck(crawley.capability, { ...EMPTY_FORM, uprn: '100000000001' })).toBe(false);
    expect(canCheck(crawley.capability, { ...EMPTY_FORM, uprn: '100000000001', houseNumber: '10000001' })).toBe(true);
    expect(canCheck(blackpool.capability, { ...EMPTY_FORM, postcode: 'AA1 1AA' })).toBe(false);
    expect(canCheck(blackpool.capability, { ...EMPTY_FORM, postcode: 'AA1 1AA', houseNumber: '3' })).toBe(true);
    expect(canCheck(gloucester.capability, { ...EMPTY_FORM, postcode: 'AA1 1AA', houseNumber: '3' })).toBe(false);
  });

  it('lets Check be pressed once anything is typed, so a half-filled form is told what is missing', () => {
    expect(hasInput(crawley.capability, EMPTY_FORM)).toBe(false);
    expect(hasInput(crawley.capability, { ...EMPTY_FORM, uprn: '1' })).toBe(true);
    expect(hasInput(wyre.capability, { ...EMPTY_FORM, postcode: 'AA1 1AA' })).toBe(false); // a box Wyre does not use
    expect(localProblems(crawley, { ...EMPTY_FORM, uprn: '100000000001' })).toEqual({ houseNumber: 'Enter your USRN (the number for your street)' });
  });

  it('sends only the boxes the council uses', () => {
    const everything = { postcode: 'AA1 1AA', houseNumber: '3', uprn: '100000000001', url: 'https://x.example/', addressLabel: '' };
    expect(lookupInput(wyre, everything)).toEqual({ councilId: 'WyreCouncil', uprn: '100000000001' });
    expect(lookupInput(crawley, everything)).toEqual({ councilId: 'CrawleyBoroughCouncil', uprn: '100000000001', houseNumber: '3' });
    expect(lookupInput(fenland, everything)).toEqual({ councilId: 'FenlandDistrictCouncil', uprn: '100000000001' }); // no postcode
    // The label of a property picked from a list travels with it (for display); a council with no search never sends one.
    expect(lookupInput(wyre, { ...everything, addressLabel: '1 Example Road' })).toMatchObject({ addressLabel: '1 Example Road' });
    expect(lookupInput(crawley, { ...everything, addressLabel: '1 Example Road' })).not.toHaveProperty('addressLabel');
  });
});

describe('council form: checking before anything is sent', () => {
  it('shows the Wyre problems against the UPRN box: a postcode, street text, 13 digits, and accepts a valid one', () => {
    const problem = (uprn: string) => localProblems(wyre, { ...EMPTY_FORM, uprn })?.uprn;
    expect(problem('AA1 1AA')).toMatch(/^That is a postcode/);
    expect(problem('12 Acorn Road')).toMatch(/digits only/);
    expect(problem('1000000000012')).toBe('A UPRN has no more than 12 digits');
    expect(problem('')).toBe('Enter your UPRN');
    expect(problem(' 0000 0000 0123 ')).toBeUndefined();
    expect(localProblems(wyre, { ...EMPTY_FORM, uprn: '100000000001' })).toBeNull();
  });

  it('asks for the second Crawley reference by name, and a pasted address only on the council’s own site', () => {
    expect(localProblems(crawley, { ...EMPTY_FORM, uprn: '100000000001' })?.houseNumber).toBe('Enter your USRN (the number for your street)');
    expect(localProblems(bromley, { ...EMPTY_FORM, url: 'https://evil.example/waste/1' })?.url).toMatch(/should be on recyclingservices\.bromley\.gov\.uk/);
    expect(localProblems(bromley, { ...EMPTY_FORM, url: 'https://recyclingservices.bromley.gov.uk/waste/1234567' })).toBeNull();
  });
});

describe('council form: what clears when something changes', () => {
  const searchable = item('WyreCouncil', fields(false, false, true), { addressSearch: true, capability: { ...wyre.capability } });

  it('has a target box for an address search only where the council has one', () => {
    expect(searchTargetSlot(wyre.capability)).toBe('uprn'); // the table says a search could fill it: whether a button appears is the server’s say-so
    expect(searchTargetSlot(blackpool.capability)).toBeNull();
    expect(searchTargetSlot(crawley.capability)).toBeNull();
    expect(searchTargetSlot(generic.capability)).toBeNull();
  });

  it('drops the chosen property, its label, the list and any results when the postcode changes', () => {
    const chosen = chooseAddress(searchable.capability, { ...EMPTY_FORM, postcode: 'AA1 1AA' }, { id: '100000000001', label: '1 Example Road' });
    expect(chosen).toMatchObject({ uprn: '100000000001', addressLabel: '1 Example Road' });
    const moved = editForm(searchable.capability, chosen, 'postcode', 'AA2 2AA');
    expect(moved.form).toMatchObject({ postcode: 'AA2 2AA', uprn: '', addressLabel: '' });
    expect(moved.clearAddresses).toBe(true);
    expect(moved.clearResults).toBe(true);
    // Typing the number by hand is no longer "the address that was picked".
    expect(editForm(searchable.capability, chosen, 'uprn', '100000000002').form.addressLabel).toBe('');
  });

  it('drops pending results (but not the list) when any other box changes, and nothing when nothing changed', () => {
    const base = { ...EMPTY_FORM, postcode: 'AA1 1AA', houseNumber: '3' };
    const edit = editForm(blackpool.capability, base, 'houseNumber', '4');
    expect(edit).toMatchObject({ clearAddresses: false, clearResults: true, form: { houseNumber: '4' } });
    expect(editForm(blackpool.capability, base, 'houseNumber', '3')).toMatchObject({ clearAddresses: false, clearResults: false, form: base });
  });

  it('starts afresh when the council changes, and from the saved details only for the same council', () => {
    const saved = { councilId: 'WyreCouncil', postcode: '', houseNumber: '', uprn: '100000000001', url: '', addressLabel: '', review: { state: 'ok', held: false, message: '' } } as unknown as CouncilConnectionPlus;
    expect(formForCouncil({ councilId: 'WyreCouncil', form: { ...EMPTY_FORM, uprn: '5' } }, 'WyreCouncil', saved)).toEqual({ form: { ...EMPTY_FORM, uprn: '5' }, reset: false });
    expect(formForCouncil({ councilId: 'BuryCouncil', form: { ...EMPTY_FORM, postcode: 'AA1 1AA' } }, 'WyreCouncil', saved)).toMatchObject({ reset: true, form: { uprn: '100000000001' } });
    expect(formForCouncil({ councilId: 'WyreCouncil', form: { ...EMPTY_FORM, uprn: '5' } }, 'BuryCouncil', saved)).toEqual({ form: EMPTY_FORM, reset: true });
  });

  it('does not hand back a held connection’s uncertain details', () => {
    const held = { councilId: 'FenlandDistrictCouncil', postcode: 'AA1 1AA', houseNumber: '', uprn: '10000', url: '', addressLabel: '', review: { state: 'reconfirm', held: true, message: 'x' } } as unknown as CouncilConnectionPlus;
    expect(formFromConnection(held, 'FenlandDistrictCouncil')).toEqual(EMPTY_FORM);
    expect(formFromConnection(null, 'FenlandDistrictCouncil')).toEqual(EMPTY_FORM);
  });
});

describe('council form: late replies', () => {
  const later = <T,>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

  it('recognises a reply that arrives after the household has changed something', async () => {
    const gate = createRequestGate();
    const slow = runGated(gate, () => later('old results', 20));
    gate.cancel(); // the household typed another postcode
    const reply = await slow;
    expect(reply).toMatchObject({ stale: true, ok: true });
  });

  it('only the newest request counts, and a stale error is stale too', async () => {
    const gate = createRequestGate();
    const first = runGated(gate, () => later('first', 30));
    const failing = runGated(gate, () => Promise.reject(new Error('nope')));
    const second = runGated(gate, () => later('second', 5));
    expect(await first).toMatchObject({ stale: true });
    expect(await failing).toMatchObject({ stale: true, ok: false });
    expect(await second).toMatchObject({ stale: false, ok: true, value: 'second' });
  });
});

describe('council form: the saved household postcode is offered, never used on its own', () => {
  it('offers a usable postcode that is not already in the box', () => {
    expect(offeredPostcode('aa11aa', '')).toBe('AA1 1AA');
    expect(offeredPostcode('AA1 1AA', 'aa1 1aa')).toBeNull();
    expect(offeredPostcode('', '')).toBeNull();
    expect(offeredPostcode(undefined, '')).toBeNull();
    expect(offeredPostcode('not a postcode', '')).toBeNull();
  });
});

describe('council form: the postcode-first journey', () => {
  it('asks only for the house when a council takes a postcode and a house, and for nothing else it need not', () => {
    expect(asksPostcodeAndHouse(generic.capability)).toBe(true);
    // A council that takes a postcode or a number, or a reference, is not a house-only council.
    expect(asksPostcodeAndHouse(blackpool.capability)).toBe(false);
    expect(asksPostcodeAndHouse(wyre.capability)).toBe(false);
  });

  it('explains a reference number in plain words, and only where one is needed', () => {
    expect(referenceIntro(wyre.capability)).toMatch(/reference number/);
    expect(referenceIntro(wyre.capability)).not.toMatch(/UPRN/);
    expect(referenceIntro(crawley.capability)).toMatch(/reference numbers/);
    expect(referenceIntro(generic.capability)).toBeNull();
    expect(referenceIntro(bromley.capability)).toBeNull();
  });

  it('only sends a postcode that looks like one, and ignores a reply for another postcode', () => {
    expect(postcodeToIdentify('fy6 0aa')).toBe('FY6 0AA');
    expect(postcodeToIdentify('FY6')).toBeNull();
    expect(identifyIsFor({ postcode: 'FY6 0AA' }, 'fy60aa')).toBe(true);
    expect(identifyIsFor({ postcode: 'FY6 0AA' }, 'FY6 0AB')).toBe(false);
    expect(identifyIsFor(null, 'FY6 0AA')).toBe(false);
  });

  it('changing the postcode clears the chosen address; choosing never happens by itself', () => {
    const picked = chooseAddress(wyre.capability, { ...EMPTY_FORM, postcode: 'FY6 0AA' }, { id: '100000000001', label: '1 Acorn Road' });
    expect(picked.uprn).toBe('100000000001');
    const changed = editForm(item('WyreCouncil', fields(false, false, true), { addressSearch: true }).capability, picked, 'postcode', 'FY6 0AB');
    expect(changed.form).toMatchObject({ uprn: '', addressLabel: '' });
    expect(changed.clearAddresses).toBe(true);
    expect(changed.clearResults).toBe(true);
    // A list never selects for the household: the form starts with no identifier.
    expect(formForCouncil({ councilId: null, form: EMPTY_FORM }, 'WyreCouncil', null).form.uprn).toBe('');
  });

  it('a reply that arrives after the household moved on is stale', async () => {
    const gate = createRequestGate();
    let release: (v: string) => void = () => undefined;
    const slow = runGated(gate, () => new Promise<string>((r) => (release = r)));
    gate.cancel(); // the postcode or council changed
    release('late');
    expect(await slow).toMatchObject({ stale: true, ok: true });
  });
});
