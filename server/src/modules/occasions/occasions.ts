/**
 * Occasions and the people they are about.
 *
 * Birthdays (one per household member or added person with a birthday) and Christmas are worked out
 * on every read, never stored, so they follow the members table without any syncing. What the family
 * changes about them (reminder lead times, notes, switching Christmas off) lives in `occasions_overrides`.
 * Everything else (anniversaries, Mother's Day, a wedding) is a row in `occasions_items`.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ID, IsoDate, Member, OccasionDateRule, OccasionKind, OccasionPerson, OccasionView } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import { dateInYear, daysBetween, isRealDate, nextYearly, possessive, tidyReminders, yearOf, yearsOn } from './dates.js';
import type { BudgetRow } from './gifts.js';
import { nameOf, writtenWhileOn, type NoteRow, type NoteStore } from './notes.js';
import { activity, occasionLink, occasionRef, toTrash, type TrashRegistration } from './platform.js';
import { jsonNumbers, jsonStrings, todayFor, viewerOf } from './state.js';

/** Recently deleted: an occasion the family added (with its notes, budgets and which presents were for it). */
export const OCCASION_TRASH = 'occasions.occasion';

/** An occasion without the per-viewer gift progress. */
export type OccasionCore = Omit<OccasionView, 'gifts'>;

export const CHRISTMAS_ID = 'christmas';
const MEMBER_BIRTHDAY = 'birthday-m-';
const PERSON_BIRTHDAY = 'birthday-p-';
export const memberBirthdayId = (memberId: ID): ID => `${MEMBER_BIRTHDAY}${memberId}`;
export const personBirthdayId = (personId: ID): ID => `${PERSON_BIRTHDAY}${personId}`;

export const DEFAULT_REMINDERS: Record<OccasionKind, number[]> = {
  birthday: [21, 7, 1, 0],
  anniversary: [21, 7, 1, 0],
  christmas: [42, 21, 7, 1],
  custom: [7, 1, 0],
};

const DATE_RULES = ['fixed', 'mothers-day-uk', 'fathers-day', 'easter'] as const;
/** A year the family plainly did not mean (the calendar treats very old years as "year not known" too). */
const plausibleYear = (date: IsoDate): boolean => yearOf(date) >= 1900;

interface PersonRow {
  id: string;
  name: string;
  relationship: string;
  birthday: string | null;
  birth_year_known: number;
  notes: string;
  created_at: string;
}
interface ItemRow {
  id: string;
  kind: string;
  title: string;
  icon: string;
  date: string;
  year_known: number;
  date_rule: string;
  repeat: string;
  member_ids: string;
  person_ids: string;
  remind_days_before: string;
  notes: string;
  created_by: string | null;
  created_at: string;
  /** 1 = about the whole household (nobody named when it was made or last changed). */
  for_everyone: number;
}
interface OverrideRow {
  occasion_id: string;
  remind_days_before: string | null;
  notes: string | null;
  hidden: number;
}

const toPerson = (r: PersonRow): OccasionPerson => ({
  id: r.id,
  name: r.name,
  relationship: r.relationship,
  birthday: r.birthday,
  birthYearKnown: r.birth_year_known === 1,
  notes: r.notes,
  createdAt: r.created_at,
});

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const reminders = z.array(z.number().int().min(0, 'reminders are a number of days before, from 0').max(120, 'reminders can be at most 120 days ahead')).max(8);
const emoji = z.string().trim().min(1).max(8);
const idList = z.array(z.string().min(1)).max(40);

const personFields = {
  name: z.string().trim().min(1, 'give them a name').max(60),
  relationship: z.string().trim().max(40),
  birthday: isoDate.nullable(),
  birthYearKnown: z.boolean(),
  notes: z.string().trim().max(1000),
};
const personCreate = z.object({ ...personFields, relationship: personFields.relationship.optional(), birthday: personFields.birthday.optional(), birthYearKnown: personFields.birthYearKnown.optional(), notes: personFields.notes.optional() });
const personPatch = z.object(personFields).partial();

const occasionFields = {
  title: z.string().trim().min(1, 'give it a name').max(80),
  date: isoDate,
  yearKnown: z.boolean(),
  dateRule: z.enum(DATE_RULES),
  repeat: z.enum(['yearly', 'once']),
  icon: emoji,
  memberIds: idList,
  personIds: idList,
  remindDaysBefore: reminders,
  notes: z.string().trim().max(1000),
};
const occasionCreate = z.object({
  kind: z.enum(['anniversary', 'custom']),
  title: occasionFields.title,
  date: occasionFields.date.optional(),
  yearKnown: occasionFields.yearKnown.optional(),
  dateRule: occasionFields.dateRule.optional(),
  repeat: occasionFields.repeat.optional(),
  icon: occasionFields.icon.optional(),
  memberIds: occasionFields.memberIds.optional(),
  personIds: occasionFields.personIds.optional(),
  remindDaysBefore: occasionFields.remindDaysBefore.optional(),
  notes: occasionFields.notes.optional(),
});
const occasionPatch = z.object({ ...occasionFields, hidden: z.boolean() }).partial();

/* ─────────────────────────────────── Store ─────────────────────────────────── */

export interface OccasionStore {
  today(): IsoDate;
  /** Every occasion, next date soonest first; one-offs that have passed come last (newest first). `people`: from `people()`, when already read. */
  all(opts?: { includeHidden?: boolean; includePast?: boolean; people?: OccasionPerson[] }): OccasionCore[];
  get(id: ID): OccasionCore | undefined;
  /** Throws 404. */
  require(id: ID): OccasionCore;
  /** Which year's presents are "the current ones" for an occasion. */
  cycleYear(occasion: OccasionCore): number;
  /** The day it falls (or fell) on in a given year. */
  dateIn(occasion: OccasionCore, year: number): IsoDate;
  people(): OccasionPerson[];
  person(id: ID): OccasionPerson | undefined;
}

export function createOccasionStore(app: FastifyInstance): OccasionStore {
  const db = app.db;
  const q = {
    people: db.prepare('SELECT * FROM occasions_people ORDER BY name COLLATE NOCASE, created_at'),
    person: db.prepare('SELECT * FROM occasions_people WHERE id = ?'),
    items: db.prepare('SELECT * FROM occasions_items ORDER BY created_at, rowid'),
    item: db.prepare('SELECT * FROM occasions_items WHERE id = ?'),
    overrides: db.prepare('SELECT * FROM occasions_overrides'),
    override: db.prepare('SELECT * FROM occasions_overrides WHERE occasion_id = ?'),
  };

  const today = (): IsoDate => todayFor(app);
  const people = (): OccasionPerson[] => (q.people.all() as PersonRow[]).map(toPerson);
  const person = (id: ID): OccasionPerson | undefined => {
    const row = q.person.get(id) as PersonRow | undefined;
    return row ? toPerson(row) : undefined;
  };

  /** Fill in the worked-out fields. */
  function finish(
    base: Pick<OccasionCore, 'id' | 'kind' | 'title' | 'icon' | 'date' | 'yearKnown' | 'dateRule' | 'repeat' | 'memberIds' | 'personIds' | 'forEveryone' | 'remindDaysBefore' | 'notes' | 'builtIn' | 'hidden'>,
    on: IsoDate,
  ): OccasionCore {
    let nextDate: IsoDate | null;
    if (base.repeat === 'once') nextDate = base.date >= on ? base.date : null;
    else nextDate = nextYearly(base.dateRule, base.date, on, base.yearKnown && base.dateRule === 'fixed' ? base.date : undefined);

    let years: number | null = null;
    let yearsLabel: string | null = null;
    if (nextDate && base.repeat === 'yearly' && base.yearKnown && base.dateRule === 'fixed') {
      const n = yearsOn(base.date, nextDate);
      if (n !== null && n >= 1) {
        years = n;
        yearsLabel = base.kind === 'birthday' ? `Turning ${n}` : n === 1 ? '1 year' : `${n} years`;
      }
    }
    return { ...base, nextDate, daysUntil: nextDate ? daysBetween(on, nextDate) : null, years, yearsLabel };
  }

  function birthdayFor(kind: 'm' | 'p', id: ID, name: string, birthday: IsoDate, yearKnown: boolean, override: OverrideRow | undefined, on: IsoDate): OccasionCore {
    return finish(
      {
        id: kind === 'm' ? memberBirthdayId(id) : personBirthdayId(id),
        kind: 'birthday',
        title: `${possessive(name)} birthday`,
        icon: '🎂',
        date: birthday,
        yearKnown,
        dateRule: 'fixed',
        repeat: 'yearly',
        memberIds: kind === 'm' ? [id] : [],
        personIds: kind === 'p' ? [id] : [],
        forEveryone: false,
        remindDaysBefore: override?.remind_days_before ? tidyReminders(jsonNumbers(override.remind_days_before)) : DEFAULT_REMINDERS.birthday,
        notes: override?.notes ?? '',
        builtIn: true,
        hidden: false,
      },
      on,
    );
  }

  function christmas(override: OverrideRow | undefined, on: IsoDate): OccasionCore {
    return finish(
      {
        id: CHRISTMAS_ID,
        kind: 'christmas',
        title: 'Christmas',
        icon: '🎄',
        date: '2000-12-25',
        yearKnown: false,
        dateRule: 'fixed',
        repeat: 'yearly',
        memberIds: [],
        personIds: [],
        forEveryone: true,
        remindDaysBefore: override?.remind_days_before ? tidyReminders(jsonNumbers(override.remind_days_before)) : DEFAULT_REMINDERS.christmas,
        notes: override?.notes ?? '',
        builtIn: true,
        hidden: override?.hidden === 1,
      },
      on,
    );
  }

  function fromRow(row: ItemRow, members: Set<ID>, persons: Set<ID>, on: IsoDate): OccasionCore {
    const rule = (DATE_RULES as readonly string[]).includes(row.date_rule) ? (row.date_rule as OccasionDateRule) : 'fixed';
    return finish(
      {
        id: row.id,
        kind: row.kind === 'anniversary' ? 'anniversary' : 'custom',
        title: row.title,
        icon: row.icon,
        // A moving occasion has no fixed day: show this year's.
        date: rule === 'fixed' ? row.date : dateInYear(rule, row.date, yearOf(on)),
        yearKnown: rule === 'fixed' && row.year_known === 1,
        dateRule: rule,
        repeat: row.repeat === 'once' ? 'once' : 'yearly',
        // Someone who has since left no longer counts.
        memberIds: jsonStrings(row.member_ids).filter((id) => members.has(id)),
        personIds: jsonStrings(row.person_ids).filter((id) => persons.has(id)),
        forEveryone: row.for_everyone === 1,
        remindDaysBefore: tidyReminders(jsonNumbers(row.remind_days_before)),
        notes: row.notes,
        builtIn: false,
        hidden: false,
      },
      on,
    );
  }

  function build(on: IsoDate, persons: OccasionPerson[] = people()): OccasionCore[] {
    const members = app.listMembers();
    const overrides = new Map((q.overrides.all() as OverrideRow[]).map((o) => [o.occasion_id, o]));
    const out: OccasionCore[] = [christmas(overrides.get(CHRISTMAS_ID), on)];
    for (const m of members) {
      if (m.birthday && isRealDate(m.birthday)) out.push(birthdayFor('m', m.id, m.name, m.birthday, plausibleYear(m.birthday), overrides.get(memberBirthdayId(m.id)), on));
    }
    for (const p of persons) {
      if (p.birthday && isRealDate(p.birthday)) out.push(birthdayFor('p', p.id, p.name, p.birthday, p.birthYearKnown && plausibleYear(p.birthday), overrides.get(personBirthdayId(p.id)), on));
    }
    const memberIds = new Set(members.map((m) => m.id));
    const personIds = new Set(persons.map((p) => p.id));
    for (const row of q.items.all() as ItemRow[]) out.push(fromRow(row, memberIds, personIds, on));
    return out;
  }

  const sortOccasions = (list: OccasionCore[]): OccasionCore[] =>
    list.sort((a, b) => {
      if (a.nextDate && b.nextDate) return a.nextDate.localeCompare(b.nextDate) || a.title.localeCompare(b.title);
      if (a.nextDate) return -1;
      if (b.nextDate) return 1;
      return b.date.localeCompare(a.date) || a.title.localeCompare(b.title);
    });

  const all: OccasionStore['all'] = (opts = {}) =>
    sortOccasions(build(today(), opts.people).filter((o) => (opts.includeHidden || !o.hidden) && (opts.includePast || o.nextDate !== null)));

  const get = (id: ID): OccasionCore | undefined => build(today()).find((o) => o.id === id);
  const require = (id: ID): OccasionCore => {
    const found = get(id);
    if (!found) throw notFound('No such occasion');
    return found;
  };

  const cycleYear = (o: OccasionCore): number => yearOf(o.nextDate ?? o.date);
  const dateIn = (o: OccasionCore, year: number): IsoDate => (o.repeat === 'once' ? o.date : dateInYear(o.dateRule, o.date, year));

  return { today, all, get, require, cycleYear, dateIn, people, person };
}

/* ─────────────────────────────────── Routes ────────────────────────────────── */

export interface OccasionRouteDeps {
  store: OccasionStore;
  /** Adds the viewer's gift progress. */
  view(core: OccasionCore, req: import('fastify').FastifyRequest): OccasionView;
  viewAll(cores: OccasionCore[], req: import('fastify').FastifyRequest): OccasionView[];
  /** Called when an occasion or person goes, so presents and budgets can follow. */
  onOccasionDeleted(id: ID): void;
  /** A one-off's date has gone into another year: its presents and budgets go with it. */
  onOccasionYearChanged(id: ID, from: number, to: number): void;
  onPersonDeleted(id: ID): void;
  notes: NoteStore;
  snapshotLinks(occasionId: ID): { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] };
  restoreLinks(occasionId: ID, links: { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] }): void;
  keepBudgetFrom(occasionId: ID, ids: ID[]): void;
  /** Whether there is an overall budget, set while this person was on the occasion, that is kept from them. */
  budgetKeptFor(occasionId: ID, memberId: ID): boolean;
  /** People are about to be put on the occasion: record who was on it on overall budgets that do not say yet. */
  noteBudgetPeople(occasionId: ID, on: ID[]): void;
}

interface OccasionSnapshot {
  item: ItemRow;
  notes: NoteRow[];
  links: { gifts: { id: ID; year: number | null }[]; budgets: BudgetRow[] };
}

export function registerOccasionRoutes(app: FastifyInstance, deps: OccasionRouteDeps): { trashHandlers(): TrashRegistration[] } {
  const db = app.db;
  const { store, notes } = deps;
  const q = {
    insertPerson: db.prepare(
      'INSERT INTO occasions_people (id, name, relationship, birthday, birth_year_known, notes, created_at) VALUES (@id, @name, @relationship, @birthday, @birth_year_known, @notes, @created_at)',
    ),
    updatePerson: db.prepare('UPDATE occasions_people SET name = @name, relationship = @relationship, birthday = @birthday, birth_year_known = @birth_year_known, notes = @notes WHERE id = @id'),
    person: db.prepare('SELECT * FROM occasions_people WHERE id = ?'),
    removePerson: db.prepare('DELETE FROM occasions_people WHERE id = ?'),
    item: db.prepare('SELECT * FROM occasions_items WHERE id = ?'),
    insertItem: db.prepare(
      `INSERT INTO occasions_items (id, kind, title, icon, date, year_known, date_rule, repeat, member_ids, person_ids, for_everyone, remind_days_before, notes, created_by, created_at)
       VALUES (@id, @kind, @title, @icon, @date, @year_known, @date_rule, @repeat, @member_ids, @person_ids, @for_everyone, @remind_days_before, @notes, @created_by, @created_at)`,
    ),
    updateItem: db.prepare(
      `UPDATE occasions_items SET title = @title, icon = @icon, date = @date, year_known = @year_known, date_rule = @date_rule, repeat = @repeat,
         member_ids = @member_ids, person_ids = @person_ids, for_everyone = @for_everyone, remind_days_before = @remind_days_before, notes = @notes WHERE id = @id`,
    ),
    removeItem: db.prepare('DELETE FROM occasions_items WHERE id = ?'),
    override: db.prepare('SELECT * FROM occasions_overrides WHERE occasion_id = ?'),
    upsertOverride: db.prepare(
      `INSERT INTO occasions_overrides (occasion_id, remind_days_before, notes, hidden) VALUES (@occasion_id, @remind_days_before, @notes, @hidden)
       ON CONFLICT(occasion_id) DO UPDATE SET remind_days_before = excluded.remind_days_before, notes = excluded.notes, hidden = excluded.hidden`,
    ),
    removeOverride: db.prepare('DELETE FROM occasions_overrides WHERE occasion_id = ?'),
  };

  const changed = () => {
    app.bus.publish('occasions');
    app.bus.publish('agenda');
  };

  /** Occasions are for the whole family to see, so lines about them are too (never their notes). */
  const record = (action: string, occasion: { id: ID; title: string }, actor: Actor, actorId: ID | null, words: string, changes?: { field: string; from: string | null; to: string | null }[]) =>
    activity(app, { action, recordType: OCCASION_TRASH, recordId: occasionRef(occasion.id), summary: `${nameOf(app, actorId)} ${words}`, url: occasionLink(occasion.id), actor, ...(changes?.length ? { changes } : {}) });

  function checkMembers(ids: ID[]): ID[] {
    const known = new Set(app.listMembers().map((m: Member) => m.id));
    const unique = [...new Set(ids)];
    for (const id of unique) if (!known.has(id)) throw badRequest('memberIds: that person is not in this household');
    return unique;
  }
  function checkPeople(ids: ID[]): ID[] {
    const unique = [...new Set(ids)];
    for (const id of unique) if (!store.person(id)) throw badRequest('personIds: no such person');
    return unique;
  }

  /* People */

  app.get('/api/occasions/people', async (req): Promise<OccasionPerson[]> => {
    // A wall display has no use for the family's address book of presents.
    if (!req.auth?.memberId) return [];
    return store.people();
  });

  app.post('/api/occasions/people', { config: { adult: true } }, async (req): Promise<OccasionPerson> => {
    const input = parse(personCreate, req.body);
    const row: PersonRow = {
      id: newId(),
      name: input.name,
      relationship: input.relationship ?? '',
      birthday: input.birthday ?? null,
      birth_year_known: input.birthYearKnown === false ? 0 : 1,
      notes: input.notes ?? '',
      created_at: nowIso(),
    };
    q.insertPerson.run(row);
    changed();
    return toPerson(row);
  });

  app.patch('/api/occasions/people/:id', { config: { adult: true } }, async (req): Promise<OccasionPerson> => {
    const current = q.person.get((req.params as { id: string }).id) as PersonRow | undefined;
    if (!current) throw notFound('No such person');
    const patch = parse(personPatch, req.body);
    const next: PersonRow = {
      ...current,
      name: patch.name ?? current.name,
      relationship: patch.relationship ?? current.relationship,
      birthday: patch.birthday === undefined ? current.birthday : patch.birthday,
      birth_year_known: patch.birthYearKnown === undefined ? current.birth_year_known : patch.birthYearKnown ? 1 : 0,
      notes: patch.notes ?? current.notes,
    };
    q.updatePerson.run(next);
    // No date of birth, no birthday: its presents become any-time ideas and its budgets go.
    if (current.birthday && !next.birthday) deps.onOccasionDeleted(personBirthdayId(next.id));
    changed();
    return toPerson(next);
  });

  app.delete('/api/occasions/people/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const id = (req.params as { id: string }).id;
    if (!q.person.get(id)) throw notFound('No such person');
    db.transaction(() => {
      q.removePerson.run(id);
      q.removeOverride.run(personBirthdayId(id));
      deps.onPersonDeleted(id);
    })();
    changed();
    return { ok: true };
  });

  /* Occasions */

  app.get('/api/occasions', async (req): Promise<OccasionView[]> => {
    const query = req.query as { includePast?: string; includeHidden?: string };
    const on = (v: string | undefined) => v === '1' || v === 'true';
    return deps.viewAll(store.all({ includePast: on(query.includePast), includeHidden: on(query.includeHidden) }), req);
  });

  app.get('/api/occasions/:id', async (req): Promise<OccasionView> => deps.view(store.require((req.params as { id: string }).id), req));

  app.post('/api/occasions', { config: { adult: true } }, async (req): Promise<OccasionView> => {
    const input = parse(occasionCreate, req.body);
    const rule = input.dateRule ?? 'fixed';
    const repeat = input.repeat ?? 'yearly';
    if (rule === 'fixed' && !input.date) throw badRequest('date: say which day it is on');
    if (rule !== 'fixed' && repeat === 'once') throw badRequest('repeat: an occasion that moves each year cannot be a one-off — give it a date instead');
    if (input.kind === 'anniversary' && (rule !== 'fixed' || repeat !== 'yearly')) throw badRequest('An anniversary is the same date every year');
    const id = newId();
    const memberIds = checkMembers(input.memberIds ?? []);
    const personIds = checkPeople(input.personIds ?? []);
    q.insertItem.run({
      id,
      kind: input.kind,
      title: input.title,
      icon: input.icon ?? (input.kind === 'anniversary' ? '💍' : '🎉'),
      date: rule === 'fixed' ? input.date! : '2000-01-01',
      year_known: rule !== 'fixed' ? 0 : repeat === 'once' ? 1 : (input.yearKnown ?? input.kind === 'anniversary') ? 1 : 0,
      date_rule: rule,
      repeat,
      member_ids: JSON.stringify(memberIds),
      person_ids: JSON.stringify(personIds),
      for_everyone: memberIds.length === 0 && personIds.length === 0 ? 1 : 0,
      remind_days_before: JSON.stringify(tidyReminders(input.remindDaysBefore ?? DEFAULT_REMINDERS[input.kind])),
      // Notes live in occasions_notes now (each with who may read it); this column is no longer read.
      notes: '',
      created_by: req.auth?.memberId ?? null,
      created_at: nowIso(),
    });
    const made = store.require(id);
    if (input.notes) notes.setMain(made, input.notes, viewerOf(req));
    record('created', made, req, req.auth?.memberId ?? null, `added ${made.title} to Occasions`);
    changed();
    return deps.view(made, req);
  });

  /** A note somebody else wrote, or an overall budget, from while this person was on the occasion. */
  const somethingKept = (id: ID, me: ID): boolean =>
    notes.rowsFor(id).some((n) => n.created_by !== me && writtenWhileOn(n, me) && !(n.visibility === 'adults-except' && jsonStrings(n.about_ids).includes(me))) ||
    deps.budgetKeptFor(id, me);

  app.patch('/api/occasions/:id', { config: { adult: true } }, async (req): Promise<OccasionView> => {
    const id = (req.params as { id: string }).id;
    const current = store.require(id);
    const patch = parse(occasionPatch, req.body);
    // The notes are kept from whoever the occasion is about: they never see them, so they cannot change them either.
    const me = req.auth?.memberId ?? null;
    const aboutMe = !!me && !current.forEveryone && current.memberIds.includes(me);
    if (aboutMe) delete patch.notes;

    if (current.builtIn) {
      const blocked = (['title', 'date', 'yearKnown', 'dateRule', 'repeat', 'icon', 'memberIds', 'personIds'] as const).filter((k) => patch[k] !== undefined);
      if (blocked.length) {
        throw badRequest(current.kind === 'birthday' ? 'A birthday comes from the person: change their name or date of birth instead' : 'Christmas is built in: only its reminders and notes can change');
      }
      if (patch.hidden !== undefined && current.kind !== 'christmas') throw badRequest('hidden: only Christmas can be switched off');
      const existing = q.override.get(id) as OverrideRow | undefined;
      q.upsertOverride.run({
        occasion_id: id,
        remind_days_before: patch.remindDaysBefore !== undefined ? JSON.stringify(tidyReminders(patch.remindDaysBefore)) : (existing?.remind_days_before ?? null),
        // The old notes column is left as it was (see occasions_notes).
        notes: existing?.notes ?? null,
        hidden: patch.hidden !== undefined ? (patch.hidden ? 1 : 0) : (existing?.hidden ?? 0),
      });
      if (patch.notes !== undefined) notes.setMain(current, patch.notes, viewerOf(req));
      if (patch.hidden !== undefined && patch.hidden !== current.hidden) record('updated', current, req, me, patch.hidden ? `switched off ${current.title}` : `switched ${current.title} back on`);
      else if (patch.remindDaysBefore !== undefined) record('updated', current, req, me, `changed the reminders for ${current.title}`);
      changed();
      return deps.view(store.require(id), req);
    }

    if (patch.hidden !== undefined) throw badRequest('hidden: only Christmas can be switched off');
    const row = q.item.get(id) as ItemRow;
    const rule = patch.dateRule ?? (row.date_rule as OccasionDateRule);
    const repeat = patch.repeat ?? (row.repeat === 'once' ? 'once' : 'yearly');
    if (rule !== 'fixed' && repeat === 'once') throw badRequest('repeat: an occasion that moves each year cannot be a one-off — give it a date instead');
    if (row.kind === 'anniversary' && (rule !== 'fixed' || repeat !== 'yearly')) throw badRequest('An anniversary is the same date every year');
    if (rule === 'fixed' && row.date_rule !== 'fixed' && !patch.date) throw badRequest('date: say which day it is on');
    // Who it is about: only a change to the people decides afresh whether it is about everyone.
    const memberIds = patch.memberIds === undefined ? current.memberIds : checkMembers(patch.memberIds);
    const personIds = patch.personIds === undefined ? current.personIds : checkPeople(patch.personIds);
    // (Taking yourself off is also the only way to make it about everyone while you are on it.) You may, when nothing
    // is kept from you by being on it.
    if (aboutMe && !memberIds.includes(me) && somethingKept(id, me)) throw badRequest('This one is about you, so someone else has to take you off it');
    const same = (a: ID[], b: ID[]) => a.length === b.length && a.every((id) => b.includes(id));
    const peopleChanged = !same(memberIds, current.memberIds) || !same(personIds, current.personIds);
    const next = {
      id,
      title: patch.title ?? row.title,
      icon: patch.icon ?? row.icon,
      date: rule === 'fixed' ? (patch.date ?? row.date) : '2000-01-01',
      year_known: rule !== 'fixed' ? 0 : repeat === 'once' ? 1 : patch.yearKnown === undefined ? row.year_known : patch.yearKnown ? 1 : 0,
      date_rule: rule,
      repeat,
      member_ids: patch.memberIds === undefined ? row.member_ids : JSON.stringify(memberIds),
      person_ids: patch.personIds === undefined ? row.person_ids : JSON.stringify(personIds),
      for_everyone: peopleChanged ? (memberIds.length === 0 && personIds.length === 0 ? 1 : 0) : row.for_everyone,
      remind_days_before: patch.remindDaysBefore === undefined ? row.remind_days_before : JSON.stringify(tidyReminders(patch.remindDaysBefore)),
      notes: row.notes,
    };
    db.transaction(() => {
      q.updateItem.run(next);
      // A one-off has one set of presents and budgets, whichever year it is put off (or brought forward) to.
      if (current.repeat === 'once' && repeat === 'once' && yearOf(next.date) !== yearOf(current.date)) {
        deps.onOccasionYearChanged(id, yearOf(current.date), yearOf(next.date));
      }
    })();
    const after = store.require(id);
    // What was written before anyone new is put on was not written while they were on it.
    if (!after.forEveryone && after.memberIds.some((m) => current.forEveryone || !current.memberIds.includes(m))) {
      const were = current.forEveryone ? [] : current.memberIds;
      notes.noteWhoWasOn(id, were);
      deps.noteBudgetPeople(id, were);
    }
    if (patch.notes !== undefined) notes.setMain(current, patch.notes, viewerOf(req), after.forEveryone ? [] : after.memberIds);
    // Whoever it is no longer about still does not get the notes or the overall budget written while they were on it.
    if (!current.forEveryone) {
      const takenOff = current.memberIds.filter((m) => after.forEveryone || !after.memberIds.includes(m));
      notes.keepFrom(id, takenOff);
      deps.keepBudgetFrom(id, takenOff);
    }
    const changes: { field: string; from: string | null; to: string | null }[] = [];
    if (after.title !== current.title) changes.push({ field: 'Name', from: current.title, to: after.title });
    if (after.date !== current.date || after.dateRule !== current.dateRule) changes.push({ field: 'Date', from: current.nextDate, to: after.nextDate });
    // Only a change worth a line (not a note being written: that has its own, kept as tightly as the note).
    if (changes.length || patch.remindDaysBefore !== undefined || patch.memberIds !== undefined || patch.personIds !== undefined || patch.icon !== undefined || patch.repeat !== undefined) {
      record('updated', after, req, me, `changed ${after.title}`, changes);
    }
    changed();
    return deps.view(after, req);
  });

  app.delete('/api/occasions/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const current = store.require((req.params as { id: string }).id);
    if (current.builtIn) {
      throw badRequest(current.kind === 'christmas' ? 'Christmas is built in — you can hide it instead' : 'A birthday goes when the person has no date of birth on record');
    }
    const snapshot: OccasionSnapshot = { item: q.item.get(current.id) as ItemRow, notes: notes.rowsFor(current.id), links: deps.snapshotLinks(current.id) };
    db.transaction(() => {
      q.removeItem.run(current.id);
      notes.removeForOccasion(current.id);
      deps.onOccasionDeleted(current.id);
    })();
    // Its presents become any-time ideas, as before; putting the occasion back gathers them up again.
    toTrash(app, { recordType: OCCASION_TRASH, recordId: current.id, title: current.title, snapshot, actor: req });
    record('deleted', current, req, req.auth?.memberId ?? null, `deleted ${current.title} from Occasions`);
    changed();
    return { ok: true };
  });

  function trashHandlers(): TrashRegistration[] {
    return [
      {
        recordType: OCCASION_TRASH,
        handler: {
          restore(raw, by) {
            const s = (raw ?? {}) as Partial<OccasionSnapshot>;
            if (!s.item || typeof s.item.id !== 'string') throw badRequest('This can’t be put back');
            const known = new Set(app.listMembers().map((m) => m.id));
            const persons = new Set(store.people().map((p) => p.id));
            // Same id: putting it back twice is refused by the database, never doubled.
            q.insertItem.run({
              ...s.item,
              member_ids: JSON.stringify(jsonStrings(s.item.member_ids).filter((id) => known.has(id))),
              person_ids: JSON.stringify(jsonStrings(s.item.person_ids).filter((id) => persons.has(id))),
            });
            for (const n of Array.isArray(s.notes) ? s.notes : []) notes.insertRow(n);
            if (s.links) deps.restoreLinks(s.item.id, s.links);
            record('restored', { id: s.item.id, title: s.item.title }, { memberId: by.memberId }, by.memberId, `put ${s.item.title} back in Occasions`);
            changed();
          },
        },
      },
    ];
  }

  return { trashHandlers };
}
