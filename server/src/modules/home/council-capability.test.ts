/**
 * The reviewed council capability table (packages/shared/src/council.ts).
 *
 * Pure checks, no server: the regression cases for the seven councils the owner's
 * brief names, the baseline for every council in the bundled list, saved-connection
 * review, and installed-versus-bundled drift. Every value below is invented.
 *
 * What these prove is that Homewick's own rules agree with what the pinned helper
 * (0.173.9) is documented, in its source, to consume. They prove nothing about a
 * council's website: no test here, or anywhere in CI, contacts one.
 */
import { describe, expect, it } from 'vitest';
import {
  REVIEWED_COUNCIL_IDS,
  capabilityFor,
  compareCouncilLists,
  completedPath,
  describeSavedDetails,
  fieldProblem,
  reviewSaved,
  supportLabel,
  validateCouncilInput,
  type CouncilCapability,
} from '@homewick/shared';
import { buildHelperArgs } from './council/helper.js';
import { councilsFromInputJson, snapshotCouncils, snapshotVersion, type CouncilEntry } from './council/list.js';

const entries = snapshotCouncils();
const entry = (id: string): CouncilEntry => {
  const e = entries.find((c) => c.id === id);
  if (!e) throw new Error(`${id} is not in the bundled list`);
  return e;
};
const cap = (id: string): CouncilCapability => capabilityFor(entry(id));

/** What the helper would be started with for these details (the same function the server uses). */
function argsFor(id: string, input: Record<string, string>, webdriver: string | null = 'http://selenium:4444') {
  const checked = validateCouncilInput(cap(id), input);
  if (!checked.ok) throw new Error(checked.message);
  const e = entry(id);
  return buildHelperArgs(e, { ...checked.values, addressLabel: '' }, webdriver).slice(4); // after "-m module id url"
}
const refuse = (id: string, input: Record<string, string>) => {
  const checked = validateCouncilInput(cap(id), input);
  if (checked.ok) throw new Error(`expected a refusal for ${JSON.stringify(input)}`);
  return checked.message;
};

describe('council capability: the bundled list', () => {
  it('gives every one of the 351 councils a capability, and says honestly which were checked by hand', () => {
    expect(entries).toHaveLength(351);
    expect(snapshotVersion()).toBe('0.173.9');
    expect(REVIEWED_COUNCIL_IDS.slice().sort()).toEqual(
      ['BlackpoolCouncil', 'CrawleyBoroughCouncil', 'FenlandDistrictCouncil', 'GloucesterCityCouncil', 'NewarkAndSherwoodDC', 'TamworthBoroughCouncil', 'WyreCouncil'],
    );
    let reviewed = 0;
    for (const e of entries) {
      const c = capabilityFor(e);
      expect(c.id).toBe(e.id);
      // Every path only names boxes the council has.
      const keys = new Set(c.fields.map((f) => f.key));
      expect(c.paths.length).toBeGreaterThan(0);
      for (const p of c.paths) for (const k of p.keys) expect(keys.has(k), `${e.id} ${k}`).toBe(true);
      // Only Wyre has been compared with the council's own site (one consenting property, 20 Dec 2026).
      const live = e.id === 'WyreCouncil';
      expect(c.support === 'live_verified').toBe(live);
      expect(c.review.liveVerifiedOn).toBe(live ? '2026-12-20' : null);
      expect(c.browser === 'required').toBe(e.needsBrowser);
      if (c.review.level === 'reviewed') {
        reviewed++;
        expect(c.support).toBe(live ? 'live_verified' : 'fixture_only');
        expect(c.review.reviewedOn).toBe('2026-12-20');
        expect(c.review.against).toBe('0.173.9');
      } else {
        expect(c.support).toBe('unverified');
        expect(c.review.reviewedOn).toBeNull();
        expect(c.cautions.join(' ')).toMatch(/hasn't checked this council/);
      }
      // No resolver is available for anyone yet.
      expect(c.search === null || !c.search.possible.includes('builtin')).toBe(true);
    }
    expect(reviewed).toBe(7);
    expect(supportLabel('unverified')).toBe('Not checked one by one');
    expect(supportLabel('live_verified')).not.toMatch(/supported/i);
  });

  it('keeps the old, forgiving rules for councils that have not been looked at, so nothing already working stops', () => {
    const aberdeen = cap('AberdeenCityCouncil');
    expect(validateCouncilInput(aberdeen, { uprn: ' 000123456789 ' })).toMatchObject({ ok: true, values: { uprn: '000123456789' } });
    expect(validateCouncilInput(aberdeen, {})).toMatchObject({ ok: false, message: 'uprn: enter your UPRN' });
    const bury = cap('BuryCouncil');
    expect(validateCouncilInput(bury, { postcode: 'bl90sw', houseNumber: '3' })).toMatchObject({ ok: true, values: { postcode: 'BL9 0SW', houseNumber: '3', uprn: '' } });
    // Either the house number or the UPRN will do where the list shows both.
    const calderdale = cap('CalderdaleCouncil');
    expect(entry('CalderdaleCouncil').fields).toMatchObject({ postcode: true, houseNumber: true, uprn: true });
    expect(validateCouncilInput(calderdale, { postcode: 'HX1 1UJ', uprn: '100000000001' })).toMatchObject({ ok: true });
    expect(validateCouncilInput(calderdale, { postcode: 'HX1 1UJ' })).toMatchObject({ ok: false, message: 'houseNumber: enter your house name or number, or your UPRN' });
    // Every council in the list: a full set of invented details is accepted, an empty form never is.
    for (const e of entries) {
      const c = capabilityFor(e);
      if (c.review.level === 'reviewed') continue;
      const full = { postcode: 'AA1 1AA', houseNumber: '12A', uprn: '100000000001', url: e.urlTemplate ? e.urlTemplate.replace(/X{4,}/g, '123456') : '' };
      const host = e.urlTemplate ? new URL(e.urlTemplate).hostname : null;
      expect(validateCouncilInput(c, full, { urlHost: host }), e.id).toMatchObject({ ok: true });
      expect(validateCouncilInput(c, {}, { urlHost: host }).ok, e.id).toBe(false);
    }
  });

  it('refuses a pasted web address that is not on the council’s own site, and any when the site is not known', () => {
    const bromley = cap('BromleyBoroughCouncil');
    const host = 'recyclingservices.bromley.gov.uk';
    expect(validateCouncilInput(bromley, { url: `https://${host}/waste/1234567` }, { urlHost: host })).toMatchObject({ ok: true });
    expect(validateCouncilInput(bromley, { url: 'https://evil.example/waste/1' }, { urlHost: host })).toMatchObject({ ok: false });
    expect(validateCouncilInput(bromley, { url: `https://${host}.evil.example/waste/1` }, { urlHost: host })).toMatchObject({ ok: false });
    expect(validateCouncilInput(bromley, { url: 'http://169.254.169.254/' }, { urlHost: host })).toMatchObject({ ok: false });
    expect(validateCouncilInput(bromley, { url: `https://${host}/waste/1234567` }, { urlHost: null })).toMatchObject({ ok: false });
  });
});

describe('council capability: the seven regression cases', () => {
  it('Wyre: a UPRN only, 1 to 12 digits, leading zeros kept, nothing else forwarded', () => {
    const c = cap('WyreCouncil');
    expect(c.review.level).toBe('reviewed');
    expect(c.identifier).toBe('uprn');
    expect(c.fields.map((f) => f.key)).toEqual(['uprn']);
    for (const ok of ['1', '100000000001', '000000000123', ' 1000 0000 0001 ', '\t42\n']) {
      expect(validateCouncilInput(c, { uprn: ok }), ok).toMatchObject({ ok: true });
    }
    // Whitespace goes, leading zeros stay.
    expect(validateCouncilInput(c, { uprn: ' 0000 0000 0123 ' })).toMatchObject({ ok: true, values: { uprn: '000000000123', postcode: '', houseNumber: '' } });
    // A postcode, street text, 13 digits, letters, nothing: all refused (0.9.7 passed each on to Wyre as if it were a UPRN).
    expect(refuse('WyreCouncil', { uprn: 'AA1 1AA' })).toMatch(/^uprn: that is a postcode/);
    expect(refuse('WyreCouncil', { uprn: 'aa11aa' })).toMatch(/postcode/);
    expect(refuse('WyreCouncil', { uprn: '12 Acorn Road' })).toMatch(/^uprn: .*digits only/);
    expect(refuse('WyreCouncil', { uprn: '1000000000012' })).toBe('uprn: a UPRN has no more than 12 digits');
    expect(refuse('WyreCouncil', { uprn: '10000000000a' })).toMatch(/digits only/);
    expect(refuse('WyreCouncil', { uprn: '' })).toBe('uprn: enter your UPRN');
    // A postcode typed into the box is not quietly sent along either: it is not one of this council's boxes.
    expect(argsFor('WyreCouncil', { uprn: '000000000123', postcode: 'AA1 1AA', houseNumber: '9' })).toEqual(['--uprn=000000000123', '--skip_get_url']);
    // Guidance points to both finders; the council's own checker is its own page.
    const links = c.fields[0].help!.map((h) => h.url);
    expect(links).toEqual(['https://www.findmyaddress.co.uk/search', 'https://www.wyre.gov.uk/bincollectionsearch']);
    expect(c.fields[0].help!.map((h) => h.official)).toEqual([false, true]);
    expect(c.browser).toBe('none');
  });

  it('Blackpool: postcode with a UPRN or with a house number, never a mix, and the UPRN wins', () => {
    const c = cap('BlackpoolCouncil');
    expect(c.paths.map((p) => p.id)).toEqual(['postcode_uprn', 'postcode_house']);
    expect(argsFor('BlackpoolCouncil', { postcode: 'aa1 1aa', uprn: '100000000001' })).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url']);
    expect(argsFor('BlackpoolCouncil', { postcode: 'aa11aa', houseNumber: '61' })).toEqual(['--postcode=AA1 1AA', '--number=61', '--skip_get_url']);
    // Flats and named houses are accepted as text; the guidance says what the council matches on.
    expect(argsFor('BlackpoolCouncil', { postcode: 'AA1 1AA', houseNumber: 'Flat 2, 14a' })).toContain('--number=Flat 2, 14a');
    // Given both, only the UPRN goes: otherwise the helper falls back to the house number if the UPRN finds nothing, and may
    // land on a different property.
    expect(argsFor('BlackpoolCouncil', { postcode: 'AA1 1AA', uprn: '100000000001', houseNumber: '61' })).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url']);
    expect(refuse('BlackpoolCouncil', { uprn: '100000000001' })).toBe('postcode: enter your postcode');
    expect(refuse('BlackpoolCouncil', { postcode: 'AA1 1AA' })).toMatch(/^uprn: enter your UPRN/);
    expect(refuse('BlackpoolCouncil', { postcode: 'AA1 1AA', uprn: 'AA1 1AA' })).toMatch(/postcode/);
    expect(c.cautions.join(' ')).toMatch(/flat/i);
    // Wyre's and Wyre Forest's rules are their own.
    expect(cap('WyreForestDistrictCouncil').review.level).toBe('baseline');
  });

  it('Crawley: both a UPRN and a USRN, each labelled, the USRN carried in the house-number slot', () => {
    const c = cap('CrawleyBoroughCouncil');
    expect(c.fields.map((f) => [f.key, f.label, f.slot])).toEqual([
      ['uprn', 'UPRN', 'uprn'],
      ['usrn', 'USRN', 'houseNumber'],
    ]);
    expect(argsFor('CrawleyBoroughCouncil', { uprn: '100000000001', houseNumber: '10000001' })).toEqual(['--number=10000001', '--uprn=100000000001', '--skip_get_url']);
    // 0.9.7 accepted the UPRN alone; the helper then failed for want of a USRN.
    expect(refuse('CrawleyBoroughCouncil', { uprn: '100000000001' })).toBe('houseNumber: enter your USRN (the number for your street)');
    expect(refuse('CrawleyBoroughCouncil', { houseNumber: '10000001' })).toBe('uprn: enter your UPRN');
    expect(refuse('CrawleyBoroughCouncil', { uprn: '100000000001', houseNumber: '123456789' })).toMatch(/^houseNumber: a USRN has no more than 8 digits/);
    expect(refuse('CrawleyBoroughCouncil', { uprn: '100000000001', houseNumber: '12 Acorn Road' })).toMatch(/^houseNumber: .*digits only/);
    expect(c.fields[1].help![0].url).toBe('https://www.findmystreet.co.uk/map');
  });

  it('Gloucester: postcode and UPRN (the house number is not read), and it needs the browser helper', () => {
    const c = cap('GloucesterCityCouncil');
    expect(c.browser).toBe('required');
    expect(argsFor('GloucesterCityCouncil', { postcode: 'aa11aa', uprn: '100000000001', houseNumber: '111' })).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url', '--web_driver=http://selenium:4444']);
    // 0.9.7 took a postcode and house number alone; the helper needs a UPRN that belongs to that postcode.
    expect(refuse('GloucesterCityCouncil', { postcode: 'AA1 1AA', houseNumber: '111' })).toMatch(/^uprn: enter your UPRN/);
    expect(refuse('GloucesterCityCouncil', { uprn: '100000000001' })).toBe('postcode: enter your postcode');
    expect(refuse('GloucesterCityCouncil', { postcode: 'AA1 1AA', uprn: '1000000000012' })).toMatch(/12 digits/);
  });

  it('Tamworth: a local nine-digit reference, no generic UPRN finder', () => {
    const c = cap('TamworthBoroughCouncil');
    expect(c.identifier).toBe('local_reference');
    expect(c.fields[0]).toMatchObject({ slot: 'uprn', kind: 'local_reference', label: 'Property reference (9 digits)' });
    expect(argsFor('TamworthBoroughCouncil', { uprn: '100000001' })).toEqual(['--uprn=100000001', '--skip_get_url']);
    expect(refuse('TamworthBoroughCouncil', { uprn: '100000000001' })).toBe('uprn: the reference is exactly 9 digits'); // 0.9.7 accepted this 12-digit value
    expect(refuse('TamworthBoroughCouncil', { uprn: '10000000' })).toMatch(/exactly 9 digits/);
    expect(refuse('TamworthBoroughCouncil', { uprn: 'AA1 1AA' })).toMatch(/postcode/);
    const links = [...c.help, ...c.fields.flatMap((f) => f.help ?? [])].map((h) => h.url);
    expect(links.some((u) => /findmyaddress/.test(u))).toBe(false);
    expect(links).toContain('https://www.lichfielddc.gov.uk/homepage/6/bin-collection-dates');
    expect(JSON.stringify(c)).not.toMatch(/findmyaddress/i);
  });

  it('Fenland: an explicitly chosen PremiseID on its own, never a postcode', () => {
    const c = cap('FenlandDistrictCouncil');
    expect(c.identifier).toBe('premise_id');
    // The direct-ID route: the postcode is left out even if one was typed or sent.
    expect(argsFor('FenlandDistrictCouncil', { uprn: '10000' })).toEqual(['--uprn=10000', '--skip_get_url']);
    expect(argsFor('FenlandDistrictCouncil', { uprn: '10000', postcode: 'AA1 1AA', houseNumber: '3' })).toEqual(['--uprn=10000', '--skip_get_url']);
    // 0.9.7 refused a PremiseID without a postcode and, with a postcode, let the helper take the first property it found.
    expect(refuse('FenlandDistrictCouncil', { postcode: 'AA1 1AA' })).toBe('uprn: enter your Fenland property number');
    expect(refuse('FenlandDistrictCouncil', { uprn: 'AA1 1AA' })).toMatch(/postcode/);
    expect(refuse('FenlandDistrictCouncil', { uprn: '12345678901' })).toMatch(/no more than 10 digits/);
    expect(c.search).toMatchObject({ target: 'premiseId', needs: ['postcode'] });
    expect(c.cautions.join(' ')).toMatch(/will not guess/);
  });

  it('Newark and Sherwood: a confirmed property ID only; the first-property fallback is never reachable', () => {
    const c = cap('NewarkAndSherwoodDC');
    expect(c.identifier).toBe('pid');
    expect(argsFor('NewarkAndSherwoodDC', { uprn: '100000000001' })).toEqual(['--uprn=100000000001', '--skip_get_url']);
    // A postcode and house number (the route that picks the first match) is not a way in, even when sent.
    expect(refuse('NewarkAndSherwoodDC', { postcode: 'AA1 1AA', houseNumber: '3' })).toBe('uprn: enter your property ID');
    expect(argsFor('NewarkAndSherwoodDC', { uprn: '100000000001', postcode: 'AA1 1AA', houseNumber: '3' })).toEqual(['--uprn=100000000001', '--skip_get_url']);
    expect(refuse('NewarkAndSherwoodDC', { uprn: 'AA1 1AA' })).toMatch(/postcode/);
    expect(c.fields[0].label).toBe('Property ID (PID)');
    expect(c.fields[0].hint).toMatch(/not a UPRN/);
  });
});

describe('council capability: what the form needs to know', () => {
  it('says which path the typed values complete, so the screen can enable Check', () => {
    const blackpool = cap('BlackpoolCouncil');
    expect(completedPath(blackpool, {})).toBeNull();
    expect(completedPath(blackpool, { postcode: 'AA1 1AA' })).toBeNull();
    expect(completedPath(blackpool, { postcode: 'AA1 1AA', houseNumber: '1' })).toBe('postcode_house');
    expect(completedPath(blackpool, { postcode: 'AA1 1AA', houseNumber: '1', uprn: '100000000001' })).toBe('postcode_uprn');
    expect(fieldProblem(cap('WyreCouncil').fields[0], '1000000000012')).toMatch(/12 digits/);
    expect(fieldProblem(cap('WyreCouncil').fields[0], '100000000001')).toBeNull();
  });
});

describe('council capability: saved connections from older versions', () => {
  const held = (id: string, saved: Record<string, string>) => reviewSaved(cap(id), saved);

  it('keeps refreshing what is still safe, and holds (without replacing anything) what is not', () => {
    // Still fine under today's rules: refreshed as before, nothing to say.
    expect(held('AberdeenCityCouncil', { uprn: '9051150000' })).toMatchObject({ state: 'ok', held: false, values: { uprn: '9051150000' } });
    expect(held('CrawleyBoroughCouncil', { uprn: '100000000001', houseNumber: '10000001' })).toMatchObject({ state: 'ok', held: false });
    expect(held('WyreCouncil', { uprn: '000000000123' })).toMatchObject({ state: 'ok', held: false });
    // Blackpool saved with all three: only the UPRN is used from now on.
    expect(held('BlackpoolCouncil', { postcode: 'AA1 1AA', houseNumber: '61', uprn: '100000000001' }).values).toEqual({ postcode: 'AA1 1AA', houseNumber: '', uprn: '100000000001', url: '' });
    // Tamworth: a 12-digit value might still be one the council's page knows. Kept, and the household is asked to look.
    expect(held('TamworthBoroughCouncil', { uprn: '100000000001' })).toMatchObject({ state: 'reconfirm', held: false, values: { uprn: '100000000001' } });
    // Held: asking would either fail or, worse, find someone else's property.
    expect(held('FenlandDistrictCouncil', { postcode: 'AA1 1AA', uprn: '10000' })).toMatchObject({ state: 'reconfirm', held: true, values: null });
    expect(held('FenlandDistrictCouncil', { postcode: 'AA1 1AA', uprn: '10000' }).message).toMatch(/first property/);
    expect(held('FenlandDistrictCouncil', { uprn: '10000' })).toMatchObject({ state: 'ok', held: false });
    expect(held('GloucesterCityCouncil', { postcode: 'AA1 1AA', houseNumber: '111' })).toMatchObject({ state: 'reconfirm', held: true });
    expect(held('CrawleyBoroughCouncil', { uprn: '100000000001' })).toMatchObject({ state: 'reconfirm', held: true });
    expect(held('WyreCouncil', { uprn: 'AA11AA' })).toMatchObject({ state: 'reconfirm', held: true });
    expect(held('WyreCouncil', { uprn: '1000000000012' })).toMatchObject({ state: 'reconfirm', held: true });
    expect(held('WyreCouncil', { uprn: '1000000000012' }).message).toMatch(/Your dates are unchanged/);
  });

  it('describes saved details with the council’s own names for them', () => {
    expect(describeSavedDetails(cap('CrawleyBoroughCouncil'), { uprn: '100000000001', houseNumber: '10000001' })).toEqual([
      { label: 'UPRN', value: '100000000001' },
      { label: 'USRN', value: '10000001' },
    ]);
    expect(describeSavedDetails(cap('NewarkAndSherwoodDC'), { uprn: '100000000001' })).toEqual([{ label: 'PID', value: '100000000001' }]);
  });
});

describe('council capability: installed helper against the bundled list', () => {
  const shape = (id: string, over: Partial<CouncilEntry['fields']> = {}, needsBrowser = false) => ({ id, needsBrowser, fields: { postcode: false, houseNumber: false, uprn: true, url: false, ...over } });

  it('says nothing when they agree and the release is the reviewed one', () => {
    const bundled = entries;
    expect(compareCouncilLists(bundled, bundled, '0.173.9', '0.173.9')).toBeNull();
    expect(compareCouncilLists(bundled, bundled, '0.173.9', null)).toBeNull();
  });

  it('warns about a newer release, added and dropped councils, changed boxes, and says when a reviewed council is affected', () => {
    const bundled = [shape('WyreCouncil'), shape('AlphaCouncil'), shape('BetaCouncil'), shape('CrawleyBoroughCouncil', { houseNumber: true })];
    const installed = [shape('WyreCouncil', { postcode: true }), shape('AlphaCouncil'), shape('NewCouncil'), shape('BetaCouncil', {}, true)];
    expect(compareCouncilLists(bundled, installed, '0.173.9', '0.180.0')).toEqual({
      bundledVersion: '0.173.9',
      installedVersion: '0.180.0',
      added: ['NewCouncil'],
      removed: ['CrawleyBoroughCouncil'],
      changed: ['BetaCouncil', 'WyreCouncil'],
      reviewedAffected: ['CrawleyBoroughCouncil', 'WyreCouncil'],
    });
    // A newer release with an identical list is still worth a line: the reviewed rules were read against 0.173.9.
    expect(compareCouncilLists(bundled, bundled, '0.173.9', '0.174.0')).toMatchObject({ installedVersion: '0.174.0', added: [], changed: [], reviewedAffected: [] });
  });

  it('is computed from the helper’s own input.json too', () => {
    const doc = { WyreCouncil: { wiki_name: 'Wyre', url: 'https://www.wyre.gov.uk/', uprn: '1', skip_get_url: true }, ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`F${i}Council`, { wiki_name: `F${i}`, url: 'https://f.example.gov.uk', postcode: 'AA1 1AA' }])) };
    const list = councilsFromInputJson(doc);
    const drift = compareCouncilLists(entries, list, '0.173.9', '0.173.9');
    expect(drift?.added).toHaveLength(25);
    expect(drift?.removed).toHaveLength(350 - 0);
    expect(drift?.reviewedAffected).toContain('CrawleyBoroughCouncil');
  });
});
