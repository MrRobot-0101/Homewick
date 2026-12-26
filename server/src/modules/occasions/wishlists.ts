/**
 * Wishlists: each member's own list of things they would like.
 *
 * Others can say "I'm getting this", which makes a gift idea for the list's owner — and from then on
 * the ordinary gift rule applies: the owner (the recipient) is never told. For the owner an item's
 * `claims` is always empty, whatever has happened to it.
 *
 * A claim copies the item's title, price and link, so when the owner changes or removes a claimed item
 * the people getting it are told (a notification to them alone — never to the owner).
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { GiftIdea, ID, Wishlist, WishlistClaim, WishlistItem, WishlistWant } from '@homewick/shared';
import { handleSubject } from '../../core/notification-subjects.js';
import { badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import type { Actor } from '../../core/types.js';
import { GIFT_STATUSES, tidyLink, type GiftRow, type GiftStore } from './gifts.js';
import { possessive } from './dates.js';
import { nameOf } from './notes.js';
import { activity, toTrash, type TrashRegistration } from './platform.js';
import { memberViewer, money, toViewer, type Viewer } from './state.js';

/** Recently deleted: a wishlist item. */
export const WISH_TRASH = 'occasions.wishlist';
/** The most things one person's wishlist can hold. */
export const WISHLIST_MAX = 200;
/** How often the people getting an item are told it has changed: so many times in each stretch of time. */
const CHANGE_NEWS_MAX = 3;
const CHANGE_NEWS_MS = 10 * 60_000;

interface WishRow {
  id: string;
  member_id: string;
  title: string;
  link: string;
  price: number | null;
  want: number;
  notes: string;
  created_at: string;
}

const fields = {
  title: z.string().trim().min(1, 'say what it is').max(120),
  memberId: z.string().min(1),
  link: z.string().max(600),
  price: z.number().finite().min(0, 'cannot be negative').max(100_000).nullable(),
  want: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  notes: z.string().trim().max(1000),
};
const createSchema = z.object({
  title: fields.title,
  memberId: fields.memberId.optional(),
  link: fields.link.optional(),
  price: fields.price.optional(),
  want: fields.want.optional(),
  notes: fields.notes.optional(),
});
const patchSchema = z.object({ title: fields.title, link: fields.link, price: fields.price, want: fields.want, notes: fields.notes }).partial();
const claimSchema = z.object({
  occasionId: z.string().min(1).nullable().optional(),
  hiddenFrom: z.array(z.string().min(1)).max(40).optional(),
  hideFromChildren: z.boolean().optional(),
});

export interface WishlistStore {
  /** Every item of every current member, with the claims `viewer` may know about. */
  lists(viewer: Viewer): Wishlist[];
  /** Recently-deleted handlers for wishlist items. */
  trashHandlers(): TrashRegistration[];
}

export function registerWishlists(app: FastifyInstance, gifts: GiftStore): WishlistStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM occasions_wishlist ORDER BY want DESC, created_at, rowid'),
    get: db.prepare('SELECT * FROM occasions_wishlist WHERE id = ?'),
    insert: db.prepare('INSERT INTO occasions_wishlist (id, member_id, title, link, price, want, notes, created_at) VALUES (@id, @member_id, @title, @link, @price, @want, @notes, @created_at)'),
    update: db.prepare('UPDATE occasions_wishlist SET title = @title, link = @link, price = @price, want = @want, notes = @notes WHERE id = @id'),
    remove: db.prepare('DELETE FROM occasions_wishlist WHERE id = ?'),
    countFor: db.prepare('SELECT COUNT(*) AS n FROM occasions_wishlist WHERE member_id = ?'),
    claimedFrom: db.prepare('SELECT id FROM occasions_gifts WHERE wishlist_item_id = ?'),
    relink: db.prepare('UPDATE occasions_gifts SET wishlist_item_id = ? WHERE id = ? AND wishlist_item_id IS NULL'),
    ownSay: db.prepare('SELECT 1 FROM occasions_wishlist_own_say WHERE member_id = ?'),
    addOwnSay: db.prepare('INSERT OR REPLACE INTO occasions_wishlist_own_say (member_id, created_at) VALUES (?, ?)'),
    dropOwnSay: db.prepare('DELETE FROM occasions_wishlist_own_say WHERE member_id = ?'),
  };

  app.services.members?.onRoleChanged?.((memberId, { from, to }) => {
    if ((from === 'child') === (to === 'child')) return;
    if (to === 'child' && app.services.members?.isFormerGrownUp?.(memberId)) q.addOwnSay.run(memberId, nowIso());
    else q.dropOwnSay.run(memberId);
  });

  /** "Jo's wishlist" / "her own wishlist" for activity lines. Wishlist items are for everyone to see, so the line is too. */
  function record(action: string, item: WishRow, actor: Actor, actorId: ID | null): void {
    const owner = app.listMembers().find((m) => m.id === item.member_id)?.name ?? 'someone';
    const whose = actorId === item.member_id ? 'their wishlist' : `${possessive(owner)} wishlist`;
    const by = nameOf(app, actorId);
    const words: Record<string, string> = {
      created: `${by} added “${item.title}” to ${whose}`,
      deleted: `${by} took “${item.title}” off ${whose}`,
      restored: `${by} put “${item.title}” back on ${whose}`,
    };
    activity(app, { action, recordType: WISH_TRASH, recordId: item.id, summary: words[action] ?? `${by} changed “${item.title}” on ${whose}`, url: '/occasions/wishlists', actor });
  }

  /** People keep their own list; an adult can also keep a child's for them, unless the child is a former grown-up. */
  function canEdit(ownerId: ID, viewer: Viewer): boolean {
    if (!viewer.memberId) return false;
    if (ownerId === viewer.memberId) return true;
    return viewer.isAdult && app.listMembers().find((m) => m.id === ownerId)?.role === 'child' && !q.ownSay.get(ownerId);
  }

  /** Claims per item, built ONLY from presents the viewer may see — so never for the owner of the list. */
  function claimsFor(viewer: Viewer): Map<ID, WishlistClaim[]> {
    const out = new Map<ID, WishlistClaim[]>();
    for (const g of gifts.visible(viewer)) {
      if (!g.wishlist_item_id) continue;
      const claim: WishlistClaim = {
        giftId: g.id,
        buyerId: g.buyer_id,
        occasionId: g.occasion_id,
        year: g.year,
        status: (GIFT_STATUSES as readonly string[]).includes(g.status) ? (g.status as WishlistClaim['status']) : 'idea',
      };
      const list = out.get(g.wishlist_item_id);
      if (list) list.push(claim);
      else out.set(g.wishlist_item_id, [claim]);
    }
    return out;
  }

  const toItem = (r: WishRow, claims: WishlistClaim[]): WishlistItem => ({
    id: r.id,
    memberId: r.member_id,
    title: r.title,
    link: r.link,
    price: r.price,
    want: (r.want === 1 || r.want === 3 ? r.want : 2) as WishlistWant,
    notes: r.notes,
    createdAt: r.created_at,
    claims,
  });

  function lists(viewer: Viewer): Wishlist[] {
    const claims = claimsFor(viewer);
    const rows = q.all.all() as WishRow[];
    const members = app.listMembers();
    // The viewer's own list first, then everyone else in the usual order.
    const ordered = [...members.filter((m) => m.id === viewer.memberId), ...members.filter((m) => m.id !== viewer.memberId)];
    return ordered.map((m) => ({
      memberId: m.id,
      canEdit: canEdit(m.id, viewer),
      items: rows.filter((r) => r.member_id === m.id).map((r) => toItem(r, m.id === viewer.memberId ? [] : (claims.get(r.id) ?? []))),
    }));
  }

  /** Who has said "I'm getting this" (and can still see that present), apart from the owner and whoever is making the change. */
  function claimersOf(item: WishRow, actorId: ID): { ids: ID[]; url: string } {
    const members = new Map(app.listMembers().map((m) => [m.id, m]));
    const ids = new Set<ID>();
    let url = '/occasions/gifts';
    for (const g of gifts.everything()) {
      const member = claimerOf(item, g, members);
      if (!member || member.id === actorId) continue;
      ids.add(member.id);
      if (g.occasion_id) url = `/occasions/o/${g.occasion_id}`;
    }
    return { ids: [...ids], url };
  }

  /** The person who is getting this wishlist item through this present, if it is still to give, is not the owner and they may see it. */
  function claimerOf(item: WishRow, g: GiftRow, members: Map<ID, ReturnType<typeof app.listMembers>[number]>): ReturnType<typeof app.listMembers>[number] | null {
    if (g.wishlist_item_id !== item.id || g.status === 'given') return null;
    const who = g.buyer_id ?? g.created_by;
    const member = who ? members.get(who) : undefined;
    if (!member || member.id === item.member_id) return null;
    return gifts.canSee(g, toViewer({ role: member.role, memberId: member.id })) ? member : null;
  }

  // "Changed on their wishlist" news is for the people getting that item, and only while they still are. It is never sent to
  // the owner or to anyone a present is hidden from, and this asks the same question about the person whose notice it is.
  handleSubject(app, 'wish', {
    topics: ['occasions'],
    state(about, memberId) {
      const item = q.get.get(about.id) as WishRow | undefined;
      if (!item) return { open: false, how: 'gone' };
      const members = new Map(app.listMembers().map((m) => [m.id, m]));
      return gifts.everything().some((g) => claimerOf(item, g, members)?.id === memberId) ? { open: true } : { open: false, how: 'gone' };
    },
  });

  /** When each item's "changed" news began this stretch of time, and how often it has gone out since. */
  const changeNews = new Map<ID, { from: number; sent: number }>();
  function mayTellOfChange(itemId: ID): boolean {
    const now = Date.now();
    const news = changeNews.get(itemId);
    if (!news || now - news.from >= CHANGE_NEWS_MS) changeNews.set(itemId, { from: now, sent: 1 });
    else if (news.sent >= CHANGE_NEWS_MAX) return false;
    else news.sent += 1;
    return true;
  }

  function tellClaimers(item: WishRow, actorId: ID, what: 'changed' | 'removed'): void {
    const { ids, url } = claimersOf(item, actorId);
    // Never an empty list: that would mean everyone, the owner included.
    if (!ids.length) return;
    if (what === 'changed' && !mayTellOfChange(item.id)) return;
    const owner = app.listMembers().find((m) => m.id === item.member_id)?.name ?? 'Someone';
    void app.services.notify
      ?.send({
        kind: 'occasion',
        title: what === 'changed' ? `“${item.title}” changed on ${possessive(owner)} wishlist` : `“${item.title}” is off ${possessive(owner)} wishlist`,
        body: what === 'changed' ? 'You said you’re getting this — check it is still what they want.' : 'You said you’re getting this. Your present idea is still there; you may want to think again.',
        url,
        memberIds: ids,
        dedupeKey: `wish-${what}:${item.id}:${what === 'changed' ? Date.now() : 'gone'}`,
        // A newer change replaces the older one. "Removed" is news about something that is gone, so it has no subject to end with.
        ...(what === 'changed' ? { about: { type: 'wish', id: item.id } } : {}),
      })
      .catch((err: unknown) => app.log.warn({ err }, 'occasions: could not tell the people getting a wishlist item'));
  }

  const checkRoom = (memberId: ID): void => {
    if ((q.countFor.get(memberId) as { n: number }).n >= WISHLIST_MAX) throw badRequest(`That wishlist is full (${WISHLIST_MAX} things). Take something off first.`);
  };

  const getRow = (id: ID): WishRow => {
    const row = q.get.get(id) as WishRow | undefined;
    if (!row) throw notFound('No such wishlist item');
    return row;
  };

  app.get('/api/occasions/wishlists', async (req): Promise<Wishlist[]> => lists(memberViewer(req)));

  app.get('/api/occasions/wishlists/:memberId', async (req): Promise<Wishlist> => {
    const found = lists(memberViewer(req)).find((l) => l.memberId === (req.params as { memberId: string }).memberId);
    if (!found) throw notFound('No such person');
    return found;
  });

  app.post('/api/occasions/wishlists/items', async (req): Promise<WishlistItem> => {
    const viewer = memberViewer(req);
    const input = parse(createSchema, req.body);
    const ownerId = input.memberId ?? viewer.memberId;
    if (!app.listMembers().some((m) => m.id === ownerId)) throw badRequest('memberId: that person is not in this household');
    if (!canEdit(ownerId, viewer)) throw forbidden('You can only add to your own wishlist (grown-ups can add to a child’s)');
    checkRoom(ownerId);
    const row: WishRow = {
      id: newId(),
      member_id: ownerId,
      title: input.title,
      link: tidyLink(input.link ?? ''),
      price: input.price === undefined || input.price === null ? null : money(input.price),
      want: input.want ?? 2,
      notes: input.notes ?? '',
      created_at: nowIso(),
    };
    q.insert.run(row);
    record('created', row, req, viewer.memberId);
    app.bus.publish('occasions');
    return toItem(row, []);
  });

  app.patch('/api/occasions/wishlists/items/:id', async (req): Promise<WishlistItem> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    if (!canEdit(current.member_id, viewer)) throw forbidden('That is someone else’s wishlist');
    const patch = parse(patchSchema, req.body);
    const next: WishRow = {
      ...current,
      title: patch.title ?? current.title,
      link: patch.link === undefined ? current.link : tidyLink(patch.link),
      price: patch.price === undefined ? current.price : patch.price === null ? null : money(patch.price),
      want: patch.want ?? current.want,
      notes: patch.notes ?? current.notes,
    };
    q.update.run(next);
    if (next.title !== current.title || next.link !== current.link || next.price !== current.price || next.notes !== current.notes) tellClaimers(next, viewer.memberId, 'changed');
    app.bus.publish('occasions');
    return toItem(next, current.member_id === viewer.memberId ? [] : (claimsFor(viewer).get(next.id) ?? []));
  });

  app.delete('/api/occasions/wishlists/items/:id', async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    if (!canEdit(current.member_id, viewer)) throw forbidden('That is someone else’s wishlist');
    // Any present that came from it stays with whoever is buying it (the link to the item is cleared by the database).
    tellClaimers(current, viewer.memberId, 'removed');
    // Which presents came from it, so putting it back can link them up again (never shown to anyone).
    const claimed = (q.claimedFrom.all(current.id) as { id: string }[]).map((r) => r.id);
    q.remove.run(current.id);
    const ownerIsChild = app.listMembers().find((m) => m.id === current.member_id)?.role === 'child';
    toTrash(app, { recordType: WISH_TRASH, recordId: current.id, title: current.title, snapshot: { item: current, claimed }, actor: req, childrenMayRestore: ownerIsChild });
    record('deleted', current, req, viewer.memberId);
    app.bus.publish('occasions');
    return { ok: true };
  });

  /** "I'm getting this": make a gift idea for the list's owner, bought by the caller. */
  app.post('/api/occasions/wishlists/items/:id/claim', async (req): Promise<GiftIdea> => {
    const viewer = memberViewer(req);
    const item = getRow((req.params as { id: string }).id);
    if (item.member_id === viewer.memberId) throw badRequest('That is on your own wishlist — someone else has to get it for you');
    const input = parse(claimSchema, req.body ?? {});
    // Refuse a second claim only when the caller can already see the first; one hidden from them stays a secret.
    const existing = (claimsFor(viewer).get(item.id) ?? []).filter((c) => c.status !== 'given');
    if (existing.length) {
      const who = existing[0].buyerId === viewer.memberId ? 'You are' : `${app.listMembers().find((m) => m.id === existing[0].buyerId)?.name ?? 'Someone'} is`;
      throw httpError(409, 'already_claimed', `${who} already getting this`);
    }
    const row: GiftRow = gifts.create(
      {
        recipient: { type: 'member', id: item.member_id },
        name: item.title,
        occasionId: input.occasionId ?? null,
        price: item.price,
        link: item.link,
        buyerId: viewer.memberId,
        hiddenFrom: input.hiddenFrom,
        hideFromChildren: input.hideFromChildren,
      },
      viewer,
      { wishlistItemId: item.id },
    );
    // A present like any other: never a word to the list's owner.
    const owner = app.listMembers().find((m) => m.id === item.member_id)?.name ?? 'someone';
    gifts.record('created', [row], req, viewer.memberId, `${nameOf(app, viewer.memberId)} is getting something from ${possessive(owner)} wishlist`);
    app.bus.publish('occasions');
    app.bus.publish('agenda');
    return gifts.toGift(row, viewer);
  });

  /** The caller changes their mind: their own not-yet-given claim on this item goes. */
  app.delete('/api/occasions/wishlists/items/:id/claim', async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const item = getRow((req.params as { id: string }).id);
    const mine = gifts.visible(viewer).filter((g) => g.wishlist_item_id === item.id && g.buyer_id === viewer.memberId && g.status !== 'given');
    if (!mine.length) throw notFound('You have not said you are getting this');
    // As with any present, a child removes only one they added themselves.
    const removable = viewer.isChild ? mine.filter((g) => g.created_by === viewer.memberId) : mine;
    if (!removable.length) throw forbidden('A grown-up added this present. Ask them to change it.');
    for (const g of removable) gifts.remove(g, req, viewer.memberId);
    app.bus.publish('occasions');
    app.bus.publish('agenda');
    return { ok: true };
  });

  function trashHandlers(): TrashRegistration[] {
    return [
      {
        recordType: WISH_TRASH,
        handler: {
          restore(snapshot, by) {
            const s = (snapshot ?? {}) as { item?: WishRow; claimed?: unknown };
            const item = s.item;
            if (!item || typeof item.id !== 'string') throw badRequest('This can’t be put back');
            if (!app.listMembers().some((m) => m.id === item.member_id)) throw badRequest('Whoever’s wishlist it was is no longer in the family list');
            const viewer = toViewer(by);
            if (!canEdit(item.member_id, viewer)) throw forbidden('That is someone else’s wishlist');
            checkRoom(item.member_id);
            // Same id: putting it back twice is refused by the database, never doubled.
            q.insert.run(item);
            for (const giftId of Array.isArray(s.claimed) ? s.claimed : []) if (typeof giftId === 'string') q.relink.run(item.id, giftId);
            record('restored', item, { memberId: by.memberId }, by.memberId);
            app.bus.publish('occasions');
          },
        },
      },
    ];
  }

  return { lists, trashHandlers };
}
