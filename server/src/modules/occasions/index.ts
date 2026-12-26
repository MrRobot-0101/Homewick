import type { FastifyInstance } from 'fastify';
import type { AgendaItem, CostItem, ID, IsoDate, OccasionSearchResult, SearchHit } from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import { registerArchive, type ArchiveStore } from './archive.js';
import { BUCKET_FILES, registerBucket, type BucketStore } from './bucket.js';
import { shortDate, yearOf } from './dates.js';
import { registerDateNights, type DateIdeaStore } from './datenights.js';
import { createGiftStore, GIFT_FILES, type GiftRow, type GiftStore } from './gifts.js';
import { createNoteStore, registerNoteRoutes, type NoteStore } from './notes.js';
import { createOccasionStore, registerOccasionRoutes, type OccasionStore } from './occasions.js';
import { giftVisibility, setUpPlatform } from './platform.js';
import { createSettings } from './settings.js';
import { initState, jsonStrings, memberViewer, migrations, todayFor, toViewer, type Viewer } from './state.js';
import { registerWishlists, type WishlistStore } from './wishlists.js';

export { wirePlatform } from './platform.js';

/** How long before an occasion the "presents still to buy" nudge appears. */
export const TO_BUY_WINDOW_DAYS = 14;
const TO_BUY_REMINDERS = [14, 7, 3];
/** How far ahead an occasion's budget counts as an expected cost. */
const COST_HORIZON_DAYS = 366;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What is coming up, for Today, the wall display, Ember and the reminder job.
 *
 *  - every occasion in the range: visible to everyone, with the family's reminder lead times;
 *  - "N presents still to buy for X", from two weeks before: adults only (so never a wall display),
 *    and hidden from X and from anyone any of those ideas is hidden from;
 *  - bucket-list things with a date to aim for.
 */
function agenda(app: FastifyInstance, occasions: OccasionStore, gifts: GiftStore, bucket: BucketStore, from: IsoDate, to: IsoDate): AgendaItem[] {
  const today = todayFor(app);
  const out: AgendaItem[] = [];
  const people = occasions.people();
  const all = occasions.all({ people });

  for (const o of all) {
    const days: IsoDate[] = [];
    if (o.repeat === 'once') days.push(o.date);
    else for (let year = yearOf(from); year <= yearOf(to); year++) days.push(occasions.dateIn(o, year));
    // A wedding in 2028 has no anniversary in 2027: with a known year, nothing comes before the date itself.
    const firstDay = o.repeat === 'yearly' && o.yearKnown && o.dateRule === 'fixed' ? o.date : null;
    for (const date of days) {
      if (date < from || date > to) continue;
      if (firstDay && date < firstDay) continue;
      // The age or "12 years" belongs to the next date only; another year's would need its own sum.
      const detail = date === o.nextDate ? o.yearsLabel : null;
      out.push({
        id: `occasion:${o.id}:${yearOf(date)}`,
        module: 'occasions',
        date,
        endDate: null,
        time: null,
        title: o.title,
        detail,
        icon: o.icon,
        url: `/occasions/o/${o.id}`,
        memberIds: [],
        adultOnly: false,
        hiddenFrom: [],
        remindDaysBefore: o.remindDaysBefore,
        notifyKind: 'occasion',
        // A household member's birthday is on the family calendar already: screens show it once.
        onCalendar: o.kind === 'birthday' && o.id.startsWith('birthday-m-'),
      });
    }
  }

  // Presents still to buy. Built from every present on purpose: the item carries its own `hiddenFrom`,
  // and core never shows it to those members or to a wall display.
  const { rows, members, persons } = gifts.read(people);
  const children = gifts.childIds();
  const adults = new Set(
    app
      .listMembers()
      .filter((m) => m.role !== 'child')
      .map((m) => m.id),
  );
  for (const o of all) {
    if (o.nextDate === null || o.daysUntil === null || o.daysUntil > TO_BUY_WINDOW_DAYS) continue;
    if (o.nextDate < from || o.nextDate > to) continue;
    const ideas = gifts.inCycle(rows, o).filter((r) => r.status === 'idea');
    const byRecipient = new Map<string, GiftRow[]>();
    for (const r of ideas) {
      const key = `${r.recipient_type}:${r.recipient_id}`;
      const list = byRecipient.get(key);
      if (list) list.push(r);
      else byRecipient.set(key, [r]);
    }
    // Each grown-up is told about the ideas they can see, so one kept from them changes nothing for them.
    const audiences: { key: string; list: GiftRow[]; to: Set<ID> }[] = [];
    for (const [key, all] of byRecipient) {
      const seen = new Map<string, { key: string; list: GiftRow[]; to: Set<ID> }>();
      for (const id of adults) {
        const list = all.filter((r) => gifts.canSee(r, toViewer({ role: 'adult', memberId: id })));
        if (!list.length) continue;
        const ids = list.map((r) => r.id).join();
        const found = seen.get(ids);
        if (found) found.to.add(id);
        else seen.set(ids, { key, list, to: new Set([id]) });
      }
      audiences.push(...seen.values());
    }
    for (const { key, list, to } of audiences) {
      const first = list[0];
      const name = (first.recipient_type === 'person' ? persons : members).get(first.recipient_id)?.name;
      if (!name) continue;
      const hidden = new Set<ID>([...adults].filter((id) => !to.has(id)));
      if (first.recipient_type === 'member') hidden.add(first.recipient_id);
      for (const r of list) {
        for (const id of jsonStrings(r.hidden_from)) hidden.add(id);
        if (r.hide_from_children === 1) for (const id of children) hidden.add(id);
      }
      // When every idea already has a grown-up down to buy it, only they need the nudge.
      const buyers = [...new Set(list.map((r) => r.buyer_id))];
      const named = buyers.every((b): b is ID => b !== null && adults.has(b)) ? (buyers as ID[]) : [];
      out.push({
        id: `to-buy:${o.id}:${yearOf(o.nextDate)}:${key}`,
        module: 'occasions',
        date: o.nextDate,
        endDate: null,
        time: null,
        title: `${plural(list.length, 'present', 'presents')} still to buy for ${name}`,
        detail: `${o.title} · ${shortDate(o.nextDate)}`,
        icon: '🎁',
        url: `/occasions/o/${o.id}`,
        memberIds: named,
        adultOnly: true,
        hiddenFrom: [...hidden],
        remindDaysBefore: TO_BUY_REMINDERS,
        notifyKind: 'occasion',
      });
    }
  }

  const adultIds = [...adults];
  for (const b of bucket.list({ role: 'display', memberId: null, isAdult: false, isChild: false, isDisplay: true })) {
    if (b.doneOn !== null || b.targetDate === null || b.targetDate < from || b.targetDate > to || b.targetDate < today) continue;
    out.push({
      id: `bucket:${b.id}`,
      module: 'occasions',
      date: b.targetDate,
      endDate: null,
      time: null,
      title: b.title,
      detail: b.targetConfirmed ? 'From the family bucket list' : 'From the family bucket list · date not agreed yet',
      icon: '⭐',
      url: '/occasions/bucket',
      // A date a child picked reminds the grown-ups only, until one of them agrees it.
      memberIds: b.targetConfirmed ? [] : adultIds,
      adultOnly: false,
      hiddenFrom: [],
      remindDaysBefore: [7, 1],
      notifyKind: 'occasion',
    });
  }
  return out;
}

/**
 * One expected cost per upcoming occasion that has a budget — never individual presents.
 * It is an allowance (a limit the family set themselves), and the figure is what is LEFT of it: the
 * budget less what has already been bought, so Money does not count the presents twice.
 * The household's costs are shown to every adult, so each grown-up's figure counts only the presents they
 * may see, as the occasion's own page does (`GiftStore.allowanceLeft` and `privateAllowances`).
 */
/**
 * Whether the private budget lines (below) go to the household costs. ON: Money (`reachOf` in
 * `modules/money/engine.ts`) and core's `costsFor` behind /api/costs both leave a plan or allowance out ALTOGETHER
 * for the people in its `privateTo.hiddenFrom`, and pool only money actually committed under a neutral "Private
 * spending" line for them. The grown-ups in `memberIds` see it on its own line; every other grown-up is in
 * `hiddenFrom` (the people the budget buys presents for, and anyone a present bought from it is kept from).
 */
export const REPORT_PRIVATE_BUDGETS = true;

function costs(app: FastifyInstance, occasions: OccasionStore, gifts: GiftStore, opts: { privateLines: boolean } = { privateLines: REPORT_PRIVATE_BUDGETS }): CostItem[] {
  const out: CostItem[] = [];
  const people = occasions.people();
  const reading = gifts.read(people);
  for (const o of occasions.all({ people })) {
    if (o.nextDate === null || o.daysUntil === null || o.daysUntil > COST_HORIZON_DAYS) continue;
    const line = (id: string, amount: number): CostItem => ({
      id,
      module: 'occasions',
      label: `Presents — ${o.title}`,
      category: 'gifts',
      amount,
      frequency: 'one-off',
      nextDue: o.nextDate,
      endsOn: null,
      url: `/occasions/o/${o.id}`,
      estimated: false,
      kind: 'allowance',
    });
    const amount = gifts.allowanceLeft(o, reading);
    if (amount !== null && amount > 0) out.push(line(`budget:${o.id}:${yearOf(o.nextDate!)}`, amount));
    // The rest: lines not every grown-up gets alike (an adult's own presents, an anniversary's pot, a figure some
    // presents are kept from some of them). Each carries `privateTo`, so Money can count it for the grown-ups it is
    // for and show it to nobody else; the people in `hiddenFrom` must never have it counted at all, not even
    // inside a total. A line with no key is the shared one as some grown-ups get it, under the same id.
    if (!opts.privateLines) continue;
    for (const p of gifts.privateAllowances(o, reading)) {
      const id = `budget:${o.id}:${yearOf(o.nextDate!)}${p.key ? `:${p.key}` : ''}`;
      out.push({ ...line(id, p.amount), privateTo: { memberIds: p.memberIds, hiddenFrom: p.hiddenFrom } });
    }
  }
  return out;
}

/** May this signed-in grown-up see an occasions cost line that is kept private? */
export function mayKnowCost(c: Pick<CostItem, 'privateTo'>, memberId: ID | null): boolean {
  if (!c.privateTo) return true;
  if (!memberId || (c.privateTo.hiddenFrom ?? []).includes(memberId)) return false;
  const only = c.privateTo.memberIds ?? [];
  return only.length > 0 && only.includes(memberId);
}

/**
 * Search, for /api/occasions/search (the area's own) and the household search (titles and names only, never
 * notes; each hit carries the Visibility of its record so core can check it again).
 */
function searchFor(
  app: FastifyInstance,
  stores: { occasions: OccasionStore; gifts: GiftStore; wishlists: WishlistStore; bucket: BucketStore; dates: DateIdeaStore; notes: NoteStore },
  needle: string,
  viewer: Viewer,
  opts: { notes: boolean },
): (OccasionSearchResult & { visibility: { adultOnly?: boolean; hiddenFrom?: ID[] }; date?: IsoDate | null })[] {
  const { occasions, gifts, wishlists, bucket, dates, notes } = stores;
  const hit = (...texts: (string | null | undefined)[]) => texts.some((t) => t && t.toLowerCase().includes(needle));
  const out: (OccasionSearchResult & { visibility: { adultOnly?: boolean; hiddenFrom?: ID[] }; date?: IsoDate | null })[] = [];
  const all = occasions.all({ includePast: true });
  const titles = new Map(all.map((o) => [o.id, o.title]));
  const memberNames = new Map(app.listMembers().map((m) => [m.id, m.name]));

  for (const o of all) {
    // Notes only ever for the area's own search, and only the ones this viewer may read.
    const noteText = opts.notes ? notes.visible(o, viewer).map((n) => n.text) : [];
    if (hit(o.title, ...noteText)) out.push({ type: 'occasion', id: o.id, title: o.title, detail: o.nextDate ? shortDate(o.nextDate) : 'Been and gone', url: `/occasions/o/${o.id}`, visibility: {}, date: o.nextDate });
  }
  if (!viewer.isDisplay) {
    for (const p of occasions.people()) {
      if (hit(p.name, p.relationship, opts.notes ? p.notes : null)) out.push({ type: 'person', id: p.id, title: p.name, detail: p.relationship, url: '/occasions/gifts', visibility: {} });
    }
  }
  // Presents: only ever the ones this viewer may see, and each hidden from everyone it is kept from.
  for (const g of gifts.visible(viewer)) {
    if (!hit(g.name, opts.notes ? g.notes : null, g.shop)) continue;
    const who = gifts.recipientName({ type: g.recipient_type === 'person' ? 'person' : 'member', id: g.recipient_id }) ?? 'someone';
    const occasion = g.occasion_id ? titles.get(g.occasion_id) : null;
    out.push({ type: 'gift', id: g.id, title: g.name, detail: `For ${who}${occasion ? ` · ${occasion}` : ''}`, url: g.occasion_id ? `/occasions/o/${g.occasion_id}` : '/occasions/gifts', visibility: giftVisibility(g) });
  }
  if (!viewer.isDisplay) {
    for (const list of wishlists.lists(viewer)) {
      for (const item of list.items) {
        if (!hit(item.title, opts.notes ? item.notes : null)) continue;
        const whose = list.memberId === viewer.memberId ? 'your' : `${memberNames.get(list.memberId) ?? 'a'}’s`;
        out.push({ type: 'wishlist', id: item.id, title: item.title, detail: `On ${whose} wishlist`, url: `/occasions/wishlists?who=${list.memberId}`, visibility: {} });
      }
    }
  }
  for (const b of bucket.list(viewer)) {
    if (hit(b.title, opts.notes ? b.notes : null, opts.notes ? b.doneNotes : null)) out.push({ type: 'bucket', id: b.id, title: b.title, detail: b.doneOn ? 'Bucket list · done' : 'Bucket list', url: '/occasions/bucket', visibility: {}, date: b.targetDate });
  }
  if (viewer.isAdult) {
    for (const d of dates.ideas()) {
      if (hit(d.title, opts.notes ? d.notes : null)) out.push({ type: 'date-idea', id: d.id, title: d.title, detail: d.setting === 'home' ? 'Date idea · at home' : 'Date idea · going out', url: '/occasions/dates', visibility: { adultOnly: true } });
    }
  }
  return out;
}

function registerSearch(app: FastifyInstance, stores: Parameters<typeof searchFor>[1]): (q: string, who: { role: Viewer['role']; memberId: ID | null }) => SearchHit[] {
  app.get('/api/occasions/search', async (req): Promise<OccasionSearchResult[]> => {
    const viewer = memberViewer(req);
    const needle = ((req.query as { q?: string }).q ?? '').trim().toLowerCase();
    if (needle.length < 2) return [];
    return searchFor(app, stores, needle, viewer, { notes: true })
      .slice(0, 40)
      .map(({ type, id, title, detail, url }) => ({ type, id, title, detail, url }));
  });
  // The household search: no notes at all (they may hold the surprise), titles and names only.
  return (q, who) => {
    const viewer = toViewer(who);
    const needle = q.trim().toLowerCase();
    if (needle.length < 2 || viewer.isDisplay || !viewer.memberId) return [];
    return searchFor(app, stores, needle, viewer, { notes: false }).map((h) => ({
      module: 'occasions',
      type: h.type,
      id: h.id,
      title: h.title,
      subtitle: h.detail,
      url: h.url,
      date: h.date ?? null,
      ...h.visibility,
    }));
  };
}

const stores = new WeakMap<FastifyInstance, { gifts: GiftStore; archive: ArchiveStore; occasions: OccasionStore }>();

/** Every occasions cost line, private budget lines included (what `REPORT_PRIVATE_BUDGETS` would send). For tests and Money's builders. */
export function occasionCostLines(app: FastifyInstance): CostItem[] {
  const s = stores.get(app);
  if (!s) throw new Error('occasions module is not registered on this app');
  return costs(app, s.occasions, s.gifts, { privateLines: true });
}

/** Tidy up after members who have gone (and note what is kept for them). Runs every few hours; tests call it directly. Returns how many rows went. */
export function tidyOccasions(app: FastifyInstance): number {
  const s = stores.get(app);
  if (!s) throw new Error('occasions module is not registered on this app');
  const removed = s.gifts.tidy();
  s.archive.settle();
  return removed;
}

/**
 * Family occasions and wishlists: birthdays, anniversaries, Christmas and anything else with a date;
 * gift ideas, budgets and what has been bought; everyone's wishlist; date nights matched to free
 * evenings; and the family bucket list. Topic: `occasions`.
 *
 * The rule that matters most: nobody is ever told anything about a present that is for them.
 * It is enforced in one place — `canSee()` in gifts.ts — and every route reads presents through it.
 * Notes on occasions have their own rule, in notes.ts.
 */
const mod: HomewickModule = {
  name: 'occasions',
  migrations,
  register(app) {
    initState(app);
    const settings = createSettings(app);
    const occasions = createOccasionStore(app);
    const notes = createNoteStore(app);
    const gifts = createGiftStore(app, occasions, notes, settings);
    const occasionRoutes = registerOccasionRoutes(app, {
      store: occasions,
      view: gifts.view,
      viewAll: gifts.viewAll,
      onOccasionDeleted: gifts.forgetOccasion,
      onOccasionYearChanged: gifts.moveYear,
      onPersonDeleted: gifts.forgetPerson,
      notes,
      snapshotLinks: gifts.snapshotLinks,
      restoreLinks: gifts.restoreLinks,
      keepBudgetFrom: gifts.keepBudgetFrom,
      budgetKeptFor: gifts.budgetKeptFor,
      noteBudgetPeople: gifts.noteBudgetPeople,
    });
    registerNoteRoutes(app, notes, occasions);
    const wishlists = registerWishlists(app, gifts);
    const dates = registerDateNights(app);
    const bucket = registerBucket(app);
    const archive = registerArchive(app, occasions, notes);
    stores.set(app, { gifts, archive, occasions });
    // Registered once the app is ready, so it does not matter which area registers first; if files were switched off
    // altogether the present guard would be missing and a surprise present's receipt would be readable, so we refuse to start.
    app.addHook('onReady', async () => {
      const files = app.services.attachments;
      if (!files?.guard) throw new Error('occasions: the attachments service is missing, so files on presents cannot be kept private');
      // Files on a present (a receipt) are for the grown-ups who can see it and for the child whose own idea it is.
      // To anyone else they are not there, in earlier activity lines too.
      files.guard(GIFT_FILES, (_ownerType, ownerId, viewer) => gifts.canUseFiles(ownerId, viewer), {
        childrenMayChange: true,
        checkEarlierLines: true,
        recordSeenBy: (_ownerType, ownerId, viewer) => gifts.canSeeId(ownerId, viewer),
      });
      // Bucket-list photos: everyone can look; a grown-up or the child who suggested it can change them.
      // Those of an item in Recently deleted wait with it.
      files.guard(BUCKET_FILES, (_ownerType, ownerId, viewer, access) => bucket.exists(ownerId) && (access === 'read' || bucket.canChangeFiles(ownerId, viewer)), { childrenMayChange: true });
    });
    const search = registerSearch(app, { occasions, gifts, wishlists, bucket, dates, notes });

    // Recently deleted (occasions, presents, wishlist items, date ideas) and the household search.
    setUpPlatform(app, [...occasionRoutes.trashHandlers(), ...gifts.trashHandlers(), ...wishlists.trashHandlers(), ...dates.trashHandlers(), ...bucket.trashHandlers()], search);

    app.registry.agenda('occasions', (from, to) => agenda(app, occasions, gifts, bucket, from, to));
    app.registry.costs('occasions', () => costs(app, occasions, gifts));

    /*
     * The household costs (GET /api/costs, core's) go to every grown-up. A present budget that is kept private
     * (`privateTo`) is left out of that list for anyone not allowed to see it on its own line — above all the
     * person it buys presents for. Only this area's own lines are touched.
     */
    app.addHook('preSerialization', async (req, _reply, payload: unknown) => {
      if (req.routeOptions.url !== '/api/costs' || !Array.isArray(payload)) return payload;
      const me = req.auth?.memberId ?? null;
      // Who a line is for stays on the server.
      return (payload as CostItem[]).filter((c) => c?.module !== 'occasions' || mayKnowCost(c, me)).map((c) => (c?.module === 'occasions' ? { ...c, privateTo: undefined } : c));
    });

    /*
     * Someone leaves the household. Straight away (and again every few hours, in case this was missed):
     *  - presents FOR them are kept, not deleted: out of every list, count and sum (their recipient has gone), and
     *    listed for grown-ups under "Presents kept for people who have left" (archive.ts), where they can be deleted
     *    for good — by an admin all at once, with the notes about them, for a privacy request. Their budgets and
     *    their birthday's notes are kept the same way. Presents for others that hung on their birthday become
     *    any-time ideas;
     *  - presents they were buying or had added stay, with nobody down as buyer or adder;
     *  - their id comes out of every "hidden from" list. That never shows a present to anyone new: each
     *    list only ever names who may NOT see it, and nobody else's place on it changes;
     *  - an occasion about only them becomes about nobody in particular — never "everyone";
     *  - their wishlist goes with them (the database does that); presents claimed from it stay (kept as above).
     */
    app.services.members?.onRemoved(() => {
      gifts.tidy();
      archive.settle();
      app.bus.publish('occasions');
      app.bus.publish('agenda');
    });
    app.scheduler.every('occasions-tidy', 6 * 60 * 60_000, () => tidyOccasions(app), { runAtStart: true });
  },
};

export default mod;
