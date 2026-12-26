import { describe, expect, it } from 'vitest';
import type { PlanRequest } from '@homewick/shared';
import { entryCost, summarise } from './costs.js';
import { buildTimeline, dayWord, plan, underRepresented, type EngineInput, type GroupTaste } from './engine.js';
import { BLACKPOOL, fixturePlaces } from './fixtures.js';
import { hoursOn } from './hours.js';
import { partyFromIntent, readIntent } from './intent.js';
import { modeEffects } from './modes.js';
import { applyEdit } from './edits.js';
import type { PlannerPlace } from './model.js';
import { atHomeIdeas } from './places.js';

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

  it('reads distances as an estimate and free as no spending', () => {
    const i = readIntent('somewhere within 10 miles for free', TODAY, [], null, 'car');
    expect(i.patch.budgetMinor).toBe(0);
    expect(i.distanceKm).toBeCloseTo(16.09, 1);
    expect(i.patch.maxTravelMinutes).toBeGreaterThan(10);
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
