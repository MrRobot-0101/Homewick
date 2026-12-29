/**
 * Ember's tools.
 *
 * Every tool is a thin wrapper over Homewick's own HTTP routes, called in-process
 * with the caller's session headers — so each permission and privacy rule is
 * enforced by the same code that serves the app. Tools speak household-local
 * time and names (not UTC and IDs) to the model, keep results small, and report
 * each successful write as an `AssistantAction` chip.
 */
import { withoutPostcode } from '../../core/location-label.js';
import { needsConfirmation, policyRefusal, WRITES_WORDS, type PolicyAudience } from './tool-policy.js';
import { onlyOwnWords } from './own-words.js';
import type { FastifyInstance } from 'fastify';
import type {
  AssistantAction,
  BinCollection,
  CalendarEvent,
  Category,
  ChoreOccurrence,
  Deal,
  EnergyComparison,
  EventOccurrence,
  FreeDay,
  Holiday,
  ID,
  IsoDate,
  List,
  ListItem,
  ListWithItems,
  Member,
  MemberLocation,
  ModuleKey,
  NearbyEvent,
  Place,
  PlaceReminder,
  RenewalKind,
  RenewalView,
  Role,
  Suggestion,
  TravelEstimate,
  WeatherForecast,
} from '@homewick/shared';
import { addDays, localDate, localTime, zonedToUtc } from '../../core/util.js';
import { daysBetween, fmtTime, isoLocal, oneLine, parseWhen, plural, shortDate, type ParsedWhen } from './format.js';
import { personFacts } from './minimise.js';
import type { LlmTool } from './model.js';
import type { InjectFn } from './state.js';

/* ───────────────────────────── Context & plumbing ───────────────────────────── */

export interface ToolContext {
  app: FastifyInstance;
  inject: InjectFn;
  /** The caller's own `cookie` / `authorization` headers, forwarded to every internal request. */
  headers: Record<string, string>;
  memberId: ID;
  role: Role;
  tz: string;
  timeFormat: '12h' | '24h';
  today: IsoDate;
  /** Per-turn memo for lookups several tools share (members, categories, lists, places). */
  cache: Map<string, unknown>;
  /** Ember 2.0 tool policy for this person (tool-policy.ts). When set, it narrows what is offered and run. */
  policy?: PolicyAudience;
  /** Set only when the person has just confirmed this action in the app (never by the model). */
  confirmed?: boolean;
  /** At Confirm: what the card was made about (ToolDef.basis). */
  basis?: CardBasis;
  /**
   * The model has household or outside text in front of it: from the chat so far, the person's notes, or a tool in
   * this turn (chat.ts).
   */
  readHousehold?: boolean;
  /** What the person wrote in the message being answered. */
  said?: readonly string[];
}

/** The dated thing a card moves on, as it stood when the card was made. */
export interface CardBasis {
  id: ID;
  date: IsoDate | null;
}

export interface ToolOutcome {
  /** JSON handed back to the model. */
  content: string;
  isError: boolean;
  actions: AssistantAction[];
}

/** A failure the model should hear about and relay; never a crash. */
export class ToolError extends Error {}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: readonly (string | number)[];
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface ToolDef {
  name: string;
  /** Shown in the chat while the tool runs. */
  label: string;
  description: string;
  /** The switchable area the tool belongs to: it is not offered (and will not run) while the household has that area switched off. */
  area?: ModuleKey;
  /** For grown-ups: not offered to children. The routes behind the tool still decide — this only keeps the tool list short and clear. */
  adultOnly?: boolean;
  /**
   * Ends the reply (0.9.4): when the model writes its answer and calls only tools like this in the same message, the
   * tools run (their cards are shown) and the turn ends without another model call. Saves an AI request per question.
   */
  terminal?: boolean;
  schema: JsonSchema & { type: 'object'; properties: Record<string, JsonSchema> };
  /** A check before a card is shown, besides trying the tool out (precheckTool). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inputs are validated against `schema` first
  precheck?(input: any, ctx: ToolContext): string | null;
  /** Settles, as a card is made, what would otherwise be worked out afresh when it is confirmed, so the card can say which. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inputs are validated against `schema` first
  pin?(input: any, ctx: ToolContext): Promise<unknown>;
  /** Noted with a card, apart from the input, so that a date which has moved on since is not moved on again. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inputs are validated against `schema` first
  basis?(input: any, ctx: ToolContext): Promise<CardBasis | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inputs are validated against `schema` before `run`
  run(input: any, ctx: ToolContext): Promise<{ data: unknown; actions?: AssistantAction[] }>;
}

/** Validate a model-supplied value against the tool's JSON Schema (the subset the tools use). */
export function validateAgainst(schema: JsonSchema, value: unknown, path = 'input'): string | null {
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length) {
    const actual =
      value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value;
    const matches = types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
    if (!matches) return `${path} should be ${types.join(' or ')}`;
  }
  if (value === null) return null;
  if (schema.enum && !schema.enum.includes(value as string | number)) return `${path} must be one of: ${schema.enum.join(', ')}`;
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) return `${path} must not be empty`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${path} is too long (max ${schema.maxLength} characters)`;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} must be at least ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} must be at most ${schema.maximum}`;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${path} needs at least ${schema.minItems} item(s)`;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${path} can have at most ${schema.maxItems} items`;
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const problem = validateAgainst(schema.items, value[i], `${path}[${i}]`);
        if (problem) return problem;
      }
    }
  } else if (typeof value === 'object' && schema.properties) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (record[key] === undefined) return `${path}.${key} is required`;
    }
    for (const [key, child] of Object.entries(record)) {
      const childSchema = schema.properties[key];
      if (!childSchema) {
        if (schema.additionalProperties === false) return `${path}.${key} is not a known field`;
        continue;
      }
      if (child === undefined) continue;
      const problem = validateAgainst(childSchema, child, `${path}.${key}`);
      if (problem) return problem;
    }
  }
  return null;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T;
  message: string;
}

export type Query = Record<string, string | number | undefined | null>;

/** Call one of Homewick's own routes as the person Ember is talking to. Never throws. */
export async function call<T>(
  ctx: ToolContext,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  opts: { query?: Query; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  const url = qs ? `${path}?${qs}` : path;
  try {
    const res = await ctx.inject({
      method,
      url,
      headers: ctx.headers,
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
    let parsed: unknown = null;
    try {
      parsed = res.body ? JSON.parse(res.body) : null;
    } catch {
      parsed = null;
    }
    const ok = res.statusCode >= 200 && res.statusCode < 300;
    let message = '';
    if (!ok) {
      const body = (parsed ?? {}) as { message?: unknown };
      message = typeof body.message === 'string' && body.message ? body.message : `Request failed (${res.statusCode})`;
    }
    return { ok, status: res.statusCode, data: parsed as T, message };
  } catch (err) {
    // The path only: a query string can carry what the person asked about (a search, a name, a date).
    ctx.app.log.warn({ err, path }, 'assistant tool request failed');
    return { ok: false, status: 500, data: null as T, message: 'Something went wrong inside Homewick' };
  }
}

/** Unwrap a result or explain, in words Ember can relay, why it failed. */
export function need<T>(res: ApiResult<T>, feature: string): T {
  if (res.ok) return res.data;
  if (res.status === 404 && (res.message === 'Not found' || res.message.startsWith('Route '))) {
    throw new ToolError(`Could not find that — or ${feature} is not available on this Homewick server.`);
  }
  if (res.status === 403) throw new ToolError(`Not allowed for this person: ${res.message}`);
  throw new ToolError(res.message);
}

export async function memo<T>(ctx: ToolContext, key: string, load: () => Promise<T>): Promise<T> {
  if (ctx.cache.has(key)) return ctx.cache.get(key) as T;
  const value = await load();
  ctx.cache.set(key, value);
  return value;
}

export const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Match a free-text reference against named things: exact id, then exact name,
 * then a unique prefix, then a unique substring. Throws a helpful ToolError otherwise.
 */
export function pick<T extends { id: string }>(items: T[], ref: string, nameOf: (item: T) => string, kind: string): T {
  const wanted = norm(ref);
  const byId = items.find((item) => item.id === ref.trim());
  if (byId) return byId;
  const exact = items.filter((item) => norm(nameOf(item)) === wanted);
  if (exact.length >= 1) return exact[0];
  for (const test of [(n: string) => n.startsWith(wanted), (n: string) => n.includes(wanted), (n: string) => n.length > 2 && wanted.includes(n)]) {
    const hits = wanted ? items.filter((item) => test(norm(nameOf(item)))) : [];
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new ToolError(`"${oneLine(ref, 60)}" could mean more than one ${kind}: ${hits.map(nameOf).join(', ')}. Ask which one.`);
    }
  }
  const known = items.map(nameOf).slice(0, 25).join(', ');
  throw new ToolError(`No ${kind} matches "${oneLine(ref, 60)}".${known ? ` Known: ${known}.` : ` There are none yet.`}`);
}

export const members = (ctx: ToolContext): Member[] => ctx.app.listMembers();

export function resolveMember(ctx: ToolContext, ref: string): Member {
  const all = members(ctx);
  if (['me', 'myself', 'i', 'my', 'mine'].includes(norm(ref))) {
    const me = all.find((m) => m.id === ctx.memberId);
    if (me) return me;
  }
  return pick(all, ref, (m) => m.name, 'family member');
}

export function memberNames(ctx: ToolContext): Map<ID, string> {
  return new Map(members(ctx).map((m) => [m.id, m.name]));
}

const categories = (ctx: ToolContext): Promise<Category[]> =>
  memo(ctx, 'categories', async () => {
    const res = await call<Category[]>(ctx, 'GET', '/api/categories');
    return res.ok && Array.isArray(res.data) ? res.data : [];
  });

async function resolveCategory(ctx: ToolContext, ref: string): Promise<Category> {
  return pick(await categories(ctx), ref, (c) => c.name, 'calendar category');
}

async function allLists(ctx: ToolContext): Promise<List[]> {
  return memo(ctx, 'lists', async () => {
    const data = need(await call<List[]>(ctx, 'GET', '/api/lists'), 'lists');
    return Array.isArray(data) ? data : [];
  });
}

export async function resolveList(ctx: ToolContext, ref: string): Promise<List> {
  const lists = await allLists(ctx);
  const wanted = norm(ref).replace(/\s*list$/, '');
  const byId = lists.find((l) => l.id === ref.trim());
  if (byId) return byId;
  const byName = lists.find((l) => norm(l.name) === wanted || norm(l.name) === norm(ref));
  if (byName) return byName;
  // "shopping" / "groceries" / "to-do" refer to the list of that type when no list has that exact name.
  const typeWanted = /^(shopping|groceries|grocery|food shop|the shop)$/.test(wanted)
    ? 'shopping'
    : /^(to-?do|todo|to do|tasks?|jobs)$/.test(wanted)
      ? 'todo'
      : null;
  if (typeWanted) {
    const byType = lists.filter((l) => l.type === typeWanted && !l.archived);
    if (byType.length >= 1) return byType[0];
  }
  return pick(lists, wanted || ref, (l) => l.name, 'list');
}

const places = (ctx: ToolContext): Promise<Place[]> =>
  memo(ctx, 'places', async () => {
    const data = need(await call<Place[]>(ctx, 'GET', '/api/places'), 'saved places');
    return Array.isArray(data) ? data : [];
  });

export function requireDate(value: string, field: string): IsoDate {
  const parsed = parseWhen('UTC', value);
  if (!parsed || !parsed.allDay) throw new ToolError(`${field} must be a date like 2026-12-08`);
  return parsed.date;
}

export function requireRange(input: { from: string; to: string }, maxDays: number): { from: IsoDate; to: IsoDate } {
  const from = requireDate(input.from, 'from');
  const to = requireDate(input.to, 'to');
  if (to < from) throw new ToolError('"to" must be the same day as "from" or later');
  if (daysBetween(from, to) > maxDays) throw new ToolError(`That range is too long — ask for at most ${maxDays} days at a time`);
  return { from, to };
}

function requireWhen(ctx: ToolContext, value: string, field: string): ParsedWhen {
  const parsed = parseWhen(ctx.tz, value);
  if (!parsed) throw new ToolError(`${field} must be "YYYY-MM-DD" (all day) or "YYYY-MM-DDTHH:mm" (local time), e.g. 2026-12-08T15:00`);
  return parsed;
}

/* ─────────────────────────────── Renewal helpers ────────────────────────────── */

const RENEWAL_KINDS = [
  'car-insurance',
  'home-insurance',
  'energy',
  'broadband',
  'mobile',
  'mot',
  'car-tax',
  'breakdown-cover',
  'pet-insurance',
  'life-insurance',
  'travel-insurance',
  'tv-licence',
  'boiler-service',
  'subscription',
  'passport',
  'other',
] as const satisfies readonly RenewalKind[];

/** Renewals and bills are the grown-ups' business; say so plainly rather than showing a child an empty list. */
function grownUpsOnly(ctx: ToolContext): void {
  if (ctx.role === 'child') throw new ToolError('Not allowed for this person: renewals and bills are looked after by the grown-ups.');
}

function moneyLabel(amount: number, currency: string): string {
  const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return currency === 'GBP' ? `£${value}` : `${value} ${currency}`;
}

const priceLabel = (r: Pick<RenewalView, 'price' | 'pricePeriod' | 'currency'>): string | null =>
  r.price === null ? null : `${moneyLabel(r.price, r.currency)} a ${r.pricePeriod}`;

export function whenDue(daysLeft: number): string {
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  if (daysLeft === -1) return 'yesterday';
  return daysLeft > 0 ? `in ${plural(daysLeft, 'day')}` : `${plural(-daysLeft, 'day')} ago`;
}

async function allRenewals(ctx: ToolContext, includeArchived = false): Promise<RenewalView[]> {
  const data = need(await call<RenewalView[]>(ctx, 'GET', '/api/renewals', { query: { includeArchived: includeArchived ? 1 : undefined } }), 'renewals');
  return Array.isArray(data) ? data : [];
}

/* ─────────────────────────────── Calendar helpers ───────────────────────────── */

const dateOf = (value: string): IsoDate => value.slice(0, 10);

/** "Tue 8 Dec, 15:00" / "Tue 8 Dec" / "Tue 8 – Thu 10 Dec" for an event's stored start/end. */
function whenLabel(ctx: ToolContext, event: Pick<CalendarEvent, 'allDay' | 'start' | 'end'>): string {
  if (event.allDay) {
    const start = dateOf(event.start);
    const end = dateOf(event.end);
    return end > start ? `${shortDate(start)} – ${shortDate(end)}` : shortDate(start);
  }
  const local = isoLocal(ctx.tz, event.start);
  return `${shortDate(dateOf(local))}, ${fmtTime(local.slice(11), ctx.timeFormat)}`;
}

function eventDate(ctx: ToolContext, event: Pick<CalendarEvent, 'allDay' | 'start'>): IsoDate {
  return event.allDay ? dateOf(event.start) : localDate(ctx.tz, new Date(event.start));
}

function eventLite(ctx: ToolContext, e: EventOccurrence, names: Map<ID, string>, cats: Map<ID, string>): Record<string, unknown> {
  const out: Record<string, unknown> = { id: e.id, title: oneLine(e.title, 120) };
  const startRaw = e.occurrenceStart ?? e.start;
  const endRaw = e.occurrenceEnd ?? e.end;
  if (e.allDay) {
    out.day = shortDate(dateOf(startRaw));
    out.start = dateOf(startRaw);
    if (dateOf(endRaw) !== dateOf(startRaw)) out.end = dateOf(endRaw);
    out.allDay = true;
  } else {
    const start = isoLocal(ctx.tz, startRaw);
    out.day = shortDate(dateOf(start));
    out.start = start;
    out.end = isoLocal(ctx.tz, endRaw);
  }
  if (e.location) out.location = oneLine(e.location, 80);
  out.who = e.memberIds.length ? e.memberIds.map((id) => names.get(id) ?? 'someone') : 'whole family';
  const category = e.categoryId ? cats.get(e.categoryId) : undefined;
  if (category) out.category = category;
  // A birthday's note says the age it brings, so it is left out.
  if (e.description && e.source !== 'birthday') out.notes = oneLine(e.description, 140);
  if (e.isRecurring) {
    out.repeats = true;
    out.occurrenceStart = startRaw;
  }
  if (e.source === 'feed') out.readOnly = 'imported from a subscribed calendar';
  if (e.source === 'birthday') out.readOnly = 'birthday';
  return out;
}

function eventSummary(ctx: ToolContext, e: CalendarEvent): Record<string, unknown> {
  return {
    id: e.id,
    title: e.title,
    ...(e.allDay
      ? { start: dateOf(e.start), end: dateOf(e.end), allDay: true }
      : { start: isoLocal(ctx.tz, e.start), end: isoLocal(ctx.tz, e.end) }),
    ...(e.rrule ? { repeats: e.rrule } : {}),
  };
}

async function eventFields(
  ctx: ToolContext,
  input: { location?: string; description?: string; members?: string[]; category?: string | null; repeat?: string | null; reminders?: number[] },
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  if (input.location !== undefined) body.location = input.location;
  if (input.description !== undefined) body.description = input.description;
  if (input.members !== undefined) body.memberIds = [...new Set(input.members.map((ref) => resolveMember(ctx, ref).id))];
  if (input.category !== undefined) {
    body.categoryId = input.category === null || input.category.trim() === '' ? null : (await resolveCategory(ctx, input.category)).id;
  }
  if (input.repeat !== undefined) {
    const rule = input.repeat === null ? '' : input.repeat.trim().replace(/^RRULE:/i, '');
    body.rrule = rule === '' ? null : rule;
  }
  if (input.reminders !== undefined) body.reminders = input.reminders;
  return body;
}

function scopeQuery(input: { scope?: string; occurrenceStart?: string }): Query {
  if (!input.scope || input.scope === 'all') return {};
  if (!input.occurrenceStart) {
    throw new ToolError('For scope "one" or "following", pass occurrenceStart exactly as get_events returned it for that occurrence');
  }
  return { scope: input.scope, occurrenceStart: input.occurrenceStart };
}

/* ───────────────────────────────── Schemas ──────────────────────────────────── */

export const DAY: JsonSchema = { type: 'string', description: 'A day in household local time, formatted YYYY-MM-DD.' };
const WHEN: JsonSchema = {
  type: 'string',
  description:
    'Household local time. "YYYY-MM-DDTHH:mm" for a timed event (e.g. 2026-12-08T15:00), or "YYYY-MM-DD" for an all-day event. Do not convert to UTC.',
};
export const MEMBER_REF: JsonSchema = { type: 'string', description: 'A family member\'s name (or "me" for the person you are talking to).', minLength: 1, maxLength: 80 };
const SCOPE: JsonSchema = {
  type: 'string',
  enum: ['all', 'one', 'following'],
  description:
    'For repeating events only: "one" = just this occurrence, "following" = this and later ones, "all" = the whole series (default). "one" and "following" also need occurrenceStart.',
};
const OCCURRENCE_START: JsonSchema = {
  type: 'string',
  description: 'The occurrenceStart value get_events returned for the occurrence in question, copied exactly.',
  maxLength: 40,
};
const EVENT_ID: JsonSchema = { type: 'string', description: 'The event id from get_events.', minLength: 1, maxLength: 80 };
const NEARBY_CATEGORIES = ['musical', 'theatre', 'music', 'comedy', 'family', 'sport', 'festival', 'film', 'other'] as const;
const DEAL_KINDS = ['night-away', 'day-out', 'dining', 'theatre', 'other'] as const;
const AUDIENCES = ['family', 'couple', 'kids', 'anyone'] as const;

const EVENT_DETAIL_PROPS: Record<string, JsonSchema> = {
  location: { type: 'string', description: 'Where it is, as free text.', maxLength: 200 },
  description: { type: 'string', description: 'Any notes for the event.', maxLength: 2000 },
  members: {
    type: 'array',
    items: MEMBER_REF,
    maxItems: 30,
    description: 'Who it involves, by name. Leave out (or pass an empty list) for the whole family.',
  },
  reminders: {
    type: 'array',
    items: { type: 'integer', minimum: 0, maximum: 40320 },
    maxItems: 5,
    description: 'Reminders, as minutes before the start (e.g. [30] or [1440] for the day before).',
  },
};

/* ────────────────────────────────── Tools ───────────────────────────────────── */

const TOOL_DEFS: ToolDef[] = [
  {
    name: 'get_family',
    label: "Checking who's who…",
    description:
      'List the family members (name, role, a child\'s age in years, and a birthday that is in the next two weeks) and the calendar categories. Dates of birth are never given. Use it when you need to know who is in the household or which categories exist; the system context already lists member names.',
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      const cats = await categories(ctx);
      return {
        data: {
          members: members(ctx).map((m) => ({
            name: m.name,
            role: m.role,
            // Never the date of birth (minimise.ts).
            ...personFacts(m, ctx.today),
            ...(m.id === ctx.memberId ? { you: true } : {}),
          })),
          categories: cats.map((c) => c.name),
        },
      };
    },
  },
  {
    name: 'get_events',
    label: 'Checking the calendar…',
    description:
      "Read the family calendar between two days (inclusive). Returns each occurrence with its id, title, local start/end, who it involves, location and whether it repeats. Birthdays are listed from today on. Use it for any question about plans, before changing or deleting an event (to get its id), and to check a day for clashes.",
    schema: {
      type: 'object',
      properties: {
        from: DAY,
        to: DAY,
        member: { ...MEMBER_REF, description: 'Only events involving this family member (by name, or "me"). Whole-family events are included.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    async run(input: { from: string; to: string; member?: string }, ctx) {
      const { from, to } = requireRange(input, 400);
      const memberId = input.member ? resolveMember(ctx, input.member).id : undefined;
      const data = need(await call<EventOccurrence[]>(ctx, 'GET', '/api/events', { query: { from, to, memberId } }), 'the calendar');
      // Only birthdays from today on are listed.
      const occurrences = (Array.isArray(data) ? data : []).filter((e) => e.source !== 'birthday' || dateOf(e.occurrenceStart) >= ctx.today);
      const names = memberNames(ctx);
      const cats = new Map((await categories(ctx)).map((c) => [c.id, c.name]));
      const LIMIT = 80;
      return {
        data: {
          from,
          to,
          count: occurrences.length,
          events: occurrences.slice(0, LIMIT).map((e) => eventLite(ctx, e, names, cats)),
          ...(occurrences.length > LIMIT ? { note: `Showing the first ${LIMIT}; ask for a shorter range to see the rest.` } : {}),
        },
      };
    },
  },
  {
    name: 'create_event',
    label: 'Adding to the calendar…',
    description:
      'Add an event to the family calendar. Give the start in household local time; without an end, a timed event lasts one hour and an all-day event lasts that day. Returns the created event.',
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title, e.g. "Dentist" or "Football practice".', minLength: 1, maxLength: 200 },
        start: WHEN,
        end: { ...WHEN, description: `Optional end, in the same form as start. For all-day events this is the last day (inclusive).` },
        ...EVENT_DETAIL_PROPS,
        category: { type: 'string', description: 'Calendar category by name, e.g. "School" or "Health".', maxLength: 80 },
        repeat: {
          type: 'string',
          description: 'For repeating events, an iCalendar RRULE without the "RRULE:" prefix, e.g. "FREQ=WEEKLY;BYDAY=TU" or "FREQ=MONTHLY;BYMONTHDAY=1".',
          maxLength: 200,
        },
      },
      required: ['title', 'start'],
      additionalProperties: false,
    },
    async run(
      input: { title: string; start: string; end?: string; location?: string; description?: string; members?: string[]; category?: string; repeat?: string; reminders?: number[] },
      ctx,
    ) {
      const start = requireWhen(ctx, input.start, 'start');
      const end = input.end ? requireWhen(ctx, input.end, 'end') : null;
      if (end && end.allDay !== start.allDay) throw new ToolError('start and end must both be dates (all-day) or both be date-times');
      const body: Record<string, unknown> = { title: input.title.trim(), ...(await eventFields(ctx, input)) };
      if (start.allDay) {
        const last = end && end.allDay ? end.date : start.date;
        if (last < start.date) throw new ToolError('end must not be before start');
        Object.assign(body, { allDay: true, start: start.date, end: last });
      } else {
        const finish = end && !end.allDay ? end.instant : new Date(start.instant.getTime() + 60 * 60_000);
        if (finish.getTime() < start.instant.getTime()) throw new ToolError('end must not be before start');
        Object.assign(body, { allDay: false, start: start.instant.toISOString(), end: finish.toISOString() });
      }
      const created = need(await call<CalendarEvent>(ctx, 'POST', '/api/events', { body }), 'the calendar');
      return {
        data: { ok: true, event: eventSummary(ctx, created) },
        actions: [
          {
            kind: 'event',
            label: oneLine(`Added ${created.title} — ${whenLabel(ctx, created)}`, 120),
            url: `/calendar?date=${eventDate(ctx, created)}`,
          },
        ],
      };
    },
  },
  {
    name: 'update_event',
    label: 'Updating the calendar…',
    description:
      'Change an existing calendar event: title, time, place, people, category, repeat rule or reminders. Only pass the fields that change. If you move the start without giving an end, the event keeps its length. For a repeating event changed as a whole series, a new start changes the time of day (the series keeps its first date); to change which days it repeats on, pass repeat. Get the id from get_events first. Imported and birthday events cannot be changed.',
    schema: {
      type: 'object',
      properties: {
        eventId: EVENT_ID,
        title: { type: 'string', minLength: 1, maxLength: 200 },
        start: WHEN,
        end: { ...WHEN, description: 'New end, in the same form as start. For all-day events this is the last day (inclusive).' },
        ...EVENT_DETAIL_PROPS,
        category: { type: ['string', 'null'], description: 'Calendar category by name; null removes the category.', maxLength: 80 },
        repeat: { type: ['string', 'null'], description: 'New RRULE (without "RRULE:"); null makes it a one-off.', maxLength: 200 },
        scope: SCOPE,
        occurrenceStart: OCCURRENCE_START,
      },
      required: ['eventId'],
      additionalProperties: false,
    },
    async run(
      input: {
        eventId: string;
        title?: string;
        start?: string;
        end?: string;
        location?: string;
        description?: string;
        members?: string[];
        category?: string | null;
        repeat?: string | null;
        reminders?: number[];
        scope?: string;
        occurrenceStart?: string;
      },
      ctx,
    ) {
      const query = scopeQuery(input);
      const path = `/api/events/${encodeURIComponent(input.eventId)}`;
      const current = need(await call<CalendarEvent>(ctx, 'GET', path), 'the calendar');
      // Birthdays cannot be changed here.
      if (current.source === 'birthday') throw new ToolError('Birthdays come from the family list and cannot be changed here.');
      const patch: Record<string, unknown> = await eventFields(ctx, input);
      if (input.title !== undefined) patch.title = input.title.trim();

      let start = input.start !== undefined ? requireWhen(ctx, input.start, 'start') : null;
      let end = input.end !== undefined ? requireWhen(ctx, input.end, 'end') : null;
      if (start || end) {
        // What is being moved: the named occurrence for one/following, otherwise the event itself.
        const baseStart = query.occurrenceStart ? String(query.occurrenceStart) : current.start;
        if (start && end && start.allDay !== end.allDay) throw new ToolError('start and end must both be dates (all-day) or both be date-times');
        if (current.rrule && !query.scope && start) {
          // Whole series: the model usually names the occurrence it was looking at. Re-anchoring the
          // series there would silently drop every earlier date, so keep the first date and apply
          // the new time of day (and length) to it.
          const seriesDate = eventDate(ctx, current);
          if (start.allDay) {
            const span = end && end.allDay ? Math.max(0, daysBetween(start.date, end.date)) : null;
            start = { allDay: true, date: seriesDate };
            if (span !== null) end = { allDay: true, date: addDays(seriesDate, span) };
          } else {
            const length = end && !end.allDay ? end.instant.getTime() - start.instant.getTime() : null;
            const instant = zonedToUtc(ctx.tz, seriesDate, localTime(ctx.tz, start.instant));
            start = { allDay: false, date: seriesDate, instant };
            if (length !== null) {
              const finish = new Date(instant.getTime() + length);
              end = { allDay: false, date: localDate(ctx.tz, finish), instant: finish };
            }
          }
        } else if (current.rrule && !query.scope && end && !start && end.allDay === current.allDay) {
          // Whole series, only the end: its date is that of whichever occurrence was in mind, so only the length
          // comes from it, applied to the series' first date.
          const seriesDate = eventDate(ctx, current);
          if (end.allDay) {
            if (!input.occurrenceStart) throw new ToolError('To change how long every occurrence of this all-day event lasts, pass start as well as end');
            const span = daysBetween(dateOf(input.occurrenceStart), end.date);
            if (span < 0) throw new ToolError('end must not be before start');
            end = { allDay: true, date: addDays(seriesDate, span) };
          } else {
            const from = new Date(current.start).getTime();
            const to = new Date(current.end);
            // An event that already runs over days keeps the day it finishes on.
            const days = to.getTime() - from >= 24 * 60 * 60_000 ? daysBetween(seriesDate, localDate(ctx.tz, to)) : 0;
            const time = localTime(ctx.tz, end.instant);
            let date = addDays(seriesDate, days);
            if (zonedToUtc(ctx.tz, date, time).getTime() <= from) date = addDays(date, 1);
            end = { allDay: false, date, instant: zonedToUtc(ctx.tz, date, time) };
          }
        }
        const allDay = start ? start.allDay : current.allDay;
        if (!start && end && end.allDay !== current.allDay) {
          throw new ToolError(current.allDay ? 'This is an all-day event, so end must be a date' : 'This is a timed event, so end must include a time');
        }
        if (allDay) {
          const first = start && start.allDay ? start.date : dateOf(baseStart);
          const span = current.allDay ? Math.max(0, daysBetween(dateOf(current.start), dateOf(current.end))) : 0;
          const last = end && end.allDay ? end.date : addDays(first, span);
          if (last < first) throw new ToolError('end must not be before start');
          Object.assign(patch, { allDay: true, start: first, end: last });
        } else {
          const first = start && !start.allDay ? start.instant : new Date(baseStart);
          const length = current.allDay ? 60 * 60_000 : Math.max(0, new Date(current.end).getTime() - new Date(current.start).getTime());
          const last = end && !end.allDay ? end.instant : new Date(first.getTime() + length);
          if (Number.isNaN(first.getTime()) || last.getTime() < first.getTime()) throw new ToolError('end must not be before start');
          Object.assign(patch, { allDay: false, start: first.toISOString(), end: last.toISOString() });
        }
      }
      if (Object.keys(patch).length === 0) throw new ToolError('Nothing to change — pass at least one field to update');

      const updated = need(await call<CalendarEvent>(ctx, 'PATCH', path, { query, body: patch }), 'the calendar');
      const moved = Boolean(start || end);
      return {
        data: { ok: true, event: eventSummary(ctx, updated) },
        actions: [
          {
            kind: 'event',
            label: oneLine(moved ? `Moved ${updated.title} — ${whenLabel(ctx, updated)}` : `Updated ${updated.title}`, 120),
            url: `/calendar?date=${eventDate(ctx, updated)}`,
          },
        ],
      };
    },
  },
  {
    name: 'delete_event',
    label: 'Removing from the calendar…',
    description:
      'Delete a calendar event (or, for a repeating event, one occurrence / this and following / the whole series). A whole deleted event waits in Settings → Recently deleted for a few weeks, but removed dates of a repeating event cannot be put back, so only call this after the person has clearly confirmed, in this conversation, exactly what to delete — then set confirmed to true.',
    schema: {
      type: 'object',
      properties: {
        eventId: EVENT_ID,
        scope: SCOPE,
        occurrenceStart: OCCURRENCE_START,
        confirmed: {
          type: 'boolean',
          description: 'True only if the person you are talking to has explicitly confirmed this deletion in the conversation.',
        },
      },
      required: ['eventId', 'confirmed'],
      additionalProperties: false,
    },
    precheck(input: { scope?: string; occurrenceStart?: string }) {
      scopeQuery(input);
      return null;
    },
    async run(input: { eventId: string; scope?: string; occurrenceStart?: string; confirmed: boolean }, ctx) {
      if (!input.confirmed) {
        throw new ToolError('Not deleted. Tell the person exactly what would be removed and ask them to confirm first.');
      }
      const query = scopeQuery(input);
      const path = `/api/events/${encodeURIComponent(input.eventId)}`;
      const current = await call<CalendarEvent>(ctx, 'GET', path);
      need(await call<{ ok: boolean }>(ctx, 'DELETE', path, { query }), 'the calendar');
      const title = current.ok && current.data?.title ? current.data.title : 'the event';
      let date = ctx.today;
      if (query.occurrenceStart) {
        const raw = String(query.occurrenceStart);
        date = raw.length > 10 ? localDate(ctx.tz, new Date(raw)) : dateOf(raw);
      } else if (current.ok && current.data) {
        date = eventDate(ctx, current.data);
      }
      const what =
        input.scope === 'one' ? `Removed ${title} on ${shortDate(date)}` : input.scope === 'following' ? `Removed ${title} from ${shortDate(date)} onwards` : `Removed ${title} from the calendar`;
      return {
        data: { ok: true, deleted: title },
        actions: [{ kind: 'event', label: oneLine(what, 120), url: `/calendar?date=${date}` }],
      };
    },
  },
  {
    name: 'get_lists',
    label: 'Looking at your lists…',
    description: "See which lists the family has (shopping, to-do and any custom ones) and how many open items each holds. Use get_list to read a list's items.",
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      const lists = await allLists(ctx);
      return {
        data: {
          lists: lists
            .filter((l) => !l.archived)
            .map((l) => ({ name: l.name, type: l.type, open: l.openCount, total: l.itemCount })),
        },
      };
    },
  },
  {
    name: 'get_list',
    label: 'Looking at the list…',
    description: 'Read the items on one list. Refer to the list by name ("Shopping", "To-do", …). Open items come first; ticked-off items are summarised.',
    schema: {
      type: 'object',
      properties: { list: { type: 'string', description: 'The list name, e.g. "Shopping".', minLength: 1, maxLength: 80 } },
      required: ['list'],
      additionalProperties: false,
    },
    async run(input: { list: string }, ctx) {
      const list = await resolveList(ctx, input.list);
      const full = need(await call<ListWithItems>(ctx, 'GET', `/api/lists/${encodeURIComponent(list.id)}`), 'lists');
      const names = memberNames(ctx);
      const items = Array.isArray(full.items) ? full.items : [];
      const open = items.filter((i) => !i.done);
      const done = items.filter((i) => i.done);
      const lite = (i: ListItem) => ({
        text: oneLine(i.text, 100),
        ...(i.quantity ? { quantity: i.quantity } : {}),
        ...(i.section ? { section: i.section } : {}),
        ...(i.notes ? { notes: oneLine(i.notes, 80) } : {}),
        ...(i.assigneeId ? { for: names.get(i.assigneeId) ?? 'someone' } : {}),
        ...(i.dueDate ? { due: i.dueDate } : {}),
      });
      const LIMIT = 100;
      return {
        data: {
          list: full.name,
          type: full.type,
          open: open.slice(0, LIMIT).map(lite),
          ...(open.length > LIMIT ? { note: `Showing ${LIMIT} of ${open.length} open items.` } : {}),
          tickedOff: done.length,
          ...(done.length ? { recentlyTickedOff: done.slice(-8).map((i) => oneLine(i.text, 60)) } : {}),
        },
      };
    },
  },
  {
    name: 'add_list_items',
    label: 'Adding to the list…',
    description:
      'Add one or more items to a list. Refer to the list by name; "shopping" means the shopping list and "to-do" the to-do list. Put amounts in quantity ("2", "500g") rather than in the text. Does not create new lists.',
    schema: {
      type: 'object',
      properties: {
        list: { type: 'string', description: 'The list name, e.g. "Shopping".', minLength: 1, maxLength: 80 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 40,
          description: 'The items to add.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The item, e.g. "Milk" or "Book MOT".', minLength: 1, maxLength: 200 },
              quantity: { type: 'string', description: 'Optional amount, e.g. "2" or "500g".', maxLength: 40 },
              notes: { type: 'string', maxLength: 300 },
              dueDate: { ...DAY, description: 'Optional due date (YYYY-MM-DD), mainly for to-do items.' },
              assignee: { ...MEMBER_REF, description: 'Optional: who it is for, by name.' },
            },
            required: ['text'],
            additionalProperties: false,
          },
        },
      },
      required: ['list', 'items'],
      additionalProperties: false,
    },
    async run(input: { list: string; items: { text: string; quantity?: string; notes?: string; dueDate?: string; assignee?: string }[] }, ctx) {
      const list = await resolveList(ctx, input.list);
      // Resolve everything first so a bad name fails before anything is written.
      const bodies = input.items.map((item) => ({
        text: item.text.trim(),
        ...(item.quantity ? { quantity: item.quantity.trim() } : {}),
        ...(item.notes ? { notes: item.notes.trim() } : {}),
        ...(item.dueDate ? { dueDate: requireDate(item.dueDate, 'dueDate') } : {}),
        ...(item.assignee ? { assigneeId: resolveMember(ctx, item.assignee).id } : {}),
      }));
      const added: string[] = [];
      const failed: { text: string; why: string }[] = [];
      for (const body of bodies) {
        const res = await call<ListItem>(ctx, 'POST', `/api/lists/${encodeURIComponent(list.id)}/items`, { body });
        if (res.ok) added.push(res.data?.text ?? body.text);
        else failed.push({ text: body.text, why: res.message });
      }
      if (added.length === 0) throw new ToolError(`Nothing was added to ${list.name}: ${failed[0]?.why ?? 'unknown problem'}`);
      ctx.cache.delete('lists');
      return {
        data: { ok: true, list: list.name, added, ...(failed.length ? { failed } : {}) },
        actions: [
          {
            kind: 'list',
            label: oneLine(added.length === 1 ? `Added ${added[0]} to ${list.name}` : `Added ${plural(added.length, 'item')} to ${list.name}`, 120),
            url: `/lists/${list.id}`,
          },
        ],
      };
    },
  },
  {
    name: 'set_list_item_done',
    label: 'Ticking that off…',
    description: 'Tick an item off a list (or un-tick it). Refer to the list by name and the item by its text.',
    schema: {
      type: 'object',
      properties: {
        list: { type: 'string', description: 'The list name, e.g. "Shopping".', minLength: 1, maxLength: 80 },
        item: { type: 'string', description: 'The item text (or enough of it to identify it).', minLength: 1, maxLength: 200 },
        done: { type: 'boolean', description: 'true to tick it off, false to un-tick it.' },
      },
      required: ['list', 'item', 'done'],
      additionalProperties: false,
    },
    async run(input: { list: string; item: string; done: boolean }, ctx) {
      const list = await resolveList(ctx, input.list);
      const full = need(await call<ListWithItems>(ctx, 'GET', `/api/lists/${encodeURIComponent(list.id)}`), 'lists');
      const items = Array.isArray(full.items) ? full.items : [];
      // Prefer items that are not already in the wanted state ("tick off milk" means the open one).
      const candidates = items.filter((i) => i.done !== input.done);
      let item: ListItem;
      try {
        item = pick(candidates, input.item, (i) => i.text, `item on ${list.name}`);
      } catch (err) {
        const already = items.find((i) => i.done === input.done && norm(i.text) === norm(input.item));
        if (already) return { data: { ok: true, note: `"${already.text}" was already ${input.done ? 'ticked off' : 'open'}.` } };
        throw err;
      }
      need(
        await call<ListItem>(ctx, 'PATCH', `/api/lists/${encodeURIComponent(list.id)}/items/${encodeURIComponent(item.id)}`, {
          body: { done: input.done },
        }),
        'lists',
      );
      ctx.cache.delete('lists');
      return {
        data: { ok: true, list: list.name, item: item.text, done: input.done },
        actions: [
          {
            kind: 'list',
            label: oneLine(input.done ? `Ticked off ${item.text} on ${list.name}` : `Put ${item.text} back on ${list.name}`, 120),
            url: `/lists/${list.id}`,
          },
        ],
      };
    },
  },
  {
    name: 'get_chores_schedule',
    label: 'Checking the chores…',
    description: 'See which chores are due between two days (inclusive): what, when, whose turn it is, and whether each is done.',
    schema: { type: 'object', properties: { from: DAY, to: DAY }, required: ['from', 'to'], additionalProperties: false },
    async run(input: { from: string; to: string }, ctx) {
      const { from, to } = requireRange(input, 62);
      const data = need(await call<ChoreOccurrence[]>(ctx, 'GET', '/api/chores/schedule', { query: { from, to } }), 'chores');
      const occurrences = Array.isArray(data) ? data : [];
      const names = memberNames(ctx);
      const LIMIT = 100;
      return {
        data: {
          count: occurrences.length,
          chores: occurrences.slice(0, LIMIT).map((c) => ({
            chore: oneLine(c.title, 80),
            date: c.date,
            day: shortDate(c.date),
            who: c.assigneeId ? (names.get(c.assigneeId) ?? 'someone') : 'anyone',
            done: c.done,
            ...(c.done && c.doneBy ? { doneBy: names.get(c.doneBy) ?? 'someone' } : {}),
            points: c.points,
          })),
          ...(occurrences.length > LIMIT ? { note: `Showing the first ${LIMIT}.` } : {}),
        },
      };
    },
  },
  {
    name: 'complete_chore',
    label: 'Marking that chore done…',
    description: 'Mark a chore as done for a given day (today by default). Refer to the chore by its title. By default it is credited to the person you are talking to.',
    schema: {
      type: 'object',
      properties: {
        chore: { type: 'string', description: 'The chore title, e.g. "Feed the cat".', minLength: 1, maxLength: 120 },
        date: { ...DAY, description: 'The day the chore was due (YYYY-MM-DD). Defaults to today.' },
        member: { ...MEMBER_REF, description: 'Who did it, by name. Defaults to the person you are talking to.' },
      },
      required: ['chore'],
      additionalProperties: false,
    },
    // The day the card names is the one ticked, however long the card waits.
    async pin(input: { date?: string }, ctx) {
      return input.date ? input : { ...input, date: ctx.today };
    },
    precheck(input: { member?: string }, ctx) {
      // Homewick would turn this down after the card: say so before it is shown.
      return ctx.role === 'child' && input.member && resolveMember(ctx, input.member).id !== ctx.memberId ? 'You can only tick off chores as yourself.' : null;
    },
    async run(input: { chore: string; date?: string; member?: string }, ctx) {
      const date = input.date ? requireDate(input.date, 'date') : ctx.today;
      const doer = input.member ? resolveMember(ctx, input.member) : resolveMember(ctx, 'me');
      const data = need(await call<ChoreOccurrence[]>(ctx, 'GET', '/api/chores/schedule', { query: { from: date, to: date } }), 'chores');
      const due = Array.isArray(data) ? data : [];
      if (due.length === 0) throw new ToolError(`No chores are due on ${shortDate(date)}.`);
      // A chore can appear once per assignee on the same day; choose by title first, then by whose it is.
      const titles = [...new Map(due.map((c) => [c.choreId, { id: c.choreId, title: c.title }])).values()];
      const chosen = pick(titles, input.chore, (c) => c.title, `chore due on ${shortDate(date)}`);
      const sameChore = due.filter((c) => c.choreId === chosen.id);
      const occurrence =
        sameChore.find((c) => !c.done && c.assigneeId === doer.id) ??
        sameChore.find((c) => !c.done && c.assigneeId === null) ??
        sameChore.find((c) => !c.done) ??
        sameChore[0];
      if (occurrence.done) return { data: { ok: true, note: `"${occurrence.title}" was already marked done for ${shortDate(date)}.` } };
      const body: Record<string, unknown> = { date, memberId: doer.id };
      if (occurrence.assigneeId) body.assigneeId = occurrence.assigneeId;
      need(await call<ChoreOccurrence>(ctx, 'POST', `/api/chores/${encodeURIComponent(occurrence.choreId)}/complete`, { body }), 'chores');
      return {
        data: { ok: true, chore: occurrence.title, date, doneBy: doer.name, points: occurrence.points },
        actions: [
          {
            kind: 'chore',
            label: oneLine(`Marked ${occurrence.title} done${doer.id === ctx.memberId ? '' : ` for ${doer.name}`}`, 120),
            url: '/chores',
          },
        ],
      };
    },
  },
  {
    name: 'get_weather',
    label: 'Checking the weather…',
    description:
      'The weather for the household location: current conditions, the next 24 hours hour by hour (with chance of rain) and a daily outlook for up to ten days, including an outdoorScore (0–100, higher is better for being outside).',
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      const w = need(await call<WeatherForecast>(ctx, 'GET', '/api/weather'), 'the weather');
      if (!w?.available) {
        return { data: { available: false, note: 'No forecast is available — the household location may not be set, or the weather service could not be reached.' } };
      }
      const r = Math.round;
      return {
        data: {
          available: true,
          ...(w.stale && w.fetchedAt ? { stale: `Couldn't update: this forecast is from ${isoLocal(ctx.tz, w.fetchedAt)}. Say so.` } : {}),
          location: withoutPostcode(w.locationName ?? ''),
          units: w.units === 'imperial' ? '°F, mph' : '°C, km/h',
          ...(w.current
            ? { now: { summary: w.current.summary, temp: r(w.current.temperature), feelsLike: r(w.current.feelsLike), wind: r(w.current.windSpeed) } }
            : {}),
          hourly: (w.hourly ?? []).slice(0, 24).map((h) => ({
            time: isoLocal(ctx.tz, h.time),
            temp: r(h.temperature),
            condition: h.condition,
            rainChance: r(h.precipitationChance),
          })),
          daily: (w.daily ?? []).slice(0, 10).map((d) => ({
            date: d.date,
            day: shortDate(d.date),
            summary: d.summary,
            min: r(d.tempMin),
            max: r(d.tempMax),
            rainChance: r(d.precipitationChance),
            rainMm: Math.round(d.precipitationMm * 10) / 10,
            wind: r(d.windSpeedMax),
            outdoorScore: r(d.outdoorScore),
          })),
        },
      };
    },
  },
  {
    name: 'get_bins',
    label: 'Checking bin day…',
    description:
      'Upcoming bin collections: which bins go out on which days. Bins usually need to go out the evening before the collection date. `alreadyPutOut` means someone has put them out: never tell anyone to do it again. `estimated` means the date is a guess: say so. A collection may carry `notes`: a bank holiday caution (the date is NOT changed), a council notice that moved it (say the council\'s explanation), or a warning that the council has published changes Homewick cannot apply. Repeat those notes faithfully with their link; never say a collection has moved or will move unless a note says so.',
    schema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 1, maximum: 60, description: 'How many days ahead to look (default 14).' } },
      additionalProperties: false,
    },
    async run(input: { days?: number }, ctx) {
      const days = input.days ?? 14;
      const data = need(await call<BinCollection[]>(ctx, 'GET', '/api/bins/upcoming', { query: { days } }), 'bin days');
      const collections = Array.isArray(data) ? data : [];
      return {
        data: {
          today: ctx.today,
          collections: collections.slice(0, 40).map((c) => ({
            date: c.date,
            day: shortDate(c.date),
            bins: c.bins.map((b) => b.name),
            ...(c.moved ? { movedFromUsualDay: true } : {}),
            ...(c.putOut ? { alreadyPutOut: true } : {}),
            ...(c.estimated ? { estimated: true } : {}),
            // The council's own words, exactly as shown to the household: pass them on, never invent a change.
            ...(c.notes?.length ? { notes: c.notes.map((n) => ({ kind: n.kind, text: n.text, ...(n.originalDate ? { councilPageStillShows: n.originalDate } : {}), ...(n.url ? { link: n.url } : {}) })) } : {}),
          })),
        },
      };
    },
  },
  {
    name: 'get_holidays',
    label: 'Checking the holidays…',
    description: 'Bank holidays and school holidays between two days (inclusive).',
    schema: { type: 'object', properties: { from: DAY, to: DAY }, required: ['from', 'to'], additionalProperties: false },
    async run(input: { from: string; to: string }, ctx) {
      const { from, to } = requireRange(input, 800);
      const data = need(await call<Holiday[]>(ctx, 'GET', '/api/holidays', { query: { from, to } }), 'holidays');
      const holidays = Array.isArray(data) ? data : [];
      return {
        data: {
          holidays: holidays.slice(0, 60).map((h) => ({
            name: oneLine(h.name, 80),
            type: h.type,
            date: h.date,
            day: shortDate(h.date),
            ...(h.endDate && h.endDate !== h.date ? { until: h.endDate } : {}),
          })),
        },
      };
    },
  },
  {
    name: 'get_free_days',
    label: 'Looking for free days…',
    description: 'For each day in a range: whether the family calendar is free (nothing between 09:00 and 18:00 and no all-day events), whether it is a weekend or holiday, and how many events it has. Good for "when are we free?".',
    schema: { type: 'object', properties: { from: DAY, to: DAY }, required: ['from', 'to'], additionalProperties: false },
    async run(input: { from: string; to: string }, ctx) {
      const { from, to } = requireRange(input, 92);
      const data = need(await call<FreeDay[]>(ctx, 'GET', '/api/discover/free-days', { query: { from, to } }), 'free-day lookup');
      const days = Array.isArray(data) ? data : [];
      return {
        data: {
          days: days.map((d) => ({
            date: d.date,
            day: shortDate(d.date),
            free: d.free,
            ...(d.isWeekend ? { weekend: true } : {}),
            ...(d.holiday ? { holiday: oneLine(d.holiday, 60) } : {}),
            events: d.eventCount,
          })),
        },
      };
    },
  },
  {
    name: 'find_nearby_events',
    label: "Looking for what's on nearby…",
    description: "Events on near the household between two days — shows, gigs, family days, sport. Returns title, venue, date, distance and price where known. Empty when the household has no events provider set up.",
    schema: {
      type: 'object',
      properties: { from: DAY, to: DAY, category: { type: 'string', enum: NEARBY_CATEGORIES, description: 'Only this kind of event.' } },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    async run(input: { from: string; to: string; category?: string }, ctx) {
      const { from, to } = requireRange(input, 190);
      // These come from Ticketmaster, whose terms do not allow AI use (core/providers): never fetched for the model.
      if (!ctx.app.providers.sourceAllowsAi('ticketmaster')) {
        return { data: { count: 0, events: [], note: 'Nearby events from this provider cannot be used by Ember under its licence; the family can see them on the Discover page.' } };
      }
      const data = need(await call<NearbyEvent[]>(ctx, 'GET', '/api/discover/events', { query: { from, to, category: input.category } }), 'nearby events');
      const events = Array.isArray(data) ? data : [];
      const LIMIT = 15;
      return {
        data: {
          count: events.length,
          events: events.slice(0, LIMIT).map((e) => ({
            title: oneLine(e.title, 100),
            category: e.category,
            venue: oneLine([e.venue, e.city].filter(Boolean).join(', '), 80),
            date: e.date,
            day: shortDate(e.date),
            start: isoLocal(ctx.tz, e.start),
            ...(e.distanceKm !== null ? { distanceKm: Math.round(e.distanceKm) } : {}),
            ...(e.priceFrom !== null ? { priceFrom: `${e.priceFrom} ${e.currency}`.trim() } : {}),
            url: e.url,
          })),
          ...(events.length > LIMIT ? { note: `Showing ${LIMIT} of ${events.length}; narrow the dates or category for more.` } : {}),
        },
      };
    },
  },
  {
    name: 'get_deals',
    label: 'Hunting for deals…',
    description: 'Current deals from the feeds the household follows — nights away, days out, dining, theatre. Empty when no deal feeds are set up.',
    schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: DEAL_KINDS, description: 'Only this kind of deal.' } },
      additionalProperties: false,
    },
    async run(input: { kind?: string }, ctx) {
      const data = need(await call<Deal[]>(ctx, 'GET', '/api/discover/deals', { query: { kind: input.kind } }), 'deals');
      const deals = Array.isArray(data) ? data : [];
      const LIMIT = 12;
      return {
        data: {
          count: deals.length,
          deals: deals.slice(0, LIMIT).map((d) => ({
            title: oneLine(d.title, 110),
            kind: d.kind,
            ...(d.description ? { description: oneLine(d.description, 160) } : {}),
            ...(d.price !== null ? { price: `${d.price} ${d.currency}`.trim() } : {}),
            ...(d.wasPrice !== null ? { was: `${d.wasPrice} ${d.currency}`.trim() } : {}),
            ...(d.location ? { location: oneLine(d.location, 60) } : {}),
            ...(d.expiresAt ? { expires: localDate(ctx.tz, new Date(d.expiresAt)) } : {}),
            source: oneLine(d.source, 40),
            url: d.url,
          })),
        },
      };
    },
  },
  {
    name: 'get_suggestions',
    label: 'Thinking of ideas…',
    description: "Homewick's own ideas for things to do, built from the weather, free days, holidays, nearby events, deals and the family's interests. Best first. Use it for \"what shall we do this weekend?\".",
    schema: {
      type: 'object',
      properties: {
        audience: { type: 'string', enum: AUDIENCES, description: 'Who the idea is for.' },
        focus: { type: 'string', enum: ['all', 'home', 'shops'], description: 'Home for indoor activities like a jigsaw. Shops gives nearby map searches, not verified businesses.' },
      },
      additionalProperties: false,
    },
    async run(input: { audience?: string; focus?: string }, ctx) {
      const data = need(await call<Suggestion[]>(ctx, 'GET', '/api/discover/suggestions', { query: { audience: input.audience, focus: input.focus } }), 'suggestions');
      // A suggestion built round a nearby (Ticketmaster) event carries that listing: left out unless its licence allows AI use.
      const nearbyOk = ctx.app.providers.sourceAllowsAi('ticketmaster');
      const suggestions = (Array.isArray(data) ? data : []).filter((s) => nearbyOk || !s.nearbyEventId);
      return {
        data: {
          suggestions: suggestions.slice(0, 8).map((s) => ({
            title: oneLine(s.title, 100),
            kind: s.kind,
            audience: s.audience,
            ...(s.planning ? { planning: s.planning } : {}),
            ...(s.description ? { description: oneLine(s.description, 180) } : {}),
            ...(s.reason ? { why: oneLine(s.reason, 140) } : {}),
            ...(s.date ? { date: s.date, day: shortDate(s.date) } : {}),
            ...(s.links?.length ? { link: s.links[0].url } : {}),
          })),
        },
      };
    },
  },
  {
    name: 'get_family_locations',
    label: 'Seeing where everyone is…',
    description:
      'Where family members who have chosen to share their location with the person you are talking to were last seen, as a place label ("At School", "Near home") and how long ago. Members who do not share, have paused sharing, or do not share with this person are simply absent: never guess or imply where they are. This is the only source for where someone is.',
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      const data = need(await call<MemberLocation[]>(ctx, 'GET', '/api/location/family'), 'location sharing');
      const locations = Array.isArray(data) ? data : [];
      const names = memberNames(ctx);
      const now = Date.now();
      return {
        data: {
          // Coordinates are deliberately left out: Ember only ever relays the place label.
          locations: locations.map((l) => ({
            who: names.get(l.memberId) ?? 'someone',
            where: oneLine(l.label, 80),
            seen: isoLocal(ctx.tz, l.recordedAt),
            minutesAgo: Math.max(0, Math.round((now - new Date(l.recordedAt).getTime()) / 60_000)),
          })),
          note: locations.length ? undefined : 'Nobody is sharing their location at the moment.',
        },
      };
    },
  },
  {
    name: 'get_travel_estimate',
    label: 'Working out travel time…',
    description: 'Roughly how long it will take the person you are talking to to get to a calendar event from where they were last seen, and when to set off. Needs their location sharing to be on and the event to have a location.',
    schema: {
      type: 'object',
      properties: { eventId: EVENT_ID, occurrenceStart: OCCURRENCE_START },
      required: ['eventId'],
      additionalProperties: false,
    },
    async run(input: { eventId: string; occurrenceStart?: string }, ctx) {
      const t = need(
        await call<TravelEstimate>(ctx, 'GET', '/api/location/travel', { query: { eventId: input.eventId, occurrenceStart: input.occurrenceStart } }),
        'travel estimates',
      );
      if (!t?.available) {
        return { data: { available: false, note: 'No estimate — location sharing may be off, or the event has no place Homewick can find.' } };
      }
      return {
        data: {
          available: true,
          mode: t.mode,
          ...(t.minutes !== null ? { minutes: Math.round(t.minutes) } : {}),
          ...(t.distanceKm !== null ? { distanceKm: Math.round(t.distanceKm * 10) / 10 } : {}),
          ...(t.leaveAt ? { leaveAt: isoLocal(ctx.tz, t.leaveAt) } : {}),
        },
      };
    },
  },
  {
    name: 'list_places',
    label: 'Looking up your places…',
    description: "The household's saved places (home, school, work, shops…) by name and kind. Addresses stay in Homewick. Use it before creating a place reminder, or when someone asks which places are set up.",
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      const all = await places(ctx);
      return {
        data: {
          // Names and kinds only: a saved place's address is not something Ember needs.
          places: all.slice(0, 50).map((p) => ({ name: p.name, kind: p.kind })),
        },
      };
    },
  },
  {
    name: 'create_place_reminder',
    label: 'Setting a reminder…',
    description:
      'Create a reminder that fires when someone arrives at or leaves a saved place — e.g. "when I get to the supermarket, remind me to buy stamps". The place must already be saved (see list_places). Works only for people who share their location with Homewick.',
    schema: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'The saved place, by name.', minLength: 1, maxLength: 80 },
        trigger: { type: 'string', enum: ['arrive', 'leave'], description: 'Fire on arriving at the place, or on leaving it.' },
        text: { type: 'string', description: 'What to remind them of.', minLength: 1, maxLength: 200 },
        member: { ...MEMBER_REF, description: 'Who it is for, by name. Defaults to the person you are talking to. Use "anyone" for whoever gets there first.' },
        list: { type: 'string', description: 'Optional list to open with the reminder, by name (e.g. "Shopping").', maxLength: 80 },
        repeat: { type: 'boolean', description: 'true to fire every time; false (default) to fire once.' },
      },
      required: ['place', 'trigger', 'text'],
      additionalProperties: false,
    },
    async run(input: { place: string; trigger: 'arrive' | 'leave'; text: string; member?: string; list?: string; repeat?: boolean }, ctx) {
      const place = pick(await places(ctx), input.place, (p) => p.name, 'saved place');
      const anyone = input.member !== undefined && ['anyone', 'anybody', 'everyone', 'whoever'].includes(norm(input.member));
      const who = anyone ? null : resolveMember(ctx, input.member ?? 'me');
      const list = input.list ? await resolveList(ctx, input.list) : null;
      const body = {
        placeId: place.id,
        trigger: input.trigger,
        text: input.text.trim(),
        memberId: who ? who.id : null,
        listId: list ? list.id : null,
        repeat: input.repeat ?? false,
      };
      const created = need(await call<PlaceReminder>(ctx, 'POST', '/api/place-reminders', { body }), 'place reminders');
      const whoLabel = who ? (who.id === ctx.memberId ? 'you' : who.name) : 'anyone';
      const verb = input.trigger === 'arrive' ? (who && who.id !== ctx.memberId ? 'arrives at' : 'arrive at') : who && who.id !== ctx.memberId ? 'leaves' : 'leave';
      return {
        data: { ok: true, reminder: { text: created?.text ?? body.text, place: place.name, trigger: input.trigger, for: whoLabel, repeats: body.repeat } },
        actions: [
          {
            kind: 'reminder',
            label: oneLine(`Reminder: ${body.text} — when ${whoLabel} ${verb} ${place.name}`, 120),
            url: '/settings/location',
          },
        ],
      };
    },
  },
  {
    name: 'get_renewals',
    label: 'Checking renewals…',
    description:
      "The household's renewals and bills — insurance, MOT, the energy deal, broadband, subscriptions and so on — soonest first: when each is due, what it costs now, whether it is time to shop around, a tip, and links to comparison sites. Grown-ups only. Homewick cannot fetch quotes or live prices: it knows only what the family has entered, so never say you have found a better deal — point to the comparison links instead.",
    schema: {
      type: 'object',
      properties: { includeArchived: { type: 'boolean', description: 'Also include finished or archived renewals (default false).' } },
      additionalProperties: false,
    },
    async run(input: { includeArchived?: boolean }, ctx) {
      grownUpsOnly(ctx);
      const renewals = await allRenewals(ctx, input.includeArchived === true);
      const names = memberNames(ctx);
      const LIMIT = 40;
      return {
        data: {
          today: ctx.today,
          count: renewals.length,
          renewals: renewals.slice(0, LIMIT).map((r) => {
            const last = r.history?.[0];
            return {
              title: oneLine(r.title, 100),
              kind: r.kind,
              ...(r.provider ? { provider: oneLine(r.provider, 60) } : {}),
              date: r.renewalDate,
              day: shortDate(r.renewalDate),
              due: whenDue(r.daysLeft),
              stage: r.stage,
              ...(priceLabel(r) ? { price: priceLabel(r) } : {}),
              ...(r.autoRenews ? { autoRenews: true } : {}),
              repeats: r.repeatMonths === null ? 'one-off' : r.repeatMonths === 12 ? 'yearly' : r.repeatMonths === 1 ? 'monthly' : `every ${r.repeatMonths} months`,
              lookedAfterBy: r.memberIds.length ? r.memberIds.map((id) => names.get(id) ?? 'someone') : 'all the grown-ups',
              tip: oneLine(r.tip, 260),
              ...(r.compareLinks?.length ? { compare: r.compareLinks.slice(0, 3).map((l) => ({ site: l.label, url: l.url })) } : {}),
              ...(last && last.saving !== null ? { lastRenewal: { date: last.date, saving: last.saving } } : {}),
              ...(r.notes ? { notes: oneLine(r.notes, 160) } : {}),
              ...(r.archived ? { archived: true } : {}),
            };
          }),
          ...(renewals.length > LIMIT ? { note: `Showing the first ${LIMIT}.` } : {}),
        },
      };
    },
  },
  {
    name: 'add_renewal',
    label: 'Adding a renewal…',
    description:
      'Add something the household must renew, re-quote or review on a date: car or home insurance, the end of an energy fix, a broadband or mobile contract, MOT, car tax, TV licence, a subscription, a passport. Homewick then reminds the grown-ups when it is the right time to shop around. Grown-ups only. Ask for the renewal date if it was not given — do not guess it.',
    schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: RENEWAL_KINDS, description: 'What sort of renewal it is; use "other" when nothing fits.' },
        title: { type: 'string', description: 'Short name, e.g. "Car insurance — Ford Focus" or "MOT".', minLength: 1, maxLength: 120 },
        renewalDate: { ...DAY, description: 'The date it renews, expires or the deal ends (YYYY-MM-DD).' },
        provider: { type: 'string', description: 'Who it is with, e.g. "Admiral".', maxLength: 80 },
        price: { type: 'number', minimum: 0, maximum: 1000000, description: 'What it costs now, in pounds, per year or per month (see pricePeriod).' },
        pricePeriod: { type: 'string', enum: ['year', 'month'], description: 'Whether price is per year (default) or per month.' },
        repeatMonths: {
          type: ['integer', 'null'],
          minimum: 1,
          maximum: 120,
          description: 'Months between renewals: 12 = yearly, 1 = monthly; null = a one-off. Leave out for the usual default for this kind.',
        },
        autoRenews: { type: 'boolean', description: 'true if it renews by itself unless cancelled.' },
        notes: { type: 'string', description: 'Anything worth keeping with it: policy number, excess, what is covered.', maxLength: 2000 },
        members: { type: 'array', items: MEMBER_REF, maxItems: 30, description: 'Which grown-ups look after it, by name. Leave out for all the grown-ups.' },
      },
      required: ['kind', 'title', 'renewalDate'],
      additionalProperties: false,
    },
    async run(
      input: {
        kind: RenewalKind;
        title: string;
        renewalDate: string;
        provider?: string;
        price?: number;
        pricePeriod?: 'year' | 'month';
        repeatMonths?: number | null;
        autoRenews?: boolean;
        notes?: string;
        members?: string[];
      },
      ctx,
    ) {
      grownUpsOnly(ctx);
      const body: Record<string, unknown> = { kind: input.kind, title: input.title.trim(), renewalDate: requireDate(input.renewalDate, 'renewalDate') };
      if (input.provider !== undefined) body.provider = input.provider.trim();
      if (input.price !== undefined) body.price = input.price;
      if (input.pricePeriod !== undefined) body.pricePeriod = input.pricePeriod;
      if (input.repeatMonths !== undefined) body.repeatMonths = input.repeatMonths;
      if (input.autoRenews !== undefined) body.autoRenews = input.autoRenews;
      if (input.notes !== undefined) body.notes = input.notes.trim();
      if (input.members !== undefined) body.memberIds = [...new Set(input.members.map((ref) => resolveMember(ctx, ref).id))];
      const created = need(await call<RenewalView>(ctx, 'POST', '/api/renewals', { body }), 'renewals');
      return {
        data: {
          ok: true,
          renewal: {
            title: created.title,
            date: created.renewalDate,
            due: whenDue(created.daysLeft),
            stage: created.stage,
            remindersDaysBefore: created.remindDaysBefore,
            tip: oneLine(created.tip, 260),
          },
        },
        actions: [{ kind: 'reminder', label: oneLine(`Added ${created.title} — due ${shortDate(created.renewalDate)}`, 120), url: `/renewals/${created.id}` }],
      };
    },
  },
  {
    name: 'mark_renewed',
    label: 'Marking that as renewed…',
    description:
      'Record that a renewal has been dealt with: keeps what was paid (so Homewick can show the change from last time) and moves it on to its next date — or finishes it, if it was a one-off. Refer to the renewal by its title. Pass the new price and provider when the person tells you them. Grown-ups only.',
    schema: {
      type: 'object',
      properties: {
        renewal: { type: 'string', description: 'The renewal, by title (or enough of it to identify it), e.g. "car insurance".', minLength: 1, maxLength: 120 },
        provider: { type: 'string', description: 'Who it is with now, if that changed.', maxLength: 80 },
        price: { type: 'number', minimum: 0, maximum: 1000000, description: 'The new price in pounds, for the same period (year or month) as before.' },
        nextRenewalDate: { ...DAY, description: 'The next renewal date, if it is not simply one period on from the last (YYYY-MM-DD).' },
      },
      required: ['renewal'],
      additionalProperties: false,
    },
    async basis(input: { renewal: string }, ctx) {
      const renewal = pick(await allRenewals(ctx), input.renewal, (r) => r.title, 'renewal');
      return { id: renewal.id, date: renewal.renewalDate };
    },
    async run(input: { renewal: string; provider?: string; price?: number; nextRenewalDate?: string }, ctx) {
      grownUpsOnly(ctx);
      const all = await allRenewals(ctx);
      const renewal = ctx.basis ? all.find((r) => r.id === ctx.basis!.id) : pick(all, input.renewal, (r) => r.title, 'renewal');
      if (!renewal) throw new ToolError('That renewal has been finished or removed since this was asked. Nothing was changed.');
      if (ctx.basis && ctx.basis.date !== renewal.renewalDate) {
        throw new ToolError(`${renewal.title} has changed since this was asked: it is now due ${shortDate(renewal.renewalDate)}, so it may already be renewed. Nothing was changed.`);
      }
      // The term Ember just read: a repeat (or someone renewing it meanwhile) then changes nothing.
      const body: Record<string, unknown> = { renewing: renewal.renewalDate };
      if (input.provider !== undefined) body.provider = input.provider.trim();
      if (input.price !== undefined) body.price = input.price;
      if (input.nextRenewalDate !== undefined) body.nextRenewalDate = requireDate(input.nextRenewalDate, 'nextRenewalDate');
      const updated = need(await call<RenewalView>(ctx, 'POST', `/api/renewals/${encodeURIComponent(renewal.id)}/renewed`, { body }), 'renewals');
      const entry = updated.history?.[0];
      const saving = entry && entry.saving !== null ? entry.saving : null;
      const change =
        saving === null || !entry || entry.price === null
          ? null
          : saving > 0
            ? `${moneyLabel(saving, updated.currency)} cheaper than last time`
            : saving < 0
              ? `${moneyLabel(-saving, updated.currency)} more than last time`
              : 'the same price as last time';
      return {
        data: {
          ok: true,
          renewal: updated.title,
          ...(updated.provider ? { provider: updated.provider } : {}),
          ...(priceLabel(updated) ? { price: priceLabel(updated) } : {}),
          ...(change ? { change } : {}),
          ...(updated.archived ? { finished: 'This was a one-off, so it is now archived.' } : { nextDate: updated.renewalDate, next: shortDate(updated.renewalDate) }),
        },
        actions: [
          {
            kind: 'reminder',
            label: oneLine(updated.archived ? `Marked ${updated.title} as done` : `Renewed ${updated.title} — next due ${shortDate(updated.renewalDate)}`, 120),
            url: `/renewals/${updated.id}`,
          },
        ],
      };
    },
  },
  {
    name: 'get_energy_comparison',
    label: 'Checking the energy tariff…',
    description:
      "How the household's gas and electricity tariff (entered by hand from a bill) compares with a few reference tariffs: the Ofgem price cap, one supplier's published prices when available, and any quote the family has typed in. Returns estimated yearly costs, a verdict (stay / check / switch) and where to compare properly. These are estimates and Homewick does not see the whole market — say so, and never present a reference as the cheapest deal available. Grown-ups only.",
    schema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_input, ctx) {
      grownUpsOnly(ctx);
      const c = need(await call<EnergyComparison>(ctx, 'GET', '/api/energy/comparison'), 'the energy check');
      const links = (c?.compareLinks ?? []).slice(0, 4).map((l) => ({ site: l.label, url: l.url }));
      if (!c?.available || !c.tariff) {
        return {
          data: {
            available: false,
            note: 'No energy tariff has been entered yet. A grown-up can add the unit rates and standing charges from a bill on the Energy check page (Renewals → Energy check).',
            compare: links,
          },
        };
      }
      const pounds = (n: number) => `£${Math.round(n)}`;
      return {
        data: {
          available: true,
          tariff: {
            ...(c.tariff.supplier ? { supplier: oneLine(c.tariff.supplier, 60) } : {}),
            ...(c.tariff.tariffName ? { name: oneLine(c.tariff.tariffName, 80) } : {}),
            type: c.tariff.type,
            ...(c.tariff.fixedUntil ? { fixedUntil: c.tariff.fixedUntil } : {}),
            ...(c.tariff.exitFee ? { exitFee: pounds(c.tariff.exitFee) } : {}),
          },
          ...(c.currentAnnualCost !== null ? { estimatedYearlyCost: pounds(c.currentAnnualCost) } : {}),
          verdict: c.verdict,
          message: oneLine(c.message, 500),
          references: (c.references ?? []).slice(0, 6).map((r) => ({
            name: oneLine(r.name, 80),
            source: r.source,
            estimatedYearlyCost: pounds(r.annualCost),
            ...(r.saving >= 0 ? { cheaperBy: pounds(r.saving) } : { dearerBy: pounds(-r.saving) }),
            ...(r.asOf ? { asOf: r.asOf } : {}),
            // The price cap is a reference, never the household's own tariff; say when Homewick's figures are old.
            ...(r.source === 'price-cap' ? { isTheOfgemCapNotTheirTariff: true, ...(r.basis ? { capFiguresFor: r.basis } : {}), ...(r.periodTo ? { capPeriodEnds: r.periodTo } : {}) } : {}),
            ...(r.startsOn ? { notInForceUntil: r.startsOn } : {}),
            ...(r.stale ? { outOfDate: 'These price-cap figures are for a period that has ended; say so and suggest checking Ofgem.' } : {}),
          })),
          compare: links,
          caveat: 'Estimates only, from rates typed in by the family. Homewick does not see the whole market or fetch personal quotes.',
        },
      };
    },
  },
];

/** The switchable area each built-in tool belongs to. Tools not listed here (calendar, weather, bins, places…) are always offered. */
const BUILT_IN_AREAS: Record<string, Pick<ToolDef, 'area' | 'adultOnly'>> = {
  get_lists: { area: 'lists' },
  get_list: { area: 'lists' },
  add_list_items: { area: 'lists' },
  set_list_item_done: { area: 'lists' },
  get_chores_schedule: { area: 'chores' },
  complete_chore: { area: 'chores' },
  get_free_days: { area: 'discover' },
  find_nearby_events: { area: 'discover' },
  get_deals: { area: 'discover' },
  get_suggestions: { area: 'discover' },
  get_renewals: { area: 'renewals', adultOnly: true },
  add_renewal: { area: 'renewals', adultOnly: true },
  mark_renewed: { area: 'renewals', adultOnly: true },
  get_energy_comparison: { area: 'renewals', adultOnly: true },
};
for (const tool of TOOL_DEFS) Object.assign(tool, BUILT_IN_AREAS[tool.name] ?? {});

const TOOLS_BY_NAME = new Map(TOOL_DEFS.map((tool) => [tool.name, tool]));

const toLlmTool = (tool: ToolDef): LlmTool => ({
  name: tool.name,
  description: tool.description,
  input_schema: tool.schema as unknown as LlmTool['input_schema'],
});

/**
 * Every tool, in the shape the Messages API takes — what a grown-up is offered when every area is
 * switched on. `toolsFor()` narrows it for the person asking. The order is fixed so the cached
 * prompt prefix never shifts.
 */
export const EMBER_TOOLS: LlmTool[] = TOOL_DEFS.map(toLlmTool);

export const TOOL_NAMES: string[] = TOOL_DEFS.map((tool) => tool.name);

/** Add tools defined in another file (see tools-household.ts) after the built-in ones. Safe to call twice. */
export function registerTools(defs: ToolDef[]): void {
  for (const def of defs) {
    if (TOOLS_BY_NAME.has(def.name)) continue;
    TOOL_DEFS.push(def);
    TOOLS_BY_NAME.set(def.name, def);
    EMBER_TOOLS.push(toLlmTool(def));
    TOOL_NAMES.push(def.name);
  }
}

/** What the family calls each switchable area. */
export const AREA_LABELS: Record<ModuleKey, string> = {
  lists: 'Lists',
  chores: 'Chores',
  meals: 'Meals',
  photos: 'Photos',
  discover: 'Things to do',
  occasions: 'Occasions and gifts',
  trips: 'Trips',
  pets: 'Pets',
  medicines: 'Medicines',
  house: 'Our home',
  smarthome: 'Smart home',
  vehicles: 'Vehicles',
  money: 'Money',
  renewals: 'Renewals and bills',
};

type Audience = Pick<ToolContext, 'app' | 'role' | 'policy'>;

const areaOff = (tool: ToolDef, who: Audience): boolean =>
  tool.area !== undefined && typeof who.app.moduleEnabled === 'function' && !who.app.moduleEnabled(tool.area);

/** Why a tool is not for this person right now, in words Ember can relay — or null when it is. */
function notOffered(tool: ToolDef, who: Audience): string | null {
  if (areaOff(tool, who)) {
    return `${AREA_LABELS[tool.area as ModuleKey]} is switched off in this household, so there is nothing to look up or change there. An admin can switch it back on in Settings.`;
  }
  if (tool.adultOnly && who.role === 'child') return 'Not allowed for this person: that is looked after by the grown-ups.';
  if (who.policy) return policyRefusal(tool.name, who.policy);
  return null;
}

/**
 * The tools offered to the person asking: nothing from an area the household has switched off, and
 * nothing that is only for grown-ups when a child is asking. This keeps the request small and the
 * choice clear — it is not the security boundary: every tool calls Homewick's own routes as that
 * person, and the routes decide.
 */
export function toolsFor(who: Audience): LlmTool[] {
  return TOOL_DEFS.filter((tool) => notOffered(tool, who) === null).map(toLlmTool);
}

/** The friendly "what Ember is doing" line for a tool. */
export function toolLabel(name: string): string {
  return TOOLS_BY_NAME.get(name)?.label ?? 'Having a look…';
}

/** The longest result of one tool call. */
export const MAX_RESULT_CHARS = 14_000;

/** Why a model-supplied input is not acceptable for a tool, or null. */
export function checkToolInput(name: string, input: unknown): string | null {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return `There is no tool called "${name}".`;
  const problem = validateAgainst(tool.schema, input ?? {});
  return problem ? `Invalid input for ${name}: ${problem}.` : null;
}

/** Whether this call waits for the person to tap Confirm. */
export async function mustConfirm(name: string, input: unknown, ctx: ToolContext): Promise<boolean> {
  // A chore ticked in another person's name needs no card when the person named them and the chore in this message,
  // or nothing that someone else wrote has been read (the same check as for lists).
  if (name === 'complete_chore') return needsConfirmation(name, input) && Boolean(ctx.readHousehold) && !onlyOwnWords(name, input, { said: ctx.said ?? [], family: [], names: [] });
  let fromElsewhere = false;
  if (ctx.readHousehold && WRITES_WORDS.has(name)) {
    const names = async <T extends { name: string }>(load: Promise<T[]>): Promise<string[]> => (await load.catch(() => [])).map((x) => x.name);
    fromElsewhere = !onlyOwnWords(name, input, {
      said: ctx.said ?? [],
      family: members(ctx).map((m) => m.name),
      names: [...(await names(categories(ctx))), ...(await names(allLists(ctx)))],
    });
  }
  return needsConfirmation(name, input, fromElsewhere);
}

/**
 * Card tools whose only writes are requests to Homewick's routes. Each is tried first with every write turned away,
 * so names and dates are checked exactly as the tool checks them. A tool that writes any other way must not be here.
 */
const TRIED_FIRST: ReadonlySet<string> = new Set([
  ...WRITES_WORDS,
  'update_event',
  'plan_meals',
  'mark_pet_care',
  'complete_chore',
  'log_meter_reading',
  'add_renewal',
  'mark_renewed',
  'update_vehicle',
  'log_spending',
  'control_lights',
  'run_scene',
  'set_heating',
  'create_place_reminder',
]);

/** Why a proposed action would fail before it reaches the person, or null. Expects input already checked against the schema. */
export async function precheckTool(name: string, input: unknown, ctx: ToolContext): Promise<string | null> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return null;
  const refusal = notOffered(tool, ctx);
  if (refusal) return refusal;
  let writing = false;
  try {
    const problem = tool.precheck?.(input ?? {}, ctx);
    if (problem) return problem;
    if (!TRIED_FIRST.has(name)) return null;
    const inject: InjectFn = async (opts) => {
      if (opts.method === 'GET') return ctx.inject(opts);
      writing = true;
      return { statusCode: 409, body: '{}' };
    };
    await tool.run(input ?? {}, { ...ctx, inject, cache: new Map() });
    return null;
  } catch (err) {
    // Everything up to the first write went through: what failed after it is only the write being turned away.
    if (writing) return null;
    if (err instanceof ToolError) return err.message;
    ctx.app.log.error({ err, tool: name }, 'assistant tool check crashed');
    return 'That cannot be done.';
  }
}

/** The input to keep with a card (ToolDef.pin). As given when there is nothing to settle, or it cannot be done. */
export async function pinToolInput(name: string, input: unknown, ctx: ToolContext): Promise<unknown> {
  try {
    return (await TOOLS_BY_NAME.get(name)?.pin?.(input ?? {}, { ...ctx, cache: new Map() })) ?? input;
  } catch {
    return input; // the tool says what is wrong when it runs
  }
}

/** What a new card is about (ToolDef.basis), or null. */
export async function toolBasis(name: string, input: unknown, ctx: ToolContext): Promise<CardBasis | null> {
  try {
    return (await TOOLS_BY_NAME.get(name)?.basis?.(input ?? {}, { ...ctx, cache: new Map() })) ?? null;
  } catch {
    return null; // the tool says what is wrong when it runs
  }
}

/** True when every named tool ends the reply (ToolDef.terminal). */
export function allTerminal(names: string[]): boolean {
  return names.length > 0 && names.every((n) => TOOLS_BY_NAME.get(n)?.terminal === true);
}

/** Run one tool call. Always resolves: problems come back as an error result the model can relay. */
export async function runTool(name: string, input: unknown, ctx: ToolContext, maxChars = MAX_RESULT_CHARS): Promise<ToolOutcome> {
  const fail = (message: string): ToolOutcome => ({ content: JSON.stringify({ error: message }), isError: true, actions: [] });
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return fail(`There is no tool called "${name}".`);
  const refusal = notOffered(tool, ctx);
  if (refusal) return fail(refusal);
  if (ctx.policy && !ctx.confirmed && (await mustConfirm(name, input, ctx))) return fail('This needs the person to confirm it in the app first.');
  const problem = validateAgainst(tool.schema, input ?? {});
  if (problem) {
    // The model's input did not match the schema (possibly truncated mid-stream): hand it back so it can retry.
    return fail(`Invalid input for ${name}: ${problem}. Received: ${oneLine(JSON.stringify(input ?? null), 400)}`);
  }
  try {
    const { data, actions = [] } = await tool.run(input ?? {}, ctx);
    let content = JSON.stringify(data);
    if (content.length > maxChars) content = `${content.slice(0, maxChars)}… [result cut short — ask for a narrower range]`;
    return { content, isError: false, actions };
  } catch (err) {
    if (err instanceof ToolError) return fail(err.message);
    ctx.app.log.error({ err, tool: name }, 'assistant tool crashed');
    return fail('That did not work because of a problem inside Homewick. Let the person know it failed.');
  }
}
