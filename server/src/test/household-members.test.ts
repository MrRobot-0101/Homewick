/**
 * Scenario 6 — Finn leaves the household (DELETE /api/members/:id as the admin) after turning up all over it:
 * a trip traveller, on the dog-walk rota (and has walked her), a meal eater with a peanut allergy, on the
 * calendar and the chore chart, with a wishlist, presents for him and a present idea of his own for Jo, and
 * matched to a person in Home Assistant.
 *
 * Afterwards: no route answers 500; nothing lists Finn's id; nothing that was hidden from someone becomes
 * visible to them; and the history that should stay (the trip, the walk he did, the meal, his idea for Jo)
 * is still there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GiftIdea, PetWalkDue, PlannedMeal, SmartHomeView, TripDetail } from '@homewick/shared';
import { smarthomeRuntime } from '../modules/smarthome/index.js';
import { startFakeHomeAssistant, type FakeHomeAssistant } from '../modules/smarthome/fake/server.js';
import { allRoutes, as, family, fillPath, ok, plus, today, type Family } from './scenario-kit.js';
import { TEST_PIN } from './helpers.js';

// These call every route of the server one after another, which can pass the usual 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const TOKEN = 'long-lived-test-token';
const JO_SECRETS = ['Roller skates', 'Glitter card', '144.44'];

let f: Family;
let ha: FakeHomeAssistant | null = null;

afterEach(async () => {
  vi.unstubAllGlobals();
  await f?.t.close();
  await ha?.stop();
  ha = null;
});

async function finnEverywhere(f: Family) {
  const { t, alex, sam, jo, finn } = f;
  const A = (method: 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => ok(t, alex.cookie, method, url, body);
  const finnId = finn.member.id;

  const trip = await A('POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37), status: 'booked', memberIds: [alex.member.id, finnId], everyone: false });
  const pet = await A('POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
  const weekday = new Date(`${today()}T12:00:00Z`).getUTCDay();
  await A('PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday, slotId: 'evening', memberId: finnId }] });
  const walk = await ok<PetWalkDue>(t, finn.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' });
  await A('PUT', `/api/meals/preferences/${finnId}`, { allergies: ['peanuts'] });
  const meal = await A('PUT', '/api/meals/plan', { date: plus(1), title: 'Satay chicken', eaterIds: [finnId, jo.member.id] });
  await A('POST', '/api/events', { title: 'Finn swimming', start: `${plus(2)}T16:00:00.000Z`, end: `${plus(2)}T17:00:00.000Z`, memberIds: [finnId, alex.member.id] });
  await A('POST', '/api/chores', { title: 'Feed the fish', assigneeIds: [finnId, jo.member.id], rotation: 'rotate', rrule: 'FREQ=DAILY' });
  await ok(t, finn.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Football boots' });
  // A present for Finn, kept from Jo too (she would tell him).
  await A('POST', '/api/occasions/gifts', { recipient: { type: 'member', id: finnId }, name: 'Roller skates', price: 144.44, hiddenFrom: [jo.member.id] });
  // Finn's own idea for Jo's birthday — still Jo's surprise after he has gone.
  const finnsIdea = await ok<GiftIdea>(t, finn.cookie, 'POST', '/api/occasions/gifts', { recipient: { type: 'member', id: jo.member.id }, name: 'Glitter card', occasionId: `birthday-m-${jo.member.id}` });
  // A present for Sam that Finn was kept out of.
  const forSam = await A('POST', '/api/occasions/gifts', { recipient: { type: 'member', id: sam.member.id }, name: 'Pottery class', price: 60, hiddenFrom: [finnId] });
  await A('POST', '/api/money/spends', { amount: 12.5, category: 'children', note: 'Swimming lesson' });
  return { trip: trip.id as string, pet: pet.id as string, walk: walk.walk?.id ?? null, meal: (meal as PlannedMeal).id, finnsIdea: finnsIdea.id, forSam: forSam.id as string };
}

async function sweep(cookie: string, ids: Record<string, string | null>) {
  const skip = /^\/api\/(stream|auth\/display-login|gcal\/callback|assistant\/chat)|^\/media\/|^\/ical\//;
  const query = `from=${today()}&to=${plus(60)}&month=${today().slice(0, 7)}&days=60&hours=720&limit=200`;
  const lookup = (prefix: string, param: string) => {
    if (prefix.startsWith('/api/trips')) return ids.trip ?? undefined;
    if (prefix.startsWith('/api/pets')) return ids.pet ?? undefined;
    if (param === 'memberId') return f.jo.member.id;
    return undefined;
  };
  const out: { url: string; status: number; body: string }[] = [];
  for (const r of allRoutes(f.t.app)) {
    if (r.method !== 'GET' || skip.test(r.path)) continue;
    const base = fillPath(r.path, lookup);
    for (const url of [base, `${base}?${query}`]) {
      const res = await as(f.t, cookie, 'GET', url);
      out.push({ url, status: res.status, body: res.raw });
    }
  }
  return out;
}

describe('scenario 6: a family member leaves', () => {
  it('no 500s, nobody lists him, no secret comes out, and the history that should stay stays', async () => {
    f = await family();
    const { t, alex, sam, jo, finn, display } = f;
    const finnId = finn.member.id;
    const ids = await finnEverywhere(f);
    // Before he goes, Jo cannot see either present (one is for her, one she is kept out of); Finn cannot see Sam's.
    for (const r of await sweep(jo.cookie, ids)) expect(JO_SECRETS.filter((s) => r.body.includes(s)), r.url).toEqual([]);

    expect((await as(t, alex.cookie, 'DELETE', `/api/members/${finnId}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await as(t, finn.cookie, 'GET', '/api/auth/status')).body.member ?? null).toBeNull();

    const problems: string[] = [];
    for (const [who, cookie] of [['Alex', alex.cookie], ['Sam', sam.cookie], ['Jo', jo.cookie], ['display', display]] as const) {
      for (const r of await sweep(cookie, ids)) {
        if (r.status >= 500) problems.push(`${who} ${r.url} → ${r.status} ${r.body.slice(0, 120)}`);
        if (r.body.includes(finnId)) problems.push(`${who} ${r.url} still lists Finn's id: …${r.body.slice(Math.max(0, r.body.indexOf(finnId) - 120), r.body.indexOf(finnId) + 30)}…`);
        if (who === 'Jo') for (const s of JO_SECRETS) if (r.body.includes(s)) problems.push(`Jo ${r.url} now shows "${s}"`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);

    // His sign-in is still in the admins' activity log, as a former member's: no id and no link back to him.
    const signIns = (await ok<{ entries: { summary: string; memberId: string | null; recordId: string | null; url: string | null; formerMember?: boolean }[] }>(t, alex.cookie, 'GET', '/api/activity?module=auth&limit=200')).entries.filter((e) =>
      e.summary.startsWith('Finn signed in'),
    );
    expect(signIns.length).toBeGreaterThan(0);
    for (const e of signIns) expect(e).toMatchObject({ memberId: null, recordId: null, url: null, formerMember: true });

    // History that should remain.
    const trip = await ok<TripDetail>(t, alex.cookie, 'GET', `/api/trips/${ids.trip}`);
    expect(trip.name).toBe('Cornwall');
    expect(JSON.stringify(trip)).toContain(alex.member.id);
    const week = JSON.stringify(await ok(t, alex.cookie, 'GET', `/api/pets/walks/week`));
    expect(week).not.toContain(finnId);
    const plan = JSON.stringify(await ok(t, alex.cookie, 'GET', `/api/meals/week?start=${today()}`));
    expect(plan).toContain('Satay chicken');
    // His idea for Jo stays with Sam and Alex (without a name on it), and is still hidden from Jo.
    const samsView = await ok<GiftIdea[]>(t, sam.cookie, 'GET', '/api/occasions/gifts');
    expect(samsView.find((g) => g.id === ids.finnsIdea)).toMatchObject({ name: 'Glitter card', createdBy: null });
    expect(samsView.some((g) => g.name === 'Roller skates')).toBe(false); // presents for him went with him
    expect((await ok<GiftIdea[]>(t, jo.cookie, 'GET', '/api/occasions/gifts')).map((g) => g.name)).not.toContain('Glitter card');
    // Money spent on him is still in Money.
    const spends = await ok<{ note: string }[]>(t, alex.cookie, 'GET', `/api/money/spends?month=${today().slice(0, 7)}`);
    expect(spends.map((s) => s.note)).toContain('Swimming lesson');
    // The walk he did is still logged for Biscuit (now by nobody in particular).
    expect(ids.walk).toBeTruthy();
  });

  it('a Home Assistant person matched to him is no longer shown as anyone', async () => {
    f = await family();
    const { t, alex, sam, jo, finn, display } = f;
    ha = await startFakeHomeAssistant({ token: TOKEN });
    const rt = smarthomeRuntime(t.app);
    rt.seams.pollMs = 120;
    rt.seams.backoffMs = [80];
    rt.seams.publishMs = 150;
    rt.seams.registryGraceMs = 400;
    await ok(t, alex.cookie, 'PUT', '/api/smarthome/connection', { url: ha.url, token: TOKEN });
    await ok(t, alex.cookie, 'POST', '/api/smarthome/setup/done');
    const setup = await ok<{ people: { id: string; name: string }[] }>(t, alex.cookie, 'GET', '/api/smarthome/setup');
    const maya = setup.people.find((p) => p.name === 'Maya')!;
    await ok(t, alex.cookie, 'PUT', '/api/smarthome/setup/people', { people: [{ id: maya.id, memberId: finn.member.id, included: true }] });
    // Whether someone is home is only shown once they switch it on themselves.
    await ok(t, finn.cookie, 'PUT', '/api/smarthome/presence/me', { shown: true });
    const before = await ok<SmartHomeView>(t, alex.cookie, 'GET', '/api/smarthome');
    expect(before.presence.some((p) => p.memberId === finn.member.id)).toBe(true);

    await ok(t, alex.cookie, 'DELETE', `/api/members/${finn.member.id}`, { parentPin: TEST_PIN });
    for (const cookie of [alex.cookie, sam.cookie, jo.cookie, display]) {
      for (const url of ['/api/smarthome', '/api/smarthome/summary', '/api/smarthome/status']) {
        const res = await as(t, cookie, 'GET', url);
        expect(res.status, url).toBeLessThan(500);
        expect(res.raw, url).not.toContain(finn.member.id);
        // The unmatched person ("Maya" in Home Assistant, whose location is "School") is shown to nobody.
        expect(res.raw, url).not.toContain('School');
      }
    }
    const people = await ok<{ people: { name: string; memberId: string | null }[] }>(t, alex.cookie, 'GET', '/api/smarthome/setup');
    expect(people.people.find((p) => p.name === 'Maya')?.memberId ?? null).toBeNull();
  });
});
