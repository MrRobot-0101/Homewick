/**
 * Moving house mode: a guided, dated plan from the offer being accepted to the first week in the new
 * home, the change-of-address list, and the quote comparisons that belong to the move.
 *
 *  - One move at a time is under way (switched on, or switched off for now); finished moves are kept.
 *  - Starter steps are dated from the move's own dates (offer, exchange, moving day), so when completion
 *    slips the whole plan moves with it. A date set by hand stays put.
 *  - Steps that are also on the "Getting settled" checklist (meter readings, council tax, redirecting
 *    the post…) share that line's tick rather than keeping a second one: a tick from before this move
 *    began belonged to the old home and does not count. Finishing the move hands over to that checklist.
 *  - Quotes are Our home's project quotes (projects.ts), on projects with a `job_kind` and this `move_id`.
 *  - Privacy: grown-ups only, like the rest of Our home. Agenda items are adults-only unless the family has
 *    shared the move and the step is one for everyone (packing, moving day); those carry no address, price
 *    or supplier. GET /api/house/moving/family is the one route children and the wall display may read.
 */
import { z } from 'zod';
import type {
  AgendaItem,
  HouseQuoteJob,
  IsoDate,
  Move,
  MoveAddressLine,
  MoveAddressSource,
  MoveFamilyView,
  MoveJob,
  MoveKind,
  MoveStage,
  MoveStatus,
  MoveStep,
  MoveView,
  MovingState,
  SearchHit,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import type { FastifyRequest } from 'fastify';
import type { AgendaActions } from '../../core/registry.js';
import { addDays, badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { ADULT, agendaItem, daysBetween, idParam, inRange, insertRow, isGrownUp, jsonNumbers, NEAR_DAYS, tidyReminders, updateRow, zDate, zName, zReminders, zText, type HouseCtx } from './common.js';
import { keepDeleted, logActivity, removeFiles, removeFilesLater } from './platform.js';
import type { ProjectsStore } from './projects.js';
import type { SettingsStore } from './settings.js';
import { shortDay, UTILITY_META } from './utilities.js';

export const movingMigrations: Migration[] = [
  {
    id: 'house-013-moving',
    sql: `
      CREATE TABLE house_moves (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'buying',
        status TEXT NOT NULL DEFAULT 'active',
        new_address TEXT NOT NULL DEFAULT '',
        offer_date TEXT,
        exchange_date TEXT,
        moving_day TEXT,
        share_with_family INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        finished_at TEXT,
        moved_in_on TEXT
      );
      CREATE TABLE house_move_steps (
        id TEXT PRIMARY KEY,
        move_id TEXT NOT NULL REFERENCES house_moves(id) ON DELETE CASCADE,
        step_key TEXT,
        title TEXT NOT NULL,
        hint TEXT NOT NULL DEFAULT '',
        stage TEXT NOT NULL DEFAULT 'ready',
        anchor TEXT,
        offset_days INTEGER NOT NULL DEFAULT 0,
        due_date TEXT,
        date_fixed INTEGER NOT NULL DEFAULT 0,
        done_at TEXT,
        family INTEGER NOT NULL DEFAULT 0,
        remind_days TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        checklist_id TEXT,
        quote_job TEXT,
        icon TEXT NOT NULL DEFAULT '📦',
        custom INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_move_steps_move ON house_move_steps(move_id);
      CREATE TABLE house_move_addresses (
        move_id TEXT NOT NULL REFERENCES house_moves(id) ON DELETE CASCADE,
        line_key TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        custom INTEGER NOT NULL DEFAULT 0,
        done_at TEXT,
        skipped INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (move_id, line_key)
      );
    `,
  },
];

/* ───────────────────────────────── The starter plan ───────────────────────────── */

type Anchor = 'offer' | 'exchange' | 'moving';

export interface StepTemplate {
  key: string;
  title: string;
  hint: string;
  stage: MoveStage;
  anchor: Anchor;
  /** Days after (negative: before) the anchor date. */
  offset: number;
  remind: number[];
  icon: string;
  family?: boolean;
  url?: string | null;
  checklistId?: string;
  quoteJob?: HouseQuoteJob;
}

const REMOVALS: StepTemplate = {
  key: 'removals',
  title: 'Book the removals',
  hint: 'Get two or three quotes early, especially for a Friday or the end of the month. Ask what packing and insurance are included.',
  stage: 'ready',
  anchor: 'moving',
  offset: -28,
  remind: [3],
  icon: '🚚',
  quoteJob: 'removals',
};
const BROADBAND: StepTemplate = {
  key: 'broadband',
  title: 'Order broadband for the new home',
  hint: 'It can take two weeks or more to go live, so order it now and give the moving day as the start date.',
  stage: 'ready',
  anchor: 'moving',
  offset: -21,
  remind: [3],
  icon: '🌐',
  checklistId: 'broadband',
  quoteJob: 'broadband',
};
const PACK: StepTemplate = {
  key: 'pack',
  title: 'Start packing, room by room',
  hint: 'Label each box with the room it is going to. Keep a first-night box: kettle, mugs, loo roll, chargers, bedding and the medicines.',
  stage: 'ready',
  anchor: 'moving',
  offset: -14,
  remind: [1],
  icon: '📦',
  family: true,
};
const REDIRECT: StepTemplate = {
  key: 'redirect-post',
  title: 'Redirect your post',
  hint: 'Royal Mail redirection takes about a week to start, so set it up before moving day.',
  stage: 'ready',
  anchor: 'moving',
  offset: -10,
  remind: [1],
  icon: '📮',
  checklistId: 'redirect-post',
};
const COUNCIL_TAX: StepTemplate = {
  key: 'council-tax',
  title: 'Tell both councils about council tax',
  hint: 'Tell your current council the day you leave, and register with the new one from moving day.',
  stage: 'ready',
  anchor: 'moving',
  offset: -7,
  remind: [1],
  icon: '🏛️',
  url: '/house/utilities',
  checklistId: 'council-tax',
};
const METERS: StepTemplate = {
  key: 'meter-readings',
  title: 'Read the meters on the day',
  hint: 'Photograph each meter with the date showing, at both homes if you can. The old readings go to the old suppliers, the new ones to whoever supplies the new home.',
  stage: 'day',
  anchor: 'moving',
  offset: 0,
  remind: [1],
  icon: '🔢',
  url: '/house/utilities?tab=meters',
  checklistId: 'meter-readings',
};
const SUPPLIERS: StepTemplate = {
  key: 'suppliers',
  title: 'Tell the energy and water suppliers',
  hint: 'Give the opening readings to whoever supplies the new home, and the closing ones to your old suppliers.',
  stage: 'after',
  anchor: 'moving',
  offset: 1,
  remind: [],
  icon: '⚡',
  url: '/house/utilities',
  checklistId: 'suppliers',
};
const ENERGY: StepTemplate = {
  key: 'energy',
  title: 'Compare energy for the new home',
  hint: 'You start on the previous occupant’s supplier, usually on a pricier standard tariff. Once you have the readings in, compare and switch.',
  stage: 'after',
  anchor: 'moving',
  offset: 14,
  remind: [],
  icon: '💡',
  quoteJob: 'energy',
};
const ADDRESS: StepTemplate = {
  key: 'address',
  title: 'Change your address everywhere',
  hint: 'Work through the change-of-address list below. It is built from the providers already in Homewick, plus the usual ones.',
  stage: 'after',
  anchor: 'moving',
  offset: 7,
  remind: [],
  icon: '✉️',
  checklistId: 'address',
};

/** Buying: from the offer being accepted, through exchange and completion, to the first fortnight. */
export const BUYING_PLAN: StepTemplate[] = [
  {
    key: 'solicitor',
    title: 'Choose a solicitor or conveyancer',
    hint: 'Compare two or three quotes. Fees, searches and other costs are often listed separately, so compare the totals.',
    stage: 'legal',
    anchor: 'offer',
    offset: 3,
    remind: [1],
    icon: '⚖️',
    quoteJob: 'conveyancing',
  },
  {
    key: 'mortgage-application',
    title: 'Send the full mortgage application',
    hint: 'Your broker or lender will want payslips, bank statements and ID. The lender books its valuation from here.',
    stage: 'legal',
    anchor: 'offer',
    offset: 7,
    remind: [1],
    icon: '🏦',
  },
  {
    key: 'survey',
    title: 'Book a survey',
    hint: 'A RICS Level 2 survey suits most homes; a Level 3 for older or altered ones. The lender’s valuation is not a survey.',
    stage: 'legal',
    anchor: 'offer',
    offset: 10,
    remind: [1],
    icon: '🔍',
    quoteJob: 'survey',
  },
  {
    key: 'mortgage-offer',
    title: 'Mortgage offer received',
    hint: 'Check the rate, the fees and the date the offer runs out. It must not run out before completion.',
    stage: 'legal',
    anchor: 'offer',
    offset: 28,
    remind: [3],
    icon: '📄',
  },
  {
    key: 'searches',
    title: 'Searches and enquiries back',
    hint: 'Your solicitor orders the local authority, water and environmental searches and asks the seller’s side any questions. Chase them if it goes quiet.',
    stage: 'legal',
    anchor: 'offer',
    offset: 42,
    remind: [],
    icon: '📑',
  },
  REMOVALS,
  {
    key: 'buildings-insurance',
    title: 'Buildings insurance from exchange',
    hint: 'The house is your responsibility from exchange of contracts, and your lender will ask for proof of cover.',
    stage: 'legal',
    anchor: 'exchange',
    offset: -3,
    remind: [3],
    icon: '🛡️',
    checklistId: 'insurance',
    quoteJob: 'insurance',
  },
  {
    key: 'exchange',
    title: 'Exchange contracts',
    hint: 'The deposit is paid and the move becomes legally binding, with the completion date fixed. Until you know the day, Homewick assumes two weeks before moving day.',
    stage: 'legal',
    anchor: 'exchange',
    offset: 0,
    remind: [7, 1],
    icon: '🤝',
  },
  BROADBAND,
  PACK,
  REDIRECT,
  COUNCIL_TAX,
  {
    key: 'moving-day',
    title: 'Completion and moving day',
    hint: 'The keys are released once the money reaches the seller’s solicitor, often around lunchtime. Keep phones charged and the first-night box with you.',
    stage: 'day',
    anchor: 'moving',
    offset: 0,
    remind: [7, 1],
    icon: '🏡',
    family: true,
  },
  METERS,
  SUPPLIERS,
  ADDRESS,
  ENERGY,
  {
    key: 'stamp-duty',
    title: 'Check the Stamp Duty return has gone in',
    hint: 'Your solicitor usually files it. In England and Northern Ireland it is due within 14 days of completion; Scotland and Wales have their own taxes and deadlines.',
    stage: 'after',
    anchor: 'moving',
    offset: 12,
    remind: [2],
    icon: '🧾',
  },
];

/** Renting: from the offer being accepted to getting the old deposit back. */
export const RENTING_PLAN: StepTemplate[] = [
  {
    key: 'referencing',
    title: 'Referencing and the holding deposit',
    hint: 'The letting agent checks references and income. In England a holding deposit is capped at one week’s rent.',
    stage: 'legal',
    anchor: 'offer',
    offset: 2,
    remind: [1],
    icon: '📝',
  },
  {
    key: 'tenancy',
    title: 'Sign the tenancy agreement',
    hint: 'Read the break clause, the notice period and what is included before you sign.',
    stage: 'legal',
    anchor: 'offer',
    offset: 10,
    remind: [1],
    icon: '✍️',
  },
  {
    key: 'deposit',
    title: 'Pay the deposit and check it is protected',
    hint: 'Your landlord must protect it in a government-backed scheme within 30 days and tell you which one.',
    stage: 'legal',
    anchor: 'offer',
    offset: 14,
    remind: [1],
    icon: '🔐',
  },
  {
    key: 'notice',
    title: 'Give notice on where you live now',
    hint: 'Check the notice period in your agreement or with your lender, and put it in writing.',
    stage: 'ready',
    anchor: 'moving',
    offset: -30,
    remind: [3],
    icon: '📬',
  },
  REMOVALS,
  {
    key: 'contents-insurance',
    title: 'Contents insurance from moving day',
    hint: 'The landlord insures the building, not your things.',
    stage: 'ready',
    anchor: 'moving',
    offset: -7,
    remind: [1],
    icon: '🛡️',
    quoteJob: 'insurance',
  },
  BROADBAND,
  PACK,
  REDIRECT,
  COUNCIL_TAX,
  {
    key: 'moving-day',
    title: 'Moving day: collect the keys',
    hint: 'Keep phones charged and the first-night box with you.',
    stage: 'day',
    anchor: 'moving',
    offset: 0,
    remind: [7, 1],
    icon: '🏡',
    family: true,
  },
  {
    key: 'check-in',
    title: 'Check the inventory at check-in',
    hint: 'Walk round with the inventory, photograph anything already marked or broken and send your notes back within the time allowed.',
    stage: 'day',
    anchor: 'moving',
    offset: 0,
    remind: [],
    icon: '📋',
  },
  METERS,
  SUPPLIERS,
  ADDRESS,
  {
    key: 'old-deposit',
    title: 'Get your old deposit back',
    hint: 'Agree any deductions in writing. A disagreement can go to the deposit scheme’s free dispute service.',
    stage: 'after',
    anchor: 'moving',
    offset: 10,
    remind: [],
    icon: '💷',
  },
  ENERGY,
];

export const planFor = (kind: MoveKind): StepTemplate[] => (kind === 'renting' ? RENTING_PLAN : BUYING_PLAN);

/** The usual people to tell, whatever is recorded in Homewick. Generic organisations only, never made-up providers. */
const PAYMENT_WORDS: Record<string, string> = { 'direct-debit': 'Direct debit', subscription: 'Subscription', card: 'Card payment' };

export const ALWAYS_TELL: { key: string; name: string; label: string }[] = [
  { key: 'suggested:bank', name: 'Your bank or building society', label: 'Every account and card' },
  { key: 'suggested:work', name: 'Work and your pension provider', label: 'Payslips and pension letters' },
  { key: 'suggested:gp', name: 'GP surgery and dentist', label: 'Register with new ones if you are moving away' },
  { key: 'suggested:dvla', name: 'DVLA', label: 'Driving licence and the car’s V5C log book' },
  { key: 'suggested:electoral', name: 'Electoral register', label: 'Through your new council' },
  { key: 'suggested:hmrc', name: 'HMRC', label: 'Tax and Child Benefit' },
  { key: 'suggested:tv', name: 'TV Licensing', label: 'Move the licence to the new address' },
];

/* ─────────────────────────────────── Pure helpers ─────────────────────────────── */

export function addDaysTo(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The day an anchor stands for. Exchange, until it is known, is taken as two weeks before moving day. */
export function anchorDate(anchor: string | null, dates: { offerDate: IsoDate | null; exchangeDate: IsoDate | null; movingDay: IsoDate | null }): IsoDate | null {
  if (anchor === 'offer') return dates.offerDate;
  if (anchor === 'moving') return dates.movingDay;
  if (anchor === 'exchange') return dates.exchangeDate ?? (dates.movingDay ? addDaysTo(dates.movingDay, -14) : null);
  return null;
}

/** Where a step of the family's own sits, from its date against moving day. */
export function stageOf(dueDate: IsoDate | null, movingDay: IsoDate | null): MoveStage {
  if (!dueDate || !movingDay || dueDate < movingDay) return 'ready';
  return dueDate === movingDay ? 'day' : 'after';
}

/** A provider's name as a key: "Octopus  Energy " and "octopus energy" are the same line. */
export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/* ───────────────────────────────────── Storage ──────────────────────────────────── */

interface MoveRow {
  id: string;
  kind: string;
  status: string;
  new_address: string;
  offer_date: string | null;
  exchange_date: string | null;
  moving_day: string | null;
  share_with_family: number;
  notes: string;
  created_at: string;
  finished_at: string | null;
  moved_in_on: string | null;
}
interface StepRow {
  id: string;
  move_id: string;
  step_key: string | null;
  title: string;
  hint: string;
  stage: string;
  anchor: string | null;
  offset_days: number;
  due_date: string | null;
  date_fixed: number;
  done_at: string | null;
  family: number;
  remind_days: string;
  url: string | null;
  checklist_id: string | null;
  quote_job: string | null;
  icon: string;
  custom: number;
  notes: string;
  sort: number;
  created_at: string;
}
interface AddressRow {
  move_id: string;
  line_key: string;
  name: string;
  custom: number;
  done_at: string | null;
  skipped: number;
  created_at: string;
}

const STAGES: readonly MoveStage[] = ['legal', 'ready', 'day', 'after'];
const KINDS = ['buying', 'renting'] as const;

const moveFields = {
  offerDate: zDate.nullable(),
  exchangeDate: zDate.nullable(),
  movingDay: zDate.nullable(),
  newAddress: zText(300),
  shareWithFamily: z.boolean(),
  notes: zText(4000),
};
const moveCreate = z.object({ kind: z.enum(KINDS), ...moveFields }).partial().required({ kind: true });
const movePatch = z.object({ ...moveFields, active: z.boolean() }).partial();
const stepCreate = z.object({ title: zName(160), dueDate: zDate.nullable(), notes: zText(2000), family: z.boolean(), remindDaysBefore: zReminders }).partial().required({ title: true });
const stepPatch = z.object({ title: zName(160), dueDate: zDate.nullable(), done: z.boolean(), notes: zText(2000), family: z.boolean(), remindDaysBefore: zReminders }).partial();
const addressPatch = z.object({ done: z.boolean(), skipped: z.boolean() }).partial();

export interface MovingStore {
  /** The move under way (on or off), if any. */
  current(): MoveView | null;
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
  /** The "Done" button on a reminder for a step that is due soon. */
  agendaActions: AgendaActions;
  search(term: string): SearchHit[];
}

export function registerMoving(ctx: HouseCtx, d: { settings: SettingsStore; projects: ProjectsStore }): MovingStore {
  const { app, db } = ctx;

  const q = {
    current: db.prepare("SELECT * FROM house_moves WHERE status != 'finished' ORDER BY created_at DESC LIMIT 1"),
    finished: db.prepare("SELECT * FROM house_moves WHERE status = 'finished' ORDER BY finished_at DESC, created_at DESC"),
    get: db.prepare('SELECT * FROM house_moves WHERE id = ?'),
    steps: db.prepare('SELECT * FROM house_move_steps WHERE move_id = ? ORDER BY sort, created_at, rowid'),
    step: db.prepare('SELECT * FROM house_move_steps WHERE id = ? AND move_id = ?'),
    addresses: db.prepare('SELECT * FROM house_move_addresses WHERE move_id = ? ORDER BY created_at, rowid'),
    address: db.prepare('SELECT * FROM house_move_addresses WHERE move_id = ? AND line_key = ?'),
  };

  const toMove = (r: MoveRow): Move => ({
    id: r.id,
    kind: r.kind === 'renting' ? 'renting' : 'buying',
    status: (['active', 'paused', 'finished'] as const).includes(r.status as MoveStatus) ? (r.status as MoveStatus) : 'active',
    newAddress: r.new_address,
    offerDate: r.offer_date,
    exchangeDate: r.exchange_date,
    movingDay: r.moving_day,
    shareWithFamily: r.share_with_family === 1,
    notes: r.notes,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    movedInOn: r.moved_in_on,
  });

  /** A step as the family sees it: its date worked out, and its tick read from "Getting settled" when it shares one. */
  function toStep(r: StepRow, move: Move): MoveStep {
    const base = r.date_fixed === 1 ? null : anchorDate(r.anchor, move);
    const dueDate = r.date_fixed === 1 ? r.due_date : base ? addDaysTo(base, r.offset_days) : null;
    let doneAt = r.done_at;
    if (r.checklist_id) {
      // A tick from before this move began was for the old home.
      const ticked = d.settings.tickedAt(r.checklist_id);
      doneAt = ticked && ticked >= move.createdAt ? ticked : null;
    }
    return {
      id: r.id,
      key: r.step_key,
      title: r.title,
      hint: r.hint,
      stage: r.custom === 1 || !STAGES.includes(r.stage as MoveStage) ? stageOf(dueDate, move.movingDay) : (r.stage as MoveStage),
      dueDate,
      dateFixed: r.date_fixed === 1,
      daysLeft: dueDate ? daysBetween(ctx.today(), dueDate) : null,
      done: Boolean(doneAt),
      doneAt,
      family: r.family === 1,
      remindDaysBefore: jsonNumbers(r.remind_days),
      url: r.url,
      checklistId: r.checklist_id,
      quoteJob: (r.quote_job as HouseQuoteJob | null) ?? null,
      custom: r.custom === 1,
      notes: r.notes,
    };
  }

  /** Soonest first; undated last; ties in the plan's own order. */
  function stepsOf(move: Move): (MoveStep & { icon: string })[] {
    const rows = q.steps.all(move.id) as StepRow[];
    return rows
      .map((r, i) => ({ step: { ...toStep(r, move), icon: r.icon }, i }))
      .sort((a, b) => (a.step.dueDate ?? '9999-12-31').localeCompare(b.step.dueDate ?? '9999-12-31') || a.i - b.i)
      .map((x) => x.step);
  }

  /** Who to tell about the new address: the family's providers from Our home, Renewals and Money, then the usual ones. */
  function addressesOf(move: Move): MoveAddressLine[] {
    const lines = new Map<string, MoveAddressLine>();
    const add = (name: string | null | undefined, source: MoveAddressSource, key?: string) => {
      const clean = (name ?? '').trim().replace(/\s+/g, ' ');
      if (!clean) return;
      const k = key ?? nameKey(clean);
      const line = lines.get(k);
      if (line) {
        if (!line.sources.some((s) => s.area === source.area && s.label === source.label)) line.sources.push(source);
        return;
      }
      lines.set(k, { key: k, name: clean, sources: [source], done: false, doneAt: null, skipped: false, custom: false });
    };

    for (const u of db.prepare('SELECT kind, supplier FROM house_utilities ORDER BY created_at, rowid').all() as { kind: string; supplier: string }[]) {
      add(u.supplier, { area: 'house', label: UTILITY_META[u.kind as keyof typeof UTILITY_META]?.label ?? 'Bill', url: '/house/utilities' });
    }
    for (const m of db.prepare('SELECT lender FROM house_mortgages ORDER BY created_at, rowid').all() as { lender: string }[]) {
      add(m.lender, { area: 'house', label: 'Mortgage', url: '/house/mortgage' });
    }
    if (app.moduleEnabled('renewals')) {
      // The car's MOT and tax are not addresses to change (the DVLA line covers the car itself).
      for (const r of app.services.renewals?.upcoming(36_500) ?? []) {
        if (r.kind === 'mot' || r.kind === 'car-tax') continue;
        add(r.provider, { area: 'renewals', label: r.title, url: `/renewals/${r.id}` });
      }
    }
    if (app.moduleEnabled('money')) {
      // Standing orders are money the family sends (pocket money, savings), not a company that bills the old address.
      for (const p of app.services.money?.payees() ?? []) {
        if (p.kind === 'standing-order') continue;
        add(p.name, { area: 'money', label: PAYMENT_WORDS[p.kind] ?? 'Regular payment', url: p.url });
      }
    }
    // A usual suspect the family already has (TV Licensing in Renewals, say) joins that line rather than appearing twice.
    for (const s of ALWAYS_TELL) add(s.name, { area: 'suggested', label: s.label, url: null }, lines.has(nameKey(s.name)) ? undefined : s.key);

    const stored = q.addresses.all(move.id) as AddressRow[];
    for (const row of stored) {
      if (row.custom === 1) {
        lines.set(row.line_key, { key: row.line_key, name: row.name, sources: [{ area: 'custom', label: 'Added by you', url: null }], done: false, doneAt: null, skipped: false, custom: true });
      }
      const line = lines.get(row.line_key);
      if (!line) continue; // A provider that has since gone from Homewick: its tick is kept in case it comes back.
      line.done = Boolean(row.done_at);
      line.doneAt = row.done_at;
      line.skipped = row.skipped === 1;
    }
    return [...lines.values()];
  }

  function jobsOf(move: Move): MoveJob[] {
    return d.projects
      .all()
      .filter((p) => p.moveId === move.id && p.jobKind)
      .map((p) => {
        const c = p.comparison;
        const pick = (id: string | null | undefined) => {
          const quote = id ? p.quotes.find((x) => x.id === id) : undefined;
          return quote ? { from: quote.from, termTotal: quote.termTotal, averageMonthly: quote.averageMonthly } : null;
        };
        return { projectId: p.id, name: p.name, jobKind: p.jobKind!, quotes: p.quotes.length, cheapest: pick(c?.cheapestId), chosen: pick(c?.chosenId), basis: c?.basis ?? 'total' };
      });
  }

  function view(row: MoveRow): MoveView {
    const move = toMove(row);
    const steps = stepsOf(move).map(({ icon: _icon, ...s }) => s);
    const done = steps.filter((s) => s.done).length;
    return {
      ...move,
      steps,
      daysLeft: move.movingDay ? daysBetween(ctx.today(), move.movingDay) : null,
      progress: { done, total: steps.length },
      next: steps.find((s) => !s.done && s.dueDate) ?? steps.find((s) => !s.done) ?? null,
      addresses: addressesOf(move),
      jobs: jobsOf(move),
    };
  }

  const currentRow = (): MoveRow | null => (q.current.get() as MoveRow | undefined) ?? null;
  const getRow = (id: string): MoveRow => {
    const row = q.get.get(id) as MoveRow | undefined;
    if (!row) throw notFound('No such move');
    return row;
  };
  /** A move that can still be changed: not finished. */
  const openRow = (id: string): MoveRow => {
    const row = getRow(id);
    if (row.status === 'finished') throw httpError(409, 'move_finished', 'That move is finished. Start a new one to plan another.');
    return row;
  };
  const one = (id: string): MoveView => view(getRow(id));

  function state(): MovingState {
    const row = currentRow();
    return { move: row ? view(row) : null, finished: (q.finished.all() as MoveRow[]).map(toMove) };
  }

  const changed = () => {
    app.bus.publish('house');
    app.bus.publish('agenda');
  };

  const checkDates = (dates: { offerDate: IsoDate | null; exchangeDate: IsoDate | null; movingDay: IsoDate | null }) => {
    if (dates.offerDate && dates.movingDay && dates.movingDay < dates.offerDate) throw badRequest('movingDay: moving day cannot be before the offer was accepted');
    if (dates.exchangeDate && dates.movingDay && dates.movingDay < dates.exchangeDate) throw badRequest('exchangeDate: exchange cannot be after moving day');
    if (dates.offerDate && dates.exchangeDate && dates.exchangeDate < dates.offerDate) throw badRequest('exchangeDate: exchange cannot be before the offer was accepted');
  };

  /**
   * Change moving day, from either place it can be changed. Quote comparisons for this move were dated by moving
   * day, so they follow it, and planned spending in Money goes with them. A date someone set by hand is left alone.
   * Call inside a transaction. True when a comparison moved.
   */
  function setMovingDay(row: MoveRow, next: IsoDate | null): boolean {
    if (next === row.moving_day) return false;
    updateRow(db, 'house_moves', row.id, { moving_day: next });
    return db.prepare('UPDATE house_projects SET target_date = ? WHERE move_id = ? AND target_date IS ?').run(next, row.id, row.moving_day).changes > 0;
  }

  const logMovingDay = (req: FastifyRequest, row: MoveRow, next: IsoDate | null) =>
    logActivity(ctx, req, { action: 'updated', recordType: 'house.move', recordId: row.id, summary: 'changed moving day', changes: [{ field: 'Moving day', from: row.moving_day, to: next }], url: '/house/moving' });

  function insertPlan(moveId: string, kind: MoveKind): void {
    const at = nowIso();
    planFor(kind).forEach((t, i) => {
      insertRow(db, 'house_move_steps', {
        id: newId(),
        move_id: moveId,
        step_key: t.key,
        title: t.title,
        hint: t.hint,
        stage: t.stage,
        anchor: t.anchor,
        offset_days: t.offset,
        due_date: null,
        date_fixed: 0,
        done_at: null,
        family: t.family ? 1 : 0,
        remind_days: JSON.stringify(t.remind),
        url: t.url ?? null,
        checklist_id: t.checklistId ?? null,
        quote_job: t.quoteJob ?? null,
        icon: t.icon,
        custom: 0,
        notes: '',
        sort: i * 10,
        created_at: at,
      });
    });
  }

  /* ───────── Routes ───────── */

  app.get('/api/house/moving', ADULT, async (): Promise<MovingState> => state());

  app.post('/api/house/moving', ADULT, async (req): Promise<MoveView> => {
    const input = parse(moveCreate, req.body);
    if (currentRow()) throw httpError(409, 'move_exists', 'There is already a move under way. Finish it, or delete it, before starting another.');
    const dates = { offerDate: input.offerDate ?? null, exchangeDate: input.kind === 'renting' ? null : (input.exchangeDate ?? null), movingDay: input.movingDay ?? null };
    checkDates(dates);
    const id = newId();
    db.transaction(() => {
      insertRow(db, 'house_moves', {
        id,
        kind: input.kind,
        status: 'active',
        new_address: input.newAddress ?? '',
        offer_date: dates.offerDate,
        exchange_date: dates.exchangeDate,
        moving_day: dates.movingDay,
        share_with_family: input.shareWithFamily ? 1 : 0,
        notes: input.notes ?? '',
        created_at: nowIso(),
        finished_at: null,
        moved_in_on: null,
      });
      insertPlan(id, input.kind);
    })();
    logActivity(ctx, req, { action: 'created', recordType: 'house.move', recordId: id, summary: 'switched on moving house mode', url: '/house/moving' });
    changed();
    return one(id);
  });

  app.patch('/api/house/moving/:id', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const patch = parse(movePatch, req.body);
    const next = {
      offerDate: patch.offerDate === undefined ? row.offer_date : patch.offerDate,
      exchangeDate: row.kind === 'renting' ? null : patch.exchangeDate === undefined ? row.exchange_date : patch.exchangeDate,
      movingDay: patch.movingDay === undefined ? row.moving_day : patch.movingDay,
    };
    checkDates(next);
    const cols: Record<string, string | number | null> = { offer_date: next.offerDate, exchange_date: next.exchangeDate };
    if (patch.newAddress !== undefined) cols.new_address = patch.newAddress;
    if (patch.notes !== undefined) cols.notes = patch.notes;
    if (patch.shareWithFamily !== undefined) cols.share_with_family = patch.shareWithFamily ? 1 : 0;
    if (patch.active !== undefined) cols.status = patch.active ? 'active' : 'paused';
    const spendingMoved = db.transaction(() => {
      updateRow(db, 'house_moves', row.id, cols);
      return setMovingDay(row, next.movingDay);
    })();
    if (patch.active !== undefined && (row.status === 'active') !== patch.active) {
      logActivity(ctx, req, { action: 'updated', recordType: 'house.move', recordId: row.id, summary: patch.active ? 'switched moving house mode back on' : 'switched moving house mode off for now', url: '/house/moving' });
    } else if (next.movingDay !== row.moving_day) {
      logMovingDay(req, row, next.movingDay);
    }
    changed();
    if (spendingMoved) ctx.costsChanged();
    return one(row.id);
  });

  app.delete('/api/house/moving/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = getRow(idParam(req));
    const snapshot = { move: row, steps: q.steps.all(row.id) as StepRow[], addresses: q.addresses.all(row.id) as AddressRow[] };
    db.prepare('DELETE FROM house_moves WHERE id = ?').run(row.id); // steps and address ticks go with it
    const kept = keepDeleted(ctx, req, { recordType: 'house.move', recordId: row.id, title: 'Moving house plan', snapshot });
    removeFilesLater(ctx, kept, 'house.move', [row.id]);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.move', recordId: row.id, summary: 'deleted the moving house plan', url: '/house/moving' });
    changed();
    return { ok: true };
  });

  app.services.trash?.handler('house.move', {
    module: 'house',
    restore(snapshot) {
      const s = snapshot as { move: MoveRow; steps: StepRow[]; addresses: AddressRow[] };
      if (s.move.status !== 'finished' && currentRow()) throw httpError(409, 'move_exists', 'There is already a move under way. Finish or delete it first.');
      db.transaction(() => {
        insertRow(db, 'house_moves', s.move as unknown as Record<string, string | number | null>);
        for (const st of s.steps) insertRow(db, 'house_move_steps', st as unknown as Record<string, string | number | null>);
        for (const a of s.addresses) insertRow(db, 'house_move_addresses', a as unknown as Record<string, string | number | null>);
      })();
      changed();
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.move', [(snapshot as { move: MoveRow }).move.id]);
    },
  });

  /**
   * Moved in. The move is kept as finished, Our home learns the day, and the "Getting settled" checklist
   * comes back for the new home: lines ticked before this move began were for the old one, so they are
   * unticked; lines ticked during the move stay ticked.
   */
  app.post('/api/house/moving/:id/finish', ADULT, async (req): Promise<MovingState> => {
    const row = openRow(idParam(req));
    const { movedInOn } = parse(z.object({ movedInOn: zDate }).partial(), req.body);
    const today = ctx.today();
    const day = movedInOn ?? (row.moving_day && row.moving_day <= today ? row.moving_day : today);
    db.transaction(() => {
      updateRow(db, 'house_moves', row.id, { status: 'finished', finished_at: nowIso(), moved_in_on: day });
      db.prepare('UPDATE house_checklist SET done_at = NULL WHERE custom = 0 AND done_at IS NOT NULL AND done_at < ?').run(row.created_at);
      ctx.kvSet('settings', { ...d.settings.get(), movedInOn: day, checklistDismissed: false });
    })();
    logActivity(ctx, req, { action: 'completed', recordType: 'house.move', recordId: row.id, summary: 'finished moving house: welcome home', url: '/house' });
    changed();
    return state();
  });

  /* ───────── Steps ───────── */

  app.post('/api/house/moving/:id/steps', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const input = parse(stepCreate, req.body);
    const max = (db.prepare('SELECT MAX(sort) AS m FROM house_move_steps WHERE move_id = ?').get(row.id) as { m: number | null }).m ?? 0;
    insertRow(db, 'house_move_steps', {
      id: newId(),
      move_id: row.id,
      step_key: null,
      title: input.title,
      hint: '',
      stage: 'ready',
      anchor: null,
      offset_days: 0,
      due_date: input.dueDate ?? null,
      date_fixed: 1,
      done_at: null,
      family: input.family ? 1 : 0,
      remind_days: JSON.stringify(tidyReminders(input.remindDaysBefore ?? [1])),
      url: null,
      checklist_id: null,
      quote_job: null,
      icon: '📌',
      custom: 1,
      notes: input.notes ?? '',
      sort: max + 10,
      created_at: nowIso(),
    });
    changed();
    return one(row.id);
  });

  function patchStep(req: FastifyRequest, moveId: string, stepId: string, patch: z.infer<typeof stepPatch>): MoveView {
    const row = openRow(moveId);
    const step = q.step.get(stepId, row.id) as StepRow | undefined;
    if (!step) throw notFound('No such step');
    const cols: Record<string, string | number | null> = {};
    if (patch.title !== undefined) cols.title = patch.title;
    if (patch.notes !== undefined) cols.notes = patch.notes;
    if (patch.family !== undefined) cols.family = patch.family ? 1 : 0;
    if (patch.remindDaysBefore !== undefined) cols.remind_days = JSON.stringify(tidyReminders(patch.remindDaysBefore));
    let movingDay = row.moving_day;
    const spendingMoved = db.transaction(() => {
      let moved = false;
      if (patch.dueDate !== undefined) {
        // The exchange and moving-day steps are the move's own dates: moving them moves the plan.
        const anchorField = step.step_key === 'moving-day' ? 'moving_day' : step.step_key === 'exchange' ? 'exchange_date' : null;
        if (anchorField && step.custom === 0) {
          const next = { offerDate: row.offer_date, exchangeDate: row.exchange_date, movingDay: row.moving_day, [anchorField === 'moving_day' ? 'movingDay' : 'exchangeDate']: patch.dueDate };
          checkDates(next);
          if (anchorField === 'moving_day') {
            movingDay = patch.dueDate;
            moved = setMovingDay(row, patch.dueDate);
          } else updateRow(db, 'house_moves', row.id, { exchange_date: patch.dueDate });
        } else if (patch.dueDate === null && step.custom === 0) {
          cols.date_fixed = 0;
          cols.due_date = null;
        } else {
          cols.date_fixed = 1;
          cols.due_date = patch.dueDate;
        }
      }
      if (patch.done !== undefined) {
        if (step.checklist_id) d.settings.tick(step.checklist_id, patch.done);
        else cols.done_at = patch.done ? nowIso() : null;
      }
      updateRow(db, 'house_move_steps', step.id, cols);
      return moved;
    })();
    if (movingDay !== row.moving_day) logMovingDay(req, row, movingDay);
    changed();
    if (spendingMoved) ctx.costsChanged();
    return one(row.id);
  }

  app.patch('/api/house/moving/:id/steps/:stepId', ADULT, async (req): Promise<MoveView> => patchStep(req, idParam(req), idParam(req, 'stepId'), parse(stepPatch, req.body)));

  /** A step that is not done, is due within a month, and still has the date the reminder was about. */
  const tapStep = (item: AgendaItem): StepRow | null => {
    if (!item.id.startsWith('move-step:')) return null;
    const step = db.prepare('SELECT * FROM house_move_steps WHERE id = ?').get(item.id.slice('move-step:'.length)) as StepRow | undefined;
    const move = step && (q.get.get(step.move_id) as MoveRow | undefined);
    if (!step || !move || move.status !== 'active' || item.date > addDays(ctx.today(), NEAR_DAYS)) return null;
    // Its date as the plan works it out now (some follow the move's own dates), which must still be the one the reminder named.
    return stepsOf(toMove(move)).some((s) => s.id === step.id && !s.done && s.dueDate === item.date) ? step : null;
  };
  const agendaActions: AgendaActions = {
    actions: (item, memberId) => (isGrownUp(ctx, memberId) && tapStep(item) ? ['done'] : []),
    route: () => '/api/house/moving/x/steps/x',
    act(req: FastifyRequest, item, action) {
      if (action !== 'done') throw badRequest('That cannot be done from here');
      if (req.auth?.role !== 'admin' && req.auth?.role !== 'adult') throw forbidden('Only a grown-up can do that');
      const step = tapStep(item);
      if (!step) throw notFound('That is no longer waiting');
      // The same code as ticking it in the app. Ticking twice leaves it ticked, and a date that has since moved is not this one.
      return patchStep(req, step.move_id, step.id, { done: true });
    },
  };


  app.delete('/api/house/moving/:id/steps/:stepId', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const gone = db.prepare('DELETE FROM house_move_steps WHERE id = ? AND move_id = ?').run(idParam(req, 'stepId'), row.id);
    if (!gone.changes) throw notFound('No such step');
    changed();
    return one(row.id);
  });

  /* ───────── The change-of-address list ───────── */

  app.post('/api/house/moving/:id/addresses', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const { name } = parse(z.object({ name: zName(120) }), req.body);
    insertRow(db, 'house_move_addresses', { move_id: row.id, line_key: `custom:${newId()}`, name, custom: 1, done_at: null, skipped: 0, created_at: nowIso() });
    app.bus.publish('house');
    return one(row.id);
  });

  app.patch('/api/house/moving/:id/addresses/:key', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const key = idParam(req, 'key');
    const patch = parse(addressPatch, req.body);
    const line = view(row).addresses.find((a) => a.key === key);
    if (!line) throw notFound('No such line on the change-of-address list');
    const stored = q.address.get(row.id, key) as AddressRow | undefined;
    const cols: Record<string, string | number | null> = {};
    if (patch.done !== undefined) cols.done_at = patch.done ? nowIso() : null;
    if (patch.skipped !== undefined) cols.skipped = patch.skipped ? 1 : 0;
    if (stored) {
      db.prepare(`UPDATE house_move_addresses SET ${Object.keys(cols).map((c) => `${c} = @${c}`).join(', ') || 'line_key = line_key'} WHERE move_id = @move AND line_key = @key`).run({ ...cols, move: row.id, key });
    } else {
      insertRow(db, 'house_move_addresses', { move_id: row.id, line_key: key, name: line.name, custom: 0, done_at: null, skipped: 0, created_at: nowIso(), ...cols });
    }
    app.bus.publish('house');
    return one(row.id);
  });

  app.delete('/api/house/moving/:id/addresses/:key', ADULT, async (req): Promise<MoveView> => {
    const row = openRow(idParam(req));
    const gone = db.prepare('DELETE FROM house_move_addresses WHERE move_id = ? AND line_key = ? AND custom = 1').run(row.id, idParam(req, 'key'));
    if (!gone.changes) throw notFound('Only lines you added yourselves can be removed');
    app.bus.publish('house');
    return one(row.id);
  });

  /* ───────── What everyone may see ───────── */

  /**
   * The one moving route that children and the wall display may read: moving day and the steps for the
   * whole family, once the family has chosen to share the move. No address, price, supplier or note.
   */
  app.get('/api/house/moving/family', async (): Promise<MoveFamilyView> => {
    const row = currentRow();
    if (!row || row.status !== 'active' || row.share_with_family !== 1) throw notFound('There is no move to show');
    const move = toMove(row);
    return {
      movingDay: move.movingDay,
      daysLeft: move.movingDay ? daysBetween(ctx.today(), move.movingDay) : null,
      steps: stepsOf(move)
        .filter((s) => s.family)
        .map((s) => ({ id: s.id, title: s.title, dueDate: s.dueDate, done: s.done })),
    };
  });

  /* ───────── Registry and search ───────── */

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const row = currentRow();
    if (!row || row.status !== 'active') return [];
    const move = toMove(row);
    const out: AgendaItem[] = [];
    for (const s of stepsOf(move)) {
      if (s.done || !inRange(s.dueDate, from, to)) continue;
      // Shared with everyone only when the family has said so, and only steps that are for everyone.
      const forEveryone = move.shareWithFamily && s.family;
      out.push(
        agendaItem({
          id: `move-step:${s.id}`,
          date: s.dueDate,
          title: s.title,
          detail: 'Moving house',
          icon: s.icon,
          url: forEveryone ? '/house/moving/family' : '/house/moving',
          remindDaysBefore: s.remindDaysBefore,
          adultOnly: !forEveryone,
        }),
      );
    }
    return out;
  }

  function search(term: string): SearchHit[] {
    const row = currentRow();
    if (!row) return [];
    const move = toMove(row);
    const out: SearchHit[] = [];
    for (const s of stepsOf(move)) {
      if (!`${s.title} ${s.notes}`.toLowerCase().includes(term)) continue;
      out.push({ module: 'house', adultOnly: true, type: 'move-step', id: s.id, title: s.title, subtitle: `Moving house · ${s.done ? 'done' : s.dueDate ? `due ${shortDay(s.dueDate)}` : 'no date yet'}`, url: '/house/moving', date: s.dueDate });
    }
    for (const a of addressesOf(move)) {
      if (!a.name.toLowerCase().includes(term)) continue;
      out.push({ module: 'house', adultOnly: true, type: 'move-address', id: `${move.id}:${a.key}`, title: a.name, subtitle: `Change of address · ${a.done ? 'told' : a.skipped ? 'not needed' : 'still to tell'}`, url: '/house/moving#addresses' });
    }
    return out;
  }

  return { current: () => (currentRow() ? view(currentRow()!) : null), agenda, agendaActions, search };
}
