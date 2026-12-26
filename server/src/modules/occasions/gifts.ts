/**
 * Gift ideas, purchase tracking and budgets.
 *
 * THE PRIVACY RULE lives in `canSee()` and nothing in this file reads presents any other way:
 * every list, count, sum, budget and search result is built from `visible(viewer)`. A present the
 * viewer may not see is treated exactly like one that does not exist, so its recipient gets the
 * same answer from every route whether or not anyone has bought them anything.
 *
 *   - never the recipient;
 *   - never anyone in `hiddenFrom`, nor a child when `hideFromChildren` is set;
 *   - never a wall display.
 * Budgets follow the same rule — a budget is never visible to, or settable by, anyone it would buy
 * presents for (`budgetRule` below) — and are for adults. Children see prices only on their own ideas.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  GiftIdea,
  GiftMoney,
  GiftRecipient,
  GiftRecipientGroup,
  GiftStatus,
  ID,
  Member,
  OccasionGiftProgress,
  OccasionGiftsView,
  OccasionPerson,
  OccasionView,
} from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { nameOf, peopleThen, writtenWhileOn, type NoteStore } from './notes.js';
import type { OccasionCore, OccasionStore } from './occasions.js';
import { activity, giftVisibility, occasionLink, occasionRef, toTrash, type TrashRegistration } from './platform.js';
import type { SettingsStore } from './settings.js';
import { jsonStrings, memberViewer, money, toViewer, viewerOf, type Viewer } from './state.js';

export const GIFT_STATUSES = ['idea', 'bought', 'wrapped', 'given'] as const;
/** Recently deleted: a present. */
export const GIFT_TRASH = 'occasions.gift';
/** Owner type for files attached to a present (a receipt, an order confirmation). Guarded: see index.ts. */
export const GIFT_FILES = 'occasions.gift';
const isBought = (status: string): boolean => status === 'bought' || status === 'wrapped' || status === 'given';
const statusRank = (status: string): number => Math.max(0, (GIFT_STATUSES as readonly string[]).indexOf(status));

export interface GiftRow {
  id: string;
  occasion_id: string | null;
  year: number | null;
  recipient_type: string;
  recipient_id: string;
  name: string;
  notes: string;
  price: number | null;
  shop: string;
  link: string;
  buyer_id: string | null;
  status: string;
  hidden_from: string;
  hide_from_children: number;
  wishlist_item_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
export interface BudgetRow {
  occasion_id: string;
  /** The year of the occasion it is for (0 = left over from before budgets had years; adopted at start-up). */
  year: number;
  recipient_type: string;
  recipient_id: string;
  amount: number;
  /** Overall budgets only: members the occasion was about when they were taken off it (a JSON list). */
  kept_from?: string;
  /** Members the occasion was about when an overall budget was set or changed; null when that is not known. */
  people_then?: string | null;
}

/**
 * The presents and budgets as they stand, with who they are for. Read once and handed to everything that works
 * through all the occasions, rather than read again for each of them.
 */
export interface GiftReading {
  members: Map<ID, Member>;
  persons: Map<ID, OccasionPerson>;
  /** Every present whose recipient still exists. Like `everything()`: ONLY for the registry and housekeeping. */
  rows: GiftRow[];
  budgets: BudgetRow[];
}

/* ───────────────────────────────── Validation ──────────────────────────────── */

/** A web link, or nothing. "amazon.co.uk/x" becomes https://…; anything that is not a web address is refused. */
export function tidyLink(value: string): string {
  const text = value.trim();
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /\s/.test(text)) throw badRequest('link: expected a web address like https://example.com/thing');
  return `https://${text}`;
}

const recipient = z.object({ type: z.enum(['member', 'person']), id: z.string().min(1) });
const price = z.number().finite().min(0, 'cannot be negative').max(100_000).nullable();
const giftFields = {
  recipient,
  name: z.string().trim().min(1, 'say what it is').max(120),
  occasionId: z.string().min(1).nullable(),
  year: z.number().int().min(1900).max(2200).nullable(),
  notes: z.string().trim().max(2000),
  price,
  shop: z.string().trim().max(80),
  link: z.string().max(600),
  buyerId: z.string().min(1).nullable(),
  status: z.enum(GIFT_STATUSES),
  hiddenFrom: z.array(z.string().min(1)).max(40),
  hideFromChildren: z.boolean(),
};
const giftCreate = z.object({
  recipient: giftFields.recipient,
  name: giftFields.name,
  occasionId: giftFields.occasionId.optional(),
  year: giftFields.year.optional(),
  notes: giftFields.notes.optional(),
  price: giftFields.price.optional(),
  shop: giftFields.shop.optional(),
  link: giftFields.link.optional(),
  buyerId: giftFields.buyerId.optional(),
  status: giftFields.status.optional(),
  hiddenFrom: giftFields.hiddenFrom.optional(),
  hideFromChildren: giftFields.hideFromChildren.optional(),
});
const giftPatch = z.object(giftFields).partial();
const budgetSchema = z.object({ recipient: recipient.nullable(), amount: z.number().finite().min(0, 'cannot be negative').max(1_000_000).nullable() });

export type GiftCreate = z.infer<typeof giftCreate>;

/* ─────────────────────────────────── Store ─────────────────────────────────── */

export interface GiftStore {
  /** THE rule. */
  canSee(row: GiftRow, viewer: Viewer): boolean;
  /** Every present the viewer may see. */
  visible(viewer: Viewer): GiftRow[];
  /** True when this present exists and the viewer may see it (also the guard for files attached to presents). */
  canSeeId(id: ID, viewer: Pick<Viewer, 'role' | 'memberId'>): boolean;
  /**
   * May the viewer see, add, rename or remove files on this present (a receipt shows the price): an adult who can see
   * it, or the child who added the idea.
   */
  canUseFiles(id: ID, viewer: Pick<Viewer, 'role' | 'memberId'>): boolean;
  /** Every present there is — ONLY for the registry (agenda items carry their own `hiddenFrom`) and housekeeping. */
  everything(): GiftRow[];
  /** `everything()` with the budgets and the people, for working through many occasions. `people`: when already read. */
  read(people?: OccasionPerson[]): GiftReading;
  /** The present as `viewer` gets it (a child sees no price except on their own ideas). */
  toGift(row: GiftRow, viewer: Viewer, cycleYears?: Map<ID, number>): GiftIdea;
  /** The presents that count towards an occasion's coming date: this cycle's, plus ideas left over from earlier years. */
  inCycle(rows: GiftRow[], occasion: OccasionCore): GiftRow[];
  progress(occasion: OccasionCore, viewer: Viewer, rows?: GiftRow[]): OccasionGiftProgress | null;
  view(occasion: OccasionCore, req: FastifyRequest): OccasionView;
  viewAll(occasions: OccasionCore[], req: FastifyRequest): OccasionView[];
  /** Create a present on behalf of `viewer` (validated the same way as POST). */
  create(input: GiftCreate, viewer: Viewer & { memberId: ID }, extra?: { wishlistItemId?: ID }): GiftRow;
  /** Delete a present the way the routes do: into Recently deleted (its files stay until it is purged), with a line in the activity log. */
  remove(row: GiftRow, actor: Actor, actorId: ID | null): void;
  /** A line in the activity log about a present, hidden from everyone it is kept from. Never its name or price. */
  record(action: string, rows: GiftRow[], actor: Actor, actorId: ID | null, words?: string): void;
  /** Who members and people are, for names and existence checks. */
  recipientName(r: GiftRecipient): string | null;
  /**
   * What is left of the budgets for the occasion's coming date that every grown-up may know about, when it comes
   * to the same for all of them. Null when there is no such budget, nothing is left, or they do not all get the
   * same figure (those are among `privateAllowances`).
   */
  allowanceLeft(occasion: OccasionCore, reading?: GiftReading): number | null;
  /**
   * The other lines: budgets not every grown-up may know about (the budget for an adult's own presents, an
   * anniversary's pot), and any figure that differs between them because a present is kept from some. Each grown-up
   * gets what is left after the presents they may see, so a present kept from them changes nothing. `memberIds`: who
   * gets this figure; `hiddenFrom`: everyone else. `key` is '' for the shared line.
   */
  privateAllowances(occasion: OccasionCore, reading?: GiftReading): { key: string; amount: number; memberIds: ID[]; hiddenFrom: ID[] }[];
  /** The occasion's first note text as the viewer may have it: none for a wall display or for someone it is about. */
  notesFor(occasion: OccasionCore, viewer: Viewer): string;
  /** What an occasion's presents and budgets look like, for Recently deleted (taken before the occasion goes). */
  snapshotLinks(occasionId: ID): { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] };
  /** Put an occasion's presents (those still loose) and budgets back after it is restored. */
  restoreLinks(occasionId: ID, links: { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] }): void;
  /** Keep the overall budgets now on an occasion from these members, whoever it is about from now on. */
  keepBudgetFrom(occasionId: ID, ids: ID[]): void;
  /** Move the presents and budgets of an occasion from one year to another (a one-off put off to a new date). */
  moveYear(occasionId: ID, from: number, to: number): void;
  /** Whether an overall budget set while this person was on the occasion is kept from them by their being on it. */
  budgetKeptFor(occasionId: ID, memberId: ID): boolean;
  /** Record who was on the occasion on overall budgets that do not say yet. */
  noteBudgetPeople(occasionId: ID, on: ID[]): void;
  /** Recently-deleted handlers for presents. */
  trashHandlers(): TrashRegistration[];
  /** Ids of every child in the household. */
  childIds(): ID[];
  forgetOccasion(id: ID): void;
  forgetPerson(id: ID): void;
  /**
   * Remove presents, budgets and settings that belong to members who have left, and clear their ids out of
   * what stays (buyer, added by, hidden from, who an occasion is about). Returns how many rows went.
   */
  tidy(): number;
}

export function createGiftStore(app: FastifyInstance, occasions: OccasionStore, notes: NoteStore, settings: SettingsStore): GiftStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM occasions_gifts ORDER BY created_at, rowid'),
    get: db.prepare('SELECT * FROM occasions_gifts WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO occasions_gifts (id, occasion_id, year, recipient_type, recipient_id, name, notes, price, shop, link, buyer_id, status,
         hidden_from, hide_from_children, wishlist_item_id, created_by, created_at, updated_at)
       VALUES (@id, @occasion_id, @year, @recipient_type, @recipient_id, @name, @notes, @price, @shop, @link, @buyer_id, @status,
         @hidden_from, @hide_from_children, @wishlist_item_id, @created_by, @created_at, @updated_at)`,
    ),
    update: db.prepare(
      `UPDATE occasions_gifts SET occasion_id = @occasion_id, year = @year, recipient_type = @recipient_type, recipient_id = @recipient_id,
         name = @name, notes = @notes, price = @price, shop = @shop, link = @link, buyer_id = @buyer_id, status = @status,
         hidden_from = @hidden_from, hide_from_children = @hide_from_children, updated_at = @updated_at WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM occasions_gifts WHERE id = ?'),
    detachOccasion: db.prepare('UPDATE occasions_gifts SET occasion_id = NULL, year = NULL WHERE occasion_id = ?'),
    removeForPerson: db.prepare("DELETE FROM occasions_gifts WHERE recipient_type = 'person' AND recipient_id = ?"),
    budgets: db.prepare('SELECT * FROM occasions_budgets ORDER BY occasion_id, year, recipient_type, recipient_id'),
    budgetsFor: db.prepare('SELECT * FROM occasions_budgets WHERE occasion_id = ? AND year = ? ORDER BY recipient_type, recipient_id'),
    setBudget: db.prepare(
      `INSERT INTO occasions_budgets (occasion_id, year, recipient_type, recipient_id, amount, people_then) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(occasion_id, year, recipient_type, recipient_id) DO UPDATE SET amount = excluded.amount, people_then = excluded.people_then`,
    ),
    clearBudget: db.prepare('DELETE FROM occasions_budgets WHERE occasion_id = ? AND year = ? AND recipient_type = ? AND recipient_id = ?'),
    budgetYear: db.prepare('UPDATE occasions_budgets SET year = ? WHERE occasion_id = ? AND year = 0 AND recipient_type = ? AND recipient_id = ?'),
    dropBudgetRow: db.prepare('DELETE FROM occasions_budgets WHERE occasion_id = ? AND year = ? AND recipient_type = ? AND recipient_id = ?'),
    overallRows: db.prepare("SELECT * FROM occasions_budgets WHERE occasion_id = ? AND recipient_type = 'overall'"),
    keepBudget: db.prepare("UPDATE occasions_budgets SET kept_from = ? WHERE occasion_id = ? AND year = ? AND recipient_type = 'overall' AND recipient_id = ?"),
    scrubGift: db.prepare('UPDATE occasions_gifts SET buyer_id = @buyer_id, created_by = @created_by, hidden_from = @hidden_from WHERE id = @id'),
    items: db.prepare('SELECT id, member_ids FROM occasions_items'),
    scrubItem: db.prepare('UPDATE occasions_items SET member_ids = ? WHERE id = ?'),
    removeBudgetsForOccasion: db.prepare('DELETE FROM occasions_budgets WHERE occasion_id = ?'),
    moveGiftsYear: db.prepare('UPDATE occasions_gifts SET year = ? WHERE occasion_id = ? AND year = ?'),
    // A budget already saved in the new year gives way to the one being moved.
    moveBudgetsYear: db.prepare('UPDATE OR REPLACE occasions_budgets SET year = ? WHERE occasion_id = ? AND year = ?'),
    removeBudgetsForRecipient: db.prepare('DELETE FROM occasions_budgets WHERE recipient_type = ? AND recipient_id = ?'),
    removeOverride: db.prepare('DELETE FROM occasions_overrides WHERE occasion_id = ?'),
    overrideIds: db.prepare('SELECT occasion_id FROM occasions_overrides'),
  };

  const changed = () => {
    app.bus.publish('occasions');
    app.bus.publish('agenda');
  };

  const memberMap = (): Map<ID, Member> => new Map(app.listMembers().map((m) => [m.id, m]));
  const personMap = (people = occasions.people()): Map<ID, OccasionPerson> => new Map(people.map((p) => [p.id, p]));
  const childIds = (): ID[] =>
    app
      .listMembers()
      .filter((m) => m.role === 'child')
      .map((m) => m.id);

  /* ── The rule ── */

  function canSee(row: GiftRow, viewer: Viewer): boolean {
    if (viewer.isDisplay || !viewer.memberId) return false;
    if (row.recipient_type === 'member' && row.recipient_id === viewer.memberId) return false;
    if (row.hide_from_children === 1 && viewer.isChild) return false;
    if (jsonStrings(row.hidden_from).includes(viewer.memberId)) return false;
    return true;
  }

  /** A birthday stops existing when its person's date of birth is cleared (or they leave). */
  function lostBirthday(occasionId: string | null, members: Map<ID, Member>, persons: Map<ID, OccasionPerson>): boolean {
    if (!occasionId) return false;
    if (occasionId.startsWith('birthday-m-')) return !members.get(occasionId.slice('birthday-m-'.length))?.birthday;
    if (occasionId.startsWith('birthday-p-')) return !persons.get(occasionId.slice('birthday-p-'.length))?.birthday;
    return false;
  }

  /** A present on a birthday that does not exist just now reads as an any-time idea. */
  const asAnyTime = (row: GiftRow, members: Map<ID, Member>, persons: Map<ID, OccasionPerson>): GiftRow =>
    lostBirthday(row.occasion_id, members, persons) ? { ...row, occasion_id: null, year: null } : row;

  /**
   * While a birthday does not exist, its presents read as any-time ideas and its budgets as not there, rather
   * than pointing at an occasion nobody can open. Nothing is rewritten (anyone may clear their own date of
   * birth), so both are as they were once the date is back.
   */
  function settleLostBirthdays(reading: GiftReading): GiftReading {
    const { members, persons, rows, budgets } = reading;
    return {
      members,
      persons,
      rows: rows.map((r) => asAnyTime(r, members, persons)),
      budgets: budgets.filter((b) => !lostBirthday(b.occasion_id, members, persons)),
    };
  }

  /** Presents whose recipient still exists (someone who has left the household takes their presents with them). */
  function read(people?: OccasionPerson[]): GiftReading {
    const settled = settleLostBirthdays({ members: memberMap(), persons: personMap(people), rows: q.all.all() as GiftRow[], budgets: q.budgets.all() as BudgetRow[] });
    const { members, persons } = settled;
    return { ...settled, rows: settled.rows.filter((r) => (r.recipient_type === 'member' ? members.has(r.recipient_id) : persons.has(r.recipient_id))) };
  }
  const everything = (): GiftRow[] => read().rows;

  const visible = (viewer: Viewer): GiftRow[] => (viewer.isDisplay ? [] : everything().filter((r) => canSee(r, viewer)));

  /** One present, if the viewer may see it. Only that one is read: the activity log asks this line by line. */
  function seenRow(id: ID, viewer: Viewer): GiftRow | undefined {
    const row = q.get.get(id) as GiftRow | undefined;
    if (!row || !canSee(row, viewer)) return undefined;
    const recipientHere = row.recipient_type === 'member' ? app.listMembers().some((m) => m.id === row.recipient_id) : occasions.person(row.recipient_id) !== undefined;
    return recipientHere ? row : undefined;
  }

  const canSeeId = (id: ID, who: Pick<Viewer, 'role' | 'memberId'>): boolean => seenRow(id, toViewer(who)) !== undefined;

  function canUseFiles(id: ID, who: Pick<Viewer, 'role' | 'memberId'>): boolean {
    const viewer = toViewer(who);
    const row = seenRow(id, viewer);
    if (!row) return false;
    return viewer.isAdult || (viewer.isChild && row.created_by !== null && row.created_by === viewer.memberId);
  }

  /** Receipts and the like go when the present does. */
  const dropFiles = (ids: ID[]): void => {
    for (const id of ids) app.services.attachments?.removeFor(GIFT_FILES, id);
  };

  function toGift(row: GiftRow, viewer: Viewer, cycleYears?: Map<ID, number>): GiftIdea {
    const members = memberMap();
    const cycle = row.occasion_id ? cycleYears?.get(row.occasion_id) : undefined;
    // Children do not get the grown-ups' prices: only on ideas they added themselves.
    const showPrice = !viewer.isChild || (row.created_by !== null && row.created_by === viewer.memberId);
    return {
      id: row.id,
      occasionId: row.occasion_id,
      year: row.year,
      recipient: { type: row.recipient_type === 'person' ? 'person' : 'member', id: row.recipient_id },
      name: row.name,
      notes: row.notes,
      price: showPrice ? row.price : null,
      shop: row.shop,
      link: row.link,
      buyerId: row.buyer_id && members.has(row.buyer_id) ? row.buyer_id : null,
      status: (GIFT_STATUSES as readonly string[]).includes(row.status) ? (row.status as GiftStatus) : 'idea',
      hiddenFrom: jsonStrings(row.hidden_from).filter((id) => members.has(id)),
      hideFromChildren: row.hide_from_children === 1,
      wishlistItemId: row.wishlist_item_id,
      createdBy: row.created_by && members.has(row.created_by) ? row.created_by : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      carriedOver: cycle !== undefined && row.year !== null && row.year < cycle && row.status === 'idea',
    };
  }

  function inCycle(rows: GiftRow[], occasion: OccasionCore): GiftRow[] {
    const year = occasions.cycleYear(occasion);
    return rows.filter((r) => r.occasion_id === occasion.id && r.year !== null && (r.year === year || (r.year < year && r.status === 'idea')));
  }

  const cycleYears = (): Map<ID, number> => new Map(occasions.all({ includeHidden: true, includePast: true }).map((o) => [o.id, occasions.cycleYear(o)]));

  /* ── Money ── */

  /**
   * Who an occasion's OVERALL budget would buy presents for, as far as budgets go:
   *   'none'    — there is no overall budget here: a birthday, or anything about exactly one member and
   *               nobody else (Mother's Day for Mum). Set the budget for that person instead.
   *   'shared'  — the family pot for an occasion about everyone (Christmas): every adult may see it.
   *   ID[]      — the members it is about (an anniversary): it is never shown to, or set by, them.
   */
  function overallRule(occasion: OccasionCore): 'none' | 'shared' | ID[] {
    if (occasion.kind === 'birthday') return 'none';
    if (occasion.forEveryone) return 'shared';
    if (occasion.memberIds.length === 1 && occasion.personIds.length === 0) return 'none';
    return occasion.memberIds;
  }

  /** May this viewer know about (and set) the overall budget of the occasion? */
  function overallAllowed(occasion: OccasionCore, viewer: Viewer): boolean {
    const rule = overallRule(occasion);
    if (rule === 'none') return false;
    return rule === 'shared' || (viewer.memberId !== null && !rule.includes(viewer.memberId));
  }

  /** Budget rows the viewer may see for one year's occasion: adults only, never one that would buy presents for them, never for someone who has left. */
  function visibleBudgets(occasion: OccasionCore, year: number, viewer: Viewer): { overall: number | null; byRecipient: Map<string, number> } {
    const byRecipient = new Map<string, number>();
    let overall: number | null = null;
    if (!viewer.isAdult || !viewer.memberId) return { overall, byRecipient };
    const members = memberMap();
    const persons = personMap();
    for (const b of q.budgetsFor.all(occasion.id, year) as BudgetRow[]) {
      if (b.recipient_type === 'overall') {
        if (overallAllowed(occasion, viewer) && !jsonStrings(b.kept_from).includes(viewer.memberId)) overall = b.amount;
      } else if (b.recipient_type === 'member') {
        if (b.recipient_id !== viewer.memberId && members.has(b.recipient_id)) byRecipient.set(`member:${b.recipient_id}`, b.amount);
      } else if (persons.has(b.recipient_id)) byRecipient.set(`person:${b.recipient_id}`, b.amount);
    }
    return { overall, byRecipient };
  }

  function moneyOf(rows: GiftRow[], budget: number | null): GiftMoney {
    let planned = 0;
    let spent = 0;
    let unpriced = 0;
    for (const r of rows) {
      if (r.price === null) {
        unpriced++;
        continue;
      }
      planned += r.price;
      if (isBought(r.status)) spent += r.price;
    }
    return { budget, planned: money(planned), spent: money(spent), remaining: budget === null ? null : money(budget - spent), unpriced };
  }

  function totalBudget(b: { overall: number | null; byRecipient: Map<string, number> }): number | null {
    if (b.overall !== null) return b.overall;
    if (b.byRecipient.size === 0) return null;
    let sum = 0;
    for (const amount of b.byRecipient.values()) sum += amount;
    return money(sum);
  }

  /** True when the viewer could be on the receiving end here — decided from the occasion alone, never from what has been bought. */
  function mayReceive(occasion: OccasionCore, viewer: Viewer): boolean {
    if (!viewer.memberId) return false;
    return occasion.forEveryone || occasion.memberIds.includes(viewer.memberId);
  }

  /** A birthday, Mother's Day… about the viewer and nobody else: nothing at all about presents, not even a zero. */
  const onlyAboutViewer = (occasion: OccasionCore, viewer: Viewer): boolean =>
    viewer.memberId !== null && !occasion.forEveryone && occasion.personIds.length === 0 && occasion.memberIds.length === 1 && occasion.memberIds[0] === viewer.memberId;

  const notesFor = (occasion: OccasionCore, viewer: Viewer): string => notes.visible(occasion, viewer)[0]?.text ?? '';

  function progress(occasion: OccasionCore, viewer: Viewer, rows?: GiftRow[]): OccasionGiftProgress | null {
    if (viewer.isDisplay || onlyAboutViewer(occasion, viewer)) return null;
    const mine = inCycle(rows ?? visible(viewer), occasion);
    const count = (s: GiftStatus) => mine.filter((r) => r.status === s).length;
    const out: OccasionGiftProgress = {
      total: mine.length,
      toBuy: count('idea'),
      bought: mine.filter((r) => isBought(r.status)).length,
      wrapped: count('wrapped'),
      given: count('given'),
      excludesYou: mayReceive(occasion, viewer),
      budget: null,
      spent: null,
    };
    if (viewer.isAdult) {
      out.budget = totalBudget(visibleBudgets(occasion, occasions.cycleYear(occasion), viewer));
      out.spent = moneyOf(mine, null).spent;
    }
    return out;
  }

  /** The occasion as the viewer gets it: their notes only, and progress counting only presents they may see. */
  const withViewer = (occasion: OccasionCore, viewer: Viewer, rows?: GiftRow[]): OccasionView => {
    const list = notes.visible(occasion, viewer);
    const out: OccasionView = { ...occasion, notes: list[0]?.text ?? '', notesList: list, gifts: progress(occasion, viewer, rows) };
    // A wall display is told the day and month (enough for "Maya's birthday"), never the year or an age.
    if (viewer.isDisplay) return { ...out, date: `2000-${occasion.date.slice(5)}`, yearKnown: false, years: null, yearsLabel: null };
    return out;
  };
  const view = (occasion: OccasionCore, req: FastifyRequest): OccasionView => withViewer(occasion, viewerOf(req));
  const viewAll = (list: OccasionCore[], req: FastifyRequest): OccasionView[] => {
    const viewer = viewerOf(req);
    const rows = visible(viewer);
    return list.map((o) => withViewer(o, viewer, rows));
  };

  function recipientName(r: GiftRecipient): string | null {
    if (r.type === 'member') return app.listMembers().find((m) => m.id === r.id)?.name ?? null;
    return occasions.person(r.id)?.name ?? null;
  }

  /**
   * The budget lines of one occasion's coming date, as money. Each grown-up's figure is the budget less the presents
   * bought that they may see (as on the occasion's page), never below nothing:
   *  - the shared line: the overall budget, when there is one every grown-up may know about (the family pot for
   *    Christmas counts; an anniversary's does not); otherwise the budgets for children and added people, each less
   *    what has been spent on them (so overspending on one does not eat into another);
   *  - a line for each budget that buys presents for a grown-up, which they never get.
   * `amounts` holds the figure of each grown-up who gets the line.
   */
  function budgetLines(occasion: OccasionCore, reading: GiftReading): { key: string; adults: ID[]; amounts: Map<ID, number> }[] {
    const { members, persons } = reading;
    const adults = [...members.values()].filter((m) => m.role === 'admin' || m.role === 'adult').map((m) => m.id);
    const year = occasions.cycleYear(occasion);
    const bought = inCycle(reading.rows, occasion).filter((r) => isBought(r.status) && r.price !== null);
    const seenBy = (rows: GiftRow[], id: ID) => rows.filter((r) => canSee(r, toViewer({ role: members.get(id)!.role, memberId: id })));
    const left = (budget: number, rows: GiftRow[]) => Math.max(0, budget - rows.reduce((sum, r) => sum + (r.price ?? 0), 0));
    const figures = (who: ID[], amount: (id: ID) => number) => new Map(who.map((id) => [id, money(amount(id))]));

    const rule = overallRule(occasion);
    let overall: number | null = null;
    const shared: { amount: number; rows: GiftRow[] }[] = [];
    const own: { key: string; adults: ID[]; amounts: Map<ID, number> }[] = [];
    /** A line only the grown-ups it buys nothing for may have. */
    const push = (key: string, budget: number, recipients: ID[], rows: GiftRow[]) => {
      const audience = adults.filter((id) => !recipients.includes(id));
      own.push({ key, adults, amounts: figures(audience, (id) => left(budget, seenBy(rows, id))) });
    };
    // A line's key comes from its own budget, so it says nothing about any other.
    for (const b of reading.budgets) {
      if (b.occasion_id !== occasion.id || b.year !== year) continue;
      const theirs = bought.filter((r) => r.recipient_type === b.recipient_type && r.recipient_id === b.recipient_id);
      if (b.recipient_type === 'member') {
        const m = members.get(b.recipient_id);
        if (!m) continue;
        if (m.role === 'child') shared.push({ amount: b.amount, rows: theirs });
        else push(`m-${m.id}`, b.amount, [m.id], theirs);
      } else if (b.recipient_type === 'person') {
        if (persons.has(b.recipient_id)) shared.push({ amount: b.amount, rows: theirs });
      } else if (rule !== 'none') {
        // Who it is about, and who it was about when the budget was set.
        const from = [...(rule === 'shared' ? [] : rule), ...jsonStrings(b.kept_from)];
        // Every grown-up may know: it is the shared figure. Otherwise it has its own line.
        if (!from.some((id) => adults.includes(id))) overall = b.amount;
        else push('o', b.amount, from, bought);
      }
    }
    if (overall !== null) own.unshift({ key: '', adults, amounts: figures(adults, (id) => left(overall!, seenBy(bought, id))) });
    else if (shared.length) own.unshift({ key: '', adults, amounts: figures(adults, (id) => shared.reduce((sum, s) => sum + left(s.amount, seenBy(s.rows, id)), 0)) });
    return own;
  }

  /** The figure everyone gets, when all the grown-ups get one and it is the same. */
  const sameForAll = (line: { adults: ID[]; amounts: Map<ID, number> }): number | null =>
    line.amounts.size === line.adults.length && new Set(line.amounts.values()).size === 1 ? [...line.amounts.values()][0] : null;

  function allowanceLeft(occasion: OccasionCore, reading: GiftReading = read()): number | null {
    const shared = budgetLines(occasion, reading).find((l) => l.key === '');
    const amount = shared ? sameForAll(shared) : null;
    return amount !== null && amount > 0 ? amount : null;
  }

  function privateAllowances(occasion: OccasionCore, reading: GiftReading = read()): { key: string; amount: number; memberIds: ID[]; hiddenFrom: ID[] }[] {
    return budgetLines(occasion, reading)
      .filter((l) => l.key !== '' || sameForAll(l) === null)
      .flatMap(({ key, adults, amounts }) => {
        // One line for each figure, for those who get it. Never an empty list, which would mean everyone.
        const byAmount = new Map<number, ID[]>();
        for (const [id, amount] of amounts) if (amount > 0) byAmount.set(amount, [...(byAmount.get(amount) ?? []), id]);
        return [...byAmount].map(([amount, memberIds]) => ({ key, amount, memberIds, hiddenFrom: adults.filter((id) => !memberIds.includes(id)) }));
      });
  }

  /* ── Writing ── */

  function checkRecipient(r: GiftRecipient, viewer: Viewer): void {
    if (r.type === 'member') {
      if (r.id === viewer.memberId) throw badRequest('recipient: you cannot plan a present for yourself — put it on your wishlist instead');
      if (!memberMap().has(r.id)) throw badRequest('recipient: that person is not in this household');
    } else if (!occasions.person(r.id)) throw badRequest('recipient: no such person');
  }

  function checkBuyer(buyerId: ID | null, r: GiftRecipient): ID | null {
    if (buyerId === null) return null;
    if (!memberMap().has(buyerId)) throw badRequest('buyerId: that person is not in this household');
    if (r.type === 'member' && r.id === buyerId) throw badRequest('buyerId: the person it is for cannot be the one buying it');
    return buyerId;
  }

  /** Who else must not see it. The recipient is always hidden anyway; whoever is writing cannot hide it from themselves. */
  function checkHidden(ids: ID[], r: GiftRecipient, viewer: Viewer): ID[] {
    const members = memberMap();
    const out: ID[] = [];
    for (const id of new Set(ids)) {
      if (!members.has(id)) throw badRequest('hiddenFrom: that person is not in this household');
      if (id === viewer.memberId || (r.type === 'member' && r.id === id)) continue;
      out.push(id);
    }
    return out;
  }

  /** Children may price only their own ideas, and only up to the limit a grown-up set (a planning limit, not permission to spend). */
  function checkChildPrice(price: number | null | undefined, viewer: Viewer): void {
    const limit = settings.get().childPriceLimit;
    if (viewer.isChild && price !== undefined && price !== null && price > limit) throw badRequest(`price: up to £${limit.toLocaleString('en-GB')} — ask a grown-up about anything dearer`);
  }

  function resolveOccasion(occasionId: ID | null | undefined, year: number | null | undefined): { occasion: OccasionCore | null; year: number | null } {
    if (!occasionId) return { occasion: null, year: null };
    const occasion = occasions.get(occasionId);
    if (!occasion) throw badRequest('occasionId: no such occasion');
    if (occasion.repeat === 'once') return { occasion, year: occasions.cycleYear(occasion) };
    return { occasion, year: year ?? occasions.cycleYear(occasion) };
  }

  function create(input: GiftCreate, viewer: Viewer & { memberId: ID }, extra: { wishlistItemId?: ID } = {}): GiftRow {
    checkRecipient(input.recipient, viewer);
    const { occasion, year } = resolveOccasion(input.occasionId, input.year);
    const status = input.status ?? 'idea';
    // "I've bought it" without saying who: it was whoever is telling us.
    const buyer = checkBuyer(input.buyerId === undefined ? (isBought(status) ? viewer.memberId : null) : input.buyerId, input.recipient);
    // Children cannot hide things from themselves; an adult's Christmas idea starts off hidden from the children.
    const hideFromChildren = viewer.isChild ? false : (input.hideFromChildren ?? occasion?.kind === 'christmas');
    const now = nowIso();
    const row: GiftRow = {
      id: newId(),
      occasion_id: occasion?.id ?? null,
      year,
      recipient_type: input.recipient.type,
      recipient_id: input.recipient.id,
      name: input.name,
      notes: input.notes ?? '',
      // A price over the children's limit (copied from a wishlist) is left off a child's idea; the routes refuse a typed one.
      price: input.price === undefined || input.price === null || (viewer.isChild && input.price > settings.get().childPriceLimit) ? null : money(input.price),
      shop: input.shop ?? '',
      link: tidyLink(input.link ?? ''),
      buyer_id: buyer,
      status,
      hidden_from: JSON.stringify(checkHidden(input.hiddenFrom ?? [], input.recipient, viewer)),
      hide_from_children: hideFromChildren ? 1 : 0,
      wishlist_item_id: extra.wishlistItemId ?? null,
      created_by: viewer.memberId,
      created_at: now,
      updated_at: now,
    };
    q.insert.run(row);
    return row;
  }

  /** The present, if the viewer may see it — otherwise the same 404 as for one that never existed. */
  function requireVisible(id: ID, viewer: Viewer): GiftRow {
    const row = q.get.get(id) as GiftRow | undefined;
    if (!row || !canSee(row, viewer) || !everything().some((r) => r.id === row.id)) throw notFound('No such present');
    return row;
  }

  /** Adults can change any present they can see; children only the ideas they added. */
  function requireEditable(id: ID, viewer: Viewer): GiftRow {
    const row = requireVisible(id, viewer);
    if (viewer.isChild && row.created_by !== viewer.memberId) throw forbidden('You can only change the ideas you added yourself');
    return row;
  }

  /* ── Activity and Recently deleted ── */

  const STATUS_WORDS: Record<string, string> = { idea: 'an idea', bought: 'bought', wrapped: 'wrapped', given: 'given' };

  function record(action: string, rows: GiftRow[], actor: Actor, actorId: ID | null, words?: string): void {
    const row = rows[rows.length - 1];
    const who = recipientName({ type: row.recipient_type === 'person' ? 'person' : 'member', id: row.recipient_id }) ?? 'someone';
    const by = nameOf(app, actorId);
    const summary =
      words ??
      (action === 'created'
        ? `${by} added a present idea for ${who}`
        : action === 'deleted'
          ? `${by} deleted a present idea for ${who}`
          : action === 'restored'
            ? `${by} put back a present idea for ${who}`
            : `${by} changed a present idea for ${who}`);
    activity(app, {
      action,
      recordType: GIFT_TRASH,
      recordId: row.id,
      summary,
      url: row.occasion_id && !lostBirthday(row.occasion_id, memberMap(), personMap()) ? occasionLink(row.occasion_id) : '/occasions/gifts',
      actor,
      ...giftVisibility(...rows),
    });
  }

  function remove(row: GiftRow, actor: Actor, actorId: ID | null): void {
    q.remove.run(row.id);
    // Its receipt stays until the present is gone for good (purged from Recently deleted).
    const kept = toTrash(app, { recordType: GIFT_TRASH, recordId: row.id, title: row.name, snapshot: { gift: row }, actor, ...giftVisibility(row) });
    if (!kept) dropFiles([row.id]);
    record('deleted', [row], actor, actorId);
  }

  const wishlistExists = db.prepare('SELECT 1 FROM occasions_wishlist WHERE id = ?');

  /**
   * Where a one-off's presents and budgets of another year go back to: the year of its date, when they were left behind
   * by a move. Several other years, or a present already given, are a history (it used to come round), which stays.
   */
  function yearsAfterMove(occasionId: ID, rows: { year: number | null; status?: string }[]): (year: number) => number {
    const occasion = occasions.get(occasionId);
    const date = occasion?.repeat === 'once' ? occasions.cycleYear(occasion) : null;
    const others = rows.filter((r) => r.year !== null && r.year !== date);
    const moved = date !== null && new Set(others.map((r) => r.year)).size === 1 && !others.some((r) => r.status === 'given');
    return (year) => (moved ? date : year);
  }
  const storedYears = db.prepare("SELECT year, status FROM occasions_gifts WHERE occasion_id = ? UNION ALL SELECT year, '' AS status FROM occasions_budgets WHERE occasion_id = ?");
  const giftStatus = db.prepare('SELECT status FROM occasions_gifts WHERE id = ?');

  function trashHandlers(): TrashRegistration[] {
    return [
      {
        recordType: GIFT_TRASH,
        handler: {
          restore(snapshot, by) {
            const row = (snapshot as { gift?: GiftRow } | null)?.gift;
            if (!row || typeof row.id !== 'string') throw badRequest('This can’t be put back');
            const members = memberMap();
            const recipientHere = row.recipient_type === 'member' ? members.has(row.recipient_id) : occasions.person(row.recipient_id) !== undefined;
            if (!recipientHere) throw badRequest('The person it was for is no longer in the family list, so it can’t be put back');
            if (!canSee(row, toViewer(by))) throw notFound('That is no longer in Recently deleted');
            // A member's birthday that is only without its date for now keeps its presents.
            const occasionHere = row.occasion_id === null || occasions.get(row.occasion_id) !== undefined || (row.occasion_id.startsWith('birthday-m-') && members.has(row.occasion_id.slice('birthday-m-'.length)));
            const restored: GiftRow = {
              ...row,
              occasion_id: occasionHere ? row.occasion_id : null,
              year: occasionHere && row.occasion_id && row.year !== null ? yearsAfterMove(row.occasion_id, [...(storedYears.all(row.occasion_id, row.occasion_id) as { year: number; status: string }[]), row])(row.year) : occasionHere ? row.year : null,
              wishlist_item_id: row.wishlist_item_id && wishlistExists.get(row.wishlist_item_id) ? row.wishlist_item_id : null,
              buyer_id: row.buyer_id && members.has(row.buyer_id) ? row.buyer_id : null,
              created_by: row.created_by && members.has(row.created_by) ? row.created_by : null,
              hidden_from: JSON.stringify(jsonStrings(row.hidden_from).filter((id) => members.has(id))),
              updated_at: nowIso(),
            };
            // Same id: a second "put back" of the same present is refused by the database, never doubled.
            q.insert.run(restored);
            record('restored', [restored], { memberId: by.memberId }, by.memberId);
            changed();
          },
          purge(snapshot) {
            const id = (snapshot as { gift?: GiftRow } | null)?.gift?.id;
            if (typeof id === 'string') dropFiles([id]);
          },
        },
      },
    ];
  }

  const snapshotLinks = (occasionId: ID) => ({
    gifts: (q.all.all() as GiftRow[]).filter((r) => r.occasion_id === occasionId).map((r) => ({ id: r.id, year: r.year })),
    budgets: (q.budgets.all() as BudgetRow[]).filter((b) => b.occasion_id === occasionId),
  });

  const reattach = db.prepare('UPDATE occasions_gifts SET occasion_id = ?, year = ? WHERE id = ? AND occasion_id IS NULL');
  const restoreBudget = db.prepare('INSERT OR IGNORE INTO occasions_budgets (occasion_id, year, recipient_type, recipient_id, amount, kept_from, people_then) VALUES (?, ?, ?, ?, ?, ?, ?)');
  function restoreLinks(occasionId: ID, links: { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] }): void {
    const gifts = Array.isArray(links?.gifts) ? links.gifts : [];
    const budgets = Array.isArray(links?.budgets) ? links.budgets : [];
    const yearOf = yearsAfterMove(occasionId, [...gifts.map((g) => ({ year: g.year, status: (giftStatus.get(g.id) as { status: string } | undefined)?.status })), ...budgets]);
    for (const g of gifts) reattach.run(occasionId, g.year === null ? null : yearOf(g.year), g.id);
    // The date's own year first: a budget that finds one there already goes back under its own year.
    for (const b of [...budgets].sort((a, z) => Number(z.year === yearOf(z.year)) - Number(a.year === yearOf(a.year)))) {
      const put = (year: number) => restoreBudget.run(occasionId, year, b.recipient_type, b.recipient_id, b.amount, b.kept_from ?? '[]', b.people_then ?? null).changes;
      if (!put(yearOf(b.year))) put(b.year);
    }
  }

  function keepBudgetFrom(occasionId: ID, ids: ID[]): void {
    if (!ids.length) return;
    for (const b of q.overallRows.all(occasionId) as BudgetRow[]) {
      const add = ids.filter((id) => writtenWhileOn(b, id));
      if (add.length) q.keepBudget.run(JSON.stringify([...new Set([...jsonStrings(b.kept_from), ...add])]), occasionId, b.year, b.recipient_id);
    }
  }

  const fillBudgetPeople = db.prepare("UPDATE occasions_budgets SET people_then = ? WHERE occasion_id = ? AND recipient_type = 'overall' AND people_then IS NULL");
  const noteBudgetPeople = (occasionId: ID, on: ID[]): void => void fillBudgetPeople.run(JSON.stringify(on), occasionId);

  const budgetKeptFor = (occasionId: ID, memberId: ID): boolean =>
    (q.overallRows.all(occasionId) as BudgetRow[]).some((b) => writtenWhileOn(b, memberId) && !jsonStrings(b.kept_from).includes(memberId));

  /* ── Routes ── */

  app.get('/api/occasions/gifts', async (req): Promise<GiftIdea[]> => {
    const viewer = memberViewer(req);
    const query = req.query as { occasionId?: string; recipientType?: string; recipientId?: string; year?: string; status?: string };
    let rows = visible(viewer);
    if (query.occasionId === 'none') rows = rows.filter((r) => r.occasion_id === null);
    else if (query.occasionId) rows = rows.filter((r) => r.occasion_id === query.occasionId);
    if (query.recipientId) rows = rows.filter((r) => r.recipient_id === query.recipientId && (!query.recipientType || r.recipient_type === query.recipientType));
    if (query.year) rows = rows.filter((r) => r.year === Number(query.year));
    if (query.status) rows = rows.filter((r) => r.status === query.status);
    const cycles = cycleYears();
    return rows.map((r) => toGift(r, viewer, cycles));
  });

  app.post('/api/occasions/gifts', async (req): Promise<GiftIdea> => {
    const viewer = memberViewer(req);
    const input = parse(giftCreate, req.body);
    checkChildPrice(input.price, viewer);
    const row = create(input, viewer);
    record('created', [row], req, viewer.memberId);
    changed();
    return toGift(row, viewer, cycleYears());
  });

  app.patch('/api/occasions/gifts/:id', async (req): Promise<GiftIdea> => {
    const viewer = memberViewer(req);
    const current = requireEditable((req.params as { id: string }).id, viewer);
    const patch = parse(giftPatch, req.body);
    checkChildPrice(patch.price, viewer);
    const previous: GiftRecipient = { type: current.recipient_type === 'person' ? 'person' : 'member', id: current.recipient_id };
    const target: GiftRecipient = patch.recipient ?? previous;
    if (patch.recipient) checkRecipient(patch.recipient, viewer);
    const retargeted = target.type !== previous.type || target.id !== previous.id;

    // Two people tapping "Bought" at once: the second is told, rather than both thinking they bought it.
    if (patch.status !== undefined && patch.status !== 'idea' && patch.buyerId === undefined && isBought(current.status) && statusRank(current.status) >= statusRank(patch.status) && current.buyer_id !== viewer.memberId) {
      const who = (current.buyer_id && memberMap().get(current.buyer_id)?.name) || 'Someone';
      throw httpError(409, 'already_bought', `${who} has already bought this`);
    }

    let occasionId = current.occasion_id;
    let year = current.year;
    // (A year alone means nothing while the present's birthday does not exist.)
    if (patch.occasionId !== undefined || (patch.year !== undefined && !lostBirthday(current.occasion_id, memberMap(), personMap()))) {
      const moved = patch.occasionId !== undefined && patch.occasionId !== current.occasion_id;
      const resolved = resolveOccasion(patch.occasionId === undefined ? current.occasion_id : patch.occasionId, patch.year !== undefined ? patch.year : moved ? null : current.year);
      occasionId = resolved.occasion?.id ?? null;
      year = resolved.year;
    }

    // A one-off has one set of presents, whichever year this one was written in: saving it puts it with the date.
    const once = occasionId ? occasions.get(occasionId) : undefined;
    if (once?.repeat === 'once') year = occasions.cycleYear(once);

    const status = patch.status ?? current.status;
    // An idea carried over from an earlier year that is now bought belongs to the coming one, not to last year's history.
    if (patch.year === undefined && occasionId && year !== null && current.status === 'idea' && isBought(status)) {
      const occasion = occasions.get(occasionId);
      const cycle = occasion ? occasions.cycleYear(occasion) : null;
      if (occasion && occasion.repeat === 'yearly' && cycle !== null && year < cycle) year = cycle;
    }
    let buyer = patch.buyerId === undefined ? current.buyer_id : patch.buyerId;
    if (patch.buyerId === undefined && buyer === null && patch.status && isBought(patch.status) && !isBought(current.status)) buyer = viewer.memberId;
    if (patch.buyerId !== undefined || patch.recipient) buyer = checkBuyer(buyer, target);

    const next: GiftRow = {
      ...current,
      occasion_id: occasionId,
      year,
      recipient_type: target.type,
      recipient_id: target.id,
      name: patch.name ?? current.name,
      notes: patch.notes ?? current.notes,
      price: patch.price === undefined ? current.price : patch.price === null ? null : money(patch.price),
      shop: patch.shop ?? current.shop,
      link: patch.link === undefined ? current.link : tidyLink(patch.link),
      buyer_id: buyer,
      status,
      hidden_from:
        patch.hiddenFrom === undefined && !retargeted
          ? current.hidden_from
          : JSON.stringify(
              checkHidden(
                [
                  ...(patch.hiddenFrom ?? jsonStrings(current.hidden_from).filter((id) => memberMap().has(id))),
                  // Who it was for until now must not suddenly see it (nor its receipt).
                  ...(retargeted && previous.type === 'member' ? [previous.id] : []),
                ],
                target,
                viewer,
              ),
            ),
      hide_from_children: patch.hideFromChildren === undefined || viewer.isChild ? current.hide_from_children : patch.hideFromChildren ? 1 : 0,
      updated_at: nowIso(),
    };
    q.update.run(next);
    // Kept from everyone either version is kept from: a present that was re-targeted says nothing to its new recipient.
    if (next.status !== current.status) {
      record('updated', [current, next], req, viewer.memberId, `${nameOf(app, viewer.memberId)} marked a present for ${recipientName(target) ?? 'someone'} as ${STATUS_WORDS[next.status] ?? next.status}`);
    } else record('updated', [current, next], req, viewer.memberId);
    changed();
    return toGift(asAnyTime(next, memberMap(), personMap()), viewer, cycleYears());
  });

  app.delete('/api/occasions/gifts/:id', async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const row = requireEditable((req.params as { id: string }).id, viewer);
    remove(row, req, viewer.memberId);
    changed();
    return { ok: true };
  });

  function giftsView(occasion: OccasionCore, req: FastifyRequest, yearParam?: string): OccasionGiftsView {
    const viewer = memberViewer(req);
    const cycle = occasions.cycleYear(occasion);
    const year = yearParam && /^\d{4}$/.test(yearParam) ? Number(yearParam) : cycle;
    const mine = visible(viewer).filter((r) => r.occasion_id === occasion.id);
    const shown = year === cycle ? inCycle(mine, occasion) : mine.filter((r) => r.year === year);
    // Each year keeps its own budgets: an earlier year shows what was set for it then.
    const budgets = visibleBudgets(occasion, year, viewer);

    const members = app.listMembers();
    const persons = occasions.people();
    const keyOf = (type: string, id: string) => `${type}:${id}`;
    const byKey = new Map<string, GiftRow[]>();
    for (const r of shown) {
      const k = keyOf(r.recipient_type, r.recipient_id);
      const list = byKey.get(k);
      if (list) list.push(r);
      else byKey.set(k, [r]);
    }

    // Who gets a section: the people the occasion is about (everyone, for Christmas), anyone with a visible present or budget — never the viewer.
    const wanted = new Set<string>([...byKey.keys(), ...budgets.byRecipient.keys()]);
    if (year === cycle) {
      const about = occasion.forEveryone ? members.map((m) => m.id) : occasion.memberIds;
      for (const id of about) wanted.add(keyOf('member', id));
      for (const id of occasion.personIds) wanted.add(keyOf('person', id));
    }
    if (viewer.memberId) wanted.delete(keyOf('member', viewer.memberId));

    const cycles = new Map<ID, number>([[occasion.id, cycle]]);
    const groups: GiftRecipientGroup[] = [];
    const push = (type: 'member' | 'person', id: ID, name: string) => {
      const k = keyOf(type, id);
      if (!wanted.has(k)) return;
      const rows = byKey.get(k) ?? [];
      groups.push({
        recipient: { type, id },
        name,
        gifts: rows.map((r) => toGift(r, viewer, cycles)),
        money: viewer.isAdult ? moneyOf(rows, budgets.byRecipient.get(k) ?? null) : null,
      });
    };
    for (const m of members) push('member', m.id, m.name);
    for (const p of persons) push('person', p.id, p.name);

    const earlier = [...new Set(mine.filter((r) => r.year !== null && r.year < cycle && r.status !== 'idea').map((r) => r.year as number))].sort((a, b) => b - a);
    return {
      occasion: withViewer(occasion, viewer, mine),
      year,
      earlierYears: earlier,
      groups,
      overall: viewer.isAdult ? moneyOf(shown, totalBudget(budgets)) : null,
      overallBudget: viewer.isAdult ? budgets.overall : null,
      excludesYou: mayReceive(occasion, viewer),
    };
  }

  app.get('/api/occasions/:id/gifts', async (req): Promise<OccasionGiftsView> => {
    const occasion = occasions.require((req.params as { id: string }).id);
    return giftsView(occasion, req, (req.query as { year?: string }).year);
  });

  app.put('/api/occasions/:id/budget', { config: { adult: true } }, async (req): Promise<OccasionGiftsView> => {
    const viewer = memberViewer(req);
    const occasion = occasions.require((req.params as { id: string }).id);
    const input = parse(budgetSchema, req.body);
    let type = 'overall';
    let id = '';
    // Budgets belong to the coming date's occasion: last year's stays with last year.
    const year = occasions.cycleYear(occasion);
    /** Who the overall budget there now is kept from, besides the people the occasion is about. */
    let keptFrom: ID[] = [];
    if (input.recipient) {
      if (input.recipient.type === 'member' && input.recipient.id === viewer.memberId) throw badRequest('recipient: the budget for your own presents is for someone else to set');
      checkRecipient(input.recipient, viewer);
      type = input.recipient.type;
      id = input.recipient.id;
    } else {
      const rule = overallRule(occasion);
      // For someone it would buy presents for, the overall budget does not exist at all.
      if (rule === 'none' ? occasion.memberIds.includes(viewer.memberId) : !overallAllowed(occasion, viewer)) throw notFound('No such budget');
      if (rule === 'none') {
        const who = occasion.kind === 'birthday' ? 'the birthday person' : (recipientName({ type: 'member', id: occasion.memberIds[0] }) ?? 'the person it is for');
        throw badRequest(`recipient: set the budget for ${who} rather than an overall one`);
      }
      keptFrom = (q.budgetsFor.all(occasion.id, year) as BudgetRow[]).filter((b) => b.recipient_type === 'overall').flatMap((b) => jsonStrings(b.kept_from));
      if (keptFrom.includes(viewer.memberId)) throw notFound('No such budget');
    }
    if (input.amount === null) q.clearBudget.run(occasion.id, year, type, id);
    else {
      const on = occasion.forEveryone ? [] : occasion.memberIds;
      const there = (q.budgetsFor.all(occasion.id, year) as BudgetRow[]).find((b) => b.recipient_type === type && b.recipient_id === id);
      // For an overall budget: who the occasion was about while this figure (or an earlier one) was set.
      const then = type !== 'overall' ? null : there ? peopleThen(there.people_then, on) : JSON.stringify(on);
      q.setBudget.run(occasion.id, year, type, id, money(input.amount), then);
    }
    // Never the figure; kept from everyone the budget buys presents for.
    const forWhom = input.recipient ? recipientName(input.recipient) : null;
    activity(app, {
      action: 'updated',
      recordType: 'occasions.budget',
      recordId: occasionRef(occasion.id),
      summary: `${nameOf(app, viewer.memberId)} ${input.amount === null ? 'removed' : 'set'} a budget for ${forWhom ? `${forWhom}’s presents for ` : ''}${occasion.title}`,
      url: occasionLink(occasion.id),
      actor: req,
      adultOnly: true,
      hiddenFrom: input.recipient ? (input.recipient.type === 'member' ? [input.recipient.id] : []) : [...new Set([...(occasion.forEveryone ? [] : occasion.memberIds), ...keptFrom])],
    });
    app.bus.publish('occasions');
    return giftsView(occasion, req);
  });

  /* ── Housekeeping ── */

  const forgetOccasion = (id: ID): void => {
    q.detachOccasion.run(id);
    q.removeBudgetsForOccasion.run(id);
  };
  const moveYear = (id: ID, from: number, to: number): void => {
    q.moveGiftsYear.run(to, id, from);
    q.moveBudgetsYear.run(to, id, from);
  };
  const forgetPerson = (id: ID): void => {
    dropFiles((q.all.all() as GiftRow[]).filter((r) => r.recipient_type === 'person' && r.recipient_id === id).map((r) => r.id));
    q.removeForPerson.run(id);
    q.removeBudgetsForRecipient.run('person', id);
    q.removeBudgetsForOccasion.run(`birthday-p-${id}`);
  };

  function tidy(): number {
    const members = memberMap();
    const removed = 0;
    db.transaction(() => {
      // Presents FOR someone who has left are kept, archived (out of every list and sum, because their recipient is
      // not in the family any more): see archive.ts, where they can be deleted for good. So are their budgets and
      // their birthday's settings and notes. Presents for others that hung on their birthday become any-time ideas.
      const stale = new Set<string>();
      for (const o of q.overrideIds.all() as { occasion_id: string }[]) stale.add(o.occasion_id);
      for (const r of q.all.all() as GiftRow[]) if (r.occasion_id) stale.add(r.occasion_id);
      for (const id of stale) {
        if (!id.startsWith('birthday-m-') || members.has(id.slice('birthday-m-'.length))) continue;
        q.detachOccasion.run(id);
      }
      // Ids of people who have left, in what stays behind (not counted: nothing goes).
      for (const r of q.all.all() as GiftRow[]) {
        const hidden = jsonStrings(r.hidden_from);
        const keptHidden = hidden.filter((id) => members.has(id));
        const buyer = r.buyer_id && members.has(r.buyer_id) ? r.buyer_id : null;
        const createdBy = r.created_by && members.has(r.created_by) ? r.created_by : null;
        if (buyer !== r.buyer_id || createdBy !== r.created_by || keptHidden.length !== hidden.length) {
          q.scrubGift.run({ id: r.id, buyer_id: buyer, created_by: createdBy, hidden_from: JSON.stringify(keptHidden) });
        }
      }
      // An occasion about someone who has left stays about nobody in particular (see `for_everyone`), not everyone.
      for (const o of q.items.all() as { id: string; member_ids: string }[]) {
        const ids = jsonStrings(o.member_ids);
        const kept = ids.filter((id) => members.has(id));
        if (kept.length !== ids.length) q.scrubItem.run(JSON.stringify(kept), o.id);
      }
    })();
    return removed;
  }

  /**
   * Budgets saved before they had a year (year 0) belong to each occasion's coming date. An overall budget
   * on an occasion that can no longer have one (it is about one person) becomes that person's budget.
   */
  function adoptOldBudgets(): void {
    const old = (q.budgets.all() as BudgetRow[]).filter((b) => b.year === 0);
    if (!old.length) return;
    db.transaction(() => {
      for (const b of old) {
        const occasion = occasions.get(b.occasion_id);
        if (!occasion) {
          q.dropBudgetRow.run(b.occasion_id, 0, b.recipient_type, b.recipient_id);
          continue;
        }
        const year = occasions.cycleYear(occasion);
        let type = b.recipient_type;
        let id = b.recipient_id;
        if (type === 'overall' && overallRule(occasion) === 'none' && occasion.memberIds.length === 1) {
          type = 'member';
          id = occasion.memberIds[0];
        }
        const taken = (q.budgetsFor.all(occasion.id, year) as BudgetRow[]).some((x) => x.recipient_type === type && x.recipient_id === id);
        q.dropBudgetRow.run(b.occasion_id, 0, b.recipient_type, b.recipient_id);
        if (!taken) q.setBudget.run(occasion.id, year, type, id, b.amount, b.people_then ?? null);
      }
    })();
  }
  adoptOldBudgets();

  return {
    canSee,
    canSeeId,
    canUseFiles,
    visible,
    everything,
    toGift,
    inCycle,
    progress,
    view,
    viewAll,
    create,
    remove,
    record,
    recipientName,
    read,
    allowanceLeft,
    privateAllowances,
    notesFor,
    childIds,
    forgetOccasion,
    forgetPerson,
    tidy,
    snapshotLinks,
    restoreLinks,
    keepBudgetFrom,
    moveYear,
    budgetKeptFor,
    noteBudgetPeople,
    trashHandlers,
  };
}
