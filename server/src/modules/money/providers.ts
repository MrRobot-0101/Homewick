/**
 * What Money reports into the household registry:
 *
 *   - costs: the family's regular payments and savings-goal contributions, so GET /api/costs is the
 *     whole picture. Every area reports its own costs, so a payment that stands in for another
 *     area's cost (a direct debit linked to the car insurance renewal) is NOT reported here while that
 *     cost is: the bill is in /api/costs once, from the area that owns it. A payment whose linked cost
 *     has gone, or has ended, is reported as itself. (Money's own totals also count what is in other
 *     areas only once — see engine.ts; /api/costs is the raw list, without Money's "do not count".)
 *   - agenda: yearly, quarterly and one-off payments on their dates (not routine weekly or monthly
 *     ones, which would crowd out everything else in "Coming up"), notice deadlines, contract ends, price changes, free trials
 *     ending, "still worth it?" checks and savings-goal target dates. All adults-only. Reminders are
 *     kept for the things worth interrupting someone for: a payment gets one (3 days ahead) only when
 *     it is large or yearly.
 */
import type { AgendaItem, CostCategory, CostItem, IsoDate, SearchHit } from '@homewick/shared';
import { hasEnded, inTrial, isCounted, noticeByOf, REVIEW_AFTER_DAYS, type Cmt, type Engine } from './engine.js';
import type { Goals } from './goals.js';
import { addDays, FREQUENCY_WORDS, gbp, nextOccurrence, occurrences, toPence, toPounds, yearlyPence } from './maths.js';
import { BUILTIN_IDS } from './store.js';
import { isBig } from './views.js';

const KIND_WORDS: Record<string, string> = {
  'direct-debit': 'Direct debit',
  'standing-order': 'Standing order',
  subscription: 'Subscription',
  card: 'Card payment',
  other: 'Payment',
};

export function registerProviders(engine: Engine, goals: Goals): void {
  const { app } = engine.state;

  let reporting = false;
  app.registry.costs('money', (): CostItem[] => {
    // Money reading the registry for its own figures does not need its own costs back (and this
    // report reads the registry itself, so it must not answer while it is being worked out).
    if (reporting || engine.readingRegistry()) return [];
    reporting = true;
    try {
      const own = engine.own();
      const today = engine.today();
      const linked = own.filter((c) => c.linkedRef && !(c.endsOn && c.endsOn < today));
      const elsewhere = linked.length ? new Set(app.registry.allCosts().map((i) => `${i.module}:${i.id}`)) : new Set<string>();
      return own
        .filter((c) => !(c.linkedRef && elsewhere.has(c.linkedRef) && !(c.endsOn && c.endsOn < today)))
        .map((c) => ({
          id: c.ref.slice('money:'.length),
          module: 'money',
          label: c.label,
          category: (BUILTIN_IDS.has(c.category) ? c.category : 'other') as CostCategory,
          amount: toPounds(c.pence),
          frequency: c.frequency,
          // A free trial is paid for from the day it ends, not before.
          nextDue: inTrial(c, today) ? nextOccurrence({ ...c.schedule, start: c.trialEnds }, c.trialEnds!) : c.nextDue,
          endsOn: c.endsOn,
          url: c.url,
          estimated: false,
          kind: 'committed' as const,
        }));
    } finally {
      reporting = false;
    }
  });

  // Household search: the family's bills (regular payments) by name, for grown-ups only.
  app.services.search?.provider('money', (text, viewer): SearchHit[] => {
    if (viewer.role !== 'admin' && viewer.role !== 'adult') return [];
    const needle = text.trim().toLowerCase();
    if (needle.length < 2) return [];
    const today = engine.today();
    return engine
      .own()
      .filter((c) => c.kind === 'payment' && c.label.toLowerCase().includes(needle))
      .slice(0, 20)
      .map((c) => ({
        module: 'money',
        type: 'bill',
        id: c.sourceId ?? c.ref,
        title: c.label,
        subtitle: [c.frequency === 'one-off' ? `${gbp(c.pence)} once` : `${gbp(c.pence)} ${FREQUENCY_WORDS[c.frequency]}`, inTrial(c, today) ? 'free trial' : null].filter(Boolean).join(' · '),
        url: `/money/costs/${encodeURIComponent(c.ref)}`,
        date: c.nextDue,
        adultOnly: true,
      }));
  });

  app.registry.agenda('money', (from: IsoDate, to: IsoDate): AgendaItem[] => {
    const out: AgendaItem[] = [];
    const base = { module: 'money', endDate: null, time: null, memberIds: [], adultOnly: true, hiddenFrom: [], notifyKind: 'money' as const };
    const within = (date: IsoDate | null): date is IsoDate => date !== null && date >= from && date <= to;
    const costUrl = (c: Cmt) => `/money/costs/${encodeURIComponent(c.ref)}`;

    const all = engine.all();
    const subjectOf = new Map(all.map((c) => [c.ref, c.subject]));
    for (const c of all) {
      if (!isCounted(c)) continue;
      const mine = c.kind === 'payment';
      // Other areas (and renewals) put their own dates on the agenda; Money adds only what it alone knows about them.
      if (!mine && c.kind !== 'renewal') continue;

      if (mine) {
        // Routine weekly and monthly payments would flood "Coming up": only the rarer ones go on the agenda.
        const rare = c.frequency === 'yearly' || c.frequency === 'quarterly' || c.frequency === 'one-off';
        for (const date of rare ? occurrences(c.schedule, from, to) : []) {
          if (!engine.payable(c, date)) continue;
          const pence = engine.amountAt(c, date);
          out.push({
            ...base,
            id: `pay-${c.sourceId}-${date}`,
            date,
            title: `${c.label}: ${gbp(pence)}`,
            detail: [KIND_WORDS[c.paymentKind ?? 'other'], c.account ? `from ${c.account}` : null].filter(Boolean).join(' '),
            icon: '💷',
            url: '/money/upcoming',
            remindDaysBefore: isBig(pence, c.frequency) ? [3] : [],
            // A payment for a bill another area has on the same day (the car insurance) is shown once.
            subject: (c.linkedRef && subjectOf.get(c.linkedRef)) || null,
          });
        }
        if (within(c.contractEnd)) {
          out.push({
            ...base,
            id: `contract-${c.sourceId}`,
            date: c.contractEnd,
            title: `Contract ends: ${c.label}`,
            detail: `${gbp(c.pence)} ${FREQUENCY_WORDS[c.frequency]} — worth checking the price before it rolls on`,
            icon: '📄',
            url: costUrl(c),
            // With a notice period the reminder that matters is the notice deadline, below.
            remindDaysBefore: c.noticeDays !== null ? [] : [30, 7],
          });
        }
        if (within(c.trialEnds)) {
          out.push({
            ...base,
            id: `trial-${c.sourceId}`,
            date: c.trialEnds,
            title: `Free trial ends: ${c.label}`,
            detail: `Then ${gbp(c.pence)} ${FREQUENCY_WORDS[c.frequency]} — cancel before then if you do not want it`,
            icon: '⏳',
            url: '/money/subscriptions',
            remindDaysBefore: [3, 1],
          });
        }
      }

      const noticeBy = noticeByOf(c);
      if (within(noticeBy)) {
        out.push({
          ...base,
          id: `notice-${c.ref}`,
          date: noticeBy,
          title: `Last day to give notice: ${c.label}`,
          detail: `The contract ends on ${c.contractEnd!.split('-').reverse().join('/')} and needs ${c.noticeDays} days' notice`,
          icon: '✍️',
          url: costUrl(c),
          remindDaysBefore: [14, 3],
        });
      }
      for (const rise of c.rises) {
        if (!within(rise.row.effective_date)) continue;
        const up = rise.newPence > rise.oldPence;
        const perYear = Math.abs(yearlyPence(rise.newPence - rise.oldPence, c.frequency));
        out.push({
          ...base,
          id: `rise-${rise.row.id}`,
          date: rise.row.effective_date,
          title: `${c.label} goes ${up ? 'up' : 'down'} to ${gbp(rise.newPence)}`,
          detail: `From ${gbp(rise.oldPence)} ${FREQUENCY_WORDS[c.frequency]}${perYear ? ` — about ${gbp(perYear)} ${up ? 'more' : 'less'} a year` : ''}`,
          icon: up ? '📈' : '📉',
          url: costUrl(c),
          remindDaysBefore: up ? [7] : [],
        });
      }
      if (c.subscription && c.reviewFrom) {
        const reviewOn = addDays(c.reviewFrom, REVIEW_AFTER_DAYS);
        // Nothing to look at again once it has ended, or before it has started.
        if (within(reviewOn) && !hasEnded(c, reviewOn) && !(c.startsOn && reviewOn < c.startsOn)) {
          out.push({
            ...base,
            id: `review-${c.ref}`,
            date: reviewOn,
            title: `Still worth it? ${c.label}`,
            detail: `${gbp(c.yearly)} a year — nobody has looked at it for a year`,
            icon: '🤔',
            url: '/money/subscriptions',
            remindDaysBefore: [0],
          });
        }
      }
    }

    for (const g of goals.list()) {
      if (g.status === 'reached' || !within(g.targetDate)) continue;
      out.push({
        ...base,
        id: `goal-${g.id}`,
        date: g.targetDate,
        title: `Savings goal: ${g.name}`,
        detail: `${gbp(toPence(g.saved))} of ${gbp(toPence(g.target))} saved`,
        icon: g.emoji || '🎯',
        url: `/money/goals/${g.id}`,
        remindDaysBefore: [30],
      });
    }
    return out;
  });
}
