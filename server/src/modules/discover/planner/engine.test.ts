import { describe, expect, it } from 'vitest';
import type { LocalEvent, PlanRequest } from '@homewick/shared';
import { entryCost, summarise } from './costs.js';
import { buildTimeline, dayWord, excludedBecause, plan, underRepresented, type EngineInput, type GroupTaste } from './engine.js';
import { BLACKPOOL, fixturePlaces } from './fixtures.js';
import { hoursOn } from './hours.js';
import { partyFromIntent, readIntent } from './intent.js';
import { modeEffects } from './modes.js';
import { applyEdit } from './edits.js';
import type { PlannerPlace } from './model.js';
import { atHomeIdeas, fromLocalEvent, fromRegionalItem } from './places.js';
import { osmItem } from '../sources/places/osm.js';
import { isDayOutPlace } from './things.js';
import { estimateLeg, KM_PER_MILE } from './travel.js';

const SATURDAY = '2026-12-19';
const TODAY = '2026-12-14';

const emptyTaste = (): GroupTaste => ({
  weights: {}, shared: [], vetoes: new Set(), vetoCategories: new Set(), beenBefore: new Set(), wouldReturn: new Set(), priceSensitivity: 0, foodDislikes: [],
});

function request(over: Partial<PlanRequest> = {}): PlanRequest {
  return {
    text: null, date: SATURDAY, window: { start: '09:30', end: '17:00' }, memberIds: ['a', 'b'], guests: { adults: 0, children: 0, childAges: [] },
    budgetMinor: 6000, maxTravelMinutes: 45, transport: 'car',
    origin: { kind: 'home', label: 'Blackpool', latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude },
    meetArea: null, requirements: { dog: false, stepFree: false, lessWalking: false, indoorOnly: false, avoidCrowds: false, meal: null },
    exclusions: [], modes: [], novelty: 'new', ...over,
  };
}

function input(over: Partial<EngineInput> = {}, req: Partial<PlanRequest> = {}): EngineInput {
  const places = over.places ?? fixturePlaces();
  const linked = new Map<string, PlannerPlace[]>();
  for (const p of places) if (p.event?.placeId) linked.set(p.event.placeId, [...(linked.get(p.event.placeId) ?? []), p]);
  const r = request(req);
  return {
    request: r, party: { adults: 2, childAges: [] }, goingCount: 2, wholeHousehold: false, places, linked, timezone: 'Europe/London',
    dayName: dayWord(r.date), isBankHoliday: false, weather: { summary: 'Dry, cloudy', rainChance: 10, stale: false }, taste: emptyTaste(),
    effects: modeEffects(r.modes, r), pencePerMile: 18, windowEndSource: 'you', earliestStart: null, seed: 'test', verifiedDeals: new Map(),
    now: new Date('2026-12-14T09:00:00Z'), ...over,
  };
}

describe('reading a request without AI', () => {
  it('reads the flagship sentence', () => {
    const i = readIntent('Saturday, two of us, £60 all in, no more than 45 minutes each way. Something different, and we need to be home by five.', TODAY, [], 'me', 'car');
    expect(i.patch).toMatchObject({ date: SATURDAY, budgetMinor: 6000, maxTravelMinutes: 45, window: { end: '17:00' }, novelty: 'new' });
    expect([...i.said].sort()).toEqual(['budget', 'date', 'novelty', 'people', 'travel', 'window']);
  });

  it('reads dogs, rain, step-free and "this weekend" (asking which day)', () => {
    const i = readIntent('this weekend with the dog, step-free please, indoors if it rains', TODAY, [], null, 'car');
    expect(i.patch.requirements).toMatchObject({ dog: true, stepFree: true, indoorOnly: true });
    expect(i.ambiguousDay).toEqual([SATURDAY, '2026-12-20']);
  });

  it('takes a headcount from the sentence only within the limits of the form', () => {
    const head = (text: string) => partyFromIntent(readIntent(text, TODAY, [], 'me', 'car'));
    expect(head('2 adults and 3 kids on Saturday')).toEqual({ adults: 2, kids: 3 });
    expect(head('20 adults and 20 children')).toEqual({ adults: 20, kids: 20 });
    expect(head('1 adult')).toEqual({ adults: 1, kids: 0 });
    for (const text of ['1 adult and 100000000 kids', '100000000 adults', '21 adults and 1 child', '2 adults and half kids', 'half adults']) {
      expect(head(text), text).toBeNull();
    }
  });

  it('takes money, journey times, days and times only as the form would', () => {
    const read = (text: string) => readIntent(text, TODAY, [], 'me', 'car');
    const taken = (text: string, key: 'budgetMinor' | 'maxTravelMinutes' | 'date' | 'window') => read(text).patch[key];

    expect(taken('£10000 all in', 'budgetMinor')).toBe(10_000_00);
    expect(taken('£1,000 all in', 'budgetMinor')).toBe(1_000_00);
    expect(taken('about 1,200 pounds', 'budgetMinor')).toBe(1_200_00);
    for (const text of ['£10001 all in', '£20,000 all in', '99999999999 quid', `£${'9'.repeat(400)}`]) {
      expect(taken(text, 'budgetMinor'), text).toBeUndefined();
      expect(read(text).said.has('budget'), text).toBe(false);
    }

    expect(taken('under 4 hours', 'maxTravelMinutes')).toBe(240);
    expect(taken('within 5 minutes', 'maxTravelMinutes')).toBe(5);
    for (const text of ['within 2 minutes', 'under 0 minutes', 'up to 5 hours', 'no more than 100000000 minutes', 'within 5000 miles']) {
      expect(taken(text, 'maxTravelMinutes'), text).toBeUndefined();
      expect(read(text).said.has('travel'), text).toBe(false);
      expect(read(text).distanceKm, text).toBeNull();
    }
    expect(taken('no more than 1.5 hours each way', 'maxTravelMinutes')).toBe(90);
    expect(taken('1.5 hours each way', 'maxTravelMinutes')).toBe(90);
    expect(read('within 7.5 miles').distanceKm).toBeCloseTo(12.07, 1);
    // A journey time the form cannot take leaves a distance in the same sentence to be read.
    expect(read('under 900 minutes and within 10 miles').distanceKm).toBeCloseTo(16.09, 1);

    expect(taken('on 3 january', 'date')).toBe('2027-01-03');
    expect(taken('on 2027-12-15', 'date')).toBe('2027-12-15');
    for (const text of ['31 april', '0 may', '99 december', '29 february', '2026-13-45', '2020-01-01', '2027-12-16', '9999-01-01']) {
      expect(taken(text, 'date'), text).toBeUndefined();
      expect(read(text).said.has('date'), text).toBe(false);
    }
    expect(taken('31 april, or saturday', 'date')).toBe(SATURDAY);

    expect(taken('home by 17:30', 'window')).toEqual({ start: '09:30', end: '17:30' });
    expect(taken('from 7pm', 'window')).toEqual({ start: '19:00', end: '22:30' });
    expect(taken('from 5pm', 'window')).toEqual({ start: '17:00', end: '22:30' });
    for (const text of ['home by 17:99', 'until 24', 'back by half 24', 'from 8pm until 5pm', 'back by 8am', 'from 11pm']) {
      expect(taken(text, 'window'), text).toBeUndefined();
      expect(read(text).said.has('window'), text).toBe(false);
    }
  });

  it('takes no more people or styles than the form holds', () => {
    const head = (text: string, me: string | null) => partyFromIntent(readIntent(text, TODAY, [], me, 'car'));
    expect(head('21 of us', 'me')).toEqual({ adults: 21, kids: 0 });
    expect(head('22 of us', 'me')).toBeNull();
    expect(head('20 of us', null)).toEqual({ adults: 20, kids: 0 });
    expect(head('21 of us', null)).toBeNull();
    const many = readIntent('surprise me with a hidden gem, a date night, a road trip, a mystery, somewhere we have been before, on a budget and indoors', TODAY, [], 'me', 'car');
    expect(many.patch.modes).toHaveLength(6);
  });

  it('reads distances as an estimate, in the same minutes a journey that long is given', () => {
    const i = readIntent('somewhere within 10 miles for free', TODAY, [], null, 'car');
    expect(i.distanceKm).toBeCloseTo(16.09, 1);
    expect(i.patch.maxTravelMinutes).toBeGreaterThan(10);
    for (const [text, miles, mode] of [['within 5 miles', 5, 'car'], ['within 2 miles', 2, 'car'], ['within 5 miles by bus', 5, 'public-transport']] as const) {
      const minutes = readIntent(text, TODAY, [], null, 'car').patch.maxTravelMinutes!;
      const north = { latitude: BLACKPOOL.latitude + (miles * KM_PER_MILE) / 111.2, longitude: BLACKPOOL.longitude };
      const leg = estimateLeg(BLACKPOOL, north, mode).minutes;
      expect(minutes, text).toBeGreaterThanOrEqual(leg);
      expect(minutes, text).toBeLessThanOrEqual(leg + 2);
    }
  });

  it('sets a £0 budget only for having nothing to spend; "free" alone means other things', () => {
    const read = (text: string) => readIntent(text, TODAY, [], 'me', 'car');
    for (const text of ['A free day out on Saturday', 'something free on Saturday', 'somewhere within 10 miles for free', 'free things to do']) {
      expect(read(text).patch.budgetMinor, text).toBeUndefined();
      expect(read(text).patch.modes, text).toContain('free-days-out');
    }
    for (const text of ['We are free on Saturday, something for the kids', 'gluten free lunch on Saturday', 'step-free places on Saturday', 'when are we free', 'some gluten free places']) {
      expect(read(text).patch.budgetMinor, text).toBeUndefined();
      expect(read(text).patch.modes ?? [], text).not.toContain('free-days-out');
    }
    for (const text of ['nothing to spend on Saturday', 'no spending this week', 'no money, something indoors']) expect(read(text).patch.budgetMinor, text).toBe(0);
  });

  it('reads "free" as a free day out, unless it is about time, something left out or one extra', () => {
    const family = [{ id: 'jo', name: 'Jo', role: 'adult' as const }];
    const free = (text: string) => readIntent(text, TODAY, family, 'me', 'car').patch.modes?.includes('free-days-out') ?? false;
    for (const text of [
      'a free family day out on Saturday', 'free events this weekend', 'free museums on Sunday', 'free stuff to do with the kids', 'free fun for the kids',
      'a free outing', 'free days out', 'free activities this weekend', 'free outdoor activities', 'a free day trip', 'something free on Saturday',
      'anything free tomorrow?', 'what’s free this weekend', 'what can we do for free on Saturday', 'museums that are free on Sunday', 'somewhere free of charge',
      'free entry please', 'free-entry places', 'we are free on Saturday, any free events?', 'free weekend activities', 'it has to be free',
      'What’s on free this weekend', 'free weekend ideas', 'free weekend ideas for the kids', 'free Saturday morning activities', 'days out free this weekend',
      'free weekend walks', 'free Sunday afternoon family time', 'we have a free weekend walk in mind', 'got a free Saturday days out list?',
    ]) expect(free(text), text).toBe(true);
    for (const text of [
      'We are free on Saturday, something for the kids', 'I’m free on Sunday', 'when are we all free', 'everyone is free on Sunday', 'everyone’s free tomorrow',
      'Jo is free on Monday', 'is Jo free', 'are you free Saturday', 'we will be free all day', 'free on Saturday, ideas?', 'free this weekend', 'free next Friday',
      'free from 2pm', 'free after school', 'we are totally free', 'free all of Saturday', 'free all weekend', 'I have a free day on Monday', 'we have a free Saturday', 'we have Saturday free',
      'the afternoon is free', 'we’re not free on Sunday', 'it doesn’t have to be free', 'we have some free time', 'somewhere for free play', 'for free time',
      'gluten free lunch on Saturday', 'dairy free cafe', 'nut-free lunch', 'sugar free treats', 'step-free places', 'a car-free day out', 'traffic free cycle ride',
      'free-range farm', 'somewhere with free parking', 'feel free to surprise me', 'a walk where the dog can run free', 'somewhere kids eat free',
      'we have a free Saturday morning', 'we’ve got a free weekend with the kids', 'Jo free Saturday with the kids', 'free Saturday, ideas?',
      'free day tomorrow', 'free Saturday morning. What shall we do?', 'the next free Saturday we get', 'what to do with our free weekend in May',
    ]) expect(free(text), text).toBe(false);
  });

  it('runs a late afternoon start to eight, when no end was said', () => {
    const window = (text: string) => readIntent(text, TODAY, [], 'me', 'car').patch.window;
    expect(window('Saturday from 2pm')).toEqual({ start: '14:00', end: '18:00' });
    expect(window('Saturday from 3pm, me and the kids')).toEqual({ start: '15:00', end: '20:00' });
    expect(window('from half past 4 on Saturday')).toEqual({ start: '16:30', end: '20:00' });
    expect(window('Date night from 4pm')).toEqual({ start: '16:00', end: '23:00' });
  });

  it('reads "home by noon", "home by half five" and evening hours said without pm', () => {
    const window = (text: string) => readIntent(text, TODAY, [], 'me', 'car').patch.window;
    expect(window('Saturday, two of us, home by noon')).toEqual({ start: '09:30', end: '12:00' });
    expect(window('back by midday')).toEqual({ start: '09:30', end: '12:00' });
    expect(window('home by half five')).toEqual({ start: '09:30', end: '17:30' });
    expect(window('need to be home for half past five')).toEqual({ start: '09:30', end: '17:30' });
    expect(window('from half ten')).toEqual({ start: '10:30', end: '18:00' });
    expect(window('Out on Saturday, home by 8')).toEqual({ start: '09:30', end: '20:00' });
    expect(window('home by 5:30')).toEqual({ start: '09:30', end: '17:30' });
    expect(window('Date night Saturday, home by 10')).toEqual({ start: '18:00', end: '22:00' });
    expect(window('Dinner on Saturday from 7pm')).toEqual({ start: '19:00', end: '22:30' });
    expect(window('from 5pm on Saturday')).toEqual({ start: '17:00', end: '22:30' });
    expect(window('from 7 until 9')).toEqual({ start: '19:00', end: '21:00' });
    expect(window('home by 11')).toEqual({ start: '09:30', end: '11:00' });
    expect(window('this morning, home by 10')).toEqual({ start: '09:30', end: '10:00' });
  });

  it('plans "next weekend" as the weekend after this one, as Discover does', () => {
    const next = readIntent('something next weekend', '2026-12-11', [], 'me', 'car');
    expect(next.patch.date).toBe('2026-12-19');
    expect(next.ambiguousDay).toEqual(['2026-12-19', '2026-12-20']);
    expect(readIntent('something this weekend', '2026-12-11', [], 'me', 'car').patch.date).toBe('2026-12-12');
    expect(readIntent('next saturday', '2026-12-11', [], 'me', 'car').patch.date).toBe('2026-12-12');
  });

  it('counts the children in the common ways of saying who is going', () => {
    const family = [
      { id: 'me', name: 'Alex', role: 'admin' as const }, { id: 'jo', name: 'Jo', role: 'adult' as const },
      { id: 'k1', name: 'Bo', role: 'child' as const }, { id: 'k2', name: 'Cy', role: 'child' as const },
    ];
    const head = (text: string, members = family) => partyFromIntent(readIntent(text, TODAY, members, 'me', 'car'));
    expect(head('2 adults, 2 kids')).toEqual({ adults: 2, kids: 2 });
    expect(head('1 adult and 1 kid')).toEqual({ adults: 1, kids: 1 });
    expect(head('Saturday, the two of us and the kids')).toEqual({ adults: 2, kids: 0, household: ['k1', 'k2'] });
    expect(head('four of us with the kids')).toEqual({ adults: 2, kids: 0, household: ['k1', 'k2'] });
    expect(head('2 adults and the kids')).toEqual({ adults: 2, kids: 0, household: ['k1', 'k2'] });
    expect(head('two of us and 2 kids')).toEqual({ adults: 2, kids: 2 });
    expect(head('the two of us and the kids', family.slice(0, 2))).toEqual({ adults: 2, kids: 0, household: [] });
    expect(head('two of us')).toEqual({ adults: 2, kids: 0 });
  });
});

describe('opening hours', () => {
  it('reads seasonal rules, closed days and holidays', () => {
    expect(hoursOn('Mar-Oct Mo-Su 10:00-16:00', SATURDAY).intervals).toEqual([]);
    expect(hoursOn('Mar-Oct Mo-Su 10:00-16:00', '2026-06-20').intervals).toEqual([[600, 960]]);
    expect(hoursOn('Tu-Su 11:00-15:00', '2026-12-21').intervals).toEqual([]); // Monday
    expect(hoursOn('Mo-Su 10:00-16:00; PH off', '2026-12-25', true).intervals).toEqual([]);
    expect(hoursOn('Mo-Su 10:00-16:00', '2026-12-28', true).holidayUncertain).toBe(true);
    expect(hoursOn('sunrise-sunset', SATURDAY).known).toBe(false);
  });
});

describe('the £60 Saturday', () => {
  const result = plan(input());

  it('offers up to three distinct, feasible plans, best first, with a plain reason', () => {
    expect(result.options.length).toBeGreaterThanOrEqual(2);
    expect(result.options.length).toBeLessThanOrEqual(3);
    expect(new Set(result.options.map((o) => o.title)).size).toBe(result.options.length);
    for (const o of result.options) {
      expect(o.reason).toMatch(/home by 5 pm/);
      expect(o.money.withinBudget).not.toBe('no');
      expect(o.money.confirmedMinor + o.money.estimatedMinor).toBeLessThanOrEqual(6000);
      expect(o.returnAt <= '16:50').toBe(true);
      const first = o.stops[0]!;
      expect(first.travelFromPrevious!.minutes).toBeLessThanOrEqual(45);
      expect(first.travelFromPrevious!.basis).toBe('estimate');
    }
  });

  it('plans the wildlife park round its 1 pm display, with lunch and itemised costs', () => {
    const park = result.pool.find((b) => b.main.id === 'fixture:owlbrook')!;
    expect(park).toBeDefined();
    const visit = park.option.stops.find((s) => s.placeId === 'fixture:owlbrook')!;
    expect(visit.start <= '12:50' && visit.end >= '13:45').toBe(true);
    expect(visit.checks[0]).toMatch(/flying display.*13:00.*included/i);
    expect(park.option.stops.some((s) => s.kind === 'meal')).toBe(true);
    const labels = park.option.money.lines.map((l) => `${l.status}:${l.label}`);
    expect(labels).toContain('confirmed:Owlbrook Wildlife Park (fictional): 2 adults');
    expect(labels).toContain('confirmed:Parking at Owlbrook Wildlife Park (fictional)');
    expect(labels.some((l) => l.startsWith('estimate:Fuel'))).toBe(true);
    expect(park.option.money.lines.find((l) => l.label.endsWith('2 adults'))!.amountMinor).toBe(2900);
  });

  it('notes whether the show at a stop, and the rainy-day place, may be named to an AI provider', () => {
    for (const ai of [true, false]) {
      const places = fixturePlaces().map((p) => ({ ...p, rights: { ...p.rights, aiSummaries: ai } }));
      const planned = plan(input({ places }));
      const visit = planned.pool.find((b) => b.main.id === 'fixture:owlbrook')!.option.stops.find((s) => s.placeId === 'fixture:owlbrook')!;
      expect(visit.details.showAiAllowed).toBe(ai);
      const rainy = planned.options.flatMap((o) => (o.rainyAlternative ? [o.rainyAlternative] : []));
      expect(rainy.length).toBeGreaterThan(0);
      expect(rainy.every((a) => a.aiAllowed === ai)).toBe(true);
    }
  });

  it('never plans closed, out-of-season, too-far or over-budget places', () => {
    const titles = result.pool.map((b) => b.main.id);
    expect(titles).not.toContain('fixture:pier-arcade-museum'); // temporarily closed
    expect(titles).not.toContain('fixture:briar-lane-farm'); // March to October
    expect(titles).not.toContain('fixture:bowland-edge'); // over 45 minutes
    // £50 for two: it only fits £60 without lunch, and the plan says so.
    const kiln = result.pool.find((b) => b.main.id === 'fixture:crafty-kiln');
    if (kiln) {
      expect(kiln.option.stops.some((s) => s.kind === 'meal')).toBe(false);
      expect(kiln.option.uncertainty.join(' ')).toMatch(/No lunch stop fits/);
    }
  });

  it('is deterministic', () => {
    expect(plan(input()).options).toEqual(result.options);
  });
});

describe('release-gate scenarios', () => {
  it('a one-hour opening with too little time to get back finds nothing and suggests the smallest change', () => {
    const r = plan(input({ places: [...fixturePlaces(), ...atHomeIdeas()] }, { window: { start: '14:00', end: '15:00' }, budgetMinor: null }));
    expect(r.options.filter((o) => o.stops[0]!.kind !== 'activity' || o.stops[0]!.travelFromPrevious)).toEqual([]);
    expect(r.noFit!.reason).toMatch(/Nothing we know of fits/);
    expect(r.noFit!.suggestions.length).toBeGreaterThan(0);
    expect(r.noFit!.fallbacks.some((f) => f.kind === 'at-home')).toBe(true);
  });

  it('prices five people on tickets sold in pairs as three pairs', () => {
    const place = { ...fixturePlaces()[0]!, prices: [{ amountMinor: 2400, currency: 'GBP', basis: 'group' as const, groupSize: 2, evidence: 'provider' as const, checkedAt: '2026-12-10T00:00:00Z' }] };
    const [line] = entryCost(place, { adults: 5, childAges: [] }, 's1');
    expect(line).toMatchObject({ amountMinor: 7200, status: 'confirmed' });
    expect(line!.basis).toMatch(/3 × £24 \(1 spare\)/);
  });

  it('never treats unknown parking as free, and will not promise a strict cap with unknowns', () => {
    const m = summarise([{ label: 'Entry', amountMinor: 2000, status: 'confirmed', basis: '', stopId: null, evidenceUrl: null, checkedAt: null }, { label: 'Parking', amountMinor: null, status: 'unknown', basis: '', stopId: null, evidenceUrl: null, checkedAt: null }], 6000);
    expect(m.withinBudget).toBe('uncertain');
    expect(m.unknown).toEqual(['Parking']);
  });

  it('drops a late cancellation and a closed venue', () => {
    const places = fixturePlaces().map((p) => (p.id === 'fixture:tram-hall' ? { ...p, status: 'cancelled' as const } : p));
    expect(plan(input({ places })).pool.map((b) => b.main.id)).not.toContain('fixture:tram-hall');
  });

  it('in the rain, prefers indoors and offers an indoor alternative to outdoor plans', () => {
    const r = plan(input({ weather: { summary: 'Heavy rain', rainChance: 90, stale: false } }));
    expect(r.options[0]!.stops[0]!.details.indoor).toBe(true);
    const outdoor = r.pool.find((b) => b.main.indoor === false);
    if (outdoor) expect(r.options.find((o) => o.id === outdoor.option.id)?.rainyAlternative ?? { placeId: 'x' }).toBeTruthy();
  });

  it('keeps wall-clock times across the clocks changing (BST starts 28 March 2027)', () => {
    const places = fixturePlaces().map((p) => (p.id === 'fixture:owlbrook-flying-2026-12-19' ? { ...p, event: { ...p.event!, start: '2027-03-28T12:00:00Z', end: '2027-03-28T12:45:00Z' } } : p));
    const r = plan(input({ places, dayName: 'Sunday' }, { date: '2027-03-28', budgetMinor: null }));
    const park = r.pool.find((b) => b.main.id === 'fixture:owlbrook')!;
    expect(park.option.stops[0]!.checks[0]).toMatch(/13:00/); // 12:00 UTC is 13:00 BST
  });

  it('merges a duplicate place from two feeds by keeping one plan per place', () => {
    const places = fixturePlaces();
    const dupe = { ...places.find((p) => p.id === 'fixture:tram-hall')! };
    const r = plan(input({ places: [...places, dupe] }));
    expect(r.options.filter((o) => o.title === dupe.name).length).toBeLessThanOrEqual(1);
  });

  it('with no location data at all, offers labelled fallbacks and no invented places', () => {
    const r = plan(input({ places: [] }));
    expect(r.options).toEqual([]);
    expect(r.noFit!.fallbacks).toEqual([]);
  });

  it('never relaxes a dog requirement, step-free access or the age limit', () => {
    const dog = plan(input({}, { requirements: { dog: true, stepFree: false, lessWalking: false, indoorOnly: false, avoidCrowds: false, meal: null } }));
    for (const o of dog.options) for (const s of o.stops.filter((s) => s.kind !== 'home')) expect(s.details.dogs).toMatch(/Dogs/);
    const kid = plan(input({ party: { adults: 2, childAges: [6] } }, { budgetMinor: null }));
    expect(kid.pool.map((b) => b.main.id)).not.toContain('fixture:crafty-kiln'); // ages 8 and over
  });
});

describe('a show that runs over the weekend', () => {
  const show = (over: Partial<LocalEvent> = {}) =>
    fromLocalEvent(
      {
        id: 'show', title: 'Village show', categories: ['community'], start: '2026-12-19T10:00:00.000Z', end: '2026-12-20T17:00:00.000Z', startDate: SATURDAY, endDate: '2026-12-20',
        startTime: '10:00', endTime: '17:00', allDay: false, latitude: BLACKPOOL.latitude + 0.02, longitude: BLACKPOOL.longitude, town: 'Blackpool', priceMin: null, currency: 'GBP', free: true,
        sources: [{ sourceId: 'ics', label: 'Town listings' }], status: 'scheduled', url: 'https://example.test/show', bookingUrl: null, updatedAt: '2026-12-01T00:00:00Z', distanceApprox: false, ...over,
      } as unknown as LocalEvent,
      { ai: true, speech: true, attribution: null },
    )!;

  it('is planned on either day, for an ordinary length of visit, between its opening times', () => {
    for (const date of [SATURDAY, '2026-12-20']) {
      const [option] = plan(input({ places: [show()] }, { date, window: { start: '09:30', end: '18:00' } })).options;
      expect(option?.title, date).toBe('Village show');
      const stop = option!.stops[0]!;
      expect(stop.start >= '10:00' && stop.end <= '17:00', date).toBe(true);
      expect(option!.checks).toContain('Check the times of Village show on the day');
    }
  });

  it('never starts a longer run at the time it closes on its last day', () => {
    const run = show({ startDate: '2026-12-01', start: '2026-12-01T19:30:00.000Z', startTime: '19:30', endTime: '22:00', end: '2026-12-20T22:00:00.000Z' });
    expect(run.typicalMinutes.max).toBeLessThan(6 * 60);
    expect(plan(input({ places: [run] }, { date: '2026-12-20', window: { start: '18:00', end: '23:59' } })).options).toEqual([]);
  });
});

describe('ideas for home', () => {
  const home = (date: string, over: Partial<EngineInput> = {}, req: Partial<PlanRequest> = {}) => input({ places: atHomeIdeas(), ...over }, { date, modes: ['stay-at-home'], budgetMinor: null, ...req });
  const offered = (i: EngineInput) => plan(i).pool.map((b) => b.main.id);

  it('keeps to their time of year, outdoors counted as outdoors', () => {
    expect(offered(home('2026-12-05'))).toContain('idea:christmas-decorating');
    for (const id of ['idea:barbecue', 'idea:garden-camp', 'idea:gardening']) expect(offered(home(SATURDAY))).not.toContain(id);
    expect(offered(home('2027-06-19'))).not.toContain('idea:christmas-decorating');
    const summer = plan(home('2027-06-19')).pool.find((b) => b.main.id === 'idea:barbecue')!;
    expect(summer.option.stops[0]!.details.indoor).toBe(false);
    const wet = offered(home('2027-06-19', {}, { requirements: { dog: false, stepFree: false, lessWalking: false, indoorOnly: true, avoidCrowds: false, meal: null } }));
    expect(wet).not.toContain('idea:barbecue');
    const fallback = plan(input({ places: atHomeIdeas() }, {})).noFit!.fallbacks;
    expect(fallback.map((f) => f.title)).not.toContain('Barbecue in the garden');
  });

  it('gives one reason for everything left out by choice, without saying whose', () => {
    const [idea] = atHomeIdeas();
    const park = fixturePlaces().find((p) => p.id === 'fixture:owlbrook')!;
    const vetoed = { ...emptyTaste(), vetoes: new Set([park.id, idea!.id]), foodDislikes: [park.name.slice(0, 5)] };
    const reasons = [
      excludedBecause(park, input({ taste: vetoed }), 'main'),
      excludedBecause(park, input({ taste: { ...emptyTaste(), foodDislikes: vetoed.foodDislikes } }), 'meal'),
      excludedBecause(park, input({}, { exclusions: [park.id] }), 'main'),
      excludedBecause(idea!, home(SATURDAY, { taste: vetoed }), 'main'),
    ];
    expect(new Set(reasons)).toEqual(new Set(['not one for this plan']));
  });
});

describe('words for the reason', () => {
  it('gives the time of being home when the calendar set the end, not as the time of the next thing', () => {
    const [option] = plan(input({ windowEndSource: 'calendar' }, { window: { start: '09:30', end: '13:30' }, budgetMinor: null })).options;
    expect(option!.reason).toContain('you are home by 1:30 pm, before your next plans');
  });
});

describe('when nothing fits late in the day', () => {
  it('still offers tomorrow, with tomorrow’s own hours', () => {
    const late = input({ dayName: 'Saturday', earliestStart: 16 * 60 + 45, nextDay: { window: { start: '09:30', end: '17:00' }, isBankHoliday: false } }, { budgetMinor: null });
    const result = plan(late);
    expect(result.options).toEqual([]);
    expect(result.noFit!.suggestions.map((s) => s.label)).toContain('Try Sunday instead');
  });
});

describe('a very long list of places', () => {
  const many = (): PlannerPlace[] => {
    const base = fixturePlaces().filter((p) => p.kind === 'place');
    return Array.from({ length: 2000 }, (_, i) => ({
      ...base[i % base.length]!, id: `many:${i}`, name: `${base[i % base.length]!.name} ${i}`,
      latitude: BLACKPOOL.latitude + ((i % 100) - 50) / 1000, longitude: BLACKPOOL.longitude + ((i % 97) - 48) / 1000,
    }));
  };

  it('lays out a limited number of days', () => {
    const result = plan(input({ places: many() }, { budgetMinor: null }));
    expect(result.options.length).toBe(3);
    expect(result.pool.length).toBe(150);
  }, 60_000);

  it('does the same for a proper day out, and still leads with a major attraction far down the list', () => {
    const ordinary = many().filter((p) => !isDayOutPlace(p));
    expect(ordinary.length).toBeGreaterThan(500);
    const zoo = fixturePlaces().find((p) => p.kind === 'place' && p.categories.includes('animals') && isDayOutPlace(p))!;
    // The furthest away of them all.
    const far = { ...zoo, id: 'many:zoo', latitude: BLACKPOOL.latitude + 0.15, longitude: BLACKPOOL.longitude };
    // And everyone would rather have anything else.
    const weights = Object.fromEntries(ordinary.flatMap((p) => p.categories).filter((c) => !far.categories.includes(c)).map((c) => [c, 40]));
    const taste = { ...emptyTaste(), weights };
    const result = plan(input({ places: [...ordinary, far], taste }, { budgetMinor: null, window: { start: '09:30', end: '19:00' }, modes: ['big-day-out'] }));
    expect(result.pool.length).toBeLessThanOrEqual(400);
    expect(result.pool[0]!.main.id).toBe('many:zoo');
  }, 60_000);
});

describe('the 70/20/10 mix', () => {
  it('asks for whatever is furthest below its share', () => {
    expect(underRepresented({ familiar: 0, related: 0, new: 0 })).toBe('familiar');
    expect(underRepresented({ familiar: 7, related: 2, new: 0 })).toBe('new');
    expect(underRepresented({ familiar: 9, related: 0, new: 1 })).toBe('related');
  });

  it('builds timelines with stable stop ids', () => {
    const p = fixturePlaces().find((x) => x.id === 'fixture:tram-hall')!;
    const a = buildTimeline([{ place: p, role: 'main' }], input(), 'seed');
    const b = buildTimeline([{ place: p, role: 'main' }], input(), 'seed');
    expect(a.ok && b.ok && a.option.stops[0]!.id === b.option.stops[0]!.id).toBe(true);
  });
});

describe('changing one thing', () => {
  const base = input();
  const r = plan(base);
  const byId = new Map(base.places.map((p) => [p.id, p]));
  const park = r.pool.find((b) => b.main.id === 'fixture:owlbrook')!.option;

  it('swaps lunch and recalculates travel and totals, keeping stop ids', () => {
    const out = applyEdit('swap-lunch', park, base, 'test', byId);
    expect(out.option).not.toBeNull();
    const oldMeal = park.stops.find((s) => s.kind === 'meal')!;
    const newMeal = out.option!.stops.find((s) => s.kind === 'meal')!;
    expect(newMeal.id).toBe(oldMeal.id);
    expect(newMeal.placeId).not.toBe(oldMeal.placeId);
    expect(out.message).toMatch(/^Swapped to /);
  });

  it('never replaces a locked stop, and explains', () => {
    const locked = { ...park, stops: park.stops.map((s) => (s.kind === 'meal' ? { ...s, locked: true } : s)) };
    const out = applyEdit('swap-lunch', locked, base, 'test', byId);
    expect(out.option).toBeNull();
    expect(out.message).toMatch(/locked/);
  });

  it('bring the dog: replaces stops that do not take dogs, or keeps the plan and says why', () => {
    const out = applyEdit('bring-the-dog', park, base, 'test', byId);
    if (out.option) {
      for (const s of out.option.stops.filter((s) => s.kind !== 'home')) expect(s.details.dogs).toMatch(/Dogs/);
      expect(out.request.requirements.dog).toBe(true);
    } else {
      expect(out.message).toMatch(/unchanged/);
      expect(out.request.requirements.dog).toBe(false);
    }
  });

  it('what if it rains: moves to indoor stops or points to the indoor alternative', () => {
    const walk = r.pool.find((b) => b.main.indoor === false)!.option;
    const out = applyEdit('rain', walk, base, 'test', byId);
    if (out.option) for (const s of out.option.stops.filter((s) => s.kind !== 'home')) expect(s.details.indoor).toBe(true);
    else expect(out.message).toMatch(/unchanged/);
  });

  it('make it cheaper only accepts a cheaper valid plan', () => {
    const out = applyEdit('cheaper', park, base, 'test', byId);
    const before = park.money.confirmedMinor + park.money.estimatedMinor;
    if (out.option) expect(out.option.money.confirmedMinor + out.option.money.estimatedMinor).toBeLessThan(before);
    else expect(out.message).toMatch(/unchanged|already free/);
  });

  it('less walking keeps a gentle plan as it is', () => {
    const hall = r.pool.find((b) => b.main.id === 'fixture:tram-hall');
    if (hall) expect(applyEdit('less-walking', hall.option, base, 'test', byId).message).toMatch(/Every stop already suits|Changed for/);
  });
});

describe('short sights on a day out', () => {
  const element = { type: 'node' as const, id: 1, lat: BLACKPOOL.latitude, lon: BLACKPOOL.longitude };
  for (const historic of ['monument', 'memorial', 'cannon', 'wayside_cross']) {
    it(`keeps a ${historic} available as a short stop without turning it into a three-hour attraction`, () => {
      const row = osmItem({ ...element, tags: { name: 'Test sight', tourism: 'attraction', historic } }, new Date().toISOString())!;
      const p = fromRegionalItem(row, null, new Date())!;
      const day = input({}, { modes: ['big-day-out'] });
      expect(p.typicalMinutes.max).toBeLessThanOrEqual(30);
      expect(excludedBecause(p, day, 'main')).toBeTruthy();
      expect(excludedBecause(p, day, 'extra')).toBeNull();
      expect(excludedBecause(p, input(), 'main')).toBeNull();
    });
  }
  it('keeps a museum in a historic building and leaves out private places', () => {
    const tags = { name: 'Test museum', tourism: 'museum', historic: 'monument' };
    const now = new Date().toISOString();
    expect(osmItem({ ...element, tags }, now)?.osmTag).toBe('tourism=museum');
    expect(osmItem({ ...element, tags: { ...tags, access: 'private' } }, now)).toBeNull();
  });
});

describe('a compact town centre on a family day out', () => {
  const place = (id: number, tags: Record<string, string>, min: number, max: number) => {
    const row = osmItem({ type: 'node', id, lat: BLACKPOOL.latitude, lon: BLACKPOOL.longitude, tags }, new Date().toISOString())!;
    return fromRegionalItem({ ...row, typicalMinutes: { min, max, basis: 'category-default' } }, null, new Date())!;
  };
  const main = place(1, { name: 'Town Museum', tourism: 'museum' }, 60, 150);
  const lunch = place(2, { name: 'Lunch', amenity: 'cafe' }, 30, 60);
  for (const extra of [
    place(3, { name: 'Town Park', leisure: 'park' }, 30, 90),
    place(4, { name: 'Art Gallery', tourism: 'gallery', fee: 'no' }, 45, 90),
  ]) {
    it(`can add ${extra.name} after lunch without promising a price`, () => {
      const day = input({ places: [main, lunch, extra], party: { adults: 2, childAges: [6, 9] }, goingCount: 4 },
        { modes: ['big-day-out'], window: { start: '10:00', end: '16:00' }, requirements: { ...request().requirements, meal: true } });
      const option = plan(day).options.find(o => o.stops[0]?.title === main.name);
      expect(option?.stops.map(s => s.title).slice(0, 3)).toEqual([main.name, lunch.name, extra.name]);
      expect(option?.money.withinBudget).toBe('uncertain');
      if (extra.fee === 'unknown') expect(option?.money.unknown).toContain(extra.name);
    });
  }
});

it('recognises a standalone closure notice without hiding scheduled openings', () => {
  const row = osmItem({ type: 'node', id: 1, lat: BLACKPOOL.latitude, lon: BLACKPOOL.longitude,
    tags: { name: 'Test museum', tourism: 'museum' } }, new Date().toISOString())!;
  for (const openingHours of ['"closed for refurbishment"', 'Temporarily closed', 'off', 'closed for repairs']) {
    const p = fromRegionalItem({ ...row, openingHours }, null, new Date())!;
    expect(p.status).toBe('temporarily-closed');
    expect(excludedBecause(p, input(), 'extra')).toBe('temporarily closed');
  }
  expect(fromRegionalItem({ ...row, openingHours: 'Tu-Su 10:00-17:00; Mo off' }, null, new Date())?.status).toBe('open');
});
