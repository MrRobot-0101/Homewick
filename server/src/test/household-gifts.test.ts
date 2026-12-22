/**
 * Scenario 1 — a present stays a secret across every area.
 *
 * Alex plans Jo's 10th birthday: two present ideas with prices, one bought (logged in Money under
 * "Presents", receipt attached), a budget for Jo, and Sam quietly claims something off Jo's wishlist.
 * Jo, and the wall display everybody walks past, must learn nothing from ANY route: not a title, not a
 * price, not that a present exists, not a budget figure it could be worked out from. Sam sees it all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaItem, Attachment, CostItem, GiftIdea, OccasionGiftsView, OccasionView, Wishlist } from '@homewick/shared';
import '../modules/assistant/chat.js';
import { runTool, type ToolContext } from '../modules/assistant/tools.js';
import { withoutIdsOrTimes } from './helpers.js';
import { allRoutes, as, family, fillPath, ok, PDF, plus, today, noonOn, upload, type Family, type Person } from './scenario-kit.js';

/** Everything that would give the game away if Jo or the wall display saw it. */
// (The telescope itself is on Jo's own wishlist, so its title is hers to see; that someone is getting it is not.)
const SECRETS = ['Titanic', 'Bike helmet', 'Smyths', '87.65', '223.45', '135.8', 'lego-receipt', 'still to buy'];

/** Secret from Sam (an adult): his own Christmas present, its budget and the note kept from him. */
const SAM_SECRETS = ['Cashmere scarf', '149.99', '257.31', '107.32', 'PS5 is in the loft'];
/** For the grown-ups only: a Christmas note every child (and the wall) must never read. */
const ADULT_NOTES = ['Stocking fillers from Hamleys', 'PS5 is in the loft'];

/** The household search answers with the question it was asked; only what it found counts. */
const withoutEcho = (text: string): string => text.replace(/"q":"[^"]*"/g, '"q":""');
const leaks = (text: string, secrets: string[] = SECRETS): string[] => secrets.filter((s) => withoutEcho(text).includes(s));

let f: Family;
let ids: { gift: string; idea: string; claimed: string; attachment: string; occasion: string; wish: string; scarf: string; deleted: string };

beforeEach(async () => {
  f = await family({ joBirthdayInDays: 7 });
  const { t, alex, sam, jo } = f;
  const occasion = `birthday-m-${jo.member.id}`;
  const forJo = { type: 'member', id: jo.member.id };

  // Jo's own wishlist (Jo may of course see her own list and its items).
  const wish = await ok<{ id: string }>(t, jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Telescope', price: 60 });

  const gift = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', {
    recipient: forJo,
    name: 'Lego Titanic',
    price: 87.65,
    shop: 'Smyths',
    occasionId: occasion,
  });
  const idea = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: forJo, name: 'Bike helmet', price: 30, occasionId: occasion });
  await ok(t, alex.cookie, 'PUT', `/api/occasions/${occasion}/budget`, { recipient: forJo, amount: 223.45 });
  await ok(t, alex.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' });
  // Money: the purchase logged against the built-in "gifts" category.
  await ok(t, alex.cookie, 'POST', '/api/money/spends', { amount: 87.65, category: 'gifts', note: 'Lego Titanic from Smyths' });
  const files = await upload(t, alex.cookie, 'occasions.gift', gift.id, { name: 'lego-receipt.pdf', type: 'application/pdf', data: PDF });
  expect(files.status, JSON.stringify(files.body)).toBe(200);
  // Sam claims the telescope from Jo's wishlist.
  const claimed = await ok<GiftIdea>(t, sam.cookie, 'POST', `/api/occasions/wishlists/items/${wish.id}/claim`, { occasionId: occasion });

  // Christmas: Alex buys Sam (a grown-up) a scarf and budgets for Sam's presents; two notes for the grown-ups,
  // one of them kept from Sam as well. A present idea is deleted (so it sits in Recently deleted).
  const scarf = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: { type: 'member', id: sam.member.id }, name: 'Cashmere scarf', price: 149.99, occasionId: 'christmas', status: 'bought' });
  await ok(t, alex.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: { type: 'member', id: sam.member.id }, amount: 257.31 });
  await ok(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Stocking fillers from Hamleys' });
  await ok(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Sam’s PS5 is in the loft', visibility: 'adults-except', aboutIds: [sam.member.id] });
  await ok(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Carols on the green at six', visibility: 'everyone' });
  const doomed = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: forJo, name: 'Titanic poster', price: 12.5, occasionId: occasion });
  await ok(t, alex.cookie, 'DELETE', `/api/occasions/gifts/${doomed.id}`);

  // The reminder run on the day it is a week to go ("presents still to buy").
  await t.app.registry.sendDueReminders(noonOn(today()));

  ids = { gift: gift.id, idea: idea.id, claimed: claimed.id, attachment: (files.body as Attachment[])[0].id, occasion, wish: wish.id, scarf: scarf.id, deleted: doomed.id };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await f.t.close();
});

const ctxFor = (who: Person | null, role: 'admin' | 'adult' | 'child' | 'display', cookie: string): ToolContext => ({
  app: f.t.app,
  inject: async (opts) => {
    const res = await f.t.app.inject(opts);
    return { statusCode: res.statusCode, body: res.body };
  },
  headers: { cookie },
  memberId: who?.member.id ?? null,
  role,
  tz: 'Europe/London',
  timeFormat: '24h',
  today: today(),
  cache: new Map(),
} as ToolContext);

/** Every GET route in the app, with ids filled in from this household, as `cookie` sees it. */
async function sweepReads(
  cookie: string,
  secrets: string[] = SECRETS,
  opts: { occasion?: string; q?: string; gift?: string; member?: string } = {},
): Promise<{ url: string; status: number; leaked: string[] }[]> {
  const month = today().slice(0, 7);
  const gift = opts.gift ?? ids.gift;
  const query = `from=${today()}&to=${plus(60)}&q=${opts.q ?? 'Titanic'}&month=${month}&hours=720&days=60&limit=200&ownerType=occasions.gift&ownerId=${gift}&scope=household`;
  const byParam: Record<string, string> = { memberId: opts.member ?? f.jo.member.id, id: opts.occasion ?? ids.occasion };
  const lookup = (prefix: string, param: string): string | undefined => {
    if (prefix.startsWith('/api/occasions/gifts')) return gift;
    if (prefix.startsWith('/api/occasions/wishlists/items')) return ids.wish;
    if (prefix.startsWith('/api/attachments')) return ids.attachment;
    if (prefix.startsWith('/api/members')) return f.jo.member.id;
    return byParam[param];
  };
  const skip = /^\/api\/(stream|auth\/display-login|gcal\/callback|assistant\/chat)|^\/media\/|^\/ical\//;
  const out: { url: string; status: number; leaked: string[] }[] = [];
  for (const r of allRoutes(f.t.app)) {
    if (r.method !== 'GET' || skip.test(r.path)) continue;
    const base = fillPath(r.path, lookup);
    for (const url of [base, `${base}?${query}`]) {
      const res = await as(f.t, cookie, 'GET', url);
      out.push({ url, status: res.status, leaked: leaks(res.raw, secrets) });
    }
  }
  return out;
}

describe('scenario 1: a present for Jo stays secret everywhere', () => {
  it('Sam (the other grown-up) sees the present, the budget, the receipt, the spend and the nudge', async () => {
    const { t, sam } = f;
    const gifts = await ok<GiftIdea[]>(t, sam.cookie, 'GET', '/api/occasions/gifts');
    expect(gifts.map((g) => g.name).sort()).toEqual(['Bike helmet', 'Lego Titanic', 'Telescope']);
    expect(gifts.find((g) => g.name === 'Lego Titanic')).toMatchObject({ price: 87.65, status: 'bought', shop: 'Smyths' });

    const view = await ok<OccasionGiftsView>(t, sam.cookie, 'GET', `/api/occasions/${ids.occasion}/gifts`);
    const jo = JSON.stringify(view);
    expect(jo).toContain('223.45');
    expect(jo).toContain('Lego Titanic');

    const files = await ok<Attachment[]>(t, sam.cookie, 'GET', `/api/attachments?ownerType=occasions.gift&ownerId=${ids.gift}`);
    expect(files.map((a) => a.name)).toEqual(['lego-receipt.pdf']);

    const costs = await ok<CostItem[]>(t, sam.cookie, 'GET', '/api/costs');
    const allowance = costs.find((c) => c.module === 'occasions');
    // The allowance is what is LEFT of the budget (223.45 − 87.65), so Money does not count the Lego twice.
    expect(allowance).toMatchObject({ kind: 'allowance', category: 'gifts', amount: 135.8 });

    // Money: Alex logged the spend, so Alex sees its details; to Sam, a gift spend someone else logged is only part
    // of the totals (decision 3: no recipient, item or price of someone else's present spending).
    const own = await ok<{ note: string }[]>(t, f.alex.cookie, 'GET', `/api/money/spends?month=${today().slice(0, 7)}`);
    expect(own.map((s) => s.note)).toContain('Lego Titanic from Smyths');
    const spends = await ok<{ note: string }[]>(t, sam.cookie, 'GET', `/api/money/spends?month=${today().slice(0, 7)}`);
    expect(JSON.stringify(spends)).not.toContain('Smyths');

    const agenda = await ok<AgendaItem[]>(t, sam.cookie, 'GET', `/api/agenda?from=${today()}&to=${plus(30)}`);
    expect(agenda.some((a) => /still to buy for Jo/.test(a.title))).toBe(true);

    const inbox = JSON.stringify(await ok(t, f.alex.cookie, 'GET', '/api/notifications?limit=100'));
    expect(inbox).toContain('still to buy for Jo');
  });

  it('Jo: no route at all mentions the presents, their prices, the budget or the receipt', async () => {
    const results = [
      ...(await sweepReads(f.jo.cookie, [...SECRETS, ...ADULT_NOTES])),
      // And again from Christmas's side, searching for the grown-ups' notes.
      ...(await sweepReads(f.jo.cookie, [...SECRETS, ...ADULT_NOTES], { occasion: 'christmas', q: 'loft' })),
    ];
    const leaked = results.filter((r) => r.leaked.length);
    expect(leaked, JSON.stringify(leaked, null, 1)).toEqual([]);
    // The sweep must really have reached the important places.
    expect(results.filter((r) => r.status === 200).length).toBeGreaterThan(80);
    const reached = (url: string) => results.some((r) => r.url.startsWith(url) && r.status === 200);
    for (const url of ['/api/agenda', '/api/occasions', `/api/occasions/${ids.occasion}`, '/api/occasions/christmas', '/api/occasions/gifts', '/api/occasions/wishlists', '/api/occasions/search', '/api/notifications', '/api/events', '/api/search', '/api/activity', '/api/trash']) {
      expect(reached(url), url).toBe(true);
    }
    // Christmas's note for everyone does reach her: the sweep would see it if notes were being dropped wholesale.
    expect(JSON.stringify(await ok(f.t, f.jo.cookie, 'GET', '/api/occasions/christmas'))).toContain('Carols on the green');
  });

  it('Jo: grown-up and gift-only routes refuse in exactly the way they refuse for a present that does not exist', async () => {
    const { t, jo } = f;
    for (const url of ['/api/costs', '/api/money/summary', '/api/money/budget', '/api/money/forecast', `/api/money/spends?month=${today().slice(0, 7)}`]) {
      expect((await as(t, jo.cookie, 'GET', url)).status, url).toBe(403);
    }
    // Her own birthday: no progress figures, nothing to count.
    const mine = await ok<OccasionView>(t, jo.cookie, 'GET', `/api/occasions/${ids.occasion}`);
    expect(mine.gifts).toBeNull();
    const birthdayGifts = await as<OccasionGiftsView>(t, jo.cookie, 'GET', `/api/occasions/${ids.occasion}/gifts`);
    expect(leaks(birthdayGifts.raw)).toEqual([]);

    // Poking at the present's id answers exactly as for an id that never existed.
    const same = async (method: 'PATCH' | 'DELETE' | 'GET', real: string, fake: string, body?: unknown) => {
      const a = await as(t, jo.cookie, method, real, body);
      const b = await as(t, jo.cookie, method, fake, body);
      expect({ status: a.status, body: a.body }, `${method} ${real}`).toEqual({ status: b.status, body: b.body });
      expect(a.status).toBeGreaterThanOrEqual(400);
    };
    await same('PATCH', `/api/occasions/gifts/${ids.gift}`, '/api/occasions/gifts/nope0000', { notes: 'x' });
    await same('DELETE', `/api/occasions/gifts/${ids.claimed}`, '/api/occasions/gifts/nope0000');
    await same('GET', `/api/attachments?ownerType=occasions.gift&ownerId=${ids.gift}`, '/api/attachments?ownerType=occasions.gift&ownerId=nope0000');
    const file = await as(t, jo.cookie, 'GET', `/api/attachments/${ids.attachment}/file`);
    expect(file.status).toBe(404);
    expect(await ok(t, jo.cookie, 'GET', '/api/attachments/counts?ownerType=occasions.gift')).toEqual({});

    // Her wishlist: the telescope is still on it, with no sign anyone is getting it.
    const lists = await ok<Wishlist[]>(t, jo.cookie, 'GET', `/api/occasions/wishlists/${jo.member.id}`).catch(async () => [await ok<Wishlist>(t, jo.cookie, 'GET', `/api/occasions/wishlists/${jo.member.id}`)]);
    const items = (Array.isArray(lists) ? lists : [lists]).flatMap((l: Wishlist) => l.items);
    expect(items.find((i) => i.id === ids.wish)?.claims).toEqual([]);

    // Nothing in her notifications, nothing waiting for her phone to schedule.
    expect(leaks(JSON.stringify(await ok(t, jo.cookie, 'GET', '/api/notifications?limit=100')))).toEqual([]);
    expect(leaks(JSON.stringify(await ok(t, jo.cookie, 'GET', '/api/notifications/upcoming?hours=720')))).toEqual([]);
  });

  it('Jo: Ember (which reads through the same routes as Jo) has nothing to give away', async () => {
    const ctx = ctxFor(f.jo, 'child', f.jo.cookie);
    for (const [name, input] of [
      ['get_gift_ideas', {}],
      ['get_gift_ideas', { recipient: 'Jo' }],
      ['get_occasions', {}],
      ['get_coming_up', { days: 30 }],
      ['get_money', {}],
    ] as const) {
      const out = await runTool(name, input as Record<string, unknown>, ctx);
      expect(leaks(out.content), `${name}: ${out.content}`).toEqual([]);
    }
  });

  it('the wall display: nothing about the presents on any route, and no writes to them', async () => {
    const results = [...(await sweepReads(f.display, [...SECRETS, ...ADULT_NOTES])), ...(await sweepReads(f.display, [...SECRETS, ...ADULT_NOTES], { occasion: 'christmas', q: 'loft' }))];
    const leaked = results.filter((r) => r.leaked.length);
    expect(leaked, JSON.stringify(leaked, null, 1)).toEqual([]);
    for (const url of ['/api/agenda', '/api/occasions']) expect(results.some((r) => r.url.startsWith(url) && r.status === 200), url).toBe(true);
    expect((await as(f.t, f.display, 'PATCH', `/api/occasions/gifts/${ids.gift}`, { status: 'given' })).status).toBe(403);
    const ctx = ctxFor(null, 'display', f.display);
    for (const name of ['get_gift_ideas', 'get_occasions', 'get_coming_up']) {
      const out = await runTool(name, {}, ctx);
      expect(leaks(out.content), `${name}: ${out.content}`).toEqual([]);
    }
  });

  it('Finn (another child) gets no prices and no budget, and cannot see the grown-ups’ money', async () => {
    const { t, finn } = f;
    const gifts = await ok<GiftIdea[]>(t, finn.cookie, 'GET', '/api/occasions/gifts');
    expect(gifts.every((g) => g.price === null)).toBe(true);
    const view = await as(t, finn.cookie, 'GET', `/api/occasions/${ids.occasion}/gifts`);
    for (const figure of ['87.65', '223.45', '135.8']) expect(view.raw).not.toContain(figure);
    expect((await as(t, finn.cookie, 'GET', '/api/costs')).status).toBe(403);
    expect((await as(t, finn.cookie, 'PUT', `/api/occasions/${ids.occasion}/budget`, { recipient: { type: 'member', id: f.jo.member.id }, amount: 1 })).status).toBe(403);
  });

  it('Finn: no route, search, activity line or deleted item gives away a price, a budget, a grown-ups’ note or Sam’s present', async () => {
    // Finn may know what Jo is getting (it is not kept from him: the family's sharing model, kept as it was), but
    // never what it costs or the budget; never the grown-ups' notes; and never anything about Sam's own present
    // (core shows children nothing that is kept from anyone).
    const secrets = ['87.65', '223.45', '135.8', ...ADULT_NOTES, ...SAM_SECRETS];
    const results = [
      ...(await sweepReads(f.finn.cookie, secrets)),
      ...(await sweepReads(f.finn.cookie, secrets, { occasion: 'christmas', q: 'Cashmere', gift: ids.scarf, member: f.sam.member.id })),
    ];
    const leaked = results.filter((r) => r.leaked.length);
    expect(leaked, JSON.stringify(leaked, null, 1)).toEqual([]);
    for (const url of ['/api/search', '/api/activity', '/api/trash']) expect(results.some((r) => r.url.startsWith(url) && r.status === 200), url).toBe(true);
  });
});

describe('scenario 1b: Sam’s own Christmas present, and notes kept from him', () => {
  it('Sam: no route, search, activity line or deleted item mentions his present, its budget or the note kept from him', async () => {
    const results = [
      ...(await sweepReads(f.sam.cookie, SAM_SECRETS, { occasion: 'christmas', q: 'Cashmere', gift: ids.scarf, member: f.sam.member.id })),
      ...(await sweepReads(f.sam.cookie, SAM_SECRETS, { occasion: 'christmas', q: 'loft', gift: ids.scarf, member: f.sam.member.id })),
    ];
    const leaked = results.filter((r) => r.leaked.length);
    expect(leaked, JSON.stringify(leaked, null, 1)).toEqual([]);
    for (const url of ['/api/search', '/api/activity', '/api/trash', '/api/occasions/christmas']) expect(results.some((r) => r.url.startsWith(url) && r.status === 200), url).toBe(true);
    // But the grown-ups' note that is not about him is there for him, and Ember has nothing either.
    expect(JSON.stringify(await ok(f.t, f.sam.cookie, 'GET', '/api/occasions/christmas/notes'))).toContain('Stocking fillers');
    const ctx = ctxFor(f.sam, 'adult', f.sam.cookie);
    for (const [name, input] of [['get_gift_ideas', {}], ['get_gift_ideas', { recipient: 'Sam' }], ['get_occasions', {}], ['get_coming_up', { days: 30 }], ['get_money', {}]] as const) {
      const out = await runTool(name, input as Record<string, unknown>, ctx);
      expect(leaks(out.content, SAM_SECRETS), `${name}: ${out.content}`).toEqual([]);
    }
  });

  it('Alex sees all of it: the present, the note kept from Sam, the deleted idea in Recently deleted and the activity', async () => {
    const { t, alex } = f;
    const notes = JSON.stringify(await ok(t, alex.cookie, 'GET', '/api/occasions/christmas/notes'));
    expect(notes).toContain('PS5 is in the loft');
    expect(notes).toContain('Stocking fillers');
    const gifts = await ok<GiftIdea[]>(t, alex.cookie, 'GET', '/api/occasions/gifts');
    expect(gifts.map((g) => g.name)).toContain('Cashmere scarf');
    expect(JSON.stringify(await ok(t, alex.cookie, 'GET', '/api/trash'))).toContain('Titanic poster');
    const entries = (await ok<{ entries: { module: string }[] }>(t, alex.cookie, 'GET', '/api/activity?limit=200')).entries;
    const activity = JSON.stringify(entries.filter((e) => e.module === 'occasions'));
    expect(activity).toContain('added a note to Christmas');
    // Activity lines never carry a present's name, a price or a note's text, even for those who may see them.
    for (const s of ['Cashmere', '149.99', 'Titanic', '87.65', 'PS5', 'Hamleys']) expect(withoutIdsOrTimes(activity), s).not.toContain(s);
    // Jo cannot see the deleted idea for her, and Sam can (it is not kept from him).
    expect(JSON.stringify(await ok(t, f.jo.cookie, 'GET', '/api/trash'))).not.toContain('Titanic');
    expect(JSON.stringify(await ok(t, f.sam.cookie, 'GET', '/api/trash'))).toContain('Titanic poster');
  });
});
