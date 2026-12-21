/** The made-up places demo mode's place search answers from (served by the network guard, see demo-fixtures.ts). */
import { describe, expect, it } from 'vitest';
import { demoFixture } from './demo-fixtures.js';
import { DEMO_PLACES, demoPlaceByOutcode, demoPlaceByPostcode, matchDemoPlaces, simulatedPlaceSearch, simulatedPostcodeLookup } from './demo-places.js';

/** Current UK postcode areas: every one of them, so a demo postcode can be checked against the lot. */
const UK_AREAS =
  'AB AL B BA BB BD BH BL BN BR BS BT CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH DL DN DT DY E EC EH EN EX FK FY G GL GU GY HA HD HG HP HR HS HU HX IG IM IP IV JE KA KT KW KY L LA LD LE LL LN LS LU M ME MK ML N NE NG NN NP NR NW OL OX PA PE PH PL PO PR RG RH RM S SA SE SG SK SL SM SN SO SP SR SS ST SW SY TA TD TF TN TQ TR TS TW UB W WA WC WD WF WN WR WS WV YO ZE'.split(' ');

describe('demo places', () => {
  it('has Larkmoor where the demo household lives, and between five and eight more', () => {
    expect(DEMO_PLACES[0]).toMatchObject({ name: 'Larkmoor', latitude: 52.2, longitude: -1.2 });
    expect(DEMO_PLACES.length - 1).toBeGreaterThanOrEqual(5);
    expect(DEMO_PLACES.length - 1).toBeLessThanOrEqual(8);
    expect(new Set(DEMO_PLACES.map((p) => p.name)).size).toBe(DEMO_PLACES.length);
  });

  it('gives every place a well-formed postcode in an area that does not exist', () => {
    for (const p of DEMO_PLACES) {
      const m = /^([A-Z]{1,2})\d{1,2} \d[A-Z]{2}$/.exec(p.postcode);
      expect(m, p.postcode).not.toBeNull();
      expect(UK_AREAS).not.toContain(m![1]);
    }
    expect(new Set(DEMO_PLACES.map((p) => p.postcode.split(' ')[0])).size).toBe(DEMO_PLACES.length);
  });

  it('matches by prefix of the name or of any word in it, ignoring case and spacing', () => {
    expect(matchDemoPlaces('lark').map((p) => p.name)).toEqual(['Larkmoor', 'Larkmoor Green']);
    expect(matchDemoPlaces('LARKMOOR G').map((p) => p.name)).toEqual(['Larkmoor Green']);
    expect(matchDemoPlaces('  fern ').map((p) => p.name)).toEqual(['Fernhollow']);
    expect(matchDemoPlaces('wendle').map((p) => p.name)).toEqual(['Ashby Wendle', 'Wendlebrook']);
    expect(matchDemoPlaces('ashby  wendle').map((p) => p.name)).toEqual(['Ashby Wendle']);
    expect(matchDemoPlaces('oakham').map((p) => p.name)).toEqual(['Little Oakham']);
    // Not in the middle of a word, and nothing for real places or an empty search.
    expect(matchDemoPlaces('moor')).toEqual([]);
    expect(matchDemoPlaces('Bristol')).toEqual([]);
    expect(matchDemoPlaces('')).toEqual([]);
  });

  it('finds postcodes whole or by their outward half', () => {
    expect(demoPlaceByPostcode('lk47wb')?.name).toBe('Larkmoor');
    expect(demoPlaceByPostcode('LK4 7WB')?.name).toBe('Larkmoor');
    expect(demoPlaceByPostcode('LK4 7WA')).toBeUndefined();
    expect(demoPlaceByOutcode('lk12')?.name).toBe('Little Oakham');
    expect(demoPlaceByOutcode('LK1')).toBeUndefined();
  });

  it('answers in the real services’ shapes, every result marked as simulated', () => {
    const search = simulatedPlaceSearch(new URL('https://geocoding-api.open-meteo.com/v1/search?name=Fern&count=6')) as { results: Record<string, unknown>[] };
    expect(search.results).toEqual([expect.objectContaining({ name: 'Fernhollow', country_code: 'GB', simulated: true })]);
    expect(simulatedPlaceSearch(new URL('https://geocoding-api.open-meteo.com/v1/search?name=Paris'))).not.toHaveProperty('results');

    expect(simulatedPostcodeLookup(new URL('https://api.postcodes.io/postcodes/LK47WB'))).toMatchObject({ result: { postcode: 'LK4 7WB', latitude: 52.2, simulated: true } });
    expect(simulatedPostcodeLookup(new URL('https://api.postcodes.io/outcodes/LK9'))).toMatchObject({ result: { outcode: 'LK9', admin_district: ['Ashby Wendle'], simulated: true } });
    expect(simulatedPostcodeLookup(new URL('https://api.postcodes.io/postcodes/BS14DJ'))).toBeNull();
  });

  it('is served by the demo fixtures: places found, unknown postcodes are a 404 like the real service', async () => {
    const found = demoFixture(new URL('https://geocoding-api.open-meteo.com/v1/search?name=little'));
    expect(found?.status).toBe(200);
    expect(found?.headers.get('x-homewick-simulated')).toBe('demo');
    expect(((await found!.json()) as { results: { name: string }[] }).results.map((r) => r.name)).toEqual(['Little Oakham']);
    expect(demoFixture(new URL('https://api.postcodes.io/postcodes/BS14DJ'))?.status).toBe(404);
    expect(demoFixture(new URL('https://api.postcodes.io/outcodes/LK3'))?.status).toBe(200);
    // Anything else on those hosts is still refused by the guard.
    expect(demoFixture(new URL('https://api.postcodes.io/random/postcodes'))).toBeNull();
  });
});

describe('demo place list (postcodes.io /places)', () => {
  it('answers from the made-up places only, and says nothing found as null', async () => {
    const { simulatedPlacesLookup } = await import('./demo-places.js');
    const hit = simulatedPlacesLookup(new URL('https://api.postcodes.io/places?q=Larkmoor&limit=20')) as { result: { name_1: string; simulated: boolean }[] };
    expect(hit.result.map((r) => r.name_1)).toEqual(['Larkmoor', 'Larkmoor Green']);
    expect(hit.result.every((r) => r.simulated)).toBe(true);
    expect((simulatedPlacesLookup(new URL('https://api.postcodes.io/places?q=Cardiff')) as { result: unknown }).result).toBeNull();
  });
});
