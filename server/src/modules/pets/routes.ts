/**
 * The pets module's routes. Reading goes through the store (store.ts); this file validates,
 * checks who is asking, writes, and tells everyone (`pets`, plus `agenda` when something dated moved).
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  ID,
  IsoDate,
  Pet,
  PetAppointment,
  PetCost,
  PetFeed,
  PetHealthNote,
  PetInsurance,
  PetMeal,
  PetMedSchedule,
  PetMedication,
  PetProfile,
  PetRecord,
  PetWalkDue,
  PetWalkRotaEntry,
  PetWalkSlot,
  PetWalkWeek,
  PetWeight,
  PetsToday,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, httpError, keyedQueue, localDate, localTime, newId, nowIso, parse, weekday, zonedToUtc } from '../../core/util.js';
import { CHILD_BACKDATE_DAYS, SPECIES, SPECIES_EMOJI, TIME_RE, isRealDate, limitProblem, money, movedSlots, nextAllowedAt, quantityText, shortDay, stepDate, waitText, walksByDefault } from './logic.js';
import { requireStepUp } from '../../core/auth.js';
import { endOfDay, stockAbout, walkAbout } from './subjects.js';
import { TRASH, recordActivity, whoIs, type PetsPlatform } from './platform.js';
import {
  doseCounts,
  isAdultViewer,
  limitsOf,
  mayChangeWalk,
  mayTakeBackDose,
  mayTick,
  mayUndo,
  medicateIds,
  type AppointmentRow,
  type DoseRow,
  type FeedRow,
  type MedRow,
  type PetRow,
  type PetStore,
  type TickKind,
  type Viewer,
  type WalkRow,
} from './store.js';

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const time = z.string().regex(TIME_RE, 'expected a time like 07:30');
const text = (max: number) => z.string().trim().max(max);
const pounds = z.number().finite().min(0, 'cannot be negative').max(1_000_000);
const memberId = z.string().min(1).max(40);

const petFields = {
  name: z.string().trim().min(1, 'give your pet a name').max(60),
  species: z.enum(SPECIES as [string, ...string[]]),
  breed: text(80),
  dateOfBirth: isoDate.nullable(),
  sex: z.enum(['male', 'female', 'unknown']),
  neutered: z.boolean().nullable(),
  markings: text(200),
  emoji: z.string().trim().min(1).max(16),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a colour like #C2912B'),
  microchip: text(40),
  notes: text(4000),
  walks: z.boolean(),
  archived: z.boolean(),
  vet: z.object({ name: text(120), phone: text(40), address: text(300) }).partial(),
  childrenCan: z.object({ feed: z.boolean(), walk: z.boolean(), medicate: z.boolean(), medicateIds: z.array(memberId).max(20) }).partial(),
};
const petCreate = z.object({ ...petFields }).partial().required({ name: true });
const petPatch = z.object({ ...petFields }).partial();

const mealFields = {
  name: z.string().trim().min(1, 'give the meal a name').max(60),
  time,
  food: text(120),
  amount: text(60),
  active: z.boolean(),
};
const mealCreate = z.object(mealFields).partial().required({ name: true, time: true });
const mealPatch = z.object(mealFields).partial();

const markSchema = z.object({ date: isoDate.optional(), memberId: memberId.nullish() });

const medFields = {
  name: z.string().trim().min(1, 'give the medicine a name').max(100),
  dose: text(80),
  instructions: text(500),
  schedule: z.enum(['daily', 'every-n-days', 'monthly', 'as-needed']),
  times: z.array(time).max(8),
  intervalDays: z.number().int().min(1).max(730).nullable(),
  intervalMonths: z.number().int().min(1).max(24).nullable(),
  startDate: isoDate,
  endDate: isoDate.nullable(),
  giverId: memberId.nullable(),
  stock: z.number().int().min(0).max(100_000).nullable(),
  lowStockAt: z.number().int().min(0).max(100_000).nullable(),
  maxPerDay: z.number().int().min(1, 'at least once a day').max(48).nullable(),
  minHoursBetween: z.number().finite().min(0.25, 'at least a quarter of an hour').max(168).nullable(),
  unit: text(30),
  doseQuantity: z.number().finite().positive('must be more than 0').max(10_000).nullable(),
  maxPerDose: z.number().finite().positive('must be more than 0').max(10_000).nullable(),
  maxDoses: z.number().int().min(1, 'at least one dose').max(48).nullable(),
  maxDosesHours: z.number().finite().min(1, 'at least an hour').max(720).nullable(),
  active: z.boolean(),
};
const medCreate = z.object(medFields).partial().required({ name: true });
const medPatch = z.object(medFields).partial();
const isoInstant = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)), 'expected a date and time');
const quantity = z.number().finite().positive('must be more than 0').max(10_000);
const doseSchema = z.object({
  date: isoDate.optional(),
  time: time.nullish(),
  memberId: memberId.nullish(),
  note: text(300).optional(),
  quantity: quantity.nullish(),
  givenAt: isoInstant.optional(),
  override: z.boolean().optional(),
});
const reason = z.string().trim().min(1, 'say why').max(300);
const voidSchema = z.object({ reason });
const correctSchema = z.object({ reason, quantity: quantity.nullish(), givenAt: isoInstant.optional(), memberId: memberId.nullish(), note: text(300).optional() });

const appointmentFields = {
  date: isoDate,
  time: time.nullable(),
  reason: text(200),
  vet: text(120),
  notes: text(2000),
  done: z.boolean(),
  outcome: text(2000),
  cost: pounds.nullable(),
  followUpDate: isoDate.nullable(),
  followUpOf: z.string().min(1).max(40).nullable(),
  // No `eventId`: the calendar link is the server's (POST/DELETE …/calendar). Sent anyway, it is ignored.
};
const appointmentCreate = z.object(appointmentFields).partial().required({ date: true });
const appointmentPatch = z.object(appointmentFields).partial();

const recordFields = {
  kind: z.enum(['vaccination', 'treatment', 'other']),
  name: z.string().trim().min(1, 'say what was given').max(120),
  dateGiven: isoDate,
  nextDue: isoDate.nullable(),
  vet: text(120),
  batch: text(80),
  notes: text(2000),
};
const recordCreate = z.object(recordFields).partial().required({ name: true, dateGiven: true });
const recordPatch = z.object(recordFields).partial();

const insuranceFields = {
  provider: z.string().trim().min(1, 'say who the insurer is').max(120),
  policyNumber: text(80),
  renewalDate: isoDate.nullable(),
  price: pounds.nullable(),
  pricePeriod: z.enum(['year', 'month']),
  excess: pounds.nullable(),
  claimsPhone: text(40),
  cover: text(2000),
  notes: text(2000),
};
const insuranceCreate = z.object(insuranceFields).partial().required({ provider: true });
const insurancePatch = z.object(insuranceFields).partial();

const costFields = {
  kind: z.enum(['food', 'grooming', 'pet-plan', 'boarding', 'training', 'other']),
  label: z.string().trim().min(1, 'say what it is for').max(120),
  amount: z.number().finite().positive('must be more than £0').max(1_000_000),
  frequency: z.enum(['weekly', 'fortnightly', 'four-weekly', 'monthly', 'quarterly', 'yearly', 'one-off']),
  nextDue: isoDate.nullable(),
  notes: text(1000),
};
const costCreate = z.object(costFields).partial().required({ label: true, amount: true });
const costPatch = z.object(costFields).partial();

const weightFields = {
  kg: z.number().finite().positive('must be more than 0 kg').max(2000),
  date: isoDate,
  note: text(300),
};
const weightCreate = z.object(weightFields).partial().required({ kg: true });
const weightPatch = z.object(weightFields).partial();

const healthFields = {
  title: z.string().trim().min(1, 'give it a short title').max(160),
  date: isoDate,
  type: z.enum(['illness', 'injury', 'check-up', 'grooming', 'dental', 'behaviour', 'other']),
  notes: text(4000),
};
const healthCreate = z.object(healthFields).partial().required({ title: true });
const healthPatch = z.object(healthFields).partial();

const slotsSchema = z.object({
  slots: z
    .array(z.object({ id: z.string().min(1).max(40).optional(), name: z.string().trim().min(1, 'give the walk time a name').max(40), time }))
    .min(1, 'keep at least one walk time')
    .max(6, 'six walk times is the most'),
});
const rotaSchema = z.object({
  entries: z
    .array(z.object({ weekday: z.number().int().min(0).max(6), slotId: z.string().min(1).max(40), memberId: memberId.nullable() }))
    .min(1)
    .max(60),
});
const walkSchema = z.object({
  date: isoDate.optional(),
  slotId: z.string().min(1).max(40).nullish(),
  memberId: memberId.nullish(),
  minutes: z.number().int().min(1).max(600).nullish(),
  note: text(300).optional(),
});
const walkPatch = z.object({ minutes: z.number().int().min(1).max(600).nullable(), note: text(300) }).partial();
const swapSchema = z.object({ date: isoDate, slotId: z.string().min(1).max(40), memberId });

/* ────────────────────────────────── Helpers ────────────────────────────────── */

const idOf = (req: FastifyRequest, key = 'id'): string => (req.params as Record<string, string>)[key];
const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });
const flag = (b: boolean | undefined): number | undefined => (b === undefined ? undefined : b ? 1 : 0);
const cash = (n: number | null | undefined): number | null | undefined => (n === null || n === undefined ? n : money(n));
/** Drop the keys nobody sent, so a patch only touches what was asked for. */
function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

const NOT_ALLOWED: Record<TickKind, string> = {
  feed: 'Ask a grown-up to mark this meal',
  walk: 'Ask a grown-up to mark this walk',
  medicate: 'Only a grown-up can mark medicine as given for this pet',
};

/** How far back a grown-up can still tick something off. */
const MAX_BACKDATE_DAYS = 14;
/** An extra walk sent again this soon, just the same, is the same walk. */
const EXTRA_WALK_REPEAT_MS = 60_000;
/** Extra walks one pet can have in a day before a grown-up has to add any more. */
const MAX_EXTRA_WALKS = 10;
/** A second dose of the same medicine within this many minutes, with no slot of its own, is taken for a double tap. */
const DOUBLE_TAP_MINUTES = 10;
/** A phone's clock a little ahead of the server's is not "in the future". */
const CLOCK_SKEW_MS = 2 * 60_000;
/** A timed vet visit fills this much of the calendar. */
const APPOINTMENT_MINUTES = 30;

/** The app's own ways of doing these things, for a notification's button to use too (so every rule applies to both). */
export interface PetActions {
  /** "Fed", for the meal on `body.date`. */
  markFed(req: FastifyRequest, mealId: ID, body: unknown): PetFeed;
  /** "Given" (see the route). A timed dose needs `body.time` and `body.date` named. */
  giveDose(req: FastifyRequest, medId: ID, body: unknown): PetMedication;
  /** Change a vet visit (the route's PATCH). */
  editAppointment(req: FastifyRequest, apptId: ID, body: unknown): Promise<PetAppointment>;
  /** A vet visit's changes take turns, as they do from the app. */
  oneAtATime: ReturnType<typeof keyedQueue>;
}

export function registerRoutes(app: FastifyInstance, store: PetStore, platform: PetsPlatform): PetActions {
  const db = app.db;

  /** Column names come from this file only — never from a request. */
  function insert(table: string, row: Record<string, unknown>): void {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
  }
  function update(table: string, id: string, changes: Record<string, unknown>): void {
    const cols = Object.keys(changes);
    if (!cols.length) return;
    db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...changes, id });
  }
  const remove = (table: string, id: string): void => void db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);

  const changed = (dated = false): void => {
    app.bus.publish('pets');
    if (dated) app.bus.publish('agenda');
  };

  const isMember = (id: ID): boolean => app.listMembers().some((m) => m.id === id);
  function checkMember(id: ID | null | undefined, field: string): ID | null | undefined {
    if (id && !isMember(id)) throw badRequest(`${field}: no such family member`);
    return id;
  }

  /**
   * The day a tick is for: the household's today unless said otherwise; never in the future, never
   * long ago (grown-ups two weeks, children and the wall display yesterday at most).
   */
  function tickDate(date: IsoDate | undefined, viewer: Viewer): IsoDate {
    const today = store.today();
    if (date === undefined) return today;
    if (date > today) throw badRequest('date: that day has not happened yet');
    const adult = isAdultViewer(viewer);
    if (date < addDays(today, -(adult ? MAX_BACKDATE_DAYS : CHILD_BACKDATE_DAYS))) {
      throw badRequest(adult ? 'date: that is too long ago to change' : 'date: only today and yesterday can be ticked off here — ask a grown-up for an earlier day');
    }
    return date;
  }

  /**
   * Who is ticking this off, and may they? Grown-ups can tick for anyone; children only as
   * themselves, and only when the pet allows it; the wall display likewise, optionally saying who.
   */
  function actor(req: FastifyRequest, pet: PetRow, kind: TickKind, named: ID | null | undefined): { memberId: ID | null; viaDisplay: boolean } {
    const viewer = viewerOf(req);
    if (!mayTick(viewer, pet, kind)) throw forbidden(NOT_ALLOWED[kind]);
    checkMember(named, 'memberId');
    if (viewer.role === 'display') return { memberId: named ?? null, viaDisplay: true };
    if (viewer.role === 'child') {
      if (named && named !== viewer.memberId) throw forbidden('You can only tick things off as yourself');
      return { memberId: viewer.memberId, viaDisplay: false };
    }
    return { memberId: named ?? viewer.memberId, viaDisplay: false };
  }

  /* ─────────────────────────────────── Pets ────────────────────────────────── */

  app.get('/api/pets', async (req): Promise<Pet[]> => {
    const f = (req.query as { includeArchived?: unknown }).includeArchived;
    return store.pets(f === '1' || f === 'true', viewerOf(req));
  });

  app.get('/api/pets/today', async (req): Promise<PetsToday> => store.todayView(viewerOf(req)));

  app.post('/api/pets', { config: { adult: true } }, async (req): Promise<Pet> => {
    const input = parse(petCreate, req.body);
    const species = (input.species ?? 'other') as Pet['species'];
    const id = newId();
    insert('pets', {
      id,
      name: input.name,
      species,
      breed: input.breed ?? '',
      date_of_birth: input.dateOfBirth ?? null,
      sex: input.sex ?? 'unknown',
      neutered: input.neutered === undefined || input.neutered === null ? null : input.neutered ? 1 : 0,
      markings: input.markings ?? '',
      emoji: input.emoji ?? SPECIES_EMOJI[species],
      color: input.color ?? '#C2912B',
      microchip: input.microchip ?? '',
      vet_name: input.vet?.name ?? '',
      vet_phone: input.vet?.phone ?? '',
      vet_address: input.vet?.address ?? '',
      notes: input.notes ?? '',
      walks: (input.walks ?? walksByDefault(species)) ? 1 : 0,
      child_feed: (input.childrenCan?.feed ?? true) ? 1 : 0,
      child_walk: (input.childrenCan?.walk ?? true) ? 1 : 0,
      child_medicate: (input.childrenCan?.medicate ?? false) ? 1 : 0,
      medicate_ids: JSON.stringify(medicateChoice(input.childrenCan, null)),
      archived: input.archived ? 1 : 0,
      created_at: nowIso(),
    });
    changed(true);
    recordActivity(app, req, { action: 'created', recordType: 'pet', recordId: id, summary: `${whoIs(store, req)} added ${input.name} to the pets`, url: `/pets/${id}` });
    return store.pet(id, viewerOf(req));
  });

  /**
   * Which children may record medicine. Switching medicine on without naming anyone allows the children in
   * the family at that moment (each by name: a child who joins later needs a grown-up to add them).
   */
  function medicateChoice(c: { medicate?: boolean; medicateIds?: string[] } | undefined, row: PetRow | null): ID[] {
    const on = c?.medicate ?? (row ? row.child_medicate === 1 : false);
    if (!on) return [];
    const children = new Set(app.listMembers().filter((m) => m.role === 'child').map((m) => m.id));
    if (c?.medicateIds !== undefined) {
      for (const id of c.medicateIds) if (!children.has(id)) throw badRequest('childrenCan.medicateIds: only children can be named here');
      return [...new Set(c.medicateIds)];
    }
    const current = row ? medicateIds(row) : [];
    return row && row.child_medicate === 1 ? current : [...children];
  }

  app.get('/api/pets/:id', async (req): Promise<PetProfile> => store.profile(idOf(req), viewerOf(req)));

  app.patch('/api/pets/:id', { config: { adult: true } }, async (req): Promise<Pet> => {
    const row = store.petRow(idOf(req));
    const p = parse(petPatch, req.body);
    update(
      'pets',
      row.id,
      defined({
        name: p.name,
        species: p.species,
        breed: p.breed,
        date_of_birth: p.dateOfBirth,
        sex: p.sex,
        neutered: p.neutered === undefined ? undefined : p.neutered === null ? null : p.neutered ? 1 : 0,
        markings: p.markings,
        emoji: p.emoji,
        color: p.color,
        microchip: p.microchip,
        vet_name: p.vet?.name,
        vet_phone: p.vet?.phone,
        vet_address: p.vet?.address,
        notes: p.notes,
        walks: flag(p.walks),
        child_feed: flag(p.childrenCan?.feed),
        child_walk: flag(p.childrenCan?.walk),
        child_medicate: flag(p.childrenCan?.medicate),
        medicate_ids: p.childrenCan?.medicate !== undefined || p.childrenCan?.medicateIds !== undefined ? JSON.stringify(medicateChoice(p.childrenCan, row)) : undefined,
        archived: flag(p.archived),
      }),
    );
    changed(true);
    const after = store.petRow(row.id);
    const changes = [
      row.name !== after.name ? { field: 'Name', from: row.name, to: after.name } : null,
      row.archived !== after.archived ? { field: 'With the family', from: row.archived ? 'No' : 'Yes', to: after.archived ? 'No' : 'Yes' } : null,
      row.child_medicate !== after.child_medicate || row.medicate_ids !== after.medicate_ids
        ? { field: 'Children who can record medicine', from: childNames(row), to: childNames(after) }
        : null,
    ].filter((c): c is { field: string; from: string; to: string } => c !== null);
    recordActivity(app, req, {
      action: after.archived && !row.archived ? 'archived' : 'updated',
      recordType: 'pet',
      recordId: row.id,
      summary: after.archived && !row.archived ? `${whoIs(store, req)} marked ${after.name} as no longer with the family` : `${whoIs(store, req)} updated ${after.name}'s details`,
      changes,
      url: `/pets/${row.id}`,
    });
    return store.pet(row.id, viewerOf(req));
  });
  const childNames = (row: PetRow): string => medicateIds(row).map((id) => store.memberName(id)).filter(Boolean).join(', ') || 'Nobody';

  app.delete('/api/pets/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = store.petRow(idOf(req));
    const appointments = store.q.appointmentsFor.all(row.id) as AppointmentRow[];
    const snapshot = platform.snapshotPet(row.id);
    const trash = app.services.trash;
    // With "Recently deleted" the files stay until the pet is purged for good; without it they go now.
    const files = app.services.attachments;
    if (files && !trash) {
      files.removeFor('pets.pet', row.id);
      for (const r of store.recordsFor(row.id)) files.removeFor('pets.record', r.id);
      for (const a of appointments) files.removeFor('pets.appointment', a.id);
      for (const i of store.q.insuranceFor.all(row.id) as { id: string }[]) files.removeFor('pets.insurance', i.id);
    }
    remove('pets', row.id); // everything that belongs to the pet goes with it (ON DELETE CASCADE)
    trash?.put({ recordType: TRASH.pet, recordId: row.id, title: `${row.emoji} ${row.name}`, snapshot, actor: req, adultOnly: true });
    for (const a of appointments) if (a.event_id) await dropEvent(req, a.event_id);
    changed(true);
    recordActivity(app, req, { action: 'deleted', recordType: 'pet', recordId: row.id, summary: `${whoIs(store, req)} deleted ${row.name} from the pets`, url: '/pets' });
    return { ok: true };
  });

  /* ───────────────────────────────── Feeding ───────────────────────────────── */

  app.get('/api/pets/feeding', async (req): Promise<PetFeed[]> => {
    const date = (req.query as { date?: string }).date;
    if (date !== undefined && !isRealDate(date)) throw badRequest('date: expected a date like 2026-12-06');
    return store.feedsOn(date ?? store.today(), viewerOf(req));
  });

  app.post('/api/pets/:id/meals', { config: { adult: true } }, async (req): Promise<PetMeal> => {
    const pet = store.petRow(idOf(req));
    const input = parse(mealCreate, req.body);
    const id = newId();
    insert('pets_meals', { id, pet_id: pet.id, name: input.name, time: input.time, food: input.food ?? '', amount: input.amount ?? '', active: input.active === false ? 0 : 1, created_at: nowIso() });
    changed();
    return store.toMeal(store.mealRow(id));
  });

  app.patch('/api/pets/meals/:mealId', { config: { adult: true } }, async (req): Promise<PetMeal> => {
    const row = store.mealRow(idOf(req, 'mealId'));
    const p = parse(mealPatch, req.body);
    update('pets_meals', row.id, defined({ name: p.name, time: p.time, food: p.food, amount: p.amount, active: flag(p.active) }));
    changed();
    return store.toMeal(store.mealRow(row.id));
  });

  app.delete('/api/pets/meals/:mealId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    remove('pets_meals', store.mealRow(idOf(req, 'mealId')).id);
    changed();
    return { ok: true };
  });

  /** "Fed". Safe to tap twice or from two phones at once: the first tick wins and everyone is shown who it was. */
  function markFed(req: FastifyRequest, mealId: ID, body: unknown): PetFeed {
    const meal = store.mealRow(mealId);
    const input = parse(markSchema, body ?? {});
    const date = tickDate(input.date, viewerOf(req));
    const who = actor(req, store.petRow(meal.pet_id), 'feed', input.memberId);
    const done = db
      .prepare('INSERT OR IGNORE INTO pets_feeds (id, meal_id, pet_id, date, fed_by, fed_at, via_display) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId(), meal.id, meal.pet_id, date, who.memberId, store.clock.now().toISOString(), who.viaDisplay ? 1 : 0);
    if (done.changes) changed();
    return store.feedOf(meal.id, date, viewerOf(req));
  }
  app.post('/api/pets/meals/:mealId/fed', { config: { displayWritable: true } }, async (req): Promise<PetFeed> => markFed(req, idOf(req, 'mealId'), req.body));

  app.delete('/api/pets/meals/:mealId/fed', { config: { displayWritable: true } }, async (req): Promise<PetFeed> => {
    const meal = store.mealRow(idOf(req, 'mealId'));
    const q = (req.query as { date?: string }).date;
    if (q !== undefined && !isRealDate(q)) throw badRequest('date: expected a date like 2026-12-06');
    const date = tickDate(q, viewerOf(req));
    const feed = store.q.feed.get(meal.id, date) as FeedRow | undefined;
    if (feed) {
      if (!mayUndo(viewerOf(req), feed.fed_by, feed.via_display === 1)) throw forbidden('Only the person who ticked it, or a grown-up, can undo this');
      remove('pets_feeds', feed.id);
      changed();
    }
    return store.feedOf(meal.id, date, viewerOf(req));
  });

  /* ──────────────────────────────── Medication ─────────────────────────────── */

  /**
   * The stored shape must make sense as a whole: a daily medicine needs times, a course cannot end before it
   * starts, and the vet's limits must agree with each other. Homewick never fills any of these in itself.
   */
  function checkMedication(m: {
    schedule: string;
    times: string[];
    interval_days: number | null;
    interval_months: number | null;
    start_date: string;
    end_date: string | null;
    dose_quantity: number | null;
    max_per_dose: number | null;
    max_doses: number | null;
    max_doses_hours: number | null;
  }): void {
    if (m.schedule === 'daily' && m.times.length === 0) throw badRequest('times: say at least one time of day for a daily medicine');
    if (m.schedule === 'every-n-days' && !m.interval_days) throw badRequest('intervalDays: say how many days between doses');
    if (m.schedule === 'monthly' && !m.interval_months) throw badRequest('intervalMonths: say how many months between doses');
    if (m.end_date && m.end_date < m.start_date) throw badRequest('endDate: the course cannot finish before it starts');
    if ((m.max_doses === null) !== (m.max_doses_hours === null)) throw badRequest('maxDoses: say how many doses and in how many hours');
    if (m.dose_quantity !== null && m.max_per_dose !== null && m.dose_quantity > m.max_per_dose) throw badRequest('doseQuantity: the usual dose is more than the most allowed in one dose');
  }
  const tidyTimes = (times: string[]): string[] => [...new Set(times)].sort();
  /** The old "at most N a day" is a rolling limit of N in 24 hours. */
  function rolling(p: { maxDoses?: number | null; maxDosesHours?: number | null; maxPerDay?: number | null }): { max_doses?: number | null; max_doses_hours?: number | null } {
    if (p.maxDoses !== undefined || p.maxDosesHours !== undefined) return { max_doses: p.maxDoses, max_doses_hours: p.maxDosesHours };
    if (p.maxPerDay !== undefined) return { max_doses: p.maxPerDay, max_doses_hours: p.maxPerDay === null ? null : 24 };
    return {};
  }

  app.post('/api/pets/:id/medications', { config: { adult: true } }, async (req): Promise<PetMedication> => {
    const pet = store.petRow(idOf(req));
    const input = parse(medCreate, req.body);
    const schedule = input.schedule ?? 'daily';
    const times = schedule === 'daily' ? tidyTimes(input.times ?? []) : [];
    const limit = rolling(input);
    const row = {
      id: newId(),
      pet_id: pet.id,
      name: input.name,
      dose: input.dose ?? '',
      instructions: input.instructions ?? '',
      schedule,
      times: JSON.stringify(times),
      interval_days: schedule === 'every-n-days' ? (input.intervalDays ?? null) : null,
      // "Monthly" with no number is once a month: the schedule's own name, not a dosing suggestion.
      interval_months: schedule === 'monthly' ? (input.intervalMonths ?? 1) : null,
      start_date: input.startDate ?? store.today(),
      end_date: input.endDate ?? null,
      giver_id: checkMember(input.giverId, 'giverId') ?? null,
      stock: input.stock ?? null,
      low_stock_at: input.lowStockAt ?? null,
      max_per_day: limit.max_doses_hours === 24 ? (limit.max_doses ?? null) : null,
      min_hours_between: input.minHoursBetween ?? null,
      unit: input.unit ?? '',
      dose_quantity: input.doseQuantity ?? null,
      max_per_dose: input.maxPerDose ?? null,
      max_doses: limit.max_doses ?? null,
      max_doses_hours: limit.max_doses_hours ?? null,
      active: input.active === false ? 0 : 1,
      created_at: nowIso(),
    };
    checkMedication({ ...row, times });
    insert('pets_meds', row);
    changed(true);
    recordActivity(app, req, {
      action: 'created',
      recordType: 'medication',
      recordId: row.id,
      summary: `${whoIs(store, req)} added ${row.name} to ${pet.name}'s medicines`,
      url: `/pets/${pet.id}/medication`,
      adultOnly: true,
    });
    return store.medication(row.id, viewerOf(req));
  });

  app.patch('/api/pets/medications/:medId', { config: { adult: true } }, async (req): Promise<PetMedication> => {
    const row = store.medRow(idOf(req, 'medId'));
    const p = parse(medPatch, req.body);
    const schedule = p.schedule ?? row.schedule;
    const times = schedule === 'daily' ? tidyTimes(p.times ?? (JSON.parse(row.times) as string[])) : [];
    const limit = rolling(p);
    const keep = <T,>(v: T | undefined, old: T): T => (v === undefined ? old : v);
    const next = {
      name: p.name ?? row.name,
      dose: p.dose ?? row.dose,
      instructions: p.instructions ?? row.instructions,
      schedule,
      times: JSON.stringify(times),
      interval_days: schedule === 'every-n-days' ? keep(p.intervalDays, row.interval_days) : null,
      interval_months: schedule === 'monthly' ? (keep(p.intervalMonths, row.interval_months) ?? 1) : null,
      start_date: p.startDate ?? row.start_date,
      end_date: keep(p.endDate, row.end_date),
      giver_id: p.giverId === undefined ? row.giver_id : (checkMember(p.giverId, 'giverId') ?? null),
      stock: keep(p.stock, row.stock),
      low_stock_at: keep(p.lowStockAt, row.low_stock_at),
      min_hours_between: keep(p.minHoursBetween, row.min_hours_between),
      unit: keep(p.unit, row.unit),
      dose_quantity: keep(p.doseQuantity, row.dose_quantity),
      max_per_dose: keep(p.maxPerDose, row.max_per_dose),
      max_doses: keep(limit.max_doses, row.max_doses),
      max_doses_hours: keep(limit.max_doses_hours, row.max_doses_hours),
      max_per_day: row.max_per_day,
      active: p.active === undefined ? row.active : p.active ? 1 : 0,
    };
    next.max_per_day = next.max_doses_hours === 24 ? next.max_doses : null;
    checkMedication({ ...next, times });
    db.transaction(() => {
      update('pets_meds', row.id, next);
      // A dose already given today moves with its time, so it is not asked for again.
      const date = store.today();
      const given = (store.q.countingDoses.all(row.id) as DoseRow[]).filter((d) => d.date === date && d.slot_time);
      for (const [from, to] of movedSlots(JSON.parse(row.times) as string[], times, given.map((d) => d.slot_time!))) {
        db.prepare(`UPDATE pets_doses SET slot = CASE WHEN slot = slot_time THEN @to ELSE slot END, slot_time = @to WHERE med_id = @id AND date = @date AND slot_time = @from AND status = 'given'`).run({ id: row.id, date, from, to });
      }
    }).immediate();
    changed(true);
    const pet = store.petRow(row.pet_id);
    const describe = (m: Pick<MedRow, 'min_hours_between' | 'max_doses' | 'max_doses_hours' | 'max_per_dose' | 'unit'>): string =>
      [
        m.min_hours_between ? `${m.min_hours_between} hours apart` : '',
        m.max_doses && m.max_doses_hours ? `at most ${m.max_doses} in ${m.max_doses_hours} hours` : '',
        m.max_per_dose !== null ? `at most ${quantityText(m.max_per_dose, m.unit)} a dose` : '',
      ]
        .filter(Boolean)
        .join(', ') || 'none';
    const changes = [
      row.name !== next.name ? { field: 'Name', from: row.name, to: next.name } : null,
      describe(row) !== describe(next) ? { field: 'Limits', from: describe(row), to: describe(next) } : null,
      row.active !== next.active ? { field: 'Being given', from: row.active ? 'Yes' : 'No', to: next.active ? 'Yes' : 'No' } : null,
      row.end_date !== next.end_date ? { field: 'Last day', from: row.end_date ? shortDay(row.end_date) : 'none', to: next.end_date ? shortDay(next.end_date) : 'none' } : null,
    ].filter((c): c is { field: string; from: string; to: string } => c !== null);
    recordActivity(app, req, {
      action: 'updated',
      recordType: 'medication',
      recordId: row.id,
      summary: `${whoIs(store, req)} changed ${pet.name}'s ${next.name}`,
      changes,
      url: `/pets/${pet.id}/medication`,
      adultOnly: true,
    });
    return store.medication(row.id, viewerOf(req));
  });

  app.delete('/api/pets/medications/:medId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = store.medRow(idOf(req, 'medId'));
    const pet = store.petRow(row.pet_id);
    const snapshot = platform.snapshotMedication(row.id);
    remove('pets_meds', row.id);
    app.services.trash?.put({ recordType: TRASH.medication, recordId: row.id, title: `${pet.name}'s ${row.name}`, snapshot, actor: req, adultOnly: true });
    changed(true);
    recordActivity(app, req, {
      action: 'deleted',
      recordType: 'medication',
      recordId: row.id,
      summary: `${whoIs(store, req)} deleted ${row.name} from ${pet.name}'s medicines`,
      url: `/pets/${pet.id}/medication`,
      adultOnly: true,
    });
    return { ok: true };
  });

  /* ─────────────────────────────── Recording a dose ─────────────────────────── */

  const clockText = (iso: string): string => localTime(store.tz(), new Date(iso));
  /** "Given by Sam at 08:02" (today) or "Given by Sam on Sat 5 Dec". */
  function givenText(d: DoseRow): string {
    const day = localDate(store.tz(), new Date(d.given_at));
    const when = day === store.today() ? `at ${clockText(d.given_at)}` : `on ${shortDay(day)} at ${clockText(d.given_at)}`;
    const who = store.giverText(d);
    return `Given by ${who.charAt(0).toUpperCase()}${who.slice(1)} ${when}`;
  }
  const doseLimitError = (message: string) => httpError(400, 'dose_limit', message);

  /** The vet's gap and rolling limit for a dose at `at`, against the other doses that count. Throws plainly. */
  function checkLimits(med: MedRow, pet: PetRow, at: number, counting: DoseRow[]): void {
    const limits = limitsOf(med);
    const others = counting.map((d) => Date.parse(d.given_at)).filter(Number.isFinite);
    const problem = limitProblem(limits, others, at);
    if (!problem) return;
    const now = store.clock.now().getTime();
    const next = nextAllowedAt(limits, others, Math.max(at, now));
    const nextText = next > now ? ` The next dose can be given in ${waitText(next - now)} (from ${clockText(new Date(next).toISOString())}${localDate(store.tz(), new Date(next)) !== store.today() ? ` on ${shortDay(localDate(store.tz(), new Date(next)))}` : ''}).` : '';
    if (problem.kind === 'gap') {
      const other = counting.find((d) => Date.parse(d.given_at) === problem.other)!;
      throw doseLimitError(
        `${pet.name}'s ${med.name} needs ${med.min_hours_between} hours between doses, and the last one was ${givenText(other).replace(/^Given/, 'given')}.${problem.other < at ? nextText : ''} Check with your vet if you are not sure.`,
      );
    }
    throw doseLimitError(`${pet.name} can have at most ${med.max_doses} doses of ${med.name} in ${med.max_doses_hours} hours, and that would be ${problem.count}.${nextText} Check with your vet if you are not sure.`);
  }

  /** How much was given, against the most allowed in one dose. */
  function checkQuantity(med: MedRow, amount: number | null): void {
    if (med.max_per_dose === null) return;
    const most = quantityText(med.max_per_dose, med.unit);
    if (amount === null) throw httpError(400, 'quantity_needed', `quantity: say how much ${med.name} was given (at most ${most} in one dose)`);
    if (amount > med.max_per_dose) throw doseLimitError(`That is more ${med.name} than the vet allows in one dose (at most ${most}).`);
  }

  /** When a dose was given: as said, or now for today, or the slot's time for a dose ticked afterwards. */
  function whenGiven(med: MedRow, date: IsoDate, slotTime: string | null, givenAt: string | undefined): string {
    const now = store.clock.now();
    if (givenAt) {
      const at = new Date(givenAt);
      if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) throw badRequest('givenAt: that time has not happened yet');
      if (localDate(store.tz(), at) !== date) throw badRequest('givenAt: that time is not on the day the dose is for');
      return at.toISOString();
    }
    if (date === store.today()) return now.toISOString();
    if (slotTime) return zonedToUtc(store.tz(), date, slotTime).toISOString();
    if (med.schedule === 'as-needed') throw badRequest('givenAt: say what time it was given');
    // A flea or worming treatment ticked off afterwards: the day is what matters.
    return zonedToUtc(store.tz(), date, '12:00').toISOString();
  }

  const takeBackStock = (med: MedRow, dose: DoseRow): void => {
    if (dose.took_stock === 1 && med.stock !== null) update('pets_meds', med.id, { stock: med.stock + 1 });
  };

  /**
   * "Given". The same rules for everyone (grown-ups included): one record per scheduled dose, the double-tap
   * guard, the vet's limits. Every check and the insert run in one IMMEDIATE transaction, so two phones
   * pressing at the same moment cannot both get through. Children only when a grown-up has named them for
   * this pet. On a wall display the person must say who they are with their PIN (step-up): the dose is then
   * theirs, with exactly the rights they have on their own phone.
   */
  function giveDose(req: FastifyRequest, medId: ID, body: unknown): PetMedication {
    let viewer = viewerOf(req);
    // A wall display says who is giving the dose (PIN) before it learns anything, even whether the medicine exists.
    const person = viewer.role === 'display' ? requireStepUp(req) : null; // uses the one-time PIN token up
    const first = store.medRow(medId);
    const pet = store.petRow(first.pet_id);
    const input = parse(doseSchema, body ?? {});
    let who: { memberId: ID | null; viaDisplay: boolean };
    let stepName: string | null = null;
    if (person) {
      viewer = { role: person.role, memberId: person.memberId };
      stepName = person.name;
      if (!mayTick(viewer, pet, 'medicate')) throw forbidden(`${pet.name}'s medicine needs a grown-up, ${person.name}`);
      checkMember(input.memberId, 'memberId');
      if (input.memberId && input.memberId !== person.memberId && !isAdultViewer(viewer)) throw forbidden('You can only tick things off as yourself');
      who = { memberId: (isAdultViewer(viewer) && input.memberId) || person.memberId, viaDisplay: true };
    } else {
      who = actor(req, pet, 'medicate', input.memberId);
    }
    if (input.override && !isAdultViewer(viewer)) throw forbidden('Only a grown-up can record an extra dose');
    const date = tickDate(input.date ?? (input.givenAt ? localDate(store.tz(), new Date(input.givenAt)) : undefined), viewer);

    const record = db.transaction(() => {
      const med = store.medRow(medId); // fresh, inside the transaction (the stock may just have changed)
      const counting = store.q.countingDoses.all(med.id) as DoseRow[];
      const id = newId();
      let slotTime: string | null = null;
      let autoSlot = false;
      if (med.schedule === 'daily') {
        const times = (JSON.parse(med.times) as string[]).sort();
        if (input.time) {
          if (!times.includes(input.time)) throw badRequest(`time: ${med.name} is not given at ${input.time}`);
          slotTime = input.time;
        } else {
          const taken = new Set(counting.filter((d) => d.date === date).map((d) => d.slot_time));
          slotTime = times.find((t) => !taken.has(t)) ?? null;
          autoSlot = true;
          if (!slotTime) {
            const last = counting.filter((d) => d.date === date).at(-1);
            if (!input.override || !last) throw httpError(409, 'already_given', `Every dose of ${med.name} for that day has already been given. ${last ? `${givenText(last)}.` : ''}`.trim());
            slotTime = last.slot_time;
          }
        }
      }
      const givenAt = whenGiven(med, date, slotTime, input.givenAt);
      const at = Date.parse(givenAt);
      const amount = input.quantity ?? med.dose_quantity ?? null;

      // One record per scheduled dose: this time on this day, or for a date-based medicine, this round of it.
      let taken: DoseRow | undefined;
      if (med.schedule === 'daily') taken = counting.find((d) => d.date === date && d.slot_time === slotTime);
      else if (med.schedule === 'every-n-days' || med.schedule === 'monthly') {
        const timing = { schedule: med.schedule as PetMedSchedule, intervalDays: med.interval_days, intervalMonths: med.interval_months };
        // The same round while the later of the two comes before the earlier one's next date. Counted forwards, as the
        // next due date is: 31 January plus a month is 28 February, so a dose on the 28th is the next one.
        taken = counting.find((d) => (d.date <= date ? stepDate(timing, d.date) > date : d.date < stepDate(timing, date)));
      }
      if (taken && !input.override) {
        throw httpError(409, 'already_given', `${givenText(taken)} — ${pet.name} has already had this dose of ${med.name}.${isAdultViewer(viewer) ? '' : ' Ask a grown-up if you are not sure.'}`);
      }
      // The vet's limits first: no override gets past them, so there is no point offering one.
      checkQuantity(med, amount);
      checkLimits(med, pet, at, counting);
      // A double tap: a dose with no slot of its own (as needed, or "the next one" of a daily medicine) moments after another.
      if ((med.schedule === 'as-needed' || autoSlot) && !input.override) {
        const tap = counting.find((d) => Math.abs(Date.parse(d.given_at) - at) < DOUBLE_TAP_MINUTES * 60_000);
        if (tap) {
          const mins = Math.round(Math.abs(at - Date.parse(tap.given_at)) / 60_000);
          const ago = mins < 1 ? 'a moment ago' : `${mins} minute${mins === 1 ? '' : 's'} ago`;
          throw httpError(409, 'double_tap', `${givenText(tap)} — ${ago}. ${isAdultViewer(viewer) ? 'Is this really another dose?' : `Ask a grown-up before giving ${pet.name} another dose.`}`);
        }
      }

      // The uniqueness key: the one record for a scheduled dose holds its time ('' for a date-based one); anything else is its own.
      const slot = taken ? `+${id}` : med.schedule === 'daily' ? slotTime! : med.schedule === 'as-needed' ? `n:${id}` : '';
      const takes = med.stock !== null && med.stock > 0;
      try {
        db.prepare(
          `INSERT INTO pets_doses (id, med_id, pet_id, date, slot, slot_time, given_by, given_by_member, recorded_by, given_at, recorded_at, quantity, note, took_stock, status, override)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'given', ?)`,
        ).run(id, med.id, med.pet_id, date, slot, slotTime, who.memberId, who.memberId, viewer.memberId, givenAt, store.clock.now().toISOString(), amount, input.note ?? '', takes ? 1 : 0, taken ? 1 : 0);
      } catch (err) {
        if ((err as { code?: string }).code?.startsWith('SQLITE_CONSTRAINT')) throw httpError(409, 'already_given', `${pet.name} has already had this dose of ${med.name}.`);
        throw err;
      }
      let left: number | null = null;
      if (takes) {
        left = med.stock! - 1;
        update('pets_meds', med.id, { stock: left });
      }
      return { id, med, amount, givenAt, override: Boolean(taken), crossedLow: takes && med.low_stock_at !== null && left! <= med.low_stock_at && med.stock! > med.low_stock_at, left };
    });
    const done = record.immediate();

    if (done.crossedLow) {
      // Crossing the line is the moment to say so (once): the grown-ups, or whoever usually gives it.
      void app.services.notify
        ?.send({
          kind: 'pet',
          title: `💊 Running low on ${done.med.name}`,
          body: `${done.left === 0 ? 'None' : `Only ${done.left}`} left for ${pet.name} — time to reorder.`,
          url: `/pets/${pet.id}/medication`,
          memberIds: store.adultIds(),
          dedupeKey: `pets:low-stock:${done.med.id}:${date}`,
          // Goes once the stock is back above the line, or the medicine stops or is deleted. No button: a reorder needs a number.
          about: stockAbout(done.med.id),
        })
        .catch(() => undefined);
    }
    changed(true);
    const giver = store.memberName(who.memberId) ?? 'Someone';
    const recorder = whoIs(store, req);
    recordActivity(app, req, {
      actor: stepName ? { memberId: viewer.memberId, viaDisplay: true } : req,
      action: 'completed',
      recordType: 'dose',
      recordId: done.id,
      summary: `${giver} gave ${pet.name} ${done.med.name}${done.amount !== null ? ` (${quantityText(done.amount, done.med.unit)})` : ''}${done.override ? ' — an extra dose' : ''}${stepName ? (stepName === giver ? ' on the wall display' : `, recorded by ${stepName} on the wall display`) : recorder !== giver ? `, recorded by ${recorder}` : ''}`,
      changes: [{ field: 'Given at', from: null, to: `${shortDay(localDate(store.tz(), new Date(done.givenAt)))} ${clockText(done.givenAt)}` }],
      url: `/pets/${pet.id}/medication`,
    });
    return store.medication(done.med.id, viewer);
  }
  app.post('/api/pets/medications/:medId/given', { config: { displayWritable: true } }, async (req): Promise<PetMedication> => giveDose(req, idOf(req, 'medId'), req.body));

  /** Mark a dose that counts as voided or corrected (it stays on the log) and free its scheduled slot. */
  function strikeOff(dose: DoseRow, status: 'voided' | 'corrected', by: ID | null, why: string, replacedBy: ID | null): void {
    const res = db
      .prepare(`UPDATE pets_doses SET status = ?, slot = ?, changed_at = ?, changed_by = ?, change_reason = ?, replaced_by = ? WHERE id = ? AND status = 'given'`)
      .run(status, `x:${dose.id}`, store.clock.now().toISOString(), by, why, replacedBy, dose.id);
    if (!res.changes) throw httpError(409, 'already_changed', 'That dose has already been corrected or voided');
  }
  function countingDose(id: ID): DoseRow {
    const dose = store.doseRow(id) as DoseRow;
    if (!doseCounts(dose)) throw httpError(409, 'already_changed', 'That dose has already been corrected or voided');
    return dose;
  }
  const doseWhen = (d: DoseRow): string => `${shortDay(localDate(store.tz(), new Date(d.given_at)))} ${clockText(d.given_at)}`;

  /** Take a tick back (the person who ticked it, or a grown-up). It stays on the log, voided. */
  app.delete('/api/pets/doses/:doseId', async (req): Promise<PetMedication> => {
    const viewer = viewerOf(req);
    const result = db.transaction(() => {
      const dose = countingDose(idOf(req, 'doseId'));
      const med = store.medRow(dose.med_id);
      if (!mayTakeBackDose(viewer, store.petRow(med.pet_id), dose, store.today())) {
        throw forbidden('Ask a grown-up to undo this one');
      }
      strikeOff(dose, 'voided', viewer.memberId, 'Taken back', null);
      takeBackStock(med, dose);
      return { dose, med };
    }).immediate();
    changed(true);
    const pet = store.petRow(result.med.pet_id);
    recordActivity(app, req, {
      action: 'voided',
      recordType: 'dose',
      recordId: result.dose.id,
      summary: `${whoIs(store, req)} took back a dose of ${result.med.name} for ${pet.name} (${doseWhen(result.dose)})`,
      url: `/pets/${pet.id}/medication`,
    });
    return store.medication(result.med.id, viewer);
  });

  /** Void a recorded dose, with a reason (grown-ups). The record stays, struck off. */
  app.post('/api/pets/doses/:doseId/void', { config: { adult: true } }, async (req): Promise<PetMedication> => {
    const input = parse(voidSchema, req.body);
    const viewer = viewerOf(req);
    const result = db.transaction(() => {
      const dose = countingDose(idOf(req, 'doseId'));
      const med = store.medRow(dose.med_id);
      strikeOff(dose, 'voided', viewer.memberId, input.reason, null);
      takeBackStock(med, dose);
      return { dose, med };
    }).immediate();
    changed(true);
    const pet = store.petRow(result.med.pet_id);
    // The reason stays on the dose itself: it may say something about the pet's health.
    recordActivity(app, req, {
      action: 'voided',
      recordType: 'dose',
      recordId: result.dose.id,
      summary: `${whoIs(store, req)} voided a dose of ${result.med.name} for ${pet.name} (${doseWhen(result.dose)})`,
      url: `/pets/${pet.id}/medication`,
    });
    return store.medication(result.med.id, viewer);
  });

  /**
   * Correct a recorded dose (grown-ups): who gave it, when, how much. The original stays on the log as
   * corrected; a new record takes its place, and must itself keep to the vet's limits.
   */
  app.post('/api/pets/doses/:doseId/correct', { config: { adult: true } }, async (req): Promise<PetMedication> => {
    const input = parse(correctSchema, req.body);
    const viewer = viewerOf(req);
    checkMember(input.memberId, 'memberId');
    const result = db.transaction(() => {
      const dose = countingDose(idOf(req, 'doseId'));
      const med = store.medRow(dose.med_id);
      const pet = store.petRow(med.pet_id);
      const givenAt = input.givenAt ? new Date(input.givenAt).toISOString() : dose.given_at;
      const at = Date.parse(givenAt);
      if (at > store.clock.now().getTime() + CLOCK_SKEW_MS) throw badRequest('givenAt: that time has not happened yet');
      const date = dose.slot_time ? dose.date : localDate(store.tz(), new Date(givenAt));
      if (date < addDays(store.today(), -MAX_BACKDATE_DAYS)) throw badRequest('givenAt: that is too long ago to change');
      const amount = input.quantity === undefined ? dose.quantity : input.quantity;
      const by = input.memberId === undefined ? dose.given_by : input.memberId;
      const counting = (store.q.countingDoses.all(med.id) as DoseRow[]).filter((d) => d.id !== dose.id);
      if (input.quantity !== undefined) checkQuantity(med, amount);
      checkLimits(med, pet, at, counting);

      const id = newId();
      // Free the original's place first, then the correction takes it (a daily dose keeps its time's place).
      strikeOff(dose, 'corrected', viewer.memberId, input.reason, id);
      const slot = dose.slot_time && date === dose.date && !dose.slot.startsWith('+') ? dose.slot : `c:${id}`;
      db.prepare(
        `INSERT INTO pets_doses (id, med_id, pet_id, date, slot, slot_time, given_by, given_by_member, recorded_by, given_at, recorded_at, quantity, note, took_stock, status, override, corrects)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'given', ?, ?)`,
      ).run(id, med.id, med.pet_id, date, slot, dose.slot_time, by, by ?? dose.given_by_member, viewer.memberId, givenAt, store.clock.now().toISOString(), amount, input.note ?? dose.note, dose.took_stock, dose.override, dose.id);
      return { dose, med, pet, givenAt, amount, by };
    }).immediate();
    changed(true);
    const { dose, med, pet } = result;
    const changes = [
      dose.given_at !== result.givenAt ? { field: 'Given at', from: doseWhen(dose), to: `${shortDay(localDate(store.tz(), new Date(result.givenAt)))} ${clockText(result.givenAt)}` } : null,
      dose.quantity !== result.amount
        ? { field: 'Quantity', from: dose.quantity === null ? 'not said' : quantityText(dose.quantity, med.unit), to: result.amount === null ? 'not said' : quantityText(result.amount, med.unit) }
        : null,
      dose.given_by !== result.by ? { field: 'Given by', from: store.giverText(dose), to: store.memberName(result.by) ?? 'someone' } : null,
    ].filter((c): c is { field: string; from: string; to: string } => c !== null);
    recordActivity(app, req, {
      action: 'corrected',
      recordType: 'dose',
      recordId: dose.id,
      summary: `${whoIs(store, req)} corrected a dose of ${med.name} for ${pet.name} (${doseWhen(dose)})`,
      changes,
      url: `/pets/${pet.id}/medication`,
    });
    return store.medication(med.id, viewer);
  });

  /* ────────────────────────────── Vet appointments ─────────────────────────── */

  app.get('/api/pets/appointments', async (req): Promise<PetAppointment[]> => {
    const { from, to } = req.query as { from?: string; to?: string };
    for (const [key, value] of [
      ['from', from],
      ['to', to],
    ] as const) {
      if (value !== undefined && !isRealDate(value)) throw badRequest(`${key}: expected a date like 2026-12-06`);
    }
    return store.appointmentsBetween(from ?? null, to ?? null, viewerOf(req));
  });

  /** A follow-up must point at another visit of the same pet. */
  function checkFollowUpOf(id: ID | null | undefined, petId: ID, self?: ID): ID | null | undefined {
    if (!id) return id;
    const other = store.q.appointment.get(id) as AppointmentRow | undefined;
    if (!other || other.pet_id !== petId || other.id === self) throw badRequest('followUpOf: no such visit for this pet');
    return id;
  }

  app.post('/api/pets/:id/appointments', { config: { adult: true } }, async (req): Promise<PetAppointment> => {
    const pet = store.petRow(idOf(req));
    const input = parse(appointmentCreate, req.body);
    const id = newId();
    insert('pets_appointments', {
      id,
      pet_id: pet.id,
      date: input.date,
      time: input.time ?? null,
      reason: input.reason ?? '',
      vet: input.vet ?? pet.vet_name,
      notes: input.notes ?? '',
      done: input.done ? 1 : 0,
      outcome: input.outcome ?? '',
      cost: cash(input.cost) ?? null,
      follow_up_date: input.followUpDate ?? null,
      follow_up_of: checkFollowUpOf(input.followUpOf, pet.id) ?? null,
      event_id: null,
      created_at: nowIso(),
    });
    changed(true);
    // No reason, notes or bill in the log: the visit itself says what it is for, to those who may see it.
    recordActivity(app, req, {
      action: 'created',
      recordType: 'appointment',
      recordId: id,
      summary: `${whoIs(store, req)} added a vet visit for ${pet.name} on ${shortDay(input.date)}${input.time ? ` at ${input.time}` : ''}`,
      url: `/pets/${pet.id}/vet`,
    });
    return store.appointment(id, viewerOf(req));
  });

  // Changing a visit, deleting it, and putting it on or taking it off the calendar take turns per visit,
  // so each sees the one before's event (an add and a move at once leave one event, on the new date).
  const oneAtATime = keyedQueue();

  app.patch('/api/pets/appointments/:apptId', { config: { adult: true } }, (req) => oneAtATime(idOf(req, 'apptId'), () => editAppointment(req, idOf(req, 'apptId'), req.body)));

  async function editAppointment(req: FastifyRequest, apptId: ID, body: unknown): Promise<PetAppointment> {
    const row = store.appointmentRow(apptId);
    const p = parse(appointmentPatch, body);
    update(
      'pets_appointments',
      row.id,
      defined({
        date: p.date,
        time: p.time,
        reason: p.reason,
        vet: p.vet,
        notes: p.notes,
        done: flag(p.done),
        outcome: p.outcome,
        cost: cash(p.cost),
        follow_up_date: p.followUpDate,
        follow_up_of: p.followUpOf === undefined ? undefined : (checkFollowUpOf(p.followUpOf, row.pet_id, row.id) ?? null),
      }),
    );
    const next = store.appointmentRow(row.id);
    if (next.event_id && (next.date !== row.date || next.time !== row.time || next.reason !== row.reason || next.vet !== row.vet || next.notes !== row.notes)) {
      await moveEvent(req, next);
    }
    changed(true);
    const when = (a: AppointmentRow): string => `${shortDay(a.date)}${a.time ? ` ${a.time}` : ''}`;
    const changes = [
      when(row) !== when(next) ? { field: 'When', from: when(row), to: when(next) } : null,
      row.done !== next.done ? { field: 'Done', from: row.done ? 'Yes' : 'No', to: next.done ? 'Yes' : 'No' } : null,
    ].filter((c): c is { field: string; from: string; to: string } => c !== null);
    if (changes.length) {
      const petName = store.petRow(next.pet_id).name;
      recordActivity(app, req, {
        action: next.done && !row.done ? 'completed' : 'updated',
        recordType: 'appointment',
        recordId: row.id,
        summary: next.done && !row.done ? `${whoIs(store, req)} marked ${petName}'s vet visit as done` : `${whoIs(store, req)} moved ${petName}'s vet visit`,
        changes,
        url: `/pets/${next.pet_id}/vet`,
      });
    }
    return store.appointment(row.id, viewerOf(req));
  }

  app.delete('/api/pets/appointments/:apptId', { config: { adult: true } }, (req) => oneAtATime(idOf(req, 'apptId'), () => deleteAppointment(req)));

  async function deleteAppointment(req: FastifyRequest): Promise<{ ok: true }> {
    const row = store.appointmentRow(idOf(req, 'apptId'));
    const pet = store.petRow(row.pet_id);
    remove('pets_appointments', row.id);
    const trash = app.services.trash;
    // Its files stay until it is purged for good (they go now when there is no "Recently deleted").
    if (trash) trash.put({ recordType: TRASH.appointment, recordId: row.id, title: `${pet.name} at the vet, ${shortDay(row.date)}`, snapshot: { appointment: row }, actor: req, adultOnly: true });
    else app.services.attachments?.removeFor('pets.appointment', row.id);
    if (row.event_id) await dropEvent(req, row.event_id);
    changed(true);
    recordActivity(app, req, { action: 'deleted', recordType: 'appointment', recordId: row.id, summary: `${whoIs(store, req)} deleted ${pet.name}'s vet visit on ${shortDay(row.date)}`, url: `/pets/${pet.id}/vet` });
    return { ok: true };
  }

  /* ─────────────────────── The calendar event for a visit ──────────────────── */
  // The calendar's own routes are called in-process as the person asking, so its rules
  // (validation, who may change what, notifications, realtime) all still apply.

  async function asCaller(req: FastifyRequest, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = { cookie: req.headers.cookie ?? '' };
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    let body: unknown = null;
    try {
      body = res.json();
    } catch {
      body = null;
    }
    return { status: res.statusCode, body: body as any };
  }

  /**
   * Title, place, time and notes of the event, worked out here in the household's time zone (all day
   * without a time). The visit's notes go on the event (the calendar keeps event notes off the wall
   * display); the outcome and the bill do not.
   */
  function eventFields(a: AppointmentRow): { title: string; description: string; location: string; allDay: boolean; start: string; end: string } {
    const pet = store.petRow(a.pet_id);
    const title = `${pet.name} at the vet${a.reason ? ` — ${a.reason}` : ''}`;
    const description = a.notes;
    if (!a.time) return { title, description, location: a.vet, allDay: true, start: a.date, end: a.date };
    const start = zonedToUtc(store.tz(), a.date, a.time);
    return { title, description, location: a.vet, allDay: false, start: start.toISOString(), end: new Date(start.getTime() + APPOINTMENT_MINUTES * 60_000).toISOString() };
  }

  const eventGone = (id: ID): boolean => app.services.calendar !== undefined && !app.services.calendar.eventExists(id);
  const unlink = (apptId: ID): void => void db.prepare('UPDATE pets_appointments SET event_id = NULL WHERE id = ?').run(apptId);

  /** Keep the event in step after the visit changed; a link to an event that has gone is dropped. */
  async function moveEvent(req: FastifyRequest, a: AppointmentRow): Promise<void> {
    if (!a.event_id) return;
    if (eventGone(a.event_id)) return unlink(a.id);
    const res = await asCaller(req, 'PATCH', `/api/events/${encodeURIComponent(a.event_id)}`, eventFields(a));
    if (res.status === 404) unlink(a.id);
    else if (res.status >= 400) app.log.warn({ status: res.status, body: res.body }, 'pets: could not move the calendar event of a vet visit');
  }

  /** Take an event off the calendar. Best effort: already gone is fine. Returns false if the calendar refused. */
  async function dropEvent(req: FastifyRequest, eventId: ID): Promise<boolean> {
    if (eventGone(eventId)) return true;
    const res = await asCaller(req, 'DELETE', `/api/events/${encodeURIComponent(eventId)}`);
    if (res.status < 300 || res.status === 404) return true;
    app.log.warn({ status: res.status, body: res.body }, 'pets: could not delete the calendar event of a vet visit');
    return false;
  }

  /** "Add to calendar": the server makes the event (once) and keeps the link. */
  app.post('/api/pets/appointments/:apptId/calendar', { config: { adult: true } }, (req) => oneAtATime(idOf(req, 'apptId'), () => putOnCalendar(req)));

  async function putOnCalendar(req: FastifyRequest): Promise<PetAppointment> {
    const row = store.appointmentRow(idOf(req, 'apptId'));
    const viewer = viewerOf(req);
    if (row.event_id && !eventGone(row.event_id)) return store.appointment(row.id, viewer);

    const categories = await asCaller(req, 'GET', '/api/categories');
    const list = Array.isArray(categories.body) ? (categories.body as { id: string; name: string }[]) : [];
    const category = list.find((c) => /pet/i.test(c.name)) ?? list.find((c) => /health|vet/i.test(c.name));
    const res = await asCaller(req, 'POST', '/api/events', { ...eventFields(row), categoryId: category?.id ?? null, memberIds: [], reminders: [] });
    if (res.status >= 300 || typeof res.body?.id !== 'string') {
      throw httpError(res.status >= 400 ? res.status : 502, res.body?.error ?? 'calendar', res.body?.message ?? 'The calendar could not take this visit just now');
    }
    // Two taps at once wait their turn above, so the link is still empty here. The pet itself may have
    // been deleted meanwhile (that takes all its visits at once, outside this queue): then the event goes too.
    if (!store.q.appointment.get(row.id)) {
      await dropEvent(req, res.body.id);
      throw httpError(404, 'not_found', 'No such appointment');
    }
    update('pets_appointments', row.id, { event_id: res.body.id });
    changed(true);
    return store.appointment(row.id, viewer);
  }

  /** "Take off the calendar". */
  app.delete('/api/pets/appointments/:apptId/calendar', { config: { adult: true } }, (req) => oneAtATime(idOf(req, 'apptId'), () => takeOffCalendar(req)));

  async function takeOffCalendar(req: FastifyRequest): Promise<PetAppointment> {
    const row = store.appointmentRow(idOf(req, 'apptId'));
    if (row.event_id) {
      if (!(await dropEvent(req, row.event_id))) throw httpError(502, 'calendar', 'The calendar would not let that event go — try deleting it from the calendar');
      unlink(row.id);
      changed(true);
    }
    return store.appointment(row.id, viewerOf(req));
  }

  /* ─────────────────────── Vaccinations & treatments record ────────────────── */

  app.post('/api/pets/:id/records', { config: { adult: true } }, async (req): Promise<PetRecord> => {
    const pet = store.petRow(idOf(req));
    const input = parse(recordCreate, req.body);
    if (input.nextDue && input.nextDue < input.dateGiven) throw badRequest('nextDue: the next one cannot be due before this one was given');
    const id = newId();
    insert('pets_records', {
      id,
      pet_id: pet.id,
      kind: input.kind ?? 'vaccination',
      name: input.name,
      date_given: input.dateGiven,
      next_due: input.nextDue ?? null,
      vet: input.vet ?? pet.vet_name,
      batch: input.batch ?? '',
      notes: input.notes ?? '',
      created_at: nowIso(),
    });
    changed(true);
    return store.record(id, viewerOf(req));
  });

  app.patch('/api/pets/records/:recordId', { config: { adult: true } }, async (req): Promise<PetRecord> => {
    const row = store.recordRow(idOf(req, 'recordId'));
    const p = parse(recordPatch, req.body);
    const given = p.dateGiven ?? row.date_given;
    const due = p.nextDue === undefined ? row.next_due : p.nextDue;
    if (due && due < given) throw badRequest('nextDue: the next one cannot be due before this one was given');
    update('pets_records', row.id, defined({ kind: p.kind, name: p.name, date_given: p.dateGiven, next_due: p.nextDue, vet: p.vet, batch: p.batch, notes: p.notes }));
    changed(true);
    return store.record(row.id, viewerOf(req));
  });

  app.delete('/api/pets/records/:recordId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = store.recordRow(idOf(req, 'recordId'));
    remove('pets_records', row.id);
    app.services.attachments?.removeFor('pets.record', row.id);
    changed(true);
    return { ok: true };
  });

  /* ───────────────────────────── Insurance & costs ─────────────────────────── */

  app.post('/api/pets/:id/insurance', { config: { adult: true } }, async (req): Promise<PetInsurance> => {
    const pet = store.petRow(idOf(req));
    const input = parse(insuranceCreate, req.body);
    const id = newId();
    insert('pets_insurance', {
      id,
      pet_id: pet.id,
      provider: input.provider,
      policy_number: input.policyNumber ?? '',
      renewal_date: input.renewalDate ?? null,
      price: cash(input.price) ?? null,
      price_period: input.pricePeriod ?? 'year',
      excess: cash(input.excess) ?? null,
      claims_phone: input.claimsPhone ?? '',
      cover: input.cover ?? '',
      notes: input.notes ?? '',
      created_at: nowIso(),
    });
    changed(true);
    recordActivity(app, req, { action: 'created', recordType: 'insurance', recordId: id, summary: `${whoIs(store, req)} added ${pet.name}'s insurance with ${input.provider}`, url: `/pets/${pet.id}/money`, adultOnly: true });
    return store.policy(id, viewerOf(req));
  });

  app.patch('/api/pets/insurance/:policyId', { config: { adult: true } }, async (req): Promise<PetInsurance> => {
    const row = store.policyRow(idOf(req, 'policyId'));
    const p = parse(insurancePatch, req.body);
    update(
      'pets_insurance',
      row.id,
      defined({
        provider: p.provider,
        policy_number: p.policyNumber,
        renewal_date: p.renewalDate,
        price: cash(p.price),
        price_period: p.pricePeriod,
        excess: cash(p.excess),
        claims_phone: p.claimsPhone,
        cover: p.cover,
        notes: p.notes,
      }),
    );
    changed(true);
    return store.policy(row.id, viewerOf(req));
  });

  app.delete('/api/pets/insurance/:policyId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = store.policyRow(idOf(req, 'policyId'));
    const pet = store.petRow(row.pet_id);
    remove('pets_insurance', row.id);
    const trash = app.services.trash;
    if (trash) trash.put({ recordType: TRASH.insurance, recordId: row.id, title: `${pet.name}'s insurance (${row.provider})`, snapshot: { policy: row }, actor: req, adultOnly: true });
    else app.services.attachments?.removeFor('pets.insurance', row.id);
    changed(true);
    recordActivity(app, req, { action: 'deleted', recordType: 'insurance', recordId: row.id, summary: `${whoIs(store, req)} deleted ${pet.name}'s insurance with ${row.provider}`, url: `/pets/${pet.id}/money`, adultOnly: true });
    return { ok: true };
  });

  /** A one-off is counted in the month it is paid, so it needs that date. */
  function checkOneOff(frequency: string, nextDue: IsoDate | null): void {
    if (frequency === 'one-off' && !nextDue) throw badRequest('nextDue: say when a one-off is paid');
  }

  app.post('/api/pets/:id/costs', { config: { adult: true } }, async (req): Promise<PetCost> => {
    const pet = store.petRow(idOf(req));
    const input = parse(costCreate, req.body);
    checkOneOff(input.frequency ?? 'monthly', input.nextDue ?? null);
    const id = newId();
    insert('pets_costs', {
      id,
      pet_id: pet.id,
      kind: input.kind ?? 'other',
      label: input.label,
      amount: money(input.amount),
      frequency: input.frequency ?? 'monthly',
      next_due: input.nextDue ?? null,
      notes: input.notes ?? '',
      created_at: nowIso(),
    });
    changed();
    return store.toCost(store.costRow(id));
  });

  app.patch('/api/pets/costs/:costId', { config: { adult: true } }, async (req): Promise<PetCost> => {
    const row = store.costRow(idOf(req, 'costId'));
    const p = parse(costPatch, req.body);
    checkOneOff(p.frequency ?? row.frequency, p.nextDue === undefined ? row.next_due : p.nextDue);
    update('pets_costs', row.id, defined({ kind: p.kind, label: p.label, amount: p.amount === undefined ? undefined : money(p.amount), frequency: p.frequency, next_due: p.nextDue, notes: p.notes }));
    changed();
    return store.toCost(store.costRow(row.id));
  });

  app.delete('/api/pets/costs/:costId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    remove('pets_costs', store.costRow(idOf(req, 'costId')).id);
    changed();
    return { ok: true };
  });

  /* ─────────────────────────── Weight & health history ─────────────────────── */

  const notFuture = (date: IsoDate | undefined): IsoDate => {
    const today = store.today();
    if (date !== undefined && date > today) throw badRequest('date: that day has not happened yet');
    return date ?? today;
  };

  app.post('/api/pets/:id/weights', { config: { adult: true } }, async (req): Promise<PetWeight> => {
    const pet = store.petRow(idOf(req));
    const input = parse(weightCreate, req.body);
    const id = newId();
    insert('pets_weights', { id, pet_id: pet.id, date: notFuture(input.date), kg: Math.round(input.kg * 100) / 100, note: input.note ?? '', created_at: nowIso() });
    changed();
    return store.toWeight(store.weightRow(id), viewerOf(req));
  });

  app.patch('/api/pets/weights/:weightId', { config: { adult: true } }, async (req): Promise<PetWeight> => {
    const row = store.weightRow(idOf(req, 'weightId'));
    const p = parse(weightPatch, req.body);
    update('pets_weights', row.id, defined({ kg: p.kg === undefined ? undefined : Math.round(p.kg * 100) / 100, date: p.date === undefined ? undefined : notFuture(p.date), note: p.note }));
    changed();
    return store.toWeight(store.weightRow(row.id), viewerOf(req));
  });

  app.delete('/api/pets/weights/:weightId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    remove('pets_weights', store.weightRow(idOf(req, 'weightId')).id);
    changed();
    return { ok: true };
  });

  app.post('/api/pets/:id/health', { config: { adult: true } }, async (req): Promise<PetHealthNote> => {
    const pet = store.petRow(idOf(req));
    const input = parse(healthCreate, req.body);
    const id = newId();
    insert('pets_health', { id, pet_id: pet.id, date: input.date ?? store.today(), type: input.type ?? 'other', title: input.title, notes: input.notes ?? '', created_at: nowIso() });
    changed();
    return store.toHealth(store.healthRow(id), viewerOf(req));
  });

  app.patch('/api/pets/health/:noteId', { config: { adult: true } }, async (req): Promise<PetHealthNote> => {
    const row = store.healthRow(idOf(req, 'noteId'));
    const p = parse(healthPatch, req.body);
    update('pets_health', row.id, defined({ title: p.title, date: p.date, type: p.type, notes: p.notes }));
    changed();
    return store.toHealth(store.healthRow(row.id), viewerOf(req));
  });

  app.delete('/api/pets/health/:noteId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    remove('pets_health', store.healthRow(idOf(req, 'noteId')).id);
    changed();
    return { ok: true };
  });

  /* ─────────────────────────────────── Walks ───────────────────────────────── */

  app.get('/api/pets/walks/slots', async (): Promise<PetWalkSlot[]> => store.slots());

  app.put('/api/pets/walks/slots', { config: { adult: true } }, async (req): Promise<PetWalkSlot[]> => {
    const input = parse(slotsSchema, req.body);
    const existing = new Set(store.slots().map((s) => s.id));
    const keep = new Set<string>();
    for (const s of input.slots) {
      if (s.id !== undefined && !existing.has(s.id)) throw badRequest('slots: no such walk time');
      if (s.id !== undefined && keep.has(s.id)) throw badRequest('slots: the same walk time is listed twice');
      if (s.id !== undefined) keep.add(s.id);
    }
    db.transaction(() => {
      for (const id of existing) if (!keep.has(id)) remove('pets_walk_slots', id); // its rota cells go too; walks already done are kept as extra walks
      for (const s of input.slots) {
        if (s.id !== undefined) update('pets_walk_slots', s.id, { name: s.name, time: s.time });
        else insert('pets_walk_slots', { id: newId(), name: s.name, time: s.time });
      }
    })();
    changed();
    return store.slots();
  });

  app.get('/api/pets/walks/week', async (req): Promise<PetWalkWeek> => {
    const start = (req.query as { start?: string }).start;
    if (start !== undefined && !isRealDate(start)) throw badRequest('start: expected a date like 2026-12-06');
    return store.walkWeek(start ?? store.today(), viewerOf(req));
  });

  const slotExists = (id: ID): boolean => store.slots().some((s) => s.id === id);

  app.put('/api/pets/:id/walks/rota', { config: { adult: true } }, async (req): Promise<PetWalkRotaEntry[]> => {
    const pet = store.petRow(idOf(req));
    const input = parse(rotaSchema, req.body);
    for (const e of input.entries) {
      if (!slotExists(e.slotId)) throw badRequest('slotId: no such walk time');
      checkMember(e.memberId, 'memberId');
    }
    const clear = db.prepare('DELETE FROM pets_walk_rota WHERE pet_id = ? AND weekday = ? AND slot_id = ?');
    const set = db.prepare(
      `INSERT INTO pets_walk_rota (pet_id, weekday, slot_id, member_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(pet_id, weekday, slot_id) DO UPDATE SET member_id = excluded.member_id`,
    );
    db.transaction(() => {
      for (const e of input.entries) {
        if (e.memberId === null) clear.run(pet.id, e.weekday, e.slotId);
        else set.run(pet.id, e.weekday, e.slotId, e.memberId);
      }
    })();
    changed();
    return (store.q.rotaFor.all(pet.id) as Parameters<PetStore['toRota']>[0][]).map(store.toRota);
  });

  /**
   * Hand one walk on one day to someone else. Grown-ups can arrange anything; a child can give
   * away their own walk or take one on themselves. Whoever picks it up is told.
   */
  app.post('/api/pets/:id/walks/swap', async (req): Promise<PetWalkDue> => {
    const pet = store.petRow(idOf(req));
    const input = parse(swapSchema, req.body);
    const viewer = viewerOf(req);
    if (viewer.role === 'display') throw forbidden('The wall display is read-only here');
    if (!slotExists(input.slotId)) throw badRequest('slotId: no such walk time');
    checkMember(input.memberId, 'memberId');
    const today = store.today();
    if (input.date < today) throw badRequest('date: that day has already gone');
    if (input.date > addDays(today, 60)) throw badRequest('date: that is too far ahead to swap');

    const current = store.walksOn(input.date, viewer, pet.id).find((w) => w.slotId === input.slotId);
    if (current?.walk) throw badRequest('That walk has already been done');
    if (!isAdultViewer(viewer) && input.memberId !== viewer.memberId && current?.walkerId !== viewer.memberId) {
      throw forbidden('You can only swap your own walks — ask a grown-up to change this one');
    }
    const usual = (store.q.rotaFor.all(pet.id) as { weekday: number; slot_id: string; member_id: string }[]).find(
      (r) => r.slot_id === input.slotId && r.weekday === weekday(input.date),
    );
    if (!isAdultViewer(viewer) && input.memberId !== viewer.memberId && input.memberId !== usual?.member_id) {
      const held = db.prepare('SELECT member_id, taken_on FROM pets_walk_swaps WHERE pet_id = ? AND date = ? AND slot_id = ?').get(pet.id, input.date, input.slotId) as { member_id: ID | null; taken_on: number } | undefined;
      if (held?.taken_on === 1 && held.member_id === viewer.memberId) throw forbidden('You took this walk on yourself — ask a grown-up to pass it to someone else');
    }
    if (usual?.member_id === input.memberId) {
      db.prepare('DELETE FROM pets_walk_swaps WHERE pet_id = ? AND date = ? AND slot_id = ?').run(pet.id, input.date, input.slotId);
    } else {
      const takenOn = !isAdultViewer(viewer) && input.memberId === viewer.memberId ? 1 : 0;
      db.prepare(
        `INSERT INTO pets_walk_swaps (pet_id, date, slot_id, member_id, taken_on) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(pet_id, date, slot_id) DO UPDATE SET member_id = excluded.member_id,
           taken_on = CASE WHEN member_id = excluded.member_id THEN taken_on ELSE excluded.taken_on END`,
      ).run(pet.id, input.date, input.slotId, input.memberId, takenOn);
    }
    changed();
    const after = store.walkDue(pet.id, input.date, input.slotId, null, viewer);
    if (input.memberId !== viewer.memberId && current?.walkerId !== input.memberId) {
      const asker = store.memberName(viewer.memberId) ?? 'Someone';
      const day = input.date === today ? 'today' : input.date === addDays(today, 1) ? 'tomorrow' : `on ${new Date(`${input.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
      void app.services.notify
        ?.send({
          kind: 'pet',
          title: `🐾 You're walking ${pet.name} ${day}`,
          body: `${asker} has put you down for the ${after.slotName.toLowerCase()} walk (${after.time}).`,
          url: '/pets/walks',
          memberIds: [input.memberId],
          exceptMemberId: viewer.memberId,
          dedupeKey: `pets:swap:${pet.id}:${input.date}:${input.slotId}:${input.memberId}`,
          // Being put down for a walk is about that walk, so it goes when the walk is done or is no longer theirs.
          about: walkAbout(input.slotId, input.date, input.memberId),
          expiresAt: endOfDay(store, input.date),
        })
        .catch(() => undefined);
    }
    return after;
  });

  /** "Walked". With a slot it is safe to tap twice; without one it logs an extra walk. */
  app.post('/api/pets/:id/walks', { config: { displayWritable: true } }, async (req): Promise<PetWalkDue> => {
    const pet = store.petRow(idOf(req));
    const input = parse(walkSchema, req.body ?? {});
    const date = tickDate(input.date, viewerOf(req));
    const who = actor(req, pet, 'walk', input.memberId);
    const slotId = input.slotId ?? null;
    if (slotId && !slotExists(slotId)) throw badRequest('slotId: no such walk time');
    if (slotId === null) {
      const extras = db.prepare('SELECT * FROM pets_walks WHERE pet_id = ? AND date = ? AND slot_id IS NULL').all(pet.id, date) as WalkRow[];
      const now = store.clock.now().getTime();
      const same = extras.find((w) => w.walked_by === who.memberId && w.minutes === (input.minutes ?? null) && w.note === (input.note ?? '') && Math.abs(now - Date.parse(w.walked_at)) < EXTRA_WALK_REPEAT_MS);
      if (same) return store.walkDue(pet.id, date, null, same.id, viewerOf(req));
      if (!isAdultViewer(viewerOf(req)) && extras.length >= MAX_EXTRA_WALKS) {
        throw httpError(409, 'too_many_walks', 'That is a lot of walks for one day — ask a grown-up to add any more');
      }
    }
    const id = newId();
    const done = db
      .prepare('INSERT OR IGNORE INTO pets_walks (id, pet_id, date, slot_id, walked_by, walked_at, minutes, note, via_display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, pet.id, date, slotId, who.memberId, store.clock.now().toISOString(), input.minutes ?? null, input.note ?? '', who.viaDisplay ? 1 : 0);
    if (done.changes) changed();
    return store.walkDue(pet.id, date, slotId, done.changes ? id : null, viewerOf(req));
  });

  /** Who may change or undo a walk, and for how long: children and the wall display, today's and yesterday's only. */
  function needWalkChange(viewer: Viewer, walk: WalkRow, refusal: string): void {
    if (!mayUndo(viewer, walk.walked_by, walk.via_display === 1)) throw forbidden(refusal);
    if (!mayChangeWalk(viewer, walk, store.today())) throw forbidden('Only today’s and yesterday’s walks can be changed here — ask a grown-up');
  }

  app.patch('/api/pets/walks/:walkId', async (req): Promise<PetWalkDue> => {
    const walk = store.walkRow(idOf(req, 'walkId')) as WalkRow;
    const viewer = viewerOf(req);
    needWalkChange(viewer, walk, 'Only the person who walked, or a grown-up, can change this');
    const p = parse(walkPatch, req.body);
    update('pets_walks', walk.id, defined({ minutes: p.minutes, note: p.note }));
    changed();
    return store.walkDue(walk.pet_id, walk.date, walk.slot_id, walk.id, viewer);
  });

  app.delete('/api/pets/walks/:walkId', { config: { displayWritable: true } }, async (req): Promise<{ ok: true }> => {
    const walk = store.walkRow(idOf(req, 'walkId')) as WalkRow;
    needWalkChange(viewerOf(req), walk, 'Only the person who ticked it, or a grown-up, can undo this');
    remove('pets_walks', walk.id);
    changed();
    return { ok: true };
  });

  return { markFed, giveDose, editAppointment, oneAtATime };
}
