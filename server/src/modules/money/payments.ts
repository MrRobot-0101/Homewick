/**
 * Regular payments (direct debits, standing orders, subscriptions), the unified list of every
 * cost ("commitments"), what Money remembers about costs it does not own, and price changes.
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { IsoDate, MoneyCommitment, MoneyCommitmentDetail, MoneyMergeEntry, MoneyPriceChange, RegularPayment, RegularPaymentKind } from '@homewick/shared';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import { canBePrivate, isFrequency, paymentDayOf, visibleTo, type Cmt, type Engine } from './engine.js';
import { keepDeleted, logActivity, moneyChange, nameOf, textChange } from './hooks.js';
import { maskFor } from './views.js';
import { gbp, monthlyPence, nextOccurrence, toPence, toPounds, waitingStart, yearlyPence } from './maths.js';
import { amount, checkMembers, MAX_PENCE, dayInMonth, frequency, isoDate, memberId, note, rescheduleFrom, scheduleFrom, startOf, webAddress } from './schemas.js';
import { jsonStrings, paymentRef, refOf, type MergeRow, type PaymentRow, type PrefsRow, type PriceChangeRow } from './store.js';

const PAYMENT_KINDS = ['direct-debit', 'standing-order', 'subscription', 'card', 'other'] as const satisfies readonly RegularPaymentKind[];
const FREQ_WORDS: Record<string, string> = { weekly: 'a week', fortnightly: 'a fortnight', 'four-weekly': 'every four weeks', monthly: 'a month', quarterly: 'a quarter', yearly: 'a year' };

const paymentFields = {
  name: z.string().trim().min(1, 'give it a name').max(80),
  amount,
  kind: z.enum(PAYMENT_KINDS),
  category: z.string().min(1).max(40),
  frequency,
  paymentDay: dayInMonth.nullable(),
  nextDate: isoDate.nullable(),
  account: z.string().trim().max(60),
  memberIds: z.array(memberId).max(30),
  contractEnd: isoDate.nullable(),
  noticeDays: z.number().int().min(0).max(366).nullable(),
  endsOn: isoDate.nullable(),
  cancelUrl: webAddress.nullable(),
  notes: z.string().trim().max(2000),
  essential: z.boolean(),
  trialEnds: isoDate.nullable(),
  lastReviewed: isoDate.nullable(),
  linked: z.object({ module: z.string().min(1).max(40), id: z.string().min(1).max(120) }).nullable(),
  archived: z.boolean(),
};
const createSchema = z.object(paymentFields).partial().required({ name: true, amount: true });
const patchSchema = z.object(paymentFields).partial().extend({ keepHistory: z.boolean().optional() });

const prefsSchema = z
  .object({
    essential: z.boolean().nullable(),
    ignored: z.boolean(),
    noticeDays: z.number().int().min(0).max(366).nullable(),
    cancelUrl: webAddress.nullable(),
    memberIds: z.array(memberId).max(30),
    lastReviewed: isoDate.nullable(),
    separate: z.boolean(),
    sameAs: z.string().min(1).max(200).nullable(),
  })
  .partial();

const changeSchema = z.object({
  ref: z.string().min(1).max(200),
  effectiveDate: isoDate,
  newAmount: amount.optional(),
  /** May be negative for a price cut. */
  increaseAmount: z.number().finite().min(-10_000_000).max(10_000_000).optional(),
  increasePercent: z.number().finite().min(-100).max(1000).optional(),
  /** For filling in history: what it cost before. */
  oldAmount: amount.optional(),
  note: note.optional(),
});

export interface Payments {
  view(row: PaymentRow, viewer: string | null): RegularPayment;
}

export function registerPayments(engine: Engine): Payments {
  const { app, db } = engine.state;
  const q = {
    get: db.prepare('SELECT * FROM money_payments WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO money_payments (id, name, kind, category, amount_pence, frequency, payment_day, anchor_date, account, member_ids, contract_end,
         notice_days, ends_on, cancel_url, notes, essential, trial_ends, last_reviewed, linked_module, linked_id, archived, created_at, updated_at, starts_on, start_noted)
       VALUES (@id, @name, @kind, @category, @amount_pence, @frequency, @payment_day, @anchor_date, @account, @member_ids, @contract_end,
         @notice_days, @ends_on, @cancel_url, @notes, @essential, @trial_ends, @last_reviewed, @linked_module, @linked_id, @archived, @created_at, @updated_at, @starts_on, @start_noted)`,
    ),
    update: db.prepare(
      `UPDATE money_payments SET name = @name, kind = @kind, category = @category, amount_pence = @amount_pence, frequency = @frequency,
         payment_day = @payment_day, anchor_date = @anchor_date, account = @account, member_ids = @member_ids, contract_end = @contract_end,
         notice_days = @notice_days, ends_on = @ends_on, cancel_url = @cancel_url, notes = @notes, essential = @essential, trial_ends = @trial_ends,
         last_reviewed = @last_reviewed, linked_module = @linked_module, linked_id = @linked_id, archived = @archived, updated_at = @updated_at,
         starts_on = @starts_on, start_noted = @start_noted
       WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM money_payments WHERE id = ?'),
    changesOf: db.prepare('SELECT * FROM money_price_changes WHERE ref = ?'),
    merges: db.prepare('SELECT * FROM money_merge_log ORDER BY at DESC, rowid DESC LIMIT 200'),
    merge: db.prepare('SELECT * FROM money_merge_log WHERE id = ?'),
    latestMergeFor: db.prepare('SELECT id FROM money_merge_log WHERE ref = ? AND undone_at IS NULL ORDER BY at DESC, rowid DESC LIMIT 1'),
    insertMerge: db.prepare(
      `INSERT INTO money_merge_log (id, at, member_id, action, ref, label, other_ref, other_label, before_same_as, before_separate)
       VALUES (@id, @at, @member_id, @action, @ref, @label, @other_ref, @other_label, @before_same_as, @before_separate)`,
    ),
    undoMerge: db.prepare('UPDATE money_merge_log SET undone_at = ?, undone_by = ? WHERE id = ?'),
    setReviewed: db.prepare('UPDATE money_payments SET last_reviewed = ?, updated_at = ? WHERE id = ?'),
    insertChange: db.prepare(
      'INSERT INTO money_price_changes (id, ref, effective_date, old_pence, new_pence, note, applied, created_at) VALUES (@id, @ref, @effective_date, @old_pence, @new_pence, @note, @applied, @created_at)',
    ),
    change: db.prepare('SELECT * FROM money_price_changes WHERE id = ?'),
    removeChange: db.prepare('DELETE FROM money_price_changes WHERE id = ?'),
    removeChangesFor: db.prepare('DELETE FROM money_price_changes WHERE ref = ?'),
    removePendingOn: db.prepare('DELETE FROM money_price_changes WHERE ref = ? AND effective_date = ? AND applied = 0'),
    prefs: db.prepare('SELECT * FROM money_cost_prefs WHERE ref = ?'),
    savePrefs: db.prepare(
      `INSERT INTO money_cost_prefs (ref, essential, ignored, notice_days, cancel_url, member_ids, last_reviewed, updated_at, separate, same_as)
       VALUES (@ref, @essential, @ignored, @notice_days, @cancel_url, @member_ids, @last_reviewed, @updated_at, @separate, @same_as)
       ON CONFLICT(ref) DO UPDATE SET essential = excluded.essential, ignored = excluded.ignored, notice_days = excluded.notice_days,
         cancel_url = excluded.cancel_url, member_ids = excluded.member_ids, last_reviewed = excluded.last_reviewed, updated_at = excluded.updated_at,
         separate = excluded.separate, same_as = excluded.same_as`,
    ),
  };

  /** May this grown-up be told of a link to this cost? */
  const linkShown = (ref: string, viewer: string | null): boolean => !canBePrivate(ref) || seenBy(viewer).some((c) => c.ref === ref);

  function view(r: PaymentRow, viewer: string | null): RegularPayment {
    const freq = isFrequency(r.frequency) ? r.frequency : 'monthly';
    const members = engine.knownMembers();
    const today = engine.today();
    return {
      id: r.id,
      name: r.name,
      kind: (PAYMENT_KINDS as readonly string[]).includes(r.kind) ? (r.kind as RegularPaymentKind) : 'other',
      category: engine.categoryOr(r.category),
      amount: toPounds(r.amount_pence),
      frequency: freq,
      paymentDay: paymentDayOf(r),
      nextDate: nextOccurrence({ frequency: freq, anchor: r.anchor_date, anchorDay: r.payment_day, endsOn: r.ends_on, start: r.starts_on }, today),
      account: r.account,
      memberIds: jsonStrings(r.member_ids).filter((id) => members.has(id)),
      contractEnd: r.contract_end,
      noticeDays: r.notice_days,
      endsOn: r.ends_on,
      cancelUrl: r.cancel_url,
      notes: r.notes,
      essential: r.essential === 1,
      trialEnds: r.trial_ends,
      lastReviewed: r.last_reviewed,
      linked: r.linked_module && r.linked_id && linkShown(refOf(r.linked_module, r.linked_id), viewer) ? { module: r.linked_module, id: r.linked_id } : null,
      startsOn: waitingStart(freq, r.starts_on, r.start_noted ?? r.updated_at, today),
      archived: r.archived === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      monthly: toPounds(monthlyPence(r.amount_pence, freq)),
      yearly: toPounds(yearlyPence(r.amount_pence, freq)),
    };
  }

  const getRow = (id: string): PaymentRow => {
    const row = q.get.get(id) as PaymentRow | undefined;
    if (!row) throw notFound('No such payment');
    return row;
  };

  function checkCategory(id: string): string {
    const found = engine.categories(true).find((c) => c.id === id);
    if (!found) throw badRequest('category: no such category');
    return found.id;
  }

  /** A payment can only stand in for a cost that exists, is not one of Money's own, and is not already covered. */
  function checkLinked(linked: { module: string; id: string } | null | undefined, selfId: string | null, viewer: string | null): { module: string; id: string } | null {
    if (!linked) return null;
    if (linked.module === 'money') throw badRequest('linked: choose something from another part of Homewick');
    const ref = refOf(linked.module, linked.id);
    const target = seenBy(viewer).find((c) => c.ref === ref);
    if (!target) throw badRequest('linked: that cost is not there any more');
    if (target.coveredBy && target.coveredBy !== (selfId ? paymentRef(selfId) : null)) throw badRequest('linked: another regular payment is already linked to that');
    return linked;
  }

  /**
   * The link a payment keeps once it is saved. A link to a cost that has since been deleted is dropped
   * (it stands in for nothing); one to an area that is only switched off is kept for when it comes back.
   */
  function keptLink(module: string | null, id: string | null): { module: string; id: string } | null {
    if (!module || !id) return null;
    if (!app.moduleEnabled(module)) return { module, id };
    return engine.find(refOf(module, id)) ? { module, id } : null;
  }

  /** The costs this grown-up may see on their own line. To them, the rest do not exist. */
  const seenBy = (viewer: string | null): Cmt[] => engine.all().filter((c) => visibleTo(c.privateTo, viewer));

  const findOr404 = (ref: unknown, list: Cmt[]): Cmt => {
    const c = typeof ref === 'string' && ref ? list.find((x) => x.ref === ref) : undefined;
    if (!c) throw notFound('That cost is not there any more');
    return c;
  };

  /** One cost as this grown-up gets it: nothing in it points at a cost they may not see. */
  function viewFor(ref: string, viewer: string | null): MoneyCommitment {
    const list = seenBy(viewer);
    return engine.view(findOr404(ref, list), list);
  }

  /**
   * For an activity line naming these costs: everyone (undefined), or only the grown-ups who may see them all. One
   * cost can be listed more than once, for different grown-ups: seeing any of those is seeing it.
   */
  function audienceFor(...costs: (Cmt | undefined)[]): string[] | undefined {
    const hidden = costs.filter((c): c is Cmt => !!c?.privateTo);
    if (!hidden.length) return undefined;
    const refs = [...new Set(hidden.map((c) => c.ref))];
    return engine.adultIds().filter((id) => refs.every((ref) => hidden.some((c) => c.ref === ref && visibleTo(c.privateTo, id))));
  }

  /* ──────────────────────────── Regular payments ──────────────────────────── */

  app.get('/api/money/payments', { config: { adult: true } }, async (req): Promise<RegularPayment[]> => {
    const flag = (req.query as { includeArchived?: string }).includeArchived;
    engine.settle();
    return engine.payments(flag === '1' || flag === 'true').map((r) => view(r, req.auth!.memberId));
  });

  app.post('/api/money/payments', { config: { adult: true } }, async (req): Promise<RegularPayment> => {
    const input = parse(createSchema, req.body);
    const kind = input.kind ?? 'direct-debit';
    const freq = input.frequency ?? 'monthly';
    const today = engine.today();
    const { anchor, day } = scheduleFrom(freq, input.nextDate, input.paymentDay, today);
    if (freq === 'one-off' && !anchor) throw badRequest('nextDate: a one-off payment needs its date');
    const linked = checkLinked(input.linked, null, req.auth!.memberId);
    const now = nowIso();
    const row: PaymentRow = {
      id: newId(),
      name: input.name,
      kind,
      category: checkCategory(input.category ?? (kind === 'subscription' ? 'subscriptions' : 'other')),
      amount_pence: toPence(input.amount),
      frequency: freq,
      payment_day: day,
      anchor_date: anchor,
      account: input.account ?? '',
      member_ids: JSON.stringify(checkMembers(input.memberIds ?? [], engine.knownMembers(), false)),
      contract_end: input.contractEnd ?? null,
      notice_days: input.noticeDays ?? null,
      ends_on: input.endsOn ?? null,
      cancel_url: input.cancelUrl ?? null,
      notes: input.notes ?? '',
      essential: (input.essential ?? kind !== 'subscription') ? 1 : 0,
      trial_ends: input.trialEnds ?? null,
      last_reviewed: input.lastReviewed ?? null,
      linked_module: linked?.module ?? null,
      linked_id: linked?.id ?? null,
      archived: input.archived ? 1 : 0,
      created_at: now,
      updated_at: now,
      starts_on: startOf(freq, anchor, day, today),
      start_noted: today,
    };
    q.insert.run(row);
    logActivity(app, req, {
      action: 'created',
      recordType: 'money.payment',
      recordId: row.id,
      summary: `${nameOf(app, req)} added ${row.name}: ${gbp(row.amount_pence)} ${freq === 'one-off' ? 'once' : (FREQ_WORDS[freq] ?? '')}`.trim(),
      url: `/money/costs/${encodeURIComponent(paymentRef(row.id))}`,
    });
    engine.changed(linked?.module === 'renewals');
    return view(row, req.auth!.memberId);
  });

  app.get('/api/money/payments/:id', { config: { adult: true } }, async (req): Promise<RegularPayment> => {
    engine.settle();
    return view(getRow((req.params as { id: string }).id), req.auth!.memberId);
  });

  app.patch('/api/money/payments/:id', { config: { adult: true } }, async (req): Promise<RegularPayment> => {
    engine.settle();
    const current = getRow((req.params as { id: string }).id);
    const patch = parse(patchSchema, req.body);
    const today = engine.today();
    const freq = patch.frequency ?? current.frequency;
    const waiting = waitingStart(current.frequency, current.starts_on, current.start_noted ?? current.updated_at, today);
    const { anchor, day } = rescheduleFrom(
      { frequency: current.frequency, anchor: current.anchor_date, day: current.payment_day, startsOn: waiting },
      { frequency: patch.frequency, nextDate: patch.nextDate, day: patch.paymentDay },
      today,
    );
    if (freq === 'one-off' && !anchor) throw badRequest('nextDate: a one-off payment needs its date');
    // Someone the linked cost is kept from is not told of the link, so their "not linked" leaves it as it is.
    const held = current.linked_module && current.linked_id ? refOf(current.linked_module, current.linked_id) : null;
    const unseen = held !== null && !linkShown(held, req.auth!.memberId);
    // Sending back the link the payment already has (as the form does) is no change, even when that cost has gone.
    const sameLink =
      patch.linked !== undefined &&
      (patch.linked === null ? !held || unseen : patch.linked.module === current.linked_module && patch.linked.id === current.linked_id && !(unseen && engine.find(held!)));
    const linked = patch.linked === undefined || sameLink ? keptLink(current.linked_module, current.linked_id) : checkLinked(patch.linked, current.id, req.auth!.memberId);
    const amountPence = patch.amount === undefined ? current.amount_pence : toPence(patch.amount);
    const sameDates = anchor === current.anchor_date && freq === current.frequency;
    const next: PaymentRow = {
      ...current,
      name: patch.name ?? current.name,
      kind: patch.kind ?? current.kind,
      category: patch.category === undefined ? current.category : checkCategory(patch.category),
      amount_pence: amountPence,
      frequency: freq,
      payment_day: day,
      anchor_date: anchor,
      account: patch.account ?? current.account,
      member_ids: patch.memberIds === undefined ? current.member_ids : JSON.stringify(checkMembers(patch.memberIds, engine.knownMembers(), false)),
      contract_end: patch.contractEnd === undefined ? current.contract_end : patch.contractEnd,
      notice_days: patch.noticeDays === undefined ? current.notice_days : patch.noticeDays,
      ends_on: patch.endsOn === undefined ? current.ends_on : patch.endsOn,
      cancel_url: patch.cancelUrl === undefined ? current.cancel_url : patch.cancelUrl,
      notes: patch.notes ?? current.notes,
      essential: patch.essential === undefined ? current.essential : patch.essential ? 1 : 0,
      trial_ends: patch.trialEnds === undefined ? current.trial_ends : patch.trialEnds,
      last_reviewed: patch.lastReviewed === undefined ? current.last_reviewed : patch.lastReviewed,
      linked_module: linked?.module ?? null,
      linked_id: linked?.id ?? null,
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
      updated_at: nowIso(),
      starts_on: sameDates ? current.starts_on : startOf(freq, anchor, day, today),
      // A new day of the month for one not started yet keeps the day it is judged from.
      start_noted: sameDates || (waiting && patch.nextDate === undefined) ? current.start_noted : today,
    };
    db.transaction(() => {
      q.update.run(next);
      // A new price is worth remembering: it is how "what did this used to cost?" gets answered later.
      if (amountPence !== current.amount_pence && patch.keepHistory !== false && freq === current.frequency) {
        q.insertChange.run({
          id: newId(),
          ref: paymentRef(current.id),
          effective_date: today,
          old_pence: current.amount_pence,
          new_pence: amountPence,
          note: '',
          applied: 1,
          created_at: nowIso(),
        });
      }
    })();
    logActivity(app, req, {
      action: next.archived !== current.archived ? (next.archived ? 'archived' : 'restored') : 'updated',
      recordType: 'money.payment',
      recordId: next.id,
      summary: `${nameOf(app, req)} ${next.archived !== current.archived ? (next.archived ? 'archived' : 'brought back') : 'changed'} ${next.name}`,
      changes: [
        textChange('Name', current.name, next.name),
        moneyChange('Amount', current.amount_pence, next.amount_pence),
        textChange('How often', current.frequency, next.frequency),
        textChange('Next date', current.anchor_date, next.anchor_date),
        textChange('Free trial ends', current.trial_ends, next.trial_ends),
      ],
      url: `/money/costs/${encodeURIComponent(paymentRef(next.id))}`,
    });
    engine.changed(current.linked_module === 'renewals' || next.linked_module === 'renewals');
    return view(next, req.auth!.memberId);
  });

  app.delete('/api/money/payments/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = getRow((req.params as { id: string }).id);
    const changes = q.changesOf.all(paymentRef(row.id)) as PriceChangeRow[];
    db.transaction(() => {
      q.remove.run(row.id);
      q.removeChangesFor.run(paymentRef(row.id));
    })();
    // Kept in Recently deleted with its price history; its receipts stay until it is removed for good.
    if (app.services.trash) keepDeleted(app, req, { recordType: 'money.payment', recordId: row.id, title: `${row.name} (${gbp(row.amount_pence)})`, snapshot: { payment: row, changes } });
    else app.services.attachments?.removeFor('money.payment', row.id);
    logActivity(app, req, { action: 'deleted', recordType: 'money.payment', recordId: row.id, summary: `${nameOf(app, req)} deleted ${row.name}`, url: '/money/costs' });
    engine.changed(row.linked_module === 'renewals');
    return { ok: true };
  });

  // Put back exactly as it was: same id (so never twice), same price history.
  app.services.trash?.handler('money.payment', {
    module: 'money',
    restore(snapshot) {
      const snap = snapshot as { payment: PaymentRow; changes: PriceChangeRow[] };
      // A stored payment may not say which day its first date was given.
      q.insert.run({ ...snap.payment, start_noted: snap.payment.start_noted ?? null });
      for (const c of snap.changes ?? []) q.insertChange.run(c);
      engine.changed(snap.payment.linked_module === 'renewals');
    },
    purge(snapshot) {
      const snap = snapshot as { payment?: PaymentRow };
      if (snap.payment?.id) app.services.attachments?.removeFor('money.payment', snap.payment.id);
    },
  });

  app.post('/api/money/payments/:id/reviewed', { config: { adult: true } }, async (req): Promise<RegularPayment> => {
    const row = getRow((req.params as { id: string }).id);
    q.setReviewed.run(engine.today(), nowIso(), row.id);
    engine.changed();
    return view(getRow(row.id), req.auth!.memberId);
  });

  /* ────────────────────────────── Commitments ─────────────────────────────── */

  app.get('/api/money/commitments', { config: { adult: true } }, async (req): Promise<MoneyCommitment[]> => {
    // Someone else's private presents appear only combined, as "Presents".
    const list = maskFor(engine.all(), req.auth!.memberId);
    return list.map((c) => engine.view(c, list)).sort((a, b) => b.monthly - a.monthly || a.label.localeCompare(b.label));
  });

  app.get('/api/money/commitments/detail', { config: { adult: true } }, async (req): Promise<MoneyCommitmentDetail> => {
    const list = seenBy(req.auth!.memberId);
    return engine.detail(findOr404((req.query as { ref?: string }).ref, list), list);
  });

  function savePrefs(c: Cmt, patch: z.infer<typeof prefsSchema>, list?: Cmt[]): void {
    const current = q.prefs.get(c.ref) as PrefsRow | undefined;
    if (patch.noticeDays != null && c.kind !== 'renewal') throw badRequest('noticeDays: a notice period can only be kept for renewals and regular payments');
    if (patch.sameAs) {
      const other = (list ?? engine.all()).find((x) => x.ref === patch.sameAs);
      if (!other || other.ref === c.ref) throw badRequest('sameAs: that cost is not there any more');
      if (other.duplicateOf === c.ref || (other.module !== 'money' && (q.prefs.get(other.ref) as PrefsRow | undefined)?.same_as === c.ref)) {
        throw badRequest('sameAs: that one is already counted as this one');
      }
    }
    // "The same as that one" and "a different bill" undo each other.
    const separate = patch.separate !== undefined ? patch.separate : patch.sameAs ? false : current?.separate === 1;
    const sameAs = patch.sameAs !== undefined ? patch.sameAs : patch.separate ? null : (current?.same_as ?? null);
    q.savePrefs.run({
      ref: c.ref,
      essential: patch.essential === undefined ? (current?.essential ?? null) : patch.essential === null ? null : patch.essential ? 1 : 0,
      ignored: patch.ignored === undefined ? (current?.ignored ?? 0) : patch.ignored ? 1 : 0,
      notice_days: patch.noticeDays === undefined ? (current?.notice_days ?? null) : patch.noticeDays,
      cancel_url: patch.cancelUrl === undefined ? (current?.cancel_url ?? null) : patch.cancelUrl,
      member_ids: patch.memberIds === undefined ? (current?.member_ids ?? '[]') : JSON.stringify(checkMembers(patch.memberIds, engine.knownMembers(), false)),
      last_reviewed: patch.lastReviewed === undefined ? (current?.last_reviewed ?? null) : patch.lastReviewed,
      updated_at: nowIso(),
      separate: separate ? 1 : 0,
      same_as: sameAs,
    });
  }

  /** Note a "same bill" / "different bills" decision in the audit trail (and the activity log), so it can be undone. */
  function noteDecision(req: FastifyRequest, c: Cmt, before: PrefsRow | undefined, list: Cmt[]): void {
    const after = q.prefs.get(c.ref) as PrefsRow | undefined;
    const [sameBefore, sameAfter] = [before?.same_as ?? null, after?.same_as ?? null];
    const [sepBefore, sepAfter] = [before?.separate === 1, after?.separate === 1];
    if (sameBefore === sameAfter && sepBefore === sepAfter) return;
    const action: MoneyMergeEntry['action'] = sameAfter ? 'merged' : sepAfter ? 'separated' : 'unmerged';
    const otherRef = sameAfter ?? sameBefore;
    const other = otherRef ? list.find((x) => x.ref === otherRef) : undefined;
    const row: MergeRow = {
      id: newId(),
      at: nowIso(),
      member_id: req.auth!.memberId,
      action,
      ref: c.ref,
      label: c.label,
      other_ref: otherRef,
      other_label: other?.label ?? null,
      before_same_as: sameBefore,
      before_separate: sepBefore ? 1 : 0,
      undone_at: null,
      undone_by: null,
    };
    q.insertMerge.run(row);
    const name = nameOf(app, req);
    logActivity(app, req, {
      action: action === 'merged' ? 'merged' : action === 'separated' ? 'kept-apart' : 'unmerged',
      recordType: 'money.cost',
      recordId: c.ref,
      summary:
        action === 'merged'
          ? `${name} counted ${c.label} once, as ${other?.label ?? 'another cost'}`
          : action === 'separated'
            ? `${name} said ${c.label} is a different bill${other ? ` from ${other.label}` : ''}`
            : `${name} counted ${c.label} on its own again`,
      url: '/money/costs',
      onlyFor: audienceFor(c, other),
    });
  }

  app.put('/api/money/commitments/prefs', { config: { adult: true } }, async (req): Promise<MoneyCommitment> => {
    const list = seenBy(req.auth!.memberId);
    const c = findOr404((req.query as { ref?: string }).ref, list);
    const input = parse(prefsSchema, req.body);
    // Money's own payments keep their details on the payment itself; only "same bill or not" is kept here
    // (two payments typed in twice, say).
    if (c.module === 'money' && Object.entries(input).some(([k, v]) => v !== undefined && k !== 'separate' && k !== 'sameAs')) throw badRequest('That one lives in Money — change it there');
    const before = q.prefs.get(c.ref) as PrefsRow | undefined;
    savePrefs(c, input, list);
    noteDecision(req, c, before, list);
    engine.changed();
    return viewFor(c.ref, req.auth!.memberId);
  });

  /* ────────────────────── "Same bill?" decisions and undoing them ────────────────────── */

  function mergeView(r: MergeRow, latest: (ref: string) => string | null): MoneyMergeEntry {
    const members = engine.knownMembers();
    return {
      id: r.id,
      at: r.at,
      memberId: r.member_id && members.has(r.member_id) ? r.member_id : null,
      action: r.action === 'merged' || r.action === 'separated' ? r.action : 'unmerged',
      ref: r.ref,
      label: r.label,
      otherRef: r.other_ref,
      otherLabel: r.other_label,
      undoneAt: r.undone_at,
      undoneBy: r.undone_by && members.has(r.undone_by) ? r.undone_by : null,
      canUndo: r.undone_at === null && latest(r.ref) === r.id,
    };
  }
  const latestFor = (ref: string): string | null => (q.latestMergeFor.get(ref) as { id: string } | undefined)?.id ?? null;

  /** A decision about a cost the viewer may not see on its own (someone's private present) is not there for them. */
  function decisionsFor(viewer: string | null): (r: MergeRow) => boolean {
    const all = engine.all();
    const seen = new Set(all.filter((c) => visibleTo(c.privateTo, viewer)).map((c) => c.ref));
    const hiddenRefs = new Set(all.filter((c) => !seen.has(c.ref)).map((c) => c.ref));
    // A present budget that is no longer reported (all spent, say) does not say who it was kept from: it stays unlisted.
    const withheld = (ref: string) => hiddenRefs.has(ref) || (canBePrivate(ref) && !seen.has(ref));
    return (r) => !withheld(r.ref) && !(r.other_ref && withheld(r.other_ref));
  }

  app.get('/api/money/merges', { config: { adult: true } }, async (req): Promise<MoneyMergeEntry[]> =>
    (q.merges.all() as MergeRow[]).filter(decisionsFor(req.auth!.memberId)).map((r) => mergeView(r, latestFor)),
  );

  app.post('/api/money/merges/:id/undo', { config: { adult: true } }, async (req): Promise<MoneyMergeEntry> => {
    const row = q.merge.get((req.params as { id: string }).id) as MergeRow | undefined;
    if (!row || !decisionsFor(req.auth!.memberId)(row)) throw notFound('No such decision');
    if (row.undone_at !== null) throw badRequest('That has already been undone');
    if (latestFor(row.ref) !== row.id) throw badRequest('A later decision about this cost has replaced that one — undo that first');
    const current = q.prefs.get(row.ref) as PrefsRow | undefined;
    db.transaction(() => {
      q.savePrefs.run({
        ref: row.ref,
        essential: current?.essential ?? null,
        ignored: current?.ignored ?? 0,
        notice_days: current?.notice_days ?? null,
        cancel_url: current?.cancel_url ?? null,
        member_ids: current?.member_ids ?? '[]',
        last_reviewed: current?.last_reviewed ?? null,
        updated_at: nowIso(),
        separate: row.before_separate,
        same_as: row.before_same_as,
      });
      q.undoMerge.run(nowIso(), req.auth!.memberId, row.id);
    })();
    logActivity(app, req, {
      action: 'undone',
      recordType: 'money.cost',
      recordId: row.ref,
      summary: `${nameOf(app, req)} undid “${row.action === 'merged' ? 'count once' : row.action === 'separated' ? 'different bills' : 'count separately'}” for ${row.label}`,
      url: '/money/costs',
      onlyFor: audienceFor(...engine.all().filter((c) => c.ref === row.ref || c.ref === row.other_ref)),
    });
    engine.changed();
    return mergeView(q.merge.get(row.id) as MergeRow, latestFor);
  });

  /** "Still worth it" for any subscription, wherever it lives. */
  app.post('/api/money/commitments/reviewed', { config: { adult: true } }, async (req): Promise<MoneyCommitment> => {
    const c = findOr404((req.query as { ref?: string }).ref, seenBy(req.auth!.memberId));
    const today: IsoDate = engine.today();
    if (c.kind === 'payment' && c.sourceId) q.setReviewed.run(today, nowIso(), c.sourceId);
    else if (c.module === 'money') throw badRequest('Only subscriptions and regular payments can be reviewed');
    else savePrefs(c, { lastReviewed: today });
    engine.changed();
    return viewFor(c.ref, req.auth!.memberId);
  });

  /* ────────────────────────────── Price changes ───────────────────────────── */

  app.post('/api/money/price-changes', { config: { adult: true } }, async (req): Promise<MoneyPriceChange> => {
    const input = parse(changeSchema, req.body);
    const c = findOr404(input.ref, seenBy(req.auth!.memberId));
    if (c.kind !== 'payment' && c.kind !== 'renewal') throw badRequest('ref: price changes can be tracked on regular payments and renewals');
    if (c.coveredBy) {
      // The payment is what leaves the account; a change kept on the renewal behind it would change nothing.
      const payer = engine.find(c.coveredBy);
      throw badRequest(`The regular payment “${payer?.label ?? 'in Money'}” stands in for this — track the new price on that payment instead`);
    }
    const given = [input.newAmount, input.increaseAmount, input.increasePercent].filter((v) => v !== undefined).length;
    if (given !== 1) throw badRequest('Give the new price, or how much it goes up by, or the percentage — just one of them');

    const today = engine.today();
    const future = input.effectiveDate > today;
    const rows = engine.changesFor(c.ref);
    // The price the change starts from: for a future change, whatever earlier known changes leave it at.
    let base = input.oldAmount !== undefined ? toPence(input.oldAmount) : c.pricePence;
    if (future && input.oldAmount === undefined) {
      const earlier = rows.filter((r) => r.applied === 0 && r.effective_date < input.effectiveDate).sort((a, b) => a.effective_date.localeCompare(b.effective_date));
      if (earlier.length) base = earlier[earlier.length - 1].new_pence;
    }
    const newPence =
      input.newAmount !== undefined ? toPence(input.newAmount) : input.increaseAmount !== undefined ? base + toPence(input.increaseAmount) : Math.round(base * (1 + input.increasePercent! / 100));
    if (!(newPence > 0)) throw badRequest('The new price must be more than £0');
    if (newPence > MAX_PENCE) throw badRequest('That new price is too much');
    if (newPence === base) throw badRequest('That is the same as the price now');

    const row: PriceChangeRow = {
      id: newId(),
      ref: c.ref,
      effective_date: input.effectiveDate,
      old_pence: base,
      new_pence: newPence,
      note: input.note ?? '',
      applied: future ? 0 : 1,
      created_at: nowIso(),
    };
    // A change dated today or earlier becomes the price now — unless a later change is already on record, when it is simply history.
    const laterApplied = rows.some((r) => r.applied === 1 && r.effective_date > input.effectiveDate);
    db.transaction(() => {
      if (future) q.removePendingOn.run(c.ref, input.effectiveDate);
      q.insertChange.run(row);
      if (!future && !laterApplied) engine.setPrice(c, newPence);
    })();
    logActivity(app, req, {
      action: 'updated',
      recordType: 'money.cost',
      recordId: c.ref,
      summary: `${nameOf(app, req)} recorded a price change for ${c.label}: ${gbp(newPence)} from ${input.effectiveDate.split('-').reverse().join('/')}`,
      changes: [moneyChange('Price', base, newPence)],
      url: `/money/costs/${encodeURIComponent(c.ref)}`,
      onlyFor: audienceFor(c),
    });
    engine.changed(c.kind === 'renewal');
    return { ...engine.priceChangeView(findOr404(c.ref, seenBy(req.auth!.memberId)), row, base), priceUpdated: !future && !laterApplied };
  });

  app.delete('/api/money/price-changes/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = q.change.get((req.params as { id: string }).id) as PriceChangeRow | undefined;
    if (!row) throw notFound('No such price change');
    q.removeChange.run(row.id);
    const c = engine.find(row.ref);
    logActivity(app, req, {
      action: 'deleted',
      recordType: 'money.cost',
      recordId: row.ref,
      summary: `${nameOf(app, req)} removed a price change${c ? ` for ${c.label}` : ''}: ${gbp(row.new_pence)} from ${row.effective_date.split('-').reverse().join('/')}`,
      url: c ? `/money/costs/${encodeURIComponent(row.ref)}` : '/money/costs',
      onlyFor: audienceFor(c),
    });
    engine.changed();
    return { ok: true };
  });

  return { view };
}
