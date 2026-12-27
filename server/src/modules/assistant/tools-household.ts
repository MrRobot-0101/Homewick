/**
 * Ember's tools for the household areas: what is coming up, meals, pets, trips, occasions and
 * gifts, "Our home", money, vehicles and the smart home.
 *
 * The rules are the same as in tools.ts, and they matter more here:
 *  - Every tool calls Homewick's own routes as the person Ember is talking to (`call(ctx, …)`), so
 *    the route decides what that person may see or change. That is what keeps a present secret
 *    from the person it is for, money away from children, and the wall display read-only. Nothing
 *    in this file reads a module's data any other way, and nothing is remembered between people:
 *    the only memo is `ctx.cache`, which lives for one turn of one person's conversation.
 *  - `area` and `adultOnly` only decide which tools are OFFERED (see `toolsFor` in tools.ts).
 *  - The smart home is addressed by the names the family sees. Names are matched to the module's
 *    own ids through GET /api/smarthome; Home Assistant identifiers are never accepted or sent.
 *  - Results are small and in household terms: names not ids, local dates and times, pounds.
 */
import type {
  AgendaItem,
  ApplyPlanResult,
  AssistantAction,
  BucketListItem,
  ChargePlan,
  DateIdea,
  DateNightPlan,
  EmberToolGroup,
  GiftIdea,
  GiftRecipient,
  HouseEmergencyInfo,
  HouseInventory,
  HouseJob,
  HouseMeter,
  HouseReadingKind,
  HouseReadingSource,
  HouseMortgageEstimate,
  HouseMortgageOverview,
  HouseMortgageView,
  HouseSummary,
  ID,
  InventoryItem,
  IsoDate,
  ListItem,
  ListWithItems,
  MealRequest,
  MealSettings,
  MealSlot,
  MealsToday,
  MealWeek,
  ModuleKey,
  MoneyBudgetMonth,
  MoneyCategory,
  MoneyForecast,
  MoneySpend,
  MoneySummary,
  MovingState,
  MoneyUpcomingPayments,
  MoveAddressSource,
  OccasionPerson,
  OccasionSearchResult,
  OccasionView,
  OdometerReading,
  PetAppointment,
  PetFeed,
  PetMedication,
  PetProfile,
  PetsToday,
  PetWalkDue,
  PlannedMeal,
  PlanningContext,
  PlanProposal,
  ProposedMealInput,
  RecipeSummary,
  SavingsGoal,
  ShoppingPlan,
  SmartCommandResult,
  SmartHomeView,
  SmartLight,
  TripBudgetView,
  TripDetail,
  TripIdea,
  TripNextView,
  TripPackingItem,
  TripSummary,
  UseItUp,
  VehicleBatteryStatus,
  VehicleDetail,
  VehicleKeyDate,
  VehicleSummary,
  Wishlist,
} from '@homewick/shared';
import { addDays, localTime, weekday } from '../../core/util.js';
import { MODULE_KEYS } from '../../core/modules.js';
import { AREA_GROUPS, groupOpen, policyRefusal } from './tool-policy.js';
import { daysBetween, isoLocal, oneLine, plural, shortDate } from './format.js';
import { DIETARY_NOT_SHARED, dietaryPartlyShared, plainDislike, plainLine } from './minimise.js';
import { dietarySharers } from './consent.js';
import { assistantState } from './state.js';
import {
  AREA_LABELS,
  DAY,
  MEMBER_REF,
  ToolError,
  call,
  memberNames,
  members,
  memo,
  need,
  norm,
  pick,
  registerTools,
  requireDate,
  resolveList,
  resolveMember,
  whenDue,
  type ApiResult,
  type JsonSchema,
  type ToolContext,
  type ToolDef,
} from './tools.js';

/* ───────────────────────────────── Small helpers ───────────────────────────────── */

const enc = encodeURIComponent;
const arr = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);

/** "£12.50", "£184,250" */
function gbp(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  return `${sign}£${abs.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** A date three ways, so the model never has to do calendar arithmetic: ISO, "Tue 8 Dec" and "in 3 days". */
const dated = (ctx: ToolContext, date: IsoDate) => ({ date, day: shortDate(date), when: whenDue(daysBetween(ctx.today, date)) });

const whoIs = (names: Map<ID, string>, id: ID | null | undefined): string | undefined => (id ? (names.get(id) ?? 'someone') : undefined);

const capitalise = (text: string): string => (text ? text[0].toUpperCase() + text.slice(1) : text);

const isMe = (ref: string): boolean => ['me', 'myself', 'i', 'my', 'mine'].includes(norm(ref));

/** The first day of the household's week that contains `date`. */
function weekStartOf(ctx: ToolContext, date: IsoDate): IsoDate {
  const startsOn = ctx.app.settings.get().weekStartsOn === 0 ? 0 : 1;
  return addDays(date, -((weekday(date) - startsOn + 7) % 7));
}

/** Try several ways of naming a thing (nickname, then make and model, then registration…). */
function pickByAny<T extends { id: string }>(items: T[], ref: string, namings: ((item: T) => string)[], kind: string): T {
  let first: unknown = null;
  for (const nameOf of namings) {
    try {
      return pick(items, ref, nameOf, kind);
    } catch (err) {
      first ??= err;
    }
  }
  throw first;
}

/** What went wrong with one request, in words Ember can relay. */
const problemOf = (res: ApiResult<unknown>): string => (res.status === 403 ? `Not allowed for this person: ${res.message}` : res.message);

/**
 * Run one step of a tool that makes more than one change. A step that fails is noted rather than
 * thrown, so the changes already made keep their chips and are still reported.
 */
async function attempt(problems: string[], step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    problems.push(err.message);
  }
}

const link = (label: string, url: string, kind: AssistantAction['kind'] = 'link'): AssistantAction => ({ kind, label: oneLine(label, 120), url });

/** How Occasions words an age ("Turning 9"). With the birthday's day it would give away the year of birth. */
const TURNING = /^Turning \d+$/;

interface PetCareInput {
  what: 'fed' | 'walked' | 'medicine';
  pet?: string;
  which?: string;
  time?: string;
  member?: string;
  minutes?: number;
}

/**
 * The meal, walk or dose meant when no time is named, from those still to do in time order: what is due now, else the
 * latest that is late (not this morning's breakfast at tea time), else the next one coming.
 */
const dueSlot = <T extends { state: string }>(open: T[]): T | undefined =>
  open.find((s) => s.state === 'due') ?? [...open].reverse().find((s) => s.state === 'late') ?? open[0];

/** May this area's records go with another area's answer to this person? Ember's switches hold for every tool. */
const areaOpen = (ctx: ToolContext, group: EmberToolGroup): boolean => !ctx.policy || groupOpen(group, ctx.policy);

/** May event titles from the calendar go with another area's answer? Not when reading the calendar is switched off. */
const calendarOpen = (ctx: ToolContext): boolean => !ctx.policy || policyRefusal('get_events', ctx.policy) === null;

/** The house's own dated lines about the mortgage: money, to Ember's switches. */
const MORTGAGE_LINE = /^(?:fix-end|fix-window|term-end):/;

/** A flight's check-in line names its booking reference: that stays in Homewick. */
const withoutReference = (detail: string): string => detail.split(' · ').filter((part) => !part.startsWith('Ref ')).join(' · ');

/**
 * Whose allergies and diets Ember may be told: only the people with their own current yes (consent.ts,
 * dietary-consent.ts). Read afresh for every tool call, so a withdrawal applies from the next request.
 *  - `has(id)`: this person's own allergies, diets, health-like dislikes and the warnings about them may be sent;
 *  - `everyone`: every member of the family has agreed, so free text nobody can attribute (a meal's note, a
 *    request's note) may be sent at all, and the planner's notes even when they read like a health note;
 *  - `covers(eaterIds)`: everyone eating a meal (everyone, when nobody is named) has agreed, for what is about the
 *    eaters as a group (the allergy check, why a meal was left out).
 */
interface Dietary {
  has: (id: ID) => boolean;
  any: boolean;
  everyone: boolean;
  covers: (eaterIds: ID[]) => boolean;
  names: string[];
}

/** The tools whose results can hold allergies and diets (dietaryOf). */
export const DIETARY_TOOLS: ReadonlySet<string> = new Set(['get_meals', 'get_meal_planning_context', 'plan_meals']);

function dietaryOf(ctx: ToolContext): Dietary {
  const ids = dietarySharers(ctx.app, assistantState(ctx.app).ember);
  const family = ctx.app.listMembers();
  const everyone = family.length > 0 && family.every((m) => ids.has(m.id));
  return {
    has: (id) => ids.has(id),
    any: ids.size > 0,
    everyone,
    covers: (eaterIds) => (eaterIds.length ? eaterIds.every((id) => ids.has(id)) : everyone),
    names: family.filter((m) => ids.has(m.id)).map((m) => m.name),
  };
}

const NO_INPUT: ToolDef['schema'] = { type: 'object', properties: {}, additionalProperties: false };

/* ─────────────────────────────────── Meals ─────────────────────────────────── */

const SLOTS = ['breakfast', 'lunch', 'dinner'] as const satisfies readonly MealSlot[];

/** How the meals module words a meal it could not check for allergies ("…so we can’t check it for Sam’s allergies"). */
const UNCHECKED = /not checked|only the name was checked|can[’']t check it for/i;

/** What is known about a meal's ingredients, in words Ember can repeat. Never "safe". */
const ALLERGY_WORDS = {
  verified: 'A grown-up checked the ingredient labels — still check before serving',
  listed: 'Ingredients read from the recipe; labels not checked — check before serving',
  unknown: 'Ingredients not known — check before serving',
} as const;
/** Ember's standing rule for food and allergies, sent with meal data. */
const NEVER_SAFE = 'Never tell anyone a meal is safe or allergy-free: say what is known (allergen found, labels checked by a grown-up, or ingredients not known) and to check the labels before serving.';

/**
 * Warnings only about people who agreed to share; the allergy check only when everyone eating agreed; a note only
 * when the whole family agreed, as nobody can tell whom it is about ("no nuts for Sam").
 */
function mealLite(m: PlannedMeal, names: Map<ID, string>, dietary: Dietary): Record<string, unknown> {
  const warnings = m.warnings.filter((w) => dietary.has(w.memberId));
  return {
    date: m.date,
    day: shortDate(m.date),
    slot: m.slot,
    meal: oneLine(m.title, 100),
    ...(m.cookId ? { cook: whoIs(names, m.cookId) } : {}),
    ...(m.eaterIds.length ? { for: m.eaterIds.map((id) => names.get(id) ?? 'someone') } : m.unassigned ? { for: 'nobody yet — the person it was for has left; a grown-up can choose who is eating' } : {}),
    ...(m.recipe?.totalMinutes ? { minutes: m.recipe.totalMinutes } : {}),
    ...(m.estimatedCost !== null ? { roughCost: gbp(m.estimatedCost) } : {}),
    ...(m.note && dietary.everyone ? { note: oneLine(m.note, 100) } : {}),
    ...(warnings.length ? { warnings: warnings.map((w) => oneLine(w.message, 120)) } : {}),
    ...(m.safetyNote && m.allergyInfo && dietary.covers(m.unassigned ? [] : m.eaterIds) ? { allergyCheck: ALLERGY_WORDS[m.allergyInfo] } : {}),
  };
}

function foodLite(i: Pick<InventoryItem, 'name' | 'place' | 'quantity' | 'unit' | 'dateKind' | 'expiresOn' | 'daysLeft' | 'state'> & { spot?: string }): Record<string, unknown> {
  return {
    item: oneLine(i.name, 60),
    where: i.spot ? `${i.place} (${oneLine(i.spot, 30)})` : i.place,
    ...(i.quantity !== null ? { amount: `${i.quantity}${i.unit ? ` ${i.unit}` : ''}` } : {}),
    ...(i.expiresOn ? { [i.dateKind === 'best-before' ? 'bestBefore' : 'useBy']: i.expiresOn, daysLeft: i.daysLeft } : {}),
    state: i.state,
  };
}

const requestLite = (r: MealRequest, names: Map<ID, string>, dietary: Dietary) => ({
  meal: oneLine(r.title, 100),
  askedBy: whoIs(names, r.memberId) ?? 'someone',
  ...(r.note && dietary.everyone ? { note: oneLine(r.note, 100) } : {}),
});

/** Dislikes Ember may see: all of them for someone who agreed to share, else only the ones that are plainly not health notes. */
const dislikesFor = (dislikes: string[], shared: boolean): string[] => (shared ? dislikes : dislikes.filter(plainDislike)).slice(0, 12);

/** Why a meal was not planned, when the real reason would say who has an allergy or a diet. */
const LEFT_OUT_NOT_SHARED = 'Left out by Homewick’s own allergy and diet check. The reason is shown on the Meals page; you are not told it.';

/** What Ember is told about the people whose allergies and diets it is not given. Nothing when everyone agreed. */
const notShared = (dietary: Dietary): Record<string, string> => (dietary.everyone ? {} : { dietaryNeeds: dietary.any ? dietaryPartlyShared(dietary.names) : DIETARY_NOT_SHARED });
/** The standing rule sent with meal data: the allergy rule when some allergies are shared, and what is not shared. */
const dietaryRule = (dietary: Dietary): Record<string, string> => ({ ...(dietary.any ? { allergyRule: NEVER_SAFE } : {}), ...notShared(dietary) });

const recipes = (ctx: ToolContext): Promise<RecipeSummary[]> =>
  memo(ctx, 'meals.recipes', async () => arr(need(await call<RecipeSummary[]>(ctx, 'GET', '/api/meals/recipes'), 'meals')));

/* ─────────────────────────────────── Trips ─────────────────────────────────── */

/** The trip someone means: by name (or place), else the one happening now or coming next. */
async function findTrip(ctx: ToolContext, ref: string | undefined): Promise<TripSummary> {
  const all = async () => arr(need(await call<TripSummary[]>(ctx, 'GET', '/api/trips'), 'trips'));
  if (ref && ref.trim()) {
    return pickByAny(await all(), ref, [(t) => t.name, (t) => t.destination || t.name, (t) => t.country || t.name], 'trip');
  }
  const next = need(await call<TripNextView>(ctx, 'GET', '/api/trips/next'), 'trips');
  if (next?.trip) return next.trip;
  const open = (await all()).filter((t) => t.phase !== 'past');
  if (open.length === 1) return open[0];
  if (open.length === 0) throw new ToolError('There are no trips in Homewick yet (or they have all been and gone).');
  throw new ToolError(`No trip has dates yet. Trips in Homewick: ${open.map((t) => t.name).join(', ')}. Ask which one.`);
}

function tripCountdown(t: TripSummary): string {
  if (t.phase === 'now') return t.dayNumber ? `Happening now — day ${t.dayNumber}` : 'Happening now';
  if (t.phase === 'past') return 'Been and gone';
  if (t.daysUntil === null) return 'No dates yet';
  return t.daysUntil === 0 ? 'Starts today' : t.daysUntil === 1 ? 'Starts tomorrow (1 sleep)' : `${t.daysUntil} sleeps to go`;
}

/* ───────────────────────────────── Occasions ───────────────────────────────── */

const WANT = { 1: 'would be nice', 2: 'would love it', 3: 'top of the list' } as const;

const occasions = (ctx: ToolContext): Promise<OccasionView[]> =>
  memo(ctx, 'occasions.all', async () => arr(need(await call<OccasionView[]>(ctx, 'GET', '/api/occasions', { query: { includePast: 1 } }), 'occasions')));

const people = (ctx: ToolContext): Promise<OccasionPerson[]> =>
  memo(ctx, 'occasions.people', async () => arr(need(await call<OccasionPerson[]>(ctx, 'GET', '/api/occasions/people'), 'occasions')));

interface Recipient {
  id: string;
  name: string;
  recipient: GiftRecipient;
}

/** Someone presents are bought for: a family member, or a person the family has added (Grandma, a teacher). */
async function resolveRecipient(ctx: ToolContext, ref: string): Promise<Recipient> {
  const family: Recipient[] = members(ctx).map((m) => ({ id: m.id, name: m.name, recipient: { type: 'member', id: m.id } }));
  if (isMe(ref)) {
    const me = family.find((f) => f.id === ctx.memberId);
    if (me) return me;
  }
  const others: Recipient[] = (await people(ctx)).map((p) => ({ id: p.id, name: p.name, recipient: { type: 'person', id: p.id } }));
  return pick([...family, ...others], ref, (c) => c.name, 'person to buy for');
}

async function recipientNames(ctx: ToolContext): Promise<(r: GiftRecipient) => string> {
  const family = memberNames(ctx);
  const others = new Map((await people(ctx)).map((p) => [p.id, p.name]));
  return (r) => (r.type === 'member' ? family.get(r.id) : others.get(r.id)) ?? 'someone';
}

/* ──────────────────────────────── Our home ─────────────────────────────────── */

function jobLite(ctx: ToolContext, j: HouseJob): Record<string, unknown> {
  return {
    job: oneLine(j.title, 80),
    ...(j.nextDue ? dated(ctx, j.nextDue) : { when: 'no date set' }),
    status: j.status,
    ...(j.lastDone ? { lastDone: j.lastDone } : {}),
    ...(j.intervalMonths ? { every: j.intervalMonths === 12 ? 'year' : plural(j.intervalMonths, 'month') } : { oneOff: true }),
    ...(j.typicalCost !== null ? { usualCost: gbp(j.typicalCost) } : {}),
    doneBy: j.doneBy === 'us' ? 'the family' : (j.contactName ?? 'a tradesperson'),
  };
}

const meterLabel = (m: HouseMeter): string => `${capitalise(m.kind)}${m.name ? ` (${m.name})` : ''}`;

function mortgageLite(ctx: ToolContext, p: HouseMortgageView): Record<string, unknown> {
  return {
    name: oneLine(p.name || p.lender || 'Mortgage', 60),
    ...(p.lender ? { lender: oneLine(p.lender, 60) } : {}),
    // The lender's figure (from a statement) and Homewick's own estimate are never mixed up.
    ...(p.balance !== null ? { lendersBalance: gbp(p.balance), ...(p.balanceDate ? { lendersBalanceAsOf: p.balanceDate } : {}) } : {}),
    ...(p.estimatedBalance != null
      ? { homewickEstimate: gbp(p.estimatedBalance), ...(p.estimatedBalanceDate ? { estimateAsOf: p.estimatedBalanceDate } : {}), estimateNote: "Homewick's estimate, not the lender's figure." }
      : {}),
    ...(p.interestRate !== null ? { rate: `${p.interestRate}% ${p.rateType}` } : {}),
    ...(p.fixedEnds ? { dealEnds: p.fixedEnds, dealEndsDay: shortDate(p.fixedEnds), dealEndsWhen: whenDue(daysBetween(ctx.today, p.fixedEnds)), stage: p.fixStage } : {}),
    ...(p.monthlyPayment !== null ? { monthlyPayment: gbp(p.monthlyPayment) } : {}),
    ...(p.termEnds ? { termEnds: p.termEnds } : {}),
    ...(p.allowance.remaining !== null ? { overpaymentAllowanceLeft: gbp(p.allowance.remaining), allowanceYearEnds: p.allowance.yearEnd } : {}),
    ...(p.allowance.warning ? { allowanceWarning: oneLine(p.allowance.warning, 200) } : {}),
  };
}

/* ───────────────────────────────── Vehicles ────────────────────────────────── */

const KEY_DATE_WORDS = { mot: 'MOT', tax: 'road tax', insurance: 'insurance', service: 'service' } as const;

function batteryLite(ctx: ToolContext, b: VehicleBatteryStatus): Record<string, unknown> {
  return {
    percent: b.percent,
    ...(b.rangeMiles !== null ? { rangeMiles: Math.round(b.rangeMiles), ...(b.rangeEstimated ? { rangeIsAnEstimate: true } : {}) } : {}),
    charging: b.charging,
    from: b.source === 'home-assistant' ? 'the car, live' : b.source === 'manual' ? 'typed in by hand' : 'not known',
    ...(b.updatedAt ? { asOf: isoLocal(ctx.tz, b.updatedAt) } : {}),
    ...(b.stale ? { stale: 'This level was typed in a while ago and may be out of date.' } : {}),
  };
}

function chargePlanLite(ctx: ToolContext, p: ChargePlan): Record<string, unknown> {
  return {
    headline: oneLine(p.headline, 200),
    ...(p.detail ? { detail: oneLine(p.detail, 240) } : {}),
    basedOn: p.status,
    ...(p.currentPercent !== null ? { from: `${p.currentPercent}%` } : {}),
    to: `${p.targetPercent}%`,
    ...(p.window ? { cheapestWindow: `${p.window.startLabel}–${p.window.endLabel}`, cost: gbp(p.window.cost), averagePencePerKwh: Math.round(p.window.averageRate * 10) / 10 } : {}),
    ...(p.costNow !== null ? { costIfStartedNow: gbp(p.costNow) } : {}),
    ...(p.saving ? { saving: gbp(p.saving) } : {}),
    ...(p.readyBy ? { readyBy: isoLocal(ctx.tz, p.readyBy) } : {}),
    ...(p.energyKwh ? { energyKwh: Math.round(p.energyKwh * 10) / 10, hours: Math.round(p.hours * 10) / 10 } : {}),
    ...(p.finishesLate ? { warning: 'It cannot finish by the ready-by time even starting now.' } : {}),
    ...(p.pricesEstimated ? { note: 'Some of the prices are stand-ins until the real ones are published.' } : {}),
    // Charging advice is only as good as the battery level: say when it is old or missing.
    ...(p.readingNote ? { batteryReading: oneLine(p.readingNote, 200) } : {}),
  };
}

/** Which parts of a car's battery status came from Home Assistant and, with Ember's smart home switch off, stay at home. */
function keptReadings(ctx: ToolContext, b: VehicleBatteryStatus | null) {
  const closed = !areaOpen(ctx, 'smarthome') && b !== null;
  const level = closed && b.source === 'home-assistant';
  // 'ok' says Home Assistant gave a level or a charging state: with a level from elsewhere, it was the charging state.
  const charging = closed && b.homeAssistant === 'ok';
  // A range that was not worked out here was read from the car.
  const range = closed && b.rangeMiles !== null && !b.rangeEstimated;
  return { level, charging, range, any: level || charging || range };
}

const READINGS_KEPT = 'The car’s live readings are not shared with Ember (Smart home is switched off for it). The Vehicles page shows them.';

/** A car's battery and tonight's charging plan, as far as Ember may be told them. */
function powerLite(ctx: ToolContext, battery: VehicleBatteryStatus | null, tonight: ChargePlan | null): { battery?: Record<string, unknown>; chargingTonight?: Record<string, unknown>; liveReadings?: string } {
  const kept = keptReadings(ctx, battery);
  let shown: Record<string, unknown> | undefined;
  if (battery && !kept.level && !(battery.percent === null && kept.any)) {
    shown = batteryLite(ctx, { ...battery, ...(kept.charging ? { charging: 'unknown' as const } : {}), ...(kept.range ? { rangeMiles: null } : {}) });
  }
  return {
    ...(shown ? { battery: shown } : {}),
    ...(tonight && !kept.level ? { chargingTonight: planWithout(chargePlanLite(ctx, tonight), kept.charging) } : {}),
    ...(kept.any ? { liveReadings: READINGS_KEPT } : {}),
  };
}

/** A plan's headline says whether the car is plugged in or charging. */
function planWithout(plan: Record<string, unknown>, charging: boolean): Record<string, unknown> {
  if (charging) delete plan.headline;
  return plan;
}

/** A car's dates of one kind, the soonest first. */
const firstDue = (detail: VehicleDetail, kind: VehicleKeyDate['kind']): VehicleKeyDate[] =>
  arr(detail.keyDates)
    .filter((d) => d.kind === kind)
    .sort((a, b) => (a.effectiveDate ?? '9999').localeCompare(b.effectiveDate ?? '9999'));

const keyDateLite = (ctx: ToolContext, d: VehicleKeyDate) => ({
  what: oneLine(d.title, 60),
  ...(d.effectiveDate ? dated(ctx, d.effectiveDate) : { when: 'no date' }),
  status: d.status,
  // Where the date came from, so Ember does not present a worked-out MOT date as DVLA's.
  ...(d.source === 'dvla' ? { from: 'DVLA' } : d.source === 'calculated' ? { from: 'worked out from first registration — check the V5C or GOV.UK' } : {}),
});

async function vehicles(ctx: ToolContext): Promise<VehicleSummary[]> {
  return arr(need(await call<VehicleSummary[]>(ctx, 'GET', '/api/vehicles/summary'), 'vehicles'));
}

async function findVehicle(ctx: ToolContext, ref: string | undefined): Promise<VehicleSummary> {
  const all = await vehicles(ctx);
  if (all.length === 0) throw new ToolError('No vehicles have been added to Homewick yet.');
  if (ref && ref.trim()) {
    return pickByAny(all, ref, [(v) => v.nickname, (v) => `${v.make} ${v.model}`.trim() || v.nickname, (v) => v.registration || v.nickname], 'vehicle');
  }
  if (all.length === 1) return all[0];
  throw new ToolError(`Which vehicle? ${all.map((v) => v.nickname).join(', ')}. Ask rather than guess.`);
}

/* ──────────────────────────────── Smart home ───────────────────────────────── */

/** What a Home Assistant identifier looks like ("light.kitchen"). Ember only ever uses the family's own names. */
const HA_IDENTIFIER = /^[a-z_]+\.[a-z0-9_]+$/;

function familyName(ref: string, what: string): string {
  const value = ref.trim();
  if (HA_IDENTIFIER.test(value)) {
    throw new ToolError(`Use the ${what}'s name as the family sees it in Homewick (for example "Hallway light"), not a Home Assistant identifier.`);
  }
  return value;
}

/** The dashboard as the person asking sees it. Read fresh every time: things change the moment they are controlled. */
async function smartHome(ctx: ToolContext): Promise<SmartHomeView> {
  return need(await call<SmartHomeView>(ctx, 'GET', '/api/smarthome'), 'the smart home');
}

function requireWorkingHome(view: SmartHomeView): void {
  if (!view?.status?.configured) throw new ToolError('The smart home is not set up yet. An admin can connect Home Assistant under Smart home in Homewick.');
  if (!view.status.setupDone) throw new ToolError('The smart home has been connected but an admin has not finished choosing what Homewick may show and control.');
  if (!view.status.connected) throw new ToolError(view.status.problem || 'Home Assistant is not answering at the moment, so nothing can be changed.');
}

const roomName = (view: SmartHomeView, roomId: ID | null): string | undefined => (roomId ? view.rooms.find((r) => r.id === roomId)?.name : undefined);

/* ─────────────────────────────────── Tools ─────────────────────────────────── */

const TRIP_REF: JsonSchema = { type: 'string', description: 'The trip, by name or place (e.g. "Portugal"). Leave out for the trip happening now or coming next.', maxLength: 80 };
const VEHICLE_REF: JsonSchema = { type: 'string', description: 'The vehicle, by nickname, make and model, or registration. Leave out when the family has only one.', maxLength: 80 };
const PET_REF: JsonSchema = { type: 'string', description: "The pet's name. Leave out when the family has only one pet.", maxLength: 60 };

export const HOUSEHOLD_TOOLS: ToolDef[] = [
  /* ───────────── Whole household ───────────── */
  {
    name: 'get_coming_up',
    label: "Looking at what's coming up…",
    description:
      "Everything dated that is coming up across the household between two days (default: the next two weeks): birthdays and other occasions, vet appointments and vaccinations, trips, MOT, tax and insurance dates, home maintenance, warranties running out, bills and more — already filtered for the person asking. Calendar events are not included: use get_events for those. A good first call for \"what's coming up?\" or \"anything I should know about this month?\".",
    schema: {
      type: 'object',
      properties: { from: { ...DAY, description: 'First day (YYYY-MM-DD). Default: today.' }, to: { ...DAY, description: 'Last day (YYYY-MM-DD). Default: two weeks after from.' } },
      additionalProperties: false,
    },
    async run(input: { from?: string; to?: string }, ctx) {
      const from = input.from ? requireDate(input.from, 'from') : ctx.today;
      const to = input.to ? requireDate(input.to, 'to') : addDays(from, 14);
      if (to < from) throw new ToolError('"to" must be the same day as "from" or later');
      if (daysBetween(from, to) > 400) throw new ToolError('That range is too long — ask for at most about a year at a time');
      // Areas Ember's switches close for this person are left out before the same bill from two areas becomes one line.
      const policy = ctx.policy;
      const without = policy ? MODULE_KEYS.filter((m) => !AREA_GROUPS[m] || !groupOpen(AREA_GROUPS[m], policy)).join(',') : '';
      const items = arr(need(await call<AgendaItem[]>(ctx, 'GET', '/api/agenda', { query: { from, to, without } }), 'the household agenda')).filter(
        (i) =>
          // Past occasions are not "coming up": only birthdays from today on are listed.
          !(i.module === 'occasions' && i.date < ctx.today) && !(i.module === 'house' && MORTGAGE_LINE.test(i.id) && !areaOpen(ctx, 'money')),
      );
      const names = memberNames(ctx);
      const LIMIT = 60;
      return {
        data: {
          from,
          to,
          count: items.length,
          items: items.slice(0, LIMIT).map((i) => ({
            ...dated(ctx, i.date),
            ...(i.endDate && i.endDate !== i.date ? { until: i.endDate } : {}),
            ...(i.time ? { time: i.time } : {}),
            what: oneLine(i.title, 120),
            // "Turning 9" beside the day would add up to a date of birth: left out (minimise.ts).
            ...(i.detail && !TURNING.test(i.detail) ? { detail: oneLine(i.module === 'trips' ? withoutReference(i.detail) : i.detail, 120) } : {}),
            area: AREA_LABELS[i.module as ModuleKey] ?? i.module,
            ...(i.memberIds.length ? { who: i.memberIds.map((id) => names.get(id) ?? 'someone') } : {}),
          })),
          ...(items.length > LIMIT ? { note: `Showing the first ${LIMIT}; ask for a shorter range to see the rest.` } : {}),
        },
      };
    },
  },

  /* ───────────── Meals ───────────── */
  {
    name: 'get_meals',
    area: 'meals',
    label: 'Checking the meal plan…',
    description:
      'The family meal plan and food. view "week" (default): every planned meal for a week with who is cooking, any allergy or diet warnings, the estimated cost against the food budget, days with no dinner planned and the meals people have asked for. view "today": tonight\'s dinner, who is cooking, what to take out of the freezer, food that must be used in the next few days, and tomorrow\'s dinner. view "use_it_up": food in the fridge, freezer and cupboard that needs eating soon, and the family\'s recipes that would use it.',
    schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['week', 'today', 'use_it_up'], description: 'Which view; default "week".' },
        weekStart: { ...DAY, description: 'For view "week": the first day of the week to show (YYYY-MM-DD). Default: the start of this week.' },
      },
      additionalProperties: false,
    },
    async run(input: { view?: 'week' | 'today' | 'use_it_up'; weekStart?: string }, ctx) {
      const names = memberNames(ctx);
      const dietary = dietaryOf(ctx);
      if (input.view === 'today') {
        const t = need(await call<MealsToday>(ctx, 'GET', '/api/meals/today'), 'meals');
        return {
          data: {
            ...dietaryRule(dietary),
            date: t.date,
            tonight: t.tonight ? mealLite(t.tonight, names, dietary) : 'Nothing planned for tonight',
            ...(t.cook ? { cook: t.cook.name } : {}),
            ...(arr(t.meals).length > 1 ? { allToday: t.meals.map((m) => mealLite(m, names, dietary)) } : {}),
            ...(arr(t.defrost).length ? { takeOutOfTheFreezer: t.defrost.map((d) => oneLine(d.name, 60)) } : {}),
            ...(arr(t.expiringSoon).length ? { useSoon: t.expiringSoon.slice(0, 12).map(foodLite) } : {}),
            tomorrow: t.tomorrow ? oneLine(t.tomorrow.title, 100) : 'Nothing planned for tomorrow',
            ...(t.openRequests ? { mealsAskedFor: t.openRequests } : {}),
          },
        };
      }
      if (input.view === 'use_it_up') {
        const u = need(await call<UseItUp>(ctx, 'GET', '/api/meals/use-it-up'), 'meals');
        const items = arr(u.items);
        return {
          data: {
            ...notShared(dietary),
            needsUsing: items.slice(0, 25).map(foodLite),
            ...(items.length === 0 ? { note: 'Nothing in the house needs using up soon.' } : {}),
            recipesThatUseIt: arr(u.recipes)
              .slice(0, 8)
              .map((r) => ({
                recipe: oneLine(r.recipe.title, 100),
                uses: r.uses.slice(0, 6),
                ...(r.recipe.totalMinutes ? { minutes: r.recipe.totalMinutes } : {}),
                ...(r.warnings.some((w) => dietary.has(w.memberId)) ? { warnings: r.warnings.filter((w) => dietary.has(w.memberId)).map((w) => oneLine(w.message, 120)) } : {}),
              })),
          },
        };
      }
      const weekStart = input.weekStart ? requireDate(input.weekStart, 'weekStart') : weekStartOf(ctx, ctx.today);
      const w = need(await call<MealWeek>(ctx, 'GET', '/api/meals/week', { query: { weekStart } }), 'meals');
      const meals = arr(w.meals);
      const dinners = new Set(meals.filter((m) => m.slot === 'dinner').map((m) => m.date));
      const noDinner = Array.from({ length: 7 }, (_v, i) => addDays(w.weekStart, i)).filter((d) => d >= ctx.today && !dinners.has(d));
      return {
        data: {
          ...dietaryRule(dietary),
          weekStart: w.weekStart,
          weekEnd: w.weekEnd,
          today: ctx.today,
          meals: meals.slice(0, 30).map((m) => mealLite(m, names, dietary)),
          ...(noDinner.length ? { noDinnerPlanned: noDinner.map(shortDate) } : {}),
          ...(w.cost?.plannedMeals
            ? {
                cost: {
                  estimated: gbp(w.cost.estimated),
                  ...(w.cost.knownMeals < w.cost.plannedMeals ? { covers: `${w.cost.knownMeals} of ${w.cost.plannedMeals} meals` } : {}),
                  ...(w.cost.weeklyBudget !== null ? { weeklyBudget: gbp(w.cost.weeklyBudget) } : {}),
                  ...(w.cost.remaining !== null ? { leftInBudget: gbp(w.cost.remaining) } : {}),
                  ...(w.cost.rough ? { rough: true } : {}),
                },
              }
            : {}),
          ...(arr(w.requests).length ? { askedFor: w.requests.slice(0, 15).map((r) => requestLite(r, names, dietary)) } : {}),
        },
      };
    },
  },
  {
    name: 'get_meal_planning_context',
    area: 'meals',
    adultOnly: true,
    label: 'Gathering what I need to plan meals…',
    description:
      "Everything needed to choose a week of meals yourself: who eats (with each person's allergies, diets and dislikes), the family's saved recipes (time, cost per serving, when last cooked, favourites, what each contains and who it does not suit), food that needs using up, what was eaten recently, what is already planned, which evenings are busy, the weekly food budget and the meals people have asked for. Call this before plan_meals when you are choosing the meals rather than using the built-in planner. Only ever choose from the recipes listed here, and never pick one marked as not suiting someone who will be eating.",
    schema: {
      type: 'object',
      properties: { weekStart: { ...DAY, description: 'The first day of the week being planned (YYYY-MM-DD). Default: the start of this week.' } },
      additionalProperties: false,
    },
    async run(input: { weekStart?: string }, ctx) {
      const weekStart = input.weekStart ? requireDate(input.weekStart, 'weekStart') : weekStartOf(ctx, ctx.today);
      const c = need(await call<PlanningContext>(ctx, 'GET', '/api/meals/planning-context', { query: { weekStart } }), 'meal planning');
      const eaterNames = new Map(arr(c.eaters).map((e) => [e.id, e.name]));
      const titles = new Map(arr(c.recipes).map((r) => [r.id, r.title]));
      const dietary = dietaryOf(ctx);
      // A recipe that does not suit someone who has not agreed to share is not offered at all, so nothing says whom.
      const offered = arr(c.recipes).filter((r) => r.unsuitableFor.every((id) => dietary.has(id)));
      // Recipes that suit everyone first, favourites before the rest: if the list is long, the tail matters least.
      const sorted = [...offered].sort(
        (a, b) => a.unsuitableFor.length - b.unsuitableFor.length || Number(b.favourite || b.favouriteOf.length > 0) - Number(a.favourite || a.favouriteOf.length > 0) || a.title.localeCompare(b.title),
      );
      const LIMIT = 45;
      const useFirst = arr(c.inventory).filter((i) => i.state !== 'ok' && i.state !== 'none');
      return {
        data: {
          ...dietaryRule(dietary),
          weekStart: c.weekStart,
          weekEnd: c.weekEnd,
          today: c.today,
          mealsToPlan: c.slots,
          ...(c.weeklyBudget !== null ? { weeklyBudget: gbp(c.weeklyBudget) } : {}),
          eaters: arr(c.eaters).map((e) => ({
            name: e.name,
            ...(e.role === 'child' ? { child: true } : {}),
            // Health information: only for someone with their own current yes (consent.ts).
            ...(dietary.has(e.id) && (e.allergies.length || e.otherAllergies.length) ? { allergies: [...e.allergies, ...e.otherAllergies] } : {}),
            ...(dietary.has(e.id) && e.diets.length ? { diets: e.diets } : {}),
            ...(dislikesFor(e.dislikes, dietary.has(e.id)).length ? { dislikes: dislikesFor(e.dislikes, dietary.has(e.id)) } : {}),
            ...(e.favouriteRecipeIds.length ? { favourites: e.favouriteRecipeIds.map((id) => titles.get(id)).filter(Boolean).slice(0, 8) } : {}),
          })),
          recipes: sorted.slice(0, LIMIT).map((r) => ({
            recipe: oneLine(r.title, 80),
            ...(r.totalMinutes ? { minutes: r.totalMinutes } : {}),
            ...(r.costPerServing !== null ? { perServing: gbp(r.costPerServing) } : {}),
            ...(r.lastCooked ? { lastCooked: r.lastCooked } : {}),
            ...(r.favourite || r.favouriteOf.length ? { favourite: true } : {}),
            ...(r.contains.length ? { contains: r.contains } : {}),
            ...(r.allergyInfo === 'verified' ? { labels: 'checked by a grown-up' } : r.allergyInfo === 'unknown' ? { labels: 'ingredients not known' } : {}),
            ingredients: r.ingredients.slice(0, 6),
            ...(r.unsuitableFor.length ? { doesNotSuit: r.unsuitableFor.map((id) => eaterNames.get(id) ?? 'someone') } : {}),
          })),
          ...(sorted.length > LIMIT ? { recipesNote: `Showing ${LIMIT} of ${sorted.length} recipes.` } : {}),
          ...(sorted.length === 0 ? { recipesNote: 'The family has no saved recipes yet — a grown-up can add some (or the starter set) under Meals → Recipes.' } : {}),
          useFirst: useFirst.slice(0, 15).map(foodLite),
          eatenRecently: arr(c.recentMeals)
            .slice(0, 21)
            .map((m) => `${m.date} ${oneLine(m.title, 60)}`),
          alreadyPlanned: arr(c.planned).map((m) => ({ date: m.date, day: shortDate(m.date), slot: m.slot, meal: oneLine(m.title, 80) })),
          evenings: arr(c.evenings).map((e) => ({
            date: e.date,
            weekday: e.weekday,
            ...(e.busy ? { busy: true, ...(calendarOpen(ctx) ? { on: e.events.slice(0, 3).map((ev) => oneLine(ev.title, 50)) } : {}) } : {}),
          })),
          ...(arr(c.requests).length ? { askedFor: c.requests.slice(0, 15).map((r) => requestLite(r, memberNames(ctx), dietary)) } : {}),
        },
      };
    },
  },
  {
    name: 'plan_meals',
    area: 'meals',
    adultOnly: true,
    label: 'Planning the meals…',
    description:
      'Put meals into the family meal plan. Two ways to use it. (1) Leave meals out and Homewick\'s built-in planner fills the week starting at weekStart with the family\'s own recipes (it avoids allergies and diets, uses up food and keeps busy evenings quick). (2) Pass meals to plan exactly those: each is one of the family\'s saved recipes by its title (see get_meal_planning_context), or free text such as "Takeaway" in title. To set or change a single meal, pass that one meal with replace true. Days that already have a meal are left alone unless replace is true. A meal that clashes with an allergy or diet of someone eating it is NEVER planned, and nor is one Homewick cannot check (free text, or a recipe with no ingredients) when someone eating it has an allergy — pass eaters to leave that person out if they will not be eating. Such meals are listed in leftOut with the reason: always tell the person which meals were left out and why.',
    schema: {
      type: 'object',
      properties: {
        weekStart: { ...DAY, description: 'For the built-in planner: the first day of the week to plan (YYYY-MM-DD). Default: the start of this week (days already gone are skipped).' },
        meals: {
          type: 'array',
          maxItems: 21,
          description: 'The meals to plan. Leave out to let the built-in planner choose.',
          items: {
            type: 'object',
            properties: {
              date: DAY,
              slot: { type: 'string', enum: SLOTS, description: 'Which meal of the day; default dinner.' },
              recipe: { type: 'string', description: "One of the family's saved recipes, by its title.", minLength: 1, maxLength: 120 },
              title: { type: 'string', description: 'Free text instead of a recipe: "Takeaway", "Leftovers", "Out at Gran\'s".', minLength: 1, maxLength: 120 },
              cook: { ...MEMBER_REF, description: 'Who is cooking, by name.' },
              eaters: { type: 'array', items: MEMBER_REF, maxItems: 30, description: 'Who is eating, by name. Leave out for everyone.' },
              note: { type: 'string', maxLength: 300 },
            },
            required: ['date'],
            additionalProperties: false,
          },
        },
        replace: { type: 'boolean', description: 'true = overwrite a meal already planned for the same day and slot. Default false (fill the gaps only).' },
      },
      additionalProperties: false,
    },
    // The week the card names is the one planned, however long the card waits. The same goes for the other dates below.
    async pin(input: { weekStart?: string; meals?: unknown[] }, ctx) {
      return input.weekStart || input.meals?.length ? input : { ...input, weekStart: weekStartOf(ctx, ctx.today) };
    },
    async run(
      input: { weekStart?: string; meals?: { date: string; slot?: MealSlot; recipe?: string; title?: string; cook?: string; eaters?: string[]; note?: string }[]; replace?: boolean },
      ctx,
    ) {
      const replace = input.replace === true;
      const dietary = dietaryOf(ctx);
      // The planner's lines name no one Ember can check: passed on only when they say nothing about allergies or diets, or everyone agreed.
      const sayable = (line: string): boolean => dietary.everyone || plainLine(line);
      const reasons = new Map<string, string>();
      let drafts: ProposedMealInput[];
      let plannerNotes: string[] = [];
      let costLine: Record<string, unknown> = {};

      if (input.meals && input.meals.length) {
        const saved = await recipes(ctx);
        // Resolve every name first, so a typo fails before anything is written.
        drafts = input.meals.map((m) => {
          const hasRecipe = Boolean(m.recipe && m.recipe.trim());
          const hasTitle = Boolean(m.title && m.title.trim());
          if (hasRecipe === hasTitle) throw new ToolError('Each meal needs either recipe (one of the family\'s saved recipes, by title) or title (free text such as "Takeaway") — one of them, not both');
          const draft: ProposedMealInput = { date: requireDate(m.date, 'date'), slot: m.slot ?? 'dinner' };
          if (hasRecipe) draft.recipeId = pick(saved, m.recipe as string, (r) => r.title, 'saved recipe').id;
          else draft.title = (m.title as string).trim();
          if (m.cook) draft.cookId = resolveMember(ctx, m.cook).id;
          if (m.eaters?.length) draft.eaterIds = [...new Set(m.eaters.map((ref) => resolveMember(ctx, ref).id))];
          if (m.note) draft.note = m.note.trim();
          return draft;
        });
      } else {
        const weekStart = input.weekStart ? requireDate(input.weekStart, 'weekStart') : weekStartOf(ctx, ctx.today);
        const proposal = need(await call<PlanProposal>(ctx, 'POST', '/api/meals/plan/propose', { body: { weekStart, replace } }), 'meal planning');
        plannerNotes = arr(proposal.notes).filter(sayable).map((n) => oneLine(n, 200));
        drafts = arr(proposal.meals).map((m) => {
          // "…a busy evening — <event>" names what is on.
          if (m.reason && sayable(m.reason) && (calendarOpen(ctx) || !m.reason.includes('busy evening'))) reasons.set(`${m.date}|${m.slot}`, m.reason);
          return { date: m.date, slot: m.slot, servings: m.servings, ...(m.recipeId ? { recipeId: m.recipeId } : { title: m.title }), ...(m.cookId ? { cookId: m.cookId } : {}) };
        });
        costLine = {
          ...(proposal.estimatedCost !== null ? { estimatedWeekCost: gbp(proposal.estimatedCost) } : {}),
          ...(proposal.weeklyBudget !== null ? { weeklyBudget: gbp(proposal.weeklyBudget) } : {}),
        };
        if (drafts.length === 0) {
          return {
            data: {
              ok: false,
              planned: [],
              note: 'Nothing was planned: the planner had nothing to add for that week (the days may already have meals, or there are no saved recipes that suit).',
              ...(plannerNotes.length ? { notes: plannerNotes } : {}),
            },
          };
        }
      }

      // Who was to eat each meal (nobody named: everyone), to tell whether Ember may hear why one was left out.
      const eatersOf = new Map(drafts.map((d) => [`${d.date}|${d.slot ?? 'dinner'}`, d.eaterIds ?? []]));
      const told = (date: string, slot: string): boolean => dietary.covers(eatersOf.get(`${date}|${slot}`) ?? []);
      // Allergy clashes are always skipped by the server and reported back; they are never written.
      const result = need(await call<ApplyPlanResult>(ctx, 'POST', '/api/meals/plan/apply', { body: { meals: drafts, replace, skipAllergyConflicts: true } }), 'meal planning');
      const names = memberNames(ctx);
      const applied: PlannedMeal[] = [];
      const leftOut: Record<string, unknown>[] = arr(result.skipped).map((s) => ({
        date: s.date,
        day: shortDate(s.date),
        slot: s.slot,
        meal: oneLine(s.title, 100),
        why: told(s.date, s.slot) ? oneLine(s.reason, 200) : LEFT_OUT_NOT_SHARED,
        // Free text (or a recipe with no ingredients) cannot be checked, so it is not planned for someone with an allergy.
        ...(told(s.date, s.slot) && UNCHECKED.test(s.reason) ? { note: 'Homewick could not check this one against the allergies, so it was not planned. A grown-up can still add it on the Meals page, where the warning is shown.' } : {}),
      }));
      for (const meal of arr(result.applied)) {
        // Belt and braces: if a meal that clashes with an allergy was written all the same, take it out again.
        const allergy = meal.warnings.find((w) => w.kind === 'allergy');
        if (allergy) {
          await call(ctx, 'DELETE', `/api/meals/plan/${enc(meal.id)}`);
          leftOut.push({ date: meal.date, day: shortDate(meal.date), slot: meal.slot, meal: oneLine(meal.title, 100), why: dietary.has(allergy.memberId) ? oneLine(allergy.message, 200) : LEFT_OUT_NOT_SHARED });
        } else applied.push(meal);
      }
      const dietWarnings = arr(result.warnings).filter((w) => w.kind === 'diet' && applied.some((m) => m.date === w.date && m.slot === w.slot));
      const sharedWarnings = dietWarnings.filter((w) => dietary.has(w.memberId));
      const otherWarnings = dietWarnings.length - sharedWarnings.length;

      const actions: AssistantAction[] = [];
      if (applied.length === 1) {
        const m = applied[0];
        actions.push(link(`Planned ${m.title} for ${shortDate(m.date)}${m.slot === 'dinner' ? '' : ` (${m.slot})`}`, '/meals'));
      } else if (applied.length > 1) {
        const days = applied.map((m) => m.date).sort();
        actions.push(link(`Planned ${plural(applied.length, 'meal')}, ${shortDate(days[0])} – ${shortDate(days[days.length - 1])}`, '/meals'));
      }
      return {
        data: {
          ok: applied.length > 0,
          planned: applied.map((m) => ({
            date: m.date,
            day: shortDate(m.date),
            slot: m.slot,
            meal: oneLine(m.title, 100),
            ...(m.cookId ? { cook: whoIs(names, m.cookId) } : {}),
            ...(reasons.get(`${m.date}|${m.slot}`) ? { why: oneLine(reasons.get(`${m.date}|${m.slot}`) as string, 140) } : {}),
          })),
          ...(leftOut.length ? { leftOut, tell: 'Tell the person which meals were left out and why. Do not say they were planned.' } : {}),
          ...notShared(dietary),
          ...(sharedWarnings.length ? { dietWarnings: sharedWarnings.map((w) => ({ date: w.date, meal: oneLine(w.title, 80), warning: oneLine(w.message, 140) })) } : {}),
          ...(otherWarnings
            ? { checkOnTheMealsPage: `Homewick has ${plural(otherWarnings, sharedWarnings.length ? 'other warning' : 'warning')} about meals it planned. Tell the person to look at the Meals page, where the warnings are shown.` }
            : {}),
          ...(plannerNotes.length ? { notes: plannerNotes } : {}),
          ...costLine,
        },
        actions,
      };
    },
  },
  {
    name: 'add_meal_request',
    area: 'meals',
    label: 'Passing that on…',
    description:
      'Ask for a meal ("I\'d like pizza this week"). Anyone can ask, children included; it goes on the list the grown-ups see when they plan the week. It does not change the plan itself.',
    schema: {
      type: 'object',
      properties: {
        meal: { type: 'string', description: 'What they would like: a saved recipe by its title, or any words ("Pizza", "Something with noodles").', minLength: 1, maxLength: 120 },
        note: { type: 'string', description: 'Anything to add, e.g. "for my birthday tea".', maxLength: 300 },
      },
      required: ['meal'],
      additionalProperties: false,
    },
    async run(input: { meal: string; note?: string }, ctx) {
      const wanted = input.meal.trim();
      // Link it to a saved recipe when the words are exactly its title; otherwise keep the person's own words.
      const lookup = await call<RecipeSummary[]>(ctx, 'GET', '/api/meals/recipes');
      const match = lookup.ok ? arr(lookup.data).find((r) => norm(r.title) === norm(wanted)) : undefined;
      const body = { ...(match ? { recipeId: match.id } : { title: wanted }), ...(input.note ? { note: input.note.trim() } : {}) };
      const created = need(await call<MealRequest>(ctx, 'POST', '/api/meals/requests', { body }), 'meals');
      return {
        data: { ok: true, askedFor: created.title, note: 'The grown-ups will see it when they plan the meals.' },
        actions: [link(`Asked for ${created.title}`, '/meals')],
      };
    },
  },
  {
    name: 'add_meal_shopping',
    area: 'meals',
    label: 'Working out the shopping…',
    description:
      'Work out what needs buying for the meals planned between two days — ingredients added up across the recipes, minus what is already in the house — and add it to a shopping list. With preview true nothing is added: you just get the list to read out. Things already on the list are not added twice.',
    schema: {
      type: 'object',
      properties: {
        from: { ...DAY, description: 'First day of meals to shop for (YYYY-MM-DD).' },
        to: { ...DAY, description: 'Last day of meals to shop for (YYYY-MM-DD), at most a month after from.' },
        list: { type: 'string', description: 'Which list to add to, by name. Default: the shopping list the family uses for meals.', maxLength: 80 },
        preview: { type: 'boolean', description: 'true = only show what would be bought; add nothing.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    async run(input: { from: string; to: string; list?: string; preview?: boolean }, ctx) {
      const from = requireDate(input.from, 'from');
      const to = requireDate(input.to, 'to');
      if (to < from) throw new ToolError('"to" must be the same day as "from" or later');
      const plan = need(await call<ShoppingPlan>(ctx, 'GET', '/api/meals/shopping', { query: { from, to } }), 'meals');
      const lines = arr(plan.sections).flatMap((s) => arr(s.lines).map((line) => ({ ...line, listSection: s.listSection })));
      const toBuy = lines.filter((l) => l.suggested);
      const summary = {
        from,
        to,
        meals: plan.mealCount,
        ...(arr(plan.freeTextMeals).length ? { mealsWithNoRecipe: plan.freeTextMeals.slice(0, 10) } : {}),
        ...(toBuy.length ? { estimatedTotal: gbp(plan.estimatedTotal), ...(plan.rough || plan.unpriced ? { totalIsRough: true } : {}) } : {}),
        ...(lines.some((l) => !l.suggested && l.have)
          ? {
              alreadyInTheHouse: lines
                .filter((l) => !l.suggested && l.have)
                .slice(0, 20)
                .map((l) => l.name),
            }
          : {}),
      };
      if (plan.mealCount === 0) return { data: { ok: false, ...summary, note: 'No meals are planned between those days, so there is nothing to shop for.' } };
      const buyLite = (l: (typeof toBuy)[number]) => ({ item: oneLine(l.name, 60), ...(l.buyText ? { amount: l.buyText } : {}), for: l.usedIn.slice(0, 3) });
      if (input.preview) return { data: { ...summary, toBuy: toBuy.slice(0, 60).map(buyLite), added: 'nothing — this was a preview' } };
      if (toBuy.length === 0) return { data: { ok: true, ...summary, note: 'Nothing needs buying — it is all in the house already (or the meals have no recipes).' } };
      // The area is Meals, but this writes to a list: Ember's Lists switch holds here too.
      if (!areaOpen(ctx, 'lists')) {
        return { data: { ok: false, ...summary, toBuy: toBuy.slice(0, 60).map(buyLite), added: 'nothing', note: 'Lists are not switched on for this person in Ember, so nothing was added. They can add these on the Lists page.' } };
      }

      let listRef = input.list;
      if (!listRef) {
        const settings = await call<MealSettings>(ctx, 'GET', '/api/meals/settings');
        listRef = (settings.ok && settings.data?.shoppingListId) || 'shopping';
      }
      const list = await resolveList(ctx, listRef);
      const full = need(await call<ListWithItems>(ctx, 'GET', `/api/lists/${enc(list.id)}`), 'lists');
      const onList = new Set(
        arr(full.items)
          .filter((i) => !i.done)
          .map((i) => norm(i.text)),
      );
      const added: string[] = [];
      const already: string[] = [];
      const failed: { item: string; why: string }[] = [];
      for (const line of toBuy) {
        if (onList.has(norm(line.name))) {
          already.push(line.name);
          continue;
        }
        const body = { text: line.name, ...(line.buyText ? { quantity: line.buyText.slice(0, 40) } : {}), ...(line.listSection ? { section: line.listSection } : {}) };
        const res = await call<ListItem>(ctx, 'POST', `/api/lists/${enc(list.id)}/items`, { body });
        if (res.ok) added.push(line.name);
        else failed.push({ item: line.name, why: problemOf(res) });
      }
      if (added.length === 0 && failed.length) throw new ToolError(`Nothing was added to ${list.name}: ${failed[0].why}`);
      ctx.cache.delete('lists');
      return {
        data: {
          ok: true,
          ...summary,
          list: list.name,
          added: added.slice(0, 60),
          ...(already.length ? { alreadyOnTheList: already.slice(0, 30) } : {}),
          ...(failed.length ? { failed } : {}),
        },
        actions: added.length ? [link(`Added ${plural(added.length, 'item')} to ${list.name} for ${shortDate(from)} – ${shortDate(to)}`, `/lists/${list.id}`, 'list')] : [],
      };
    },
  },

  /* ───────────── Pets ───────────── */
  {
    name: 'get_pets',
    area: 'pets',
    label: 'Checking on the pets…',
    description:
      "The family's pets: today's care (each meal and whether it has been given, walks and who is down for them, medicines due and whether they have been given) and what is coming up — vet appointments, vaccinations and regular treatments (flea, worming) due in the next few months. Use it for \"has the dog been fed?\", \"whose turn is it to walk Biscuit?\" or \"when is the cat's booster?\".",
    schema: NO_INPUT,
    async run(_input, ctx) {
      const t = need(await call<PetsToday>(ctx, 'GET', '/api/pets/today'), 'pets');
      const pets = arr(t.pets);
      if (pets.length === 0) return { data: { pets: [], note: 'No pets have been added to Homewick yet.' } };
      const names = memberNames(ctx);
      const ahead = addDays(ctx.today, 120);
      const appointments = arr((await call<PetAppointment[]>(ctx, 'GET', '/api/pets/appointments', { query: { from: ctx.today, to: ahead } })).data).filter((a) => !a.done);
      const due: { pet: string; what: string; kind: string; date: IsoDate }[] = [];
      for (const pet of pets.slice(0, 8)) {
        const profile = await call<PetProfile>(ctx, 'GET', `/api/pets/${enc(pet.id)}`);
        if (!profile.ok || !profile.data) continue;
        for (const r of arr(profile.data.records)) {
          if (r.nextDue && !r.superseded && r.nextDue <= ahead) due.push({ pet: pet.name, what: oneLine(r.name, 60), kind: r.kind, date: r.nextDue });
        }
        for (const m of arr(profile.data.medications)) {
          if (m.schedule !== 'daily' && m.status === 'active' && m.nextDue && m.nextDue <= ahead) due.push({ pet: pet.name, what: oneLine(m.name, 60), kind: 'medicine', date: m.nextDue });
        }
      }
      due.sort((a, b) => a.date.localeCompare(b.date));
      return {
        data: {
          today: t.date,
          summary: oneLine(t.summary ?? '', 160),
          pets: pets.map((p) => `${p.name} (${p.species})`),
          meals: arr(t.feeds).map((f) => ({
            pet: f.petName,
            meal: oneLine(f.name, 40),
            time: f.time,
            ...(f.food ? { food: oneLine([f.amount, f.food].filter(Boolean).join(' '), 60) } : {}),
            state: f.state,
            ...(f.state === 'fed' ? { fedBy: whoIs(names, f.fedBy) ?? 'someone (on the wall display)' } : {}),
          })),
          walks: arr(t.walks).map((w) => ({
            pet: w.petName,
            walk: oneLine(w.slotName, 40),
            time: w.time,
            ...(w.walkerId ? { whoseTurn: whoIs(names, w.walkerId) } : {}),
            state: w.state,
            ...(w.walk ? { walkedBy: whoIs(names, w.walk.walkedBy) ?? 'someone', ...(w.walk.minutes ? { minutes: w.walk.minutes } : {}) } : {}),
          })),
          medicines: arr(t.doses).map((d) => ({
            pet: d.petName,
            medicine: oneLine(d.name, 60),
            ...(d.dose ? { dose: oneLine(d.dose, 40) } : {}),
            ...(d.time ? { time: d.time } : {}),
            ...(d.date < t.date ? { dueSince: d.date } : {}),
            state: d.state,
            ...(d.state === 'given' ? { givenBy: whoIs(names, d.givenBy) ?? (d.givenByFormer ? 'a former member' : 'someone'), ...(d.givenAt ? { givenAt: d.givenAt } : {}) } : {}),
          })),
          vetAppointments: appointments.slice(0, 12).map((a) => ({
            pet: a.petName,
            ...dated(ctx, a.date),
            ...(a.time ? { time: a.time } : {}),
            ...(a.reason ? { reason: oneLine(a.reason, 100) } : {}),
            ...(a.vet ? { vet: oneLine(a.vet, 60) } : {}),
          })),
          vaccinationsAndTreatmentsDue: due.slice(0, 15).map((d) => ({ pet: d.pet, what: d.what, kind: d.kind, ...dated(ctx, d.date) })),
        },
      };
    },
  },
  {
    name: 'mark_pet_care',
    area: 'pets',
    label: 'Ticking that off for the pets…',
    description:
      'Record that a pet has been fed, walked or given a medicine today. By default it is credited to the person you are talking to. Without "which", the meal or walk that is due now (or next) is ticked; for medicine, say which one if more than one is due. Children can only tick what the family allows them to for that pet. Homewick refuses a dose that has already been given or that breaks the limits the family set from the vet\'s instructions: pass its answer on as it is, never suggest a dose, an amount or a time yourself, and point them to their vet if they are unsure.',
    schema: {
      type: 'object',
      properties: {
        what: { type: 'string', enum: ['fed', 'walked', 'medicine'], description: 'What was done.' },
        pet: PET_REF,
        which: { type: 'string', description: 'Which meal ("Breakfast"), walk time ("Morning") or medicine ("Flea treatment"), by name.', maxLength: 80 },
        time: { type: 'string', description: 'For a medicine given more than once a day: the time of the dose (HH:mm, as get_pets gives it), only when the person says which dose.', maxLength: 5 },
        member: { ...MEMBER_REF, description: 'Who did it, by name. Defaults to the person you are talking to.' },
        minutes: { type: 'integer', minimum: 1, maximum: 600, description: 'For a walk: how long it was, in minutes.' },
      },
      required: ['what'],
      additionalProperties: false,
    },
    // The card names the dose by its time, and that is the one ticked, however long the card waits.
    async pin(input: PetCareInput, ctx) {
      if (input.what !== 'medicine' || input.time) return input;
      const t = need(await call<PetsToday>(ctx, 'GET', '/api/pets/today'), 'pets');
      const pets = arr(t.pets);
      const pet = input.pet ? pick(pets, input.pet, (p) => p.name, 'pet') : pets.length === 1 ? pets[0] : null;
      if (!pet) return input;
      const open = arr(t.doses).filter((d) => d.petId === pet.id && d.state !== 'given');
      const named = [...new Map(open.map((d) => [d.medicationId, { id: d.medicationId, name: d.name }])).values()];
      if (!input.which && named.length !== 1) return input;
      const medicine = input.which ? pick(named, input.which, (m) => m.name, 'medicine') : named[0];
      const time = dueSlot(open.filter((d) => d.medicationId === medicine.id))?.time;
      // The medicine is named too, so that the card ticks that medicine at that time.
      return time ? { ...input, which: input.which ?? medicine.name, time } : input;
    },
    // The day the card was made, for a dose that is confirmed after midnight.
    async basis(input: PetCareInput, ctx) {
      return input.what === 'medicine' ? { id: '', date: ctx.today } : null;
    },
    async run(input: PetCareInput, ctx) {
      const t = need(await call<PetsToday>(ctx, 'GET', '/api/pets/today'), 'pets');
      const pets = arr(t.pets);
      if (pets.length === 0) throw new ToolError('No pets have been added to Homewick yet.');
      const pet = input.pet ? pick(pets, input.pet, (p) => p.name, 'pet') : pets.length === 1 ? pets[0] : null;
      if (!pet) throw new ToolError(`Which pet? ${pets.map((p) => p.name).join(', ')}. Ask rather than guess.`);
      const doer = input.member ? resolveMember(ctx, input.member) : null;
      const credit = doer && doer.id !== ctx.memberId ? { memberId: doer.id } : {};
      const names = memberNames(ctx);
      const by = doer && doer.id !== ctx.memberId ? ` (by ${doer.name})` : '';

      if (input.what === 'fed') {
        const feeds = arr(t.feeds).filter((f) => f.petId === pet.id);
        if (feeds.length === 0) throw new ToolError(`${pet.name} has no meals set up in Homewick yet.`);
        const open = feeds.filter((f) => f.state !== 'fed');
        const feed: PetFeed | undefined = input.which
          ? pick(
              feeds.map((f) => ({ ...f, id: f.mealId })),
              input.which,
              (f) => f.name,
              `meal for ${pet.name}`,
            )
          : dueSlot(open);
        if (!feed) return { data: { ok: true, note: `${pet.name} has already had every meal for today.` } };
        if (feed.state === 'fed') return { data: { ok: true, note: `${pet.name}'s ${feed.name.toLowerCase()} was already ticked off${feed.fedBy ? ` by ${whoIs(names, feed.fedBy)}` : ''}.` } };
        const done = need(await call<PetFeed>(ctx, 'POST', `/api/pets/meals/${enc(feed.mealId)}/fed`, { body: credit }), 'pets');
        return {
          data: { ok: true, pet: pet.name, meal: feed.name, fedBy: whoIs(names, done?.fedBy) ?? 'you' },
          actions: [link(`Marked ${pet.name}'s ${feed.name.toLowerCase()} as fed${by}`, '/pets', 'chore')],
        };
      }

      if (input.what === 'walked') {
        const slots = arr(t.walks).filter((w) => w.petId === pet.id && w.slotId !== null);
        const open = slots.filter((w) => w.state !== 'walked');
        const slot: PetWalkDue | undefined = input.which
          ? pick(
              slots.map((w) => ({ ...w, id: w.slotId as string })),
              input.which,
              (w) => w.slotName,
              `walk time for ${pet.name}`,
            )
          : dueSlot(open);
        if (slot && slot.state === 'walked') return { data: { ok: true, note: `${pet.name}'s ${slot.slotName.toLowerCase()} walk was already ticked off.` } };
        const body = { slotId: slot ? slot.slotId : null, ...(input.minutes ? { minutes: input.minutes } : {}), ...credit };
        need(await call<PetWalkDue>(ctx, 'POST', `/api/pets/${enc(pet.id)}/walks`, { body }), 'pets');
        const label = slot ? (/walk/i.test(slot.slotName) ? slot.slotName.toLowerCase() : `${slot.slotName.toLowerCase()} walk`) : 'walk';
        return {
          data: { ok: true, pet: pet.name, walk: slot ? slot.slotName : 'an extra walk', ...(input.minutes ? { minutes: input.minutes } : {}) },
          actions: [link(`Marked ${pet.name}'s ${label} as done${by}`, '/pets/walks', 'chore')],
        };
      }

      const open = arr(t.doses).filter((d) => d.petId === pet.id && d.state !== 'given');
      let target: { medicationId: ID; name: string; time: string | null } | null = null;
      if (input.which) {
        const dueNow = [...new Map(open.map((d) => [d.medicationId, { id: d.medicationId, name: d.name }])).values()];
        try {
          const hit = pick(dueNow, input.which, (m) => m.name, `medicine due for ${pet.name}`);
          target = { medicationId: hit.id, name: hit.name, time: dueSlot(open.filter((d) => d.medicationId === hit.id))?.time ?? null };
        } catch (err) {
          // Not due today: it may be an as-needed medicine, or one being given early.
          const profile = need(await call<PetProfile>(ctx, 'GET', `/api/pets/${enc(pet.id)}`), 'pets');
          const active = arr(profile.medications).filter((m) => m.active);
          if (active.length === 0) throw err;
          const med = pick(active, input.which, (m) => m.name, `medicine for ${pet.name}`);
          target = { medicationId: med.id, name: med.name, time: null };
        }
      } else {
        const distinct = [...new Set(open.map((d) => d.name))];
        if (distinct.length === 0) throw new ToolError(`${pet.name} has no medicine due today. If it was an as-needed medicine, say which one.`);
        if (distinct.length > 1) throw new ToolError(`${pet.name} has more than one medicine due: ${distinct.join(', ')}. Ask which one was given.`);
        const dose = dueSlot(open)!;
        target = { medicationId: dose.medicationId, name: dose.name, time: dose.time };
      }
      const times = arr(t.doses).flatMap((d) => (d.medicationId === target.medicationId && d.time ? [d.time] : []));
      if (input.time && times.length && !times.includes(input.time)) throw new ToolError(`${target.name} is given at ${times.join(' and ')}, not at ${input.time}.`);
      const time = input.time ?? target.time;
      // Confirmed on a later day: the dose the card named, or one due by date, is still ticked for the card's day.
      const day = ctx.basis?.date;
      const dated = day && day !== ctx.today && (input.time || (!time && open.some((d) => d.medicationId === target.medicationId)));
      const body = { ...(time ? { time } : {}), ...(dated ? { date: day } : {}), ...credit };
      const med = need(await call<PetMedication>(ctx, 'POST', `/api/pets/medications/${enc(target.medicationId)}/given`, { body }), 'pets');
      return {
        data: {
          ok: true,
          pet: pet.name,
          medicine: target.name,
          ...(med?.dose ? { dose: med.dose } : {}),
          ...(med && med.stock !== null ? { dosesLeftInTheBox: med.stock, ...(med.lowStock ? { runningLow: true } : {}) } : {}),
        },
        actions: [link(`Marked ${pet.name}'s ${target.name} as given${by}`, `/pets/${pet.id}`, 'chore')],
      };
    },
  },

  /* ───────────── Trips ───────────── */
  {
    name: 'get_trip',
    area: 'trips',
    label: 'Looking at the trip…',
    description:
      'A family trip or holiday: where and when, the countdown, who is going, what is still to sort out (balances to pay and cancellation deadlines for grown-ups, passport and document checks, packing left to do), the day-by-day plan, ideas people have added and the packing list. With no trip named, it is the one happening now or coming next.',
    schema: { type: 'object', properties: { trip: TRIP_REF }, additionalProperties: false },
    async run(input: { trip?: string }, ctx) {
      const summary = await findTrip(ctx, input.trip);
      const t = need(await call<TripDetail>(ctx, 'GET', `/api/trips/${enc(summary.id)}`), 'trips');
      const names = memberNames(ctx);
      const toSortOut: string[] = [];
      if (!t.startDate) toSortOut.push('The dates are not decided yet');
      for (const d of arr(t.deadlines).slice(0, 8)) {
        const what = d.kind === 'balance' ? `balance${d.amount !== null ? ` of ${gbp(d.amount)}` : ''} to pay` : 'last day to cancel without losing money';
        toSortOut.push(oneLine(`${d.title}: ${what}${d.date ? ` by ${shortDate(d.date)} (${whenDue(d.daysLeft ?? daysBetween(ctx.today, d.date))})` : ''}`, 160));
      }
      for (const w of arr(t.documentWarnings).slice(0, 8)) toSortOut.push(oneLine(w.detail ? `${w.title} — ${w.detail}` : w.title, 220));
      if (t.bookingCount === 0 && t.status !== 'idea') toSortOut.push('No bookings have been saved yet');
      if (t.packing.total === 0) toSortOut.push('No packing list yet');
      else if (t.packing.packed < t.packing.total) toSortOut.push(`${t.packing.total - t.packing.packed} of ${plural(t.packing.total, 'thing')} still to pack`);
      const days = arr(t.itinerary).filter((d) => d.entries.length);
      const unpacked = arr(t.packing.items).filter((i) => !i.packed);
      return {
        data: {
          trip: t.name,
          ...(t.destination || t.country ? { where: [t.destination, t.country].filter(Boolean).join(', ') } : {}),
          status: t.status,
          ...(t.startDate && t.endDate ? { from: t.startDate, to: t.endDate, dates: `${shortDate(t.startDate)} – ${shortDate(t.endDate)}`, nights: t.nights } : {}),
          countdown: tripCountdown(t),
          whoIsGoing: t.unassigned ? 'No travellers yet' : arr(t.travellerIds).map((id) => names.get(id) ?? 'someone'),
          toSortOut: toSortOut.length ? toSortOut : ['Nothing outstanding that Homewick knows about'],
          plan: days.slice(0, 21).map((d) => ({
            date: d.date,
            day: shortDate(d.date),
            ...(d.dayNumber ? { dayOfTrip: d.dayNumber } : {}),
            entries: d.entries.slice(0, 10).map((e) => oneLine([e.time, e.title, e.detail, e.place].filter(Boolean).join(' · '), 150)),
          })),
          ...(days.length === 0 ? { planNote: 'Nothing is on the day-by-day plan yet.' } : {}),
          ideas: arr(t.ideas)
            .slice(0, 20)
            .map((i) => ({
              idea: oneLine(i.title, 100),
              ...(i.hearts.length ? { wantedBy: i.hearts.map((id) => names.get(id) ?? 'someone') } : {}),
              ...(i.cost !== null ? { roughCost: gbp(i.cost) } : {}),
              ...(i.plannedDate ? { plannedFor: i.plannedDate } : {}),
            })),
          packing: {
            packed: t.packing.packed,
            total: t.packing.total,
            ...(t.packing.mine ? { yours: `${t.packing.mine.packed} of ${t.packing.mine.total} packed` } : {}),
            ...(unpacked.length
              ? { stillToPack: unpacked.slice(0, 25).map((i) => `${oneLine(i.name, 50)}${i.quantity > 1 ? ` ×${i.quantity}` : ''}${i.memberId ? ` (${names.get(i.memberId) ?? 'someone'})` : ''}`) }
              : {}),
          },
        },
      };
    },
  },
  {
    name: 'add_to_trip',
    area: 'trips',
    label: 'Adding that to the trip…',
    description:
      'Add something to a trip: a thing to pack (kind "packing" — on the shared family list unless you say whose list) or an idea for something to do there (kind "idea"). Children can add ideas, and add to their own packing list or the shared one.',
    schema: {
      type: 'object',
      properties: {
        trip: TRIP_REF,
        kind: { type: 'string', enum: ['packing', 'idea'], description: '"packing" = a thing to pack; "idea" = something to do on the trip.' },
        name: { type: 'string', description: 'The thing to pack ("Sun cream") or the idea ("Boat trip to the caves").', minLength: 1, maxLength: 120 },
        for: { ...MEMBER_REF, description: 'Packing only: whose list it goes on, by name (or "me"). Leave out for the shared family list.' },
        quantity: { type: 'integer', minimum: 1, maximum: 99, description: 'Packing only: how many.' },
        notes: { type: 'string', description: 'Idea only: any details.', maxLength: 1000 },
        link: { type: 'string', description: 'Idea only: a web address for it.', maxLength: 500 },
        roughCost: { type: 'number', minimum: 0, maximum: 100000, description: 'Idea only: rough cost in pounds for the whole family.' },
      },
      required: ['kind', 'name'],
      additionalProperties: false,
    },
    async run(input: { trip?: string; kind: 'packing' | 'idea'; name: string; for?: string; quantity?: number; notes?: string; link?: string; roughCost?: number }, ctx) {
      const trip = await findTrip(ctx, input.trip);
      const name = input.name.trim();
      if (input.kind === 'packing') {
        const shared = !input.for || ['everyone', 'all', 'shared', 'family', 'the family'].includes(norm(input.for));
        const owner = shared ? null : resolveMember(ctx, input.for as string);
        const body = { name, memberId: owner ? owner.id : null, ...(input.quantity ? { quantity: input.quantity } : {}) };
        const item = need(await call<TripPackingItem>(ctx, 'POST', `/api/trips/${enc(trip.id)}/packing`, { body }), 'trips');
        const whose = owner ? (owner.id === ctx.memberId ? 'your' : `${owner.name}'s`) : 'the shared';
        return {
          data: { ok: true, trip: trip.name, packing: item?.name ?? name, list: owner ? `${owner.name}'s list` : 'the shared family list' },
          actions: [link(`Added ${item?.name ?? name} to ${whose} packing list for ${trip.name}`, `/trips/${trip.id}/packing`)],
        };
      }
      const body = {
        title: name,
        ...(input.notes ? { notes: input.notes.trim() } : {}),
        ...(input.link ? { url: input.link.trim() } : {}),
        ...(input.roughCost !== undefined ? { cost: input.roughCost } : {}),
      };
      const idea = need(await call<TripIdea>(ctx, 'POST', `/api/trips/${enc(trip.id)}/ideas`, { body }), 'trips');
      return {
        data: { ok: true, trip: trip.name, idea: idea?.title ?? name },
        actions: [link(`Added an idea for ${trip.name}: ${idea?.title ?? name}`, `/trips/${trip.id}/ideas`)],
      };
    },
  },
  {
    name: 'get_trip_budget',
    area: 'trips',
    adultOnly: true,
    label: 'Adding up the trip money…',
    description:
      "The money side of a trip, for grown-ups: the budget, what bookings have committed, what has been spent so far and what is left (overall and by category), how much of the bookings is still to pay and when, what is left per day, and recent spending. With no trip named, it is the one happening now or coming next.",
    schema: { type: 'object', properties: { trip: TRIP_REF }, additionalProperties: false },
    async run(input: { trip?: string }, ctx) {
      const trip = await findTrip(ctx, input.trip);
      const b = need(await call<TripBudgetView>(ctx, 'GET', `/api/trips/${enc(trip.id)}/budget`), 'trip budgets');
      const names = memberNames(ctx);
      return {
        data: {
          trip: trip.name,
          totals: { budget: gbp(b.totals.planned), bookings: gbp(b.totals.committed), spent: gbp(b.totals.spent), left: gbp(b.totals.remaining) },
          bookings: { paid: gbp(b.bookingsPaid), stillToPay: gbp(b.bookingsOwed) },
          paymentsDue: arr(trip.deadlines)
            .filter((d) => d.kind === 'balance')
            .slice(0, 8)
            .map((d) => ({ what: oneLine(d.title, 80), ...(d.amount !== null ? { amount: gbp(d.amount) } : {}), ...(d.date ? dated(ctx, d.date) : { when: 'no date given' }) })),
          byCategory: arr(b.lines)
            .filter((l) => l.planned || l.committed || l.spent)
            .map((l) => ({ category: l.category, budget: gbp(l.planned), bookings: gbp(l.committed), spent: gbp(l.spent), left: gbp(l.remaining) })),
          ...(b.perDay !== null && b.daysLeft ? { leftPerDay: gbp(b.perDay), daysLeft: b.daysLeft } : {}),
          ...(b.spentPerDay !== null ? { spentPerDaySoFar: gbp(b.spentPerDay) } : {}),
          recentSpending: arr(b.spends)
            .slice(0, 8)
            .map((s) => ({
              date: s.date,
              amount: gbp(s.amount),
              category: s.category,
              ...(s.note ? { note: oneLine(s.note, 80) } : {}),
              ...(s.paidBy ? { paidBy: whoIs(names, s.paidBy) } : {}),
            })),
        },
      };
    },
  },

  /* ───────────── Occasions, gifts, wishlists ───────────── */
  {
    name: 'get_occasions',
    area: 'occasions',
    label: 'Checking the occasions…',
    description:
      "Birthdays, anniversaries, Christmas and the family's other occasions that are coming up (default: the next 60 days), soonest first: the date, how long to go, the number of years for an anniversary (never anyone's age), and how the presents are coming along — counting only presents the person asking is allowed to know about (never their own).",
    schema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 1, maximum: 366, description: 'How many days ahead to look (default 60).' } },
      additionalProperties: false,
    },
    async run(input: { days?: number }, ctx) {
      const days = input.days ?? 60;
      const names = memberNames(ctx);
      const soon = (await occasions(ctx)).filter((o) => !o.hidden && o.nextDate !== null && o.daysUntil !== null && o.daysUntil <= days);
      return {
        data: {
          lookingAhead: plural(days, 'day'),
          occasions: soon.slice(0, 30).map((o) => ({
            occasion: oneLine(o.title, 100),
            ...dated(ctx, o.nextDate as IsoDate),
            // An anniversary's "12 years" is fine; a birthday's "Turning 9" beside its day is a date of birth.
            ...(o.yearsLabel && o.kind !== 'birthday' ? { milestone: o.yearsLabel } : {}),
            ...(o.memberIds.length ? { about: o.memberIds.map((id) => names.get(id) ?? 'someone') } : {}),
            ...(o.gifts
              ? {
                  presents: {
                    ideas: o.gifts.total,
                    stillToBuy: o.gifts.toBuy,
                    bought: o.gifts.bought,
                    ...(o.gifts.budget !== null ? { budget: gbp(o.gifts.budget) } : {}),
                    ...(o.gifts.spent !== null && o.gifts.spent > 0 ? { spent: gbp(o.gifts.spent) } : {}),
                    ...(o.gifts.excludesYou ? { note: 'Not counting anything that may be for the person asking.' } : {}),
                  },
                }
              : {}),
          })),
          ...(soon.length === 0 ? { note: `Nothing in the next ${plural(days, 'day')}.` } : {}),
        },
      };
    },
  },
  {
    name: 'get_gift_ideas',
    area: 'occasions',
    label: 'Looking through the gift ideas…',
    description:
      'Gift ideas and wishlists. Give "for" (a family member, or someone the family buys for such as Grandma) and/or "occasion" (by its title, e.g. "Christmas") to see the present ideas for them — what, price, shop, whether it has been bought and by whom — plus, for a family member, their own wishlist. Or give "search" to look a word up across occasions, people, presents, wishlists and the bucket list. Presents are secret from the person they are for: Homewick never shows anyone their own presents, so asking about your own returns only your wishlist. Never guess at or hint about what someone might be getting.',
    schema: {
      type: 'object',
      properties: {
        for: { type: 'string', description: 'Who the presents are for, by name (or "me" to see your own wishlist).', maxLength: 80 },
        occasion: { type: 'string', description: 'The occasion, by its title: "Christmas", "Sam\'s birthday".', maxLength: 120 },
        search: { type: 'string', description: 'A word or two to search for instead.', minLength: 2, maxLength: 80 },
      },
      additionalProperties: false,
    },
    async run(input: { for?: string; occasion?: string; search?: string }, ctx) {
      if (input.search && input.search.trim()) {
        const hits = arr(need(await call<OccasionSearchResult[]>(ctx, 'GET', '/api/occasions/search', { query: { q: input.search.trim() } }), 'occasions'));
        return {
          data: {
            search: input.search.trim(),
            count: hits.length,
            matches: hits.slice(0, 25).map((h) => ({ kind: h.type, title: oneLine(h.title, 100), ...(h.detail ? { detail: oneLine(h.detail, 100) } : {}) })),
          },
        };
      }
      const who = input.for && input.for.trim() ? await resolveRecipient(ctx, input.for) : null;
      const occasion = input.occasion && input.occasion.trim() ? pick(await occasions(ctx), input.occasion, (o) => o.title, 'occasion') : null;
      const query = {
        ...(occasion ? { occasionId: occasion.id } : {}),
        ...(who ? { recipientType: who.recipient.type, recipientId: who.recipient.id } : {}),
      };
      const gifts = arr(need(await call<GiftIdea[]>(ctx, 'GET', '/api/occasions/gifts', { query }), 'gift ideas'));
      const names = memberNames(ctx);
      const nameOf = await recipientNames(ctx);
      const titles = new Map((await occasions(ctx)).map((o) => [o.id, o.title]));
      const forMe = who !== null && who.recipient.type === 'member' && who.recipient.id === ctx.memberId;

      let wishlist: Record<string, unknown>[] | undefined;
      if (who && who.recipient.type === 'member') {
        const res = await call<Wishlist>(ctx, 'GET', `/api/occasions/wishlists/${enc(who.recipient.id)}`);
        if (res.ok && res.data) {
          wishlist = arr(res.data.items)
            .slice(0, 30)
            .map((i) => ({
              wants: oneLine(i.title, 100),
              howMuch: WANT[i.want] ?? WANT[2],
              ...(i.price !== null ? { price: gbp(i.price) } : {}),
              ...(i.link ? { link: i.link } : {}),
              ...(i.notes ? { notes: oneLine(i.notes, 120) } : {}),
              ...(arr(i.claims).length ? { someoneIsGettingIt: i.claims.map((c) => whoIs(names, c.buyerId) ?? 'someone') } : {}),
            }));
        }
      }
      const LIMIT = 40;
      return {
        data: {
          ...(who ? { for: who.name } : {}),
          ...(occasion ? { occasion: occasion.title } : {}),
          ...(forMe
            ? { note: 'Presents for the person asking are kept secret from them — Homewick shows nothing about them here, and you must not guess.' }
            : {
                giftIdeas: gifts.slice(0, LIMIT).map((g) => ({
                  gift: oneLine(g.name, 100),
                  for: nameOf(g.recipient),
                  ...(g.occasionId && titles.get(g.occasionId) ? { occasion: `${titles.get(g.occasionId)}${g.year ? ` ${g.year}` : ''}` } : {}),
                  status: g.status,
                  ...(g.price !== null ? { price: gbp(g.price) } : {}),
                  ...(g.shop ? { shop: oneLine(g.shop, 60) } : {}),
                  ...(g.link ? { link: g.link } : {}),
                  ...(g.buyerId ? { buyer: whoIs(names, g.buyerId) } : {}),
                  ...(g.notes ? { notes: oneLine(g.notes, 140) } : {}),
                  ...(g.hideFromChildren ? { hiddenFromTheChildren: true } : {}),
                  ...(g.hiddenFrom.length ? { alsoHiddenFrom: g.hiddenFrom.map((id) => names.get(id) ?? 'someone') } : {}),
                })),
                ...(gifts.length > LIMIT ? { more: `Showing ${LIMIT} of ${gifts.length}.` } : {}),
              }),
          ...(wishlist ? { [forMe ? 'yourWishlist' : 'theirWishlist']: wishlist } : {}),
        },
      };
    },
  },
  {
    name: 'add_gift_idea',
    area: 'occasions',
    label: 'Noting that gift idea…',
    description:
      'Save a present idea for someone — a family member or a person the family buys for — optionally for a particular occasion. The person it is for can never see it. It can also be hidden from other named people, or from all the children. People cannot add presents for themselves (that is what a wishlist is for).',
    schema: {
      type: 'object',
      properties: {
        for: { type: 'string', description: 'Who it is for, by name.', minLength: 1, maxLength: 80 },
        name: { type: 'string', description: 'What the present is, e.g. "Lego space station".', minLength: 1, maxLength: 120 },
        occasion: { type: 'string', description: 'The occasion it is for, by its title ("Christmas", "Sam\'s birthday"). Leave out for an any-time idea.', maxLength: 120 },
        price: { type: 'number', minimum: 0, maximum: 100000, description: 'Price in pounds, if known.' },
        shop: { type: 'string', maxLength: 80 },
        link: { type: 'string', maxLength: 500 },
        notes: { type: 'string', maxLength: 1000 },
        hideFrom: { type: 'array', items: MEMBER_REF, maxItems: 30, description: 'Other family members who must not see it, by name.' },
        hideFromChildren: { type: 'boolean', description: 'true = hide it from all the children.' },
      },
      required: ['for', 'name'],
      additionalProperties: false,
    },
    async run(
      input: { for: string; name: string; occasion?: string; price?: number; shop?: string; link?: string; notes?: string; hideFrom?: string[]; hideFromChildren?: boolean },
      ctx,
    ) {
      const who = await resolveRecipient(ctx, input.for);
      const occasion = input.occasion && input.occasion.trim() ? pick(await occasions(ctx), input.occasion, (o) => o.title, 'occasion') : null;
      const body: Record<string, unknown> = { recipient: who.recipient, name: input.name.trim() };
      if (occasion) body.occasionId = occasion.id;
      if (input.price !== undefined) body.price = input.price;
      if (input.shop) body.shop = input.shop.trim();
      if (input.link) body.link = input.link.trim();
      if (input.notes) body.notes = input.notes.trim();
      if (input.hideFrom?.length) body.hiddenFrom = [...new Set(input.hideFrom.map((ref) => resolveMember(ctx, ref).id))];
      if (input.hideFromChildren !== undefined) body.hideFromChildren = input.hideFromChildren;
      const gift = need(await call<GiftIdea>(ctx, 'POST', '/api/occasions/gifts', { body }), 'gift ideas');
      const names = memberNames(ctx);
      return {
        data: {
          ok: true,
          gift: gift.name,
          for: who.name,
          ...(occasion ? { occasion: occasion.title } : {}),
          hiddenFrom: [who.name, ...gift.hiddenFrom.map((id) => names.get(id) ?? 'someone'), ...(gift.hideFromChildren ? ['all the children'] : [])],
        },
        actions: [link(`Saved a gift idea for ${who.name}: ${gift.name}`, gift.occasionId ? `/occasions/o/${gift.occasionId}` : '/occasions/gifts')],
      };
    },
  },
  {
    name: 'get_date_night_ideas',
    area: 'occasions',
    adultOnly: true,
    label: 'Looking for a free evening…',
    description:
      "For grown-ups: evenings (and weekend daytimes) in the coming weeks when the people named have nothing in the calendar, each with a few suggestions from the couple's own list of date ideas, and anything on nearby that may be passed on to you. By default it is for all the grown-ups in the household.",
    schema: {
      type: 'object',
      properties: {
        with: { type: 'array', items: MEMBER_REF, maxItems: 10, description: 'Who else it is for, by name (the person asking is always included). Default: all the grown-ups.' },
        days: { type: 'integer', minimum: 1, maximum: 90, description: 'How many days ahead to look (default 28).' },
      },
      additionalProperties: false,
    },
    async run(input: { with?: string[]; days?: number }, ctx) {
      const names = memberNames(ctx);
      const adults = members(ctx).filter((m) => m.role !== 'child');
      const ids = input.with?.length ? [...new Set([ctx.memberId, ...input.with.map((ref) => resolveMember(ctx, ref).id)])] : [...new Set([ctx.memberId, ...adults.map((m) => m.id)])];
      const ideaLite = (i: DateIdea) => ({
        idea: oneLine(i.title, 100),
        where: i.setting === 'home' ? 'at home' : 'going out',
        ...(i.roughCost !== null ? { roughCost: i.roughCost === 0 ? 'free' : gbp(i.roughCost) } : {}),
        ...(i.lastDone ? { lastDone: i.lastDone } : {}),
      });
      if (ids.length < 2) {
        const ideas = arr(need(await call<DateIdea[]>(ctx, 'GET', '/api/occasions/date-ideas'), 'date nights'));
        return { data: { note: 'Finding a free evening needs at least two people — say who it is with. Here are the saved ideas.', ideas: ideas.slice(0, 20).map(ideaLite) } };
      }
      const plan = need(await call<DateNightPlan>(ctx, 'GET', '/api/occasions/date-nights', { query: { memberIds: ids.join(','), days: input.days } }), 'date nights');
      // What is on nearby is Ticketmaster's: only where Ember may look for events, and the listings' terms allow AI use.
      const listings = (!ctx.policy || policyRefusal('find_nearby_events', ctx.policy) === null) && ctx.app.providers.sourceAllowsAi('ticketmaster');
      return {
        data: {
          for: plan.memberIds.map((id) => names.get(id) ?? 'someone'),
          from: plan.from,
          to: plan.to,
          ...(plan.calendarAvailable ? {} : { warning: 'The calendar could not be read, so every evening looks free — check before promising anything.' }),
          freeTimes: arr(plan.slots)
            .slice(0, 8)
            .map((s) => ({
              ...dated(ctx, s.date),
              time: s.kind === 'evening' ? 'evening' : 'daytime',
              start: isoLocal(ctx.tz, s.start),
              end: isoLocal(ctx.tz, s.end),
              ...(s.alsoThatDay.length && calendarOpen(ctx) ? { alsoThatDay: s.alsoThatDay.slice(0, 4).map((x) => oneLine(x, 60)) } : {}),
              suggestions: s.suggestions.filter((x) => x.kind === 'idea' || listings).slice(0, 4).map((x) =>
                x.kind === 'idea'
                  ? ideaLite(x.idea)
                  : { onNearby: oneLine(x.event.title, 100), venue: oneLine(x.event.venue, 60), time: x.event.time, ...(x.event.priceFrom !== null ? { priceFrom: gbp(x.event.priceFrom) } : {}), url: x.event.url },
              ),
            })),
          ...(arr(plan.slots).length === 0 ? { note: 'No free evenings found in that time.' } : {}),
        },
      };
    },
  },
  {
    name: 'get_bucket_list',
    area: 'occasions',
    label: 'Reading the bucket list…',
    description: 'The family bucket list: things everyone wants to do together, most-wanted first, with who suggested each, how many hearts it has and any date or season it is aimed at. Optionally the ones already done.',
    schema: {
      type: 'object',
      properties: { includeDone: { type: 'boolean', description: 'Also list the things already done (default false).' } },
      additionalProperties: false,
    },
    async run(input: { includeDone?: boolean }, ctx) {
      const all = arr(need(await call<BucketListItem[]>(ctx, 'GET', '/api/occasions/bucket'), 'the bucket list'));
      const names = memberNames(ctx);
      const todo = all.filter((b) => !b.doneOn);
      const done = all.filter((b) => b.doneOn);
      return {
        data: {
          toDo: todo.slice(0, 40).map((b) => ({
            what: oneLine(b.title, 100),
            category: b.category,
            hearts: b.votes.length,
            ...(b.votedByMe ? { youWantThis: true } : {}),
            ...(b.suggestedBy ? { suggestedBy: whoIs(names, b.suggestedBy) } : {}),
            ...(b.targetDate ? { aimingFor: b.targetDate } : b.targetSeason ? { aimingFor: `${b.targetSeason}${b.targetYear ? ` ${b.targetYear}` : ''}` } : {}),
            ...(b.notes ? { notes: oneLine(b.notes, 120) } : {}),
          })),
          doneSoFar: done.length,
          ...(input.includeDone ? { done: done.slice(0, 20).map((b) => ({ what: oneLine(b.title, 100), on: b.doneOn, ...(b.doneNotes ? { howItWent: oneLine(b.doneNotes, 120) } : {}) })) } : {}),
          ...(all.length === 0 ? { note: 'The bucket list is empty — anyone can add to it under Occasions → Bucket list.' } : {}),
        },
      };
    },
  },

  /* ───────────── Our home ───────────── */
  {
    name: 'get_home_summary',
    area: 'house',
    adultOnly: true,
    label: 'Checking on the house…',
    description:
      'For grown-ups: what needs attention around the home right now (overdue jobs, warranties running out, the mortgage deal ending, meters to read, contracts ending), the maintenance jobs that are overdue or due soon and the next few after that, the mortgage headline (only while Money is switched on for Ember), and what the bills and upkeep come to.',
    schema: NO_INPUT,
    async run(_input, ctx) {
      const s = need(await call<HouseSummary>(ctx, 'GET', '/api/house/summary'), 'Our home');
      const jobs = arr(need(await call<HouseJob[]>(ctx, 'GET', '/api/house/jobs'), 'Our home')).filter((j) => !j.archived);
      const byDate = (a: HouseJob, b: HouseJob) => (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999');
      const due = jobs.filter((j) => j.status === 'overdue' || j.status === 'soon').sort(byDate);
      const later = jobs.filter((j) => j.status === 'ok').sort(byDate);
      const money = areaOpen(ctx, 'money');
      return {
        data: {
          needsAttention: arr(s.attention)
            .filter((a) => money || a.kind !== 'mortgage')
            .slice(0, 12)
            .map((a) => ({
              what: oneLine(a.title, 100),
              ...(a.detail ? { detail: oneLine(a.detail, 140) } : {}),
              urgency: a.severity,
              ...(a.date ? dated(ctx, a.date) : {}),
            })),
          ...(arr(s.attention).length === 0 ? { allGood: 'Nothing needs attention at the moment.' } : {}),
          maintenance: {
            dueOrOverdue: due.slice(0, 15).map((j) => jobLite(ctx, j)),
            comingLater: later.slice(0, 5).map((j) => jobLite(ctx, j)),
            ...(jobs.some((j) => j.status === 'unscheduled') ? { withNoDate: jobs.filter((j) => j.status === 'unscheduled').map((j) => oneLine(j.title, 60)) } : {}),
          },
          mortgage: !money
            ? 'Not shared with Ember (Money is switched off for it). It is under Our home → Mortgage.'
            : s.mortgage
            ? {
                ...(s.mortgage.lender ? { lender: s.mortgage.lender } : {}),
                ...(s.mortgage.balance !== null ? { balance: gbp(s.mortgage.balance) } : {}),
                ...(s.mortgage.monthlyPayment !== null ? { monthlyPayment: gbp(s.mortgage.monthlyPayment) } : {}),
                ...(s.mortgage.interestRate !== null ? { rate: `${s.mortgage.interestRate}%` } : {}),
                ...(s.mortgage.fixedEnds ? { dealEnds: s.mortgage.fixedEnds, dealEndsWhen: whenDue(s.mortgage.fixDaysLeft ?? daysBetween(ctx.today, s.mortgage.fixedEnds)), stage: s.mortgage.fixStage } : {}),
                ...(s.mortgage.ltv !== null ? { loanToValue: `${s.mortgage.ltv}%` } : {}),
              }
            : 'No mortgage details entered',
          billsPerMonth: gbp(s.monthlyBills),
          typicalMaintenancePerYear: gbp(s.yearlyMaintenance),
          thingsInTheInventory: s.counts.items,
        },
      };
    },
  },
  {
    name: 'mark_home_job_done',
    area: 'house',
    adultOnly: true,
    label: 'Marking that job done…',
    description:
      'For grown-ups: record that a home maintenance job has been done (boiler service, gutters, smoke alarm test…). Homewick keeps the history and moves the job on to its next date. Refer to the job by its title. Pass the cost and who did it when the person tells you.',
    schema: {
      type: 'object',
      properties: {
        job: { type: 'string', description: 'The job, by its title (or enough of it), e.g. "boiler service".', minLength: 1, maxLength: 120 },
        date: { ...DAY, description: 'When it was done (YYYY-MM-DD). Default: today. Not in the future.' },
        cost: { type: 'number', minimum: 0, maximum: 1000000, description: 'What it cost, in pounds.' },
        who: { type: 'string', description: 'Who did it, e.g. "Sam" or "British Gas engineer".', maxLength: 80 },
        notes: { type: 'string', maxLength: 1000 },
      },
      required: ['job'],
      additionalProperties: false,
    },
    async pin(input: { date?: string }, ctx) {
      return input.date ? input : { ...input, date: ctx.today };
    },
    async run(input: { job: string; date?: string; cost?: number; who?: string; notes?: string }, ctx) {
      const jobs = arr(need(await call<HouseJob[]>(ctx, 'GET', '/api/house/jobs'), 'Our home')).filter((j) => !j.archived);
      if (jobs.length === 0) throw new ToolError('There are no maintenance jobs set up yet (Our home → Maintenance).');
      const job = pick(jobs, input.job, (j) => j.title, 'maintenance job');
      const body: Record<string, unknown> = {};
      if (input.date) body.date = requireDate(input.date, 'date');
      if (input.date && input.date > ctx.today) throw new ToolError('date is in the future: record a job once it has been done');
      if (input.cost !== undefined) body.cost = input.cost;
      if (input.who) body.who = input.who.trim();
      if (input.notes) body.notes = input.notes.trim();
      const updated = need(await call<HouseJob>(ctx, 'POST', `/api/house/jobs/${enc(job.id)}/done`, { body }), 'Our home');
      const next = updated.archived || !updated.nextDue ? null : updated.nextDue;
      return {
        data: {
          ok: true,
          job: updated.title,
          doneOn: updated.lastDone ?? body.date ?? ctx.today,
          ...(input.cost !== undefined ? { cost: gbp(input.cost) } : {}),
          ...(next ? { nextDue: next, next: shortDate(next) } : { finished: updated.archived ? 'This was a one-off, so it has been put away.' : 'No next date is set.' }),
        },
        actions: [link(`Marked ${updated.title} as done${next ? ` — next due ${shortDate(next)}` : ''}`, '/house/maintenance', 'chore')],
      };
    },
  },
  {
    name: 'find_home_item',
    area: 'house',
    adultOnly: true,
    label: 'Looking through the inventory…',
    description:
      "For grown-ups: look something up in the home inventory — an appliance, gadget, piece of furniture or tool — to get its make and model, serial number, when and where it was bought, what it cost, whether it is still under warranty and until when, and where the manual is. Search by what it is (\"washing machine\"), brand or model.",
    schema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'What to look for: "dishwasher", "Bosch", a model number…', minLength: 1, maxLength: 80 },
        room: { type: 'string', description: 'Only things in this room, by name.', maxLength: 60 },
      },
      required: ['search'],
      additionalProperties: false,
    },
    async run(input: { search: string; room?: string }, ctx) {
      const inventory = need(await call<HouseInventory>(ctx, 'GET', '/api/house/items'), 'Our home');
      let pool = arr(inventory.items);
      if (input.room && input.room.trim()) {
        const room = norm(input.room);
        pool = pool.filter((i) => i.room !== null && norm(i.room).includes(room));
      }
      const words = norm(input.search)
        .split(' ')
        .filter((w) => w.length > 1 && !['the', 'our', 'my'].includes(w));
      const hay = (i: (typeof pool)[number]) => norm([i.name, i.brand, i.model, i.serialNumber, i.category, i.retailer].join(' '));
      let found = pool.filter((i) => words.every((w) => hay(i).includes(w)));
      if (found.length === 0) found = pool.filter((i) => words.some((w) => hay(i).includes(w)));
      if (found.length === 0) {
        return {
          data: {
            found: 0,
            note: `Nothing in the inventory matches "${oneLine(input.search, 60)}".`,
            ...(pool.length ? { inTheInventory: pool.slice(0, 40).map((i) => oneLine(i.name, 50)) } : { inventory: 'The inventory is empty.' }),
          },
        };
      }
      const LIMIT = 8;
      return {
        data: {
          found: found.length,
          items: found.slice(0, LIMIT).map((i) => ({
            item: oneLine(i.name, 80),
            ...(i.room ? { room: i.room } : {}),
            category: i.category,
            ...(i.brand ? { brand: i.brand } : {}),
            ...(i.model ? { model: i.model } : {}),
            ...(i.serialNumber ? { serialNumber: i.serialNumber } : {}),
            ...(i.purchaseDate ? { bought: i.purchaseDate } : {}),
            ...(i.price !== null ? { price: gbp(i.price) } : {}),
            ...(i.retailer ? { boughtFrom: oneLine(i.retailer, 60) } : {}),
            warranty: i.warrantyEnds
              ? { ends: i.warrantyEnds, day: shortDate(i.warrantyEnds), status: i.warrantyStatus, when: whenDue(i.warrantyDaysLeft ?? daysBetween(ctx.today, i.warrantyEnds)) }
              : 'No warranty date saved',
            ...(i.manualLocation ? { manual: oneLine(i.manualLocation, 120) } : {}),
            ...(i.notes ? { notes: oneLine(i.notes, 160) } : {}),
          })),
          ...(found.length > LIMIT ? { note: `Showing ${LIMIT} of ${found.length}; search for something more specific.` } : {}),
        },
      };
    },
  },
  {
    name: 'log_meter_reading',
    area: 'house',
    adultOnly: true,
    label: 'Writing down the meter reading…',
    description:
      'For grown-ups: record a gas, electricity or water meter reading (several a day is fine). Homewick works out how much has been used since the last one. Read the number back exactly as you recorded it. A reading lower than the one before is refused: check the number with the person, and only if they say the meter was replaced, or that the last reading was wrong, send it again with kind "meter-change" or "correction" (a correction keeps the old reading in the history). If the result says it was already saved, just tell them so.',
    schema: {
      type: 'object',
      properties: {
        meter: { type: 'string', description: 'Which meter: "electricity", "gas" or "water" (add its name if there are two of a kind, e.g. "electricity night rate").', minLength: 1, maxLength: 60 },
        value: { type: 'number', minimum: 0, maximum: 100000000, description: 'The number on the meter.' },
        date: { ...DAY, description: 'When it was read (YYYY-MM-DD). Default: today. Not in the future. For a correction, leave it out to keep the day of the reading being corrected.' },
        time: { type: 'string', minLength: 5, maxLength: 5, description: 'Time it was read, 24-hour HH:MM, if the person said. Default: now (or midday for an earlier day). A correction keeps the time of the reading being corrected.' },
        source: { type: 'string', enum: ['manual', 'photo', 'smart-meter', 'supplier', 'estimate'], description: 'Where the number came from. Default "manual" (read off the meter).' },
        kind: {
          type: 'string',
          enum: ['reading', 'meter-change', 'correction'],
          description: 'Default "reading". "meter-change": a new meter was fitted (the count starts again). "correction": replaces the latest reading, which was wrong. Only when the person says so.',
        },
        newSerial: { type: 'string', maxLength: 40, description: 'With kind "meter-change": the new meter\'s serial number, if given.' },
        note: { type: 'string', maxLength: 200 },
      },
      required: ['meter', 'value'],
      additionalProperties: false,
    },
    // Read today, now: kept with the card, so confirming it later does not move the reading. A correction is left
    // without them: it keeps the day and time of the reading it corrects.
    async pin(input: { date?: string; time?: string; kind?: HouseReadingKind }, ctx) {
      if (input.date || input.kind === 'correction') return input;
      return { ...input, date: ctx.today, time: input.time ?? localTime(ctx.tz, assistantState(ctx.app).now()) };
    },
    async run(
      input: { meter: string; value: number; date?: string; time?: string; source?: HouseReadingSource; kind?: HouseReadingKind; newSerial?: string; note?: string },
      ctx,
    ) {
      const meters = arr(need(await call<HouseMeter[]>(ctx, 'GET', '/api/house/meters'), 'Our home'));
      if (meters.length === 0) throw new ToolError('No meters have been set up yet — a grown-up can add one under Our home → Utilities.');
      const wanted = norm(input.meter);
      const kind = /elec|leccy|power/.test(wanted) ? 'electricity' : /\bgas\b/.test(wanted) ? 'gas' : /water/.test(wanted) ? 'water' : null;
      const sameKind = kind ? meters.filter((m) => m.kind === kind) : [];
      let meter: HouseMeter;
      if (sameKind.length === 1) meter = sameKind[0];
      else if (sameKind.length > 1) {
        const named = sameKind.filter((m) => m.name && wanted.includes(norm(m.name)));
        if (named.length !== 1) throw new ToolError(`There is more than one ${kind} meter: ${sameKind.map(meterLabel).join(', ')}. Ask which one.`);
        meter = named[0];
      } else meter = pick(meters, input.meter, meterLabel, 'meter');

      const date = input.date ? requireDate(input.date, 'date') : undefined;
      if (input.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new ToolError('Give the time as HH:MM, for example 08:30.');
      const body = {
        value: input.value,
        ...(date ? { date } : {}),
        ...(input.time ? { time: input.time } : {}),
        ...(input.source ? { source: input.source } : {}),
        ...(input.kind && input.kind !== 'reading' ? { kind: input.kind } : {}),
        ...(input.kind === 'meter-change' && input.newSerial?.trim() ? { newSerial: input.newSerial.trim() } : {}),
        ...(input.note ? { note: input.note.trim() } : {}),
      };
      // A lower reading comes back as a refusal whose message says what to check; it is passed on as is.
      const updated = need(await call<HouseMeter>(ctx, 'POST', `/api/house/meters/${enc(meter.id)}/readings`, { body }), 'Our home');
      const unit = updated.unit || '';
      const label = meterLabel(updated);
      const shown = `${input.value}${unit ? ` ${unit}` : ''}`;
      if (updated.alreadySaved) {
        return { data: { ok: true, alreadySaved: true, meter: label, reading: shown, note: 'That reading was already saved a moment ago, so it was not added twice.' } };
      }
      // The reading just saved: the newest one with this value.
      const reading =
        arr(updated.readings)
          .filter((r) => r.value === input.value && (!date || r.date === date))
          .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0] ?? updated.latest;
      return {
        data: {
          ok: true,
          meter: label,
          reading: shown,
          date: reading?.date ?? date ?? ctx.today,
          ...(reading?.time ? { time: reading.time } : {}),
          ...(input.kind === 'meter-change' ? { meterChanged: 'Saved as a new meter: usage starts again from this reading.' } : {}),
          ...(input.kind === 'correction' ? { corrected: 'Saved as a correction; the old reading stays in the history, marked as corrected.' } : {}),
          ...(reading && reading.usage !== null && reading.days ? { usedSinceLastReading: `${reading.usage}${unit ? ` ${unit}` : ''} over ${plural(reading.days, 'day')}` } : {}),
        },
        actions: [link(`Logged ${label.toLowerCase()} meter reading: ${shown}`, '/house/utilities?tab=meters')],
      };
    },
  },
  {
    name: 'get_mortgage',
    area: 'house',
    adultOnly: true,
    label: 'Looking at the mortgage…',
    description:
      'For grown-ups: the mortgage — the balance from the lender\'s last statement (with its date) and, separately, Homewick\'s own estimate of today\'s balance (always call it "Homewick\'s estimate", never the lender\'s figure), rate, when the fixed deal ends, monthly payment, loan-to-value and equity, and how much can still be overpaid this year. Optionally a "what if": what the payment could become at a different rate once the deal ends (newRate), and what paying extra each month (extraMonthly) or a lump sum (lumpSum) would save. What-ifs are rough estimates from the figures the family typed in — say so, and suggest checking with the lender or a broker before deciding anything.',
    schema: {
      type: 'object',
      properties: {
        part: { type: 'string', description: 'Which mortgage (or part), by name, when there is more than one.', maxLength: 80 },
        newRate: { type: 'number', minimum: 0, maximum: 30, description: 'What-if: an interest rate in per cent, e.g. 4.5.' },
        extraMonthly: { type: 'number', minimum: 0, maximum: 1000000, description: 'What-if: extra pounds paid every month.' },
        lumpSum: { type: 'number', minimum: 0, maximum: 100000000, description: 'What-if: a one-off overpayment in pounds.' },
      },
      additionalProperties: false,
    },
    async run(input: { part?: string; newRate?: number; extraMonthly?: number; lumpSum?: number }, ctx) {
      const o = need(await call<HouseMortgageOverview>(ctx, 'GET', '/api/house/mortgage'), 'Our home');
      const parts = arr(o.parts);
      if (parts.length === 0) return { data: { available: false, note: 'No mortgage details have been entered yet (Our home → Mortgage).' } };
      const data: Record<string, unknown> = {
        available: true,
        mortgages: parts.map((p) => mortgageLite(ctx, p)),
        totals: {
          ...(o.totals.balance !== null ? { lendersBalance: gbp(o.totals.balance) } : {}),
          ...(o.totals.estimatedBalance != null ? { homewickEstimate: gbp(o.totals.estimatedBalance) } : {}),
          ...(o.totals.monthlyPayment !== null ? { monthlyPayment: gbp(o.totals.monthlyPayment) } : {}),
          ...(o.totals.ltv !== null ? { loanToValue: `${o.totals.ltv}%` } : {}),
          ...(o.totals.equity !== null ? { equity: gbp(o.totals.equity) } : {}),
          ...(o.property.value !== null ? { homeValue: gbp(o.property.value) } : {}),
        },
      };
      const whatIf = input.newRate !== undefined || input.extraMonthly !== undefined || input.lumpSum !== undefined;
      if (whatIf) {
        const nameOf = (p: HouseMortgageView) => p.name || p.lender || 'Mortgage';
        const part = input.part && input.part.trim() ? pick(parts, input.part, nameOf, 'mortgage') : parts.length === 1 ? parts[0] : null;
        if (!part) throw new ToolError(`There is more than one mortgage: ${parts.map(nameOf).join(', ')}. Ask which one the what-if is for.`);
        const est = need(
          await call<HouseMortgageEstimate>(ctx, 'GET', `/api/house/mortgage/parts/${enc(part.id)}/estimate`, { query: { rate: input.newRate, extraMonthly: input.extraMonthly, lumpSum: input.lumpSum } }),
          'Our home',
        );
        if (!est.available) data.whatIf = { available: false, missing: est.missing ?? 'Not enough is known about the mortgage to estimate this.' };
        else {
          const c = est.comparison;
          const p = est.overpayment;
          data.whatIf = {
            for: nameOf(part),
            ...(c
              ? {
                  atNewRate: {
                    rate: `${c.rate}%`,
                    from: c.from,
                    monthlyPayment: gbp(c.payment),
                    ...(c.currentPayment !== null ? { now: gbp(c.currentPayment) } : {}),
                    ...(c.difference !== null ? { change: c.difference === 0 ? 'no change' : `${gbp(Math.abs(c.difference))} ${c.difference > 0 ? 'more' : 'less'} a month` } : {}),
                    balanceThen: gbp(c.balanceThen),
                  },
                }
              : {}),
            ...(p
              ? {
                  payingExtra: {
                    ...(p.extraMonthly ? { extraEachMonth: gbp(p.extraMonthly) } : {}),
                    ...(p.lumpSum ? { lumpSum: gbp(p.lumpSum) } : {}),
                    paidOffSooner: p.monthsSaved >= 12 ? `${Math.floor(p.monthsSaved / 12)} years ${p.monthsSaved % 12} months` : plural(p.monthsSaved, 'month'),
                    interestSaved: gbp(p.interestSaved),
                    ...(p.overAllowanceBy ? { warning: `That is ${gbp(p.overAllowanceBy)} over this year's overpayment allowance, so the lender may charge for it.` } : {}),
                  },
                }
              : {}),
            caveat: "Rough estimates from the figures typed into Homewick. The lender's own numbers will differ a little — check with them or a broker before deciding.",
          };
        }
      }
      return { data };
    },
  },
  {
    name: 'get_emergency_info',
    area: 'house',
    label: 'Finding the emergency details…',
    description:
      "Who to ring and where things are when something goes wrong at home: emergency and useful numbers (gas emergency, power cut, water, the family's own), and where the stopcock, fuse box and gas valve are. Anyone can ask, children included. If someone is in danger, tell them to ring 999 first.",
    schema: NO_INPUT,
    async run(_input, ctx) {
      const e = need(await call<HouseEmergencyInfo>(ctx, 'GET', '/api/house/emergency'), 'the emergency page');
      const numbers = arr(e.numbers).filter((n) => n.number);
      const places = arr(e.places).filter((p) => p.where);
      // Lines the family keeps to grown-ups (alarm codes, spare keys) stay on the page: Ember is only told there are more.
      const kept = [...numbers, ...places].some((x) => x.adultsOnly);
      return {
        data: {
          inDanger: 'Ring 999.',
          // The home's address stays in Homewick: the person reads it from the page this links to.
          address: e.address ? 'Saved in Homewick. It is on the In an emergency page (Our home), which the link under your reply opens: tell the person to read it from there.' : 'Not saved yet',
          numbers: numbers
            .filter((n) => !n.adultsOnly)
            .slice(0, 25)
            .map((n) => ({ who: oneLine(n.label, 60), number: n.number, ...(n.note ? { note: oneLine(n.note, 100) } : {}) })),
          whereThingsAre: places
            .filter((p) => !p.adultsOnly)
            .slice(0, 25)
            .map((p) => ({ what: oneLine(p.label, 60), where: oneLine(p.where, 160) })),
          ...(kept ? { more: 'The page has more for grown-ups only. You are not given it: tell the person to open the In an emergency page, from the link under your reply.' } : {}),
        },
        actions: [link('Open In an emergency', '/house/emergency')],
      };
    },
  },

  {
    name: 'get_moving_plan',
    area: 'house',
    adultOnly: true,
    label: 'Looking at the moving plan…',
    description:
      'For grown-ups, when the family is moving house: moving day, the steps that are late or coming up (solicitor, survey, mortgage offer, exchange, removals, meter readings, council tax…), how far along the plan is, who is still to be told about the new address, and the quotes being compared for each job (removals, conveyancing, broadband, insurance, energy), with the cheapest over the contract and the one chosen. Quotes are only what the family typed in: never suggest prices of your own.',
    schema: NO_INPUT,
    async run(_input, ctx) {
      const state = need(await call<MovingState>(ctx, 'GET', '/api/house/moving'), 'Our home');
      const m = state.move;
      if (!m) return { data: { moving: false, note: 'There is no move under way. A grown-up can start moving house mode under Our home → Moving house.' } };
      const quote = (q: { from: string; termTotal: number; averageMonthly: number | null } | null) =>
        q ? { from: oneLine(q.from || 'unnamed', 60), total: gbp(q.termTotal), ...(q.averageMonthly !== null ? { perMonthOnAverage: gbp(q.averageMonthly) } : {}) } : undefined;
      const todo = arr(m.steps).filter((s) => !s.done);
      // An address is named only when an area Ember may use knows it: Money's payees and the mortgage lender follow
      // the Money switch.
      const mayName = (source: MoveAddressSource): boolean =>
        source.area === 'money' || (source.area === 'house' && source.label === 'Mortgage')
          ? areaOpen(ctx, 'money')
          : source.area !== 'renewals' || areaOpen(ctx, 'renewals');
      return {
        data: {
          moving: true,
          ...(m.status === 'paused' ? { switchedOff: 'Moving house mode is switched off for now: nothing is on the agenda and no reminders go out.' } : {}),
          kind: m.kind,
          ...(m.movingDay ? { movingDay: dated(ctx, m.movingDay) } : { movingDay: 'not set yet' }),
          ...(m.exchangeDate ? { exchange: dated(ctx, m.exchangeDate) } : {}),
          progress: `${m.progress.done} of ${m.progress.total} steps done`,
          late: todo.filter((s) => s.daysLeft !== null && s.daysLeft < 0).slice(0, 10).map((s) => ({ step: oneLine(s.title, 100), ...dated(ctx, s.dueDate!) })),
          comingUp: todo.filter((s) => s.daysLeft !== null && s.daysLeft >= 0).slice(0, 8).map((s) => ({ step: oneLine(s.title, 100), ...dated(ctx, s.dueDate!) })),
          ...(todo.some((s) => !s.dueDate) ? { noDateYet: todo.filter((s) => !s.dueDate).map((s) => oneLine(s.title, 80)) } : {}),
          stillToTellAboutTheAddress: arr(m.addresses)
            .filter((a) => !a.done && !a.skipped && a.sources.some(mayName))
            .slice(0, 30)
            .map((a) => oneLine(a.name, 60)),
          quotes: arr(m.jobs).map((j) => ({
            job: oneLine(j.name, 60),
            quotes: j.quotes,
            comparedOn: j.basis === 'monthly' ? 'average a month over each contract' : 'total price',
            ...(j.cheapest ? { cheapest: quote(j.cheapest) } : {}),
            ...(j.chosen ? { chosen: quote(j.chosen) } : { chosen: 'not chosen yet' }),
          })),
        },
      };
    },
  },

  /* ───────────── Money ───────────── */
  {
    name: 'get_money',
    area: 'money',
    adultOnly: true,
    label: 'Looking at the household money…',
    description:
      'For grown-ups: the household finances as the family has entered them (Homewick never connects to a bank). view "summary" (default): this month — money in, regular costs, logged spending, what is left, savings, what is due in the next 7 and 30 days, and anything needing attention. view "due_soon": every payment due in the next few days with a running total and pay days. view "budget": this month by category — limit, used, left, over or not. view "forecast": the next 12 months — income, costs, dear months and what makes them dear. view "goals": savings goals and whether each is on track.',
    schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['summary', 'due_soon', 'budget', 'forecast', 'goals'], description: 'Which view; default "summary".' },
        days: { type: 'integer', minimum: 1, maximum: 120, description: 'For "due_soon": how many days ahead (default 14).' },
        month: { type: 'string', description: 'For "budget": the month as YYYY-MM. Default: this month.', maxLength: 7 },
      },
      additionalProperties: false,
    },
    async run(input: { view?: 'summary' | 'due_soon' | 'budget' | 'forecast' | 'goals'; days?: number; month?: string }, ctx) {
      if (input.view === 'due_soon') {
        const u = need(await call<MoneyUpcomingPayments>(ctx, 'GET', '/api/money/upcoming', { query: { days: input.days ?? 14 } }), 'Money');
        const items = arr(u.items);
        const LIMIT = 30;
        return {
          data: {
            from: u.from,
            to: u.to,
            total: gbp(u.total),
            payments: items.slice(0, LIMIT).map((p) => ({ ...dated(ctx, p.date), what: oneLine(p.label, 80), amount: gbp(p.amount), ...(p.estimated ? { estimate: true } : {}), from: p.sourceLabel })),
            ...(items.length > LIMIT ? { note: `Showing the first ${LIMIT} of ${items.length}.` } : {}),
            ...(items.length === 0 ? { note: 'Nothing is due in that time.' } : {}),
            ...(arr(u.payDays).length ? { payDays: u.payDays.slice(0, 6).map((p) => ({ date: p.date, day: shortDate(p.date), what: oneLine(p.label, 60), amount: gbp(p.amount) })) } : {}),
            ...(u.undated?.count ? { notShown: `${plural(u.undated.count, 'regular cost')} with no date (about ${gbp(u.undated.monthly)} a month)` } : {}),
          },
        };
      }
      if (input.view === 'budget') {
        if (input.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new ToolError('month must look like 2026-12');
        const b = need(await call<MoneyBudgetMonth>(ctx, 'GET', '/api/money/budget', { query: { month: input.month } }), 'Money');
        return {
          data: {
            month: b.month,
            ...(b.hasBudget ? {} : { note: 'No budget was saved for that month; only logged spending is shown.' }),
            totals: { moneyIn: gbp(b.totals.income), budgeted: gbp(b.totals.budgeted), used: gbp(b.totals.used), ofWhichSpent: gbp(b.totals.spent), leftOver: gbp(b.totals.left) },
            ...(b.isCurrent ? { daysLeftInMonth: b.daysLeft } : {}),
            categories: arr(b.categories)
              .filter((c) => c.limit !== null || c.used > 0)
              .slice(0, 30)
              .map((c) => ({
                category: c.name,
                ...(c.limit !== null ? { limit: gbp(c.limit) } : {}),
                used: gbp(c.used),
                ...(c.spent ? { spent: gbp(c.spent) } : {}),
                ...(c.left !== null ? { left: gbp(c.left) } : {}),
                ...(c.over ? { over: true } : {}),
              })),
          },
        };
      }
      if (input.view === 'forecast') {
        const f = need(await call<MoneyForecast>(ctx, 'GET', '/api/money/forecast', { query: { months: 12 } }), 'Money');
        return {
          data: {
            overTheYear: { moneyIn: gbp(f.totalIncome), costs: gbp(f.totalCosts), everydaySpending: gbp(f.totalEveryday), leftOver: gbp(f.totalNet) },
            averageMonthlyCosts: gbp(f.averageMonthlyCosts),
            ...(f.risesImpact ? { knownPriceRisesAdd: gbp(f.risesImpact) } : {}),
            months: arr(f.months).map((m) => ({
              month: m.month,
              moneyIn: gbp(m.income),
              costs: gbp(m.costs),
              leftOver: gbp(m.net),
              ...(m.expensive ? { dearMonth: true } : {}),
              ...(m.notable.length ? { because: m.notable.slice(0, 3).map((n) => `${oneLine(n.label, 50)} ${gbp(n.amount)}`) } : {}),
            })),
            caveat: 'A forecast from the regular costs and income the family has entered — not a bank statement.',
          },
        };
      }
      if (input.view === 'goals') {
        const goals = arr(need(await call<SavingsGoal[]>(ctx, 'GET', '/api/money/goals'), 'Money'));
        return {
          data: {
            goals: goals.slice(0, 20).map((g) => ({
              goal: oneLine(g.name, 80),
              target: gbp(g.target),
              saved: gbp(g.saved),
              percent: Math.round(g.percent),
              toGo: gbp(g.remaining),
              ...(g.targetDate ? { by: g.targetDate } : {}),
              ...(g.neededPerMonth !== null ? { neededPerMonth: gbp(g.neededPerMonth) } : {}),
              ...(g.monthlyContribution !== null ? { plannedPerMonth: gbp(g.monthlyContribution) } : {}),
              status: g.status,
            })),
            ...(goals.length === 0 ? { note: 'No savings goals yet (Money → Goals).' } : {}),
          },
        };
      }
      const s = need(await call<MoneySummary>(ctx, 'GET', '/api/money/summary'), 'Money');
      if (!s.setUp) return { data: { setUp: false, note: 'Nothing has been entered under Money yet — a grown-up can add income, regular payments or a budget there.' } };
      return {
        data: {
          month: s.month,
          moneyIn: gbp(s.income),
          // Kept apart so Ember can say which figures are firm: bills signed up to, rough estimates, money set aside.
          fixedBills: gbp(s.committed),
          estimatedCosts: gbp(s.estimated),
          setAside: gbp(s.planned),
          totalCountedThisMonth: gbp(s.used),
          spentSoFar: gbp(s.spent),
          left: gbp(s.left),
          ...(s.saved ? { inSavingsGoals: gbp(s.saved) } : {}),
          dueInNext7Days: { total: gbp(s.next7.total), payments: s.next7.count },
          dueInNext30Days: { total: gbp(s.next30.total), payments: s.next30.count },
          nextPayments: arr(s.nextPayments)
            .slice(0, 5)
            .map((p) => ({ ...dated(ctx, p.date), what: oneLine(p.label, 80), amount: gbp(p.amount), ...(p.estimated ? { estimate: true } : {}) })),
          ...(arr(s.alerts).length ? { needsAttention: s.alerts.slice(0, 8).map((a) => oneLine(a.detail ? `${a.title} — ${a.detail}` : a.title, 200)) } : {}),
        },
      };
    },
  },
  {
    name: 'log_spending',
    area: 'money',
    adultOnly: true,
    label: 'Logging that spending…',
    description:
      'For grown-ups: log money spent against a budget category ("£23.40 on groceries"). The category must be one the family already has; if none fits, say which exist rather than choosing one that only roughly fits. Afterwards, tell the person exactly what was logged — the amount, the category and the date — and what is left in that category this month.',
    schema: {
      type: 'object',
      properties: {
        amount: { type: 'number', minimum: 0.01, maximum: 100000, description: 'How much was spent, in pounds.' },
        category: { type: 'string', description: 'The budget category, by name, e.g. "Groceries".', minLength: 1, maxLength: 60 },
        note: { type: 'string', description: 'What it was, e.g. "Big shop at Aldi".', maxLength: 200 },
        date: { ...DAY, description: 'When it was spent (YYYY-MM-DD). Default: today.' },
        by: { ...MEMBER_REF, description: 'Who spent it, by name. Default: the person you are talking to.' },
      },
      required: ['amount', 'category'],
      additionalProperties: false,
    },
    async pin(input: { date?: string }, ctx) {
      return input.date ? input : { ...input, date: ctx.today };
    },
    async run(input: { amount: number; category: string; note?: string; date?: string; by?: string }, ctx) {
      const categories = arr(need(await call<MoneyCategory[]>(ctx, 'GET', '/api/money/categories'), 'Money')).filter((c) => !c.archived);
      const category = pick(categories, input.category, (c) => c.name, 'budget category');
      const body: Record<string, unknown> = { amount: Math.round(input.amount * 100) / 100, category: category.id };
      if (input.date) body.date = requireDate(input.date, 'date');
      if (input.note) body.note = input.note.trim();
      if (input.by) body.memberId = resolveMember(ctx, input.by).id;
      const spend = need(await call<MoneySpend>(ctx, 'POST', '/api/money/spends', { body }), 'Money');
      const budget = await call<MoneyBudgetMonth>(ctx, 'GET', '/api/money/budget', { query: { month: spend.date.slice(0, 7) } });
      const line = budget.ok ? arr(budget.data?.categories).find((c) => c.id === category.id) : undefined;
      return {
        data: {
          ok: true,
          logged: gbp(spend.amount),
          category: category.name,
          date: spend.date,
          ...(line
            ? {
                spentThisMonth: gbp(line.spent),
                ...(line.limit !== null ? { monthlyLimit: gbp(line.limit) } : {}),
                ...(line.left !== null ? { leftThisMonth: gbp(line.left) } : {}),
                ...(line.over ? { overBudget: true } : {}),
              }
            : {}),
        },
        actions: [link(`Logged ${gbp(spend.amount)} spent on ${category.name}`, '/money/budget')],
      };
    },
  },

  /* ───────────── Vehicles ───────────── */
  {
    name: 'get_vehicles',
    area: 'vehicles',
    adultOnly: true,
    label: 'Checking on the cars…',
    description:
      "For grown-ups: the family's vehicles — battery level, range and whether it is charging (for cars that plug in), tonight's cheapest time to charge and what it will cost, the next dates (MOT, tax, insurance, service), finance payments left and the mileage. To try a different charge (\"what if I only need 60% by 7am?\"), also pass any of chargeFrom, chargeTo or readyBy: nothing is saved.",
    schema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE_REF,
        chargeFrom: { type: 'number', minimum: 0, maximum: 100, description: 'What-if: the battery level to start from, per cent.' },
        chargeTo: { type: 'number', minimum: 1, maximum: 100, description: 'What-if: the level to charge to, per cent.' },
        readyBy: { type: 'string', description: 'What-if: the time it must be ready by, as 24-hour HH:mm (e.g. "07:00").', maxLength: 5 },
      },
      additionalProperties: false,
    },
    async run(input: { vehicle?: string; chargeFrom?: number; chargeTo?: number; readyBy?: string }, ctx) {
      // The vehicle routes refuse children and displays (403): say so plainly, as the other grown-ups' areas do.
      const listed = await call<VehicleSummary[]>(ctx, 'GET', '/api/vehicles/summary');
      if (!listed.ok && listed.status === 403) throw new ToolError('Not allowed for this person: the cars are looked after by the grown-ups.');
      const all = arr(need(listed, 'vehicles'));
      if (all.length === 0) return { data: { vehicles: [], note: 'No vehicles have been added to Homewick yet.' } };
      const whatIf = input.chargeFrom !== undefined || input.chargeTo !== undefined || input.readyBy !== undefined;
      const shown = input.vehicle && input.vehicle.trim() ? [await findVehicle(ctx, input.vehicle)] : all;
      const data: Record<string, unknown> = {
        vehicles: shown.slice(0, 8).map((v) => ({
          name: v.nickname,
          car: [v.year, v.make, v.model].filter(Boolean).join(' ') || undefined,
          // The registration is not sent: the nickname, make and model are enough to tell the cars apart.
          fuel: v.fuel,
          ...powerLite(ctx, v.battery, v.tonight),
          nextDates: arr(v.nextDates)
            .slice(0, 5)
            .map((d) => keyDateLite(ctx, d)),
          ...(v.finance
            ? {
                finance: {
                  type: v.finance.type,
                  monthlyPayment: gbp(v.finance.monthlyPayment),
                  paymentsLeft: v.finance.paymentsRemaining,
                  ends: v.finance.endDate,
                  ...(v.finance.balloon ? { finalPayment: gbp(v.finance.balloon) } : {}),
                },
              }
            : {}),
          ...(v.mileage ? { mileage: { miles: v.mileage.latestMiles, on: v.mileage.latestDate, ...(v.mileage.projectedAnnual ? { perYear: Math.round(v.mileage.projectedAnnual) } : {}) } } : {}),
        })),
      };
      if (whatIf) {
        if (input.readyBy !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.readyBy)) throw new ToolError('readyBy must be a 24-hour time like 07:00');
        const v = shown.length === 1 ? shown[0] : await findVehicle(ctx, input.vehicle);
        const kept = keptReadings(ctx, v.battery);
        if (kept.level && input.chargeFrom === undefined) {
          // With the car's readings not shared, the plan needs a level from the person.
          data.whatIf = { vehicle: v.nickname, needs: 'Ask what the battery level is now and pass it as chargeFrom.' };
        } else {
          const plan = need(
            await call<ChargePlan>(ctx, 'GET', `/api/vehicles/${enc(v.id)}/plan`, { query: { current: input.chargeFrom, target: input.chargeTo, readyBy: input.readyBy } }),
            'vehicles',
          );
          data.whatIf = { vehicle: v.nickname, ...planWithout(chargePlanLite(ctx, plan), kept.charging), saved: 'Nothing was changed — this is only a what-if.' };
        }
      }
      return { data };
    },
  },
  {
    name: 'update_vehicle',
    area: 'vehicles',
    adultOnly: true,
    label: 'Updating the car…',
    description:
      'For grown-ups: record something about a vehicle. Any of: the battery level read off the dashboard (batteryPercent, and whether it is plugged in), the odometer reading (miles), or that its MOT, road tax, insurance or service has been done (done) — which moves that date on to the next one. Tell the person exactly what you recorded.',
    schema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE_REF,
        batteryPercent: { type: 'number', minimum: 0, maximum: 100, description: 'Battery level now, per cent.' },
        charging: { type: 'string', enum: ['charging', 'plugged-in', 'not-charging'], description: 'With batteryPercent: whether it is charging, plugged in but waiting, or not plugged in.' },
        miles: { type: 'integer', minimum: 0, maximum: 2000000, description: 'The odometer reading, in miles.' },
        done: { type: 'string', enum: ['mot', 'tax', 'insurance', 'service'], description: 'Which regular thing has just been done or renewed.' },
        doneOn: { ...DAY, description: 'With done: the day it was done (YYYY-MM-DD). Default: today.' },
        cost: { type: 'number', minimum: 0, maximum: 100000, description: 'With done: what it cost this time, in pounds.' },
        nextDate: { ...DAY, description: 'With done: the next due date, when it is not simply a year (or the usual gap) on.' },
        garage: { type: 'string', description: 'With done "service": who did it.', maxLength: 80 },
        work: { type: 'string', description: 'With done "service": what was done.', maxLength: 1000 },
      },
      additionalProperties: false,
    },
    async pin(input: { done?: string; miles?: number; doneOn?: string }, ctx) {
      return input.doneOn || (!input.done && input.miles === undefined) ? input : { ...input, doneOn: ctx.today };
    },
    async basis(input: { vehicle?: string; done?: keyof typeof KEY_DATE_WORDS }, ctx) {
      if (!input.done) return null;
      const v = await findVehicle(ctx, input.vehicle);
      const date = firstDue(need(await call<VehicleDetail>(ctx, 'GET', `/api/vehicles/${enc(v.id)}`), 'vehicles'), input.done)[0];
      return date ? { id: date.id, date: date.dueDate } : null;
    },
    async run(
      input: {
        vehicle?: string;
        batteryPercent?: number;
        charging?: 'charging' | 'plugged-in' | 'not-charging';
        miles?: number;
        done?: keyof typeof KEY_DATE_WORDS;
        doneOn?: string;
        cost?: number;
        nextDate?: string;
        garage?: string;
        work?: string;
      },
      ctx,
    ) {
      if (input.batteryPercent === undefined && input.miles === undefined && !input.done) {
        throw new ToolError('Nothing to record — pass a battery level, an odometer reading, or what has been done.');
      }
      const v = await findVehicle(ctx, input.vehicle);
      const doneOn = input.doneOn ? requireDate(input.doneOn, 'doneOn') : undefined;
      const nextDate = input.nextDate ? requireDate(input.nextDate, 'nextDate') : undefined;
      const path = `/api/vehicles/${enc(v.id)}`;
      const url = `/vehicles/${v.id}`;
      const recorded: Record<string, unknown> = {};
      const actions: AssistantAction[] = [];
      const problems: string[] = [];

      if (input.batteryPercent !== undefined) {
        await attempt(problems, async () => {
          const body = { percent: input.batteryPercent, ...(input.charging ? { charging: input.charging } : {}) };
          const detail = need(await call<VehicleDetail>(ctx, 'PUT', `${path}/battery`, { body }), 'vehicles');
          const power = powerLite(ctx, detail.battery, detail.tonight);
          recorded.battery = power.battery ?? { percent: input.batteryPercent };
          if (power.chargingTonight?.headline) recorded.chargingTonight = power.chargingTonight.headline;
          actions.push(link(`Set ${v.nickname}'s battery to ${input.batteryPercent}%`, url));
        });
      }
      if (input.miles !== undefined) {
        await attempt(problems, async () => {
          const body = { miles: input.miles, ...(doneOn && !input.done ? { date: doneOn } : {}) };
          const reading = need(await call<OdometerReading>(ctx, 'POST', `${path}/odometer`, { body }), 'vehicles');
          recorded.mileage = { miles: reading.miles, on: reading.date };
          actions.push(link(`Logged ${reading.miles.toLocaleString('en-GB')} miles for ${v.nickname}`, url));
        });
      }
      if (input.done) {
        const kind = input.done;
        await attempt(problems, async () => {
          const detail = need(await call<VehicleDetail>(ctx, 'GET', path), 'vehicles');
          const matches = firstDue(detail, kind);
          if (matches.length === 0) {
            const known = arr(detail.keyDates).map((d) => d.title);
            throw new ToolError(`${v.nickname} has no ${KEY_DATE_WORDS[kind]} date saved in Homewick${known.length ? ` (it has: ${known.join(', ')})` : ''}. A grown-up can add it on the vehicle's page.`);
          }
          const date = ctx.basis ? matches.find((d) => d.id === ctx.basis!.id) : matches[0];
          if (!date || (ctx.basis && ctx.basis.date !== date.dueDate)) {
            throw new ToolError(`${v.nickname}'s ${KEY_DATE_WORDS[kind]} date has changed since this was asked, so it may already be marked as done. It was not marked again.`);
          }
          // The due date Ember just read: if someone else marked it done meanwhile, Vehicles refuses rather than rolling on twice.
          const body: Record<string, unknown> = { dueDate: date.dueDate };
          if (doneOn) body.doneOn = doneOn;
          if (input.cost !== undefined) body.cost = input.cost;
          if (nextDate) body.nextDate = nextDate;
          if (kind === 'service') {
            if (input.miles !== undefined) body.miles = input.miles;
            if (input.garage) body.garage = input.garage.trim();
            if (input.work) body.work = input.work.trim();
          }
          const updated = need(await call<VehicleKeyDate>(ctx, 'POST', `${path}/dates/${enc(date.id)}/done`, { body }), 'vehicles');
          const next = updated.effectiveDate ?? updated.dueDate;
          recorded.done = {
            what: updated.title,
            doneOn: updated.lastDoneDate ?? doneOn ?? ctx.today,
            ...(input.cost !== undefined ? { cost: gbp(input.cost) } : {}),
            ...(next ? { nextDue: next, next: shortDate(next) } : {}),
          };
          actions.push(link(`Marked ${v.nickname}'s ${updated.title} as done${next ? ` — next due ${shortDate(next)}` : ''}`, url));
        });
      }
      if (actions.length === 0) throw new ToolError(problems[0] ?? 'Nothing was recorded.');
      return { data: { ok: true, vehicle: v.nickname, recorded, ...(problems.length ? { notDone: problems } : {}) }, actions };
    },
  },

  /* ───────────── Smart home ───────────── */
  {
    name: 'get_smart_home',
    area: 'smarthome',
    label: 'Checking on the house…',
    description:
      "The smart home right now, as far as the person asking may see it: who is home, how much electricity is being used (and today's cost, for grown-ups), each heating zone's temperature and target, hot water, every light and plug Homewick can control with its room and whether it is on, doors, windows and locks that are open, what the washing machine and other appliances are doing, the scenes that can be run, and what this person is allowed to control. Call it before answering anything about the state of the house; never answer from memory.",
    schema: NO_INPUT,
    async run(_input, ctx) {
      const v = await smartHome(ctx);
      if (!v?.status?.configured) {
        return { data: { available: false, note: ctx.app.settings.get().integrationStatus.homeAssistant === false ? 'There is no smart home in this Homewick.' : 'The smart home is not set up. An admin can connect Home Assistant under Smart home in Homewick.' } };
      }
      const open = arr(v.openings).filter((o) => o.open);
      const data: Record<string, unknown> = {
        available: true,
        connected: v.status.connected,
        ...(v.status.problem ? { problem: oneLine(v.status.problem, 200) } : {}),
        ...(v.status.connected ? {} : { warning: 'Home Assistant is not answering, so what follows may be out of date and nothing can be changed.' }),
        home: arr(v.presence)
          .filter((p) => p.home === true)
          .map((p) => p.name),
        away: arr(v.presence)
          .filter((p) => p.home === false)
          .map((p) => (p.place ? `${p.name} (${oneLine(p.place, 40)})` : p.name)),
        ...(v.energy
          ? {
              energy: {
                ...(v.energy.powerNow !== null ? { usingNowWatts: Math.round(v.energy.powerNow) } : {}),
                ...(v.energy.comparison ? { roughly: oneLine(v.energy.comparison, 100) } : {}),
                ...(v.energy.electricityToday ? { electricityTodayKwh: Math.round(v.energy.electricityToday.kwh * 10) / 10 } : {}),
                ...(v.energy.gasToday ? { gasTodayKwh: Math.round(v.energy.gasToday.kwh * 10) / 10 } : {}),
                ...(v.energy.costToday !== null ? { costSoFarToday: gbp(v.energy.costToday) } : {}),
              },
            }
          : {}),
        ...(v.solar?.summary ? { solar: oneLine(v.solar.summary, 200) } : {}),
        heating: arr(v.heating).map((z) => ({
          zone: z.name,
          ...(z.current !== null ? { now: `${z.current}${z.unit}` } : {}),
          ...(z.target !== null ? { target: `${z.target}${z.unit}` } : {}),
          on: z.on,
          ...(z.heatingNow !== null ? { heatingRightNow: z.heatingNow } : {}),
          mode: z.mode,
          ...(z.boost.active ? { boostUntil: z.boost.until ? isoLocal(ctx.tz, z.boost.until) : 'on' } : z.boost.available ? { canBoost: true } : {}),
          ...(z.available ? {} : { notResponding: true }),
          ...(z.safeRange ? { familySafeRange: `${z.safeRange.min}${z.unit} to ${z.safeRange.max}${z.unit}` } : {}),
          ...(z.stale && z.updatedAt ? { readingMayBeOld: `last updated ${isoLocal(ctx.tz, z.updatedAt)}` } : {}),
          ...(z.canControl === false ? { thisPersonCannotChangeIt: true } : {}),
          ...(z.confirmation === 'pending' ? { lastChange: 'waiting for Home Assistant to confirm' } : z.confirmation === 'unsuccessful' ? { lastChange: 'did not happen' } : z.confirmation === 'unknown' ? { lastChange: 'could not be confirmed' } : {}),
        })),
        hotWater: arr(v.hotWater).map((h) => ({ name: h.name, on: h.on, ...(h.available ? {} : { notResponding: true }) })),
        lights: arr(v.lights)
          .slice(0, 60)
          .map((l) => ({
            name: l.name,
            ...(roomName(v, l.roomId) ? { room: roomName(v, l.roomId) } : {}),
            on: l.on,
            ...(l.on && l.brightness !== null ? { brightness: `${l.brightness}%` } : {}),
            ...(l.kind === 'switch' ? { plug: true } : l.dimmable ? { dimmable: true } : {}),
            ...(l.available ? {} : { notResponding: true }),
            ...(l.canControl === false ? { thisPersonCannotChangeIt: true } : {}),
            ...(l.confirmation === 'pending' ? { lastChange: 'waiting for Home Assistant to confirm' } : l.confirmation === 'unsuccessful' ? { lastChange: 'did not happen' } : l.confirmation === 'unknown' ? { lastChange: 'could not be confirmed' } : {}),
          })),
        open: open.map((o) => ({ name: o.name, state: o.stateText, ...(o.since ? { since: isoLocal(ctx.tz, o.since) } : {}) })),
        ...(arr(v.openings).some((o) => !o.available) ? { noSignal: arr(v.openings).filter((o) => !o.available).map((o) => o.name) } : {}),
        ...(arr(v.openings).length && arr(v.openings).every((o) => o.available && !o.open) ? { doorsAndWindows: 'All closed and locked.' } : {}),
        appliances: arr(v.appliances).map((a) => ({
          name: a.name,
          state: a.state,
          ...(a.state === 'running' && a.startedAt ? { startedAt: isoLocal(ctx.tz, a.startedAt) } : {}),
          ...(a.state === 'finished' && a.finishedAt ? { finishedAt: isoLocal(ctx.tz, a.finishedAt) } : {}),
        })),
        rooms: arr(v.rooms)
          .filter((r) => r.temperature !== null)
          .map((r) => ({
            room: r.name,
            temperature: `${r.temperature}${r.unit}`,
            ...(r.humidity !== null ? { humidity: `${Math.round(r.humidity)}%` } : {}),
            ...(r.stale && r.readingAt ? { readingMayBeOld: `last updated ${isoLocal(ctx.tz, r.readingAt)}` } : {}),
          })),
        scenes: arr(v.scenes)
          .filter((s) => s.canControl !== false)
          .map((s) => s.name),
        thisPersonCanControl: { lights: v.can.lights, plugs: Boolean(v.can.plugs), scenes: v.can.scenes, heatingAndHotWater: v.can.heating },
      };
      return { data };
    },
  },
  {
    name: 'control_lights',
    area: 'smarthome',
    label: 'Sorting the lights…',
    description:
      'Switch lights (and smart plugs) on or off, or set how bright a light is. Name one light or plug exactly as get_smart_home lists it, or give a room to change every light in that room. allOff true turns off every light that is on — in one room if room is given, otherwise the whole house (plugs are left alone). Never guess which light is meant: if the name could mean more than one, or none, ask. Afterwards say exactly what was changed.',
    schema: {
      type: 'object',
      properties: {
        light: { type: 'string', description: 'The light or plug, by the name the family sees ("Hallway light", "TV plug").', maxLength: 80 },
        room: { type: 'string', description: 'A room, by name ("Kitchen"). With light: only look in this room. Without light: every light in the room.', maxLength: 60 },
        on: { type: 'boolean', description: 'true = on, false = off.' },
        brightness: { type: 'integer', minimum: 1, maximum: 100, description: 'How bright, 1–100 per cent (also switches it on). Only for lights that dim.' },
        allOff: { type: 'boolean', description: 'true = turn off every light that is on (in room, or the whole house).' },
      },
      additionalProperties: false,
    },
    async run(input: { light?: string; room?: string; on?: boolean; brightness?: number; allOff?: boolean }, ctx) {
      const view = await smartHome(ctx);
      requireWorkingHome(view);
      if (!view.can.lights) throw new ToolError('Not allowed for this person: the household has not allowed them to control the lights.');
      const room = input.room && input.room.trim() ? pick(arr(view.rooms), familyName(input.room, 'room'), (r) => r.name, 'room') : null;

      if (input.allOff) {
        if (input.light) throw new ToolError('For "all off", leave light out (use room to keep it to one room).');
        const res = need(await call<SmartCommandResult>(ctx, 'POST', '/api/smarthome/lights/all-off', { body: room ? { roomId: room.id } : {} }), 'the smart home');
        const where = room ? `in ${room.name}` : 'in the whole house';
        const waiting = res.outcome === 'pending';
        return {
          data: {
            ok: true,
            [waiting ? 'lightsAskedToTurnOff' : 'lightsTurnedOff']: res.changed,
            where,
            ...(res.changed === 0 ? { note: 'No lights were on, so nothing changed.' } : waiting ? { note: 'Sent, but Home Assistant has not confirmed it yet. Say it is on its way, not that it is done.' } : {}),
          },
          actions: res.changed ? [link(`${waiting ? 'Asked to turn off' : 'Turned off'} ${plural(res.changed, 'light')} ${where}${waiting ? ' (confirmation pending)' : ''}`, '/smarthome')] : [],
        };
      }
      if (input.on === undefined && input.brightness === undefined) throw new ToolError('Say what to change: on (true or false) or brightness.');
      if (input.on === false && input.brightness !== undefined) throw new ToolError('Turning a light off cannot also set how bright it is.');

      let targets: SmartLight[];
      if (input.light && input.light.trim()) {
        const pool = room ? arr(view.lights).filter((l) => l.roomId === room.id) : arr(view.lights);
        targets = [pick(pool, familyName(input.light, 'light'), (l) => l.name, room ? `light or plug in ${room.name}` : 'light or plug')];
      } else if (room) {
        // "The kitchen lights" means the lights; a plug is only switched when it is named.
        targets = arr(view.lights).filter((l) => l.roomId === room.id && l.kind === 'light' && (input.brightness === undefined || l.dimmable));
        if (targets.length === 0) throw new ToolError(input.brightness === undefined ? `There are no lights in ${room.name} that Homewick can control.` : `None of the lights in ${room.name} can be dimmed.`);
      } else throw new ToolError('Say which light (by name) or which room. Ask rather than guess.');

      const body = { ...(input.on !== undefined ? { on: input.on } : {}), ...(input.brightness !== undefined ? { brightness: input.brightness } : {}) };
      const setTo = input.on === false ? 'off' : input.brightness !== undefined ? `on at ${input.brightness}%` : 'on';
      const changed: string[] = [];
      const failed: { light: string; why: string }[] = [];
      const pending: string[] = [];
      for (const light of targets) {
        const res = await call<SmartCommandResult>(ctx, 'POST', `/api/smarthome/lights/${enc(light.id)}`, { body });
        // A slow device: sent, but Home Assistant has not confirmed it — never report that as done.
        if (res.ok && res.data?.outcome === 'pending') pending.push(light.name);
        else if (res.ok) changed.push(light.name);
        else failed.push({ light: light.name, why: problemOf(res) });
      }
      if (changed.length === 0 && pending.length) {
        return {
          data: { ok: true, confirmationPending: pending, note: 'Sent, but Home Assistant has not confirmed it yet. Say it is on its way, not that it is done.' },
          actions: [link(`Asked ${pending.length === 1 ? pending[0] : plural(pending.length, 'light')} to change (confirmation pending)`, '/smarthome')],
        };
      }
      if (changed.length === 0) throw new ToolError(failed[0]?.why ?? 'Nothing was changed.');
      const label =
        changed.length === 1
          ? input.brightness !== undefined
            ? `Set ${changed[0]} to ${input.brightness}%`
            : `Turned ${input.on === false ? 'off' : 'on'} ${changed[0]}`
          : `${input.on === false ? 'Turned off' : input.brightness !== undefined ? `Set to ${input.brightness}%:` : 'Turned on'} ${plural(changed.length, 'light')}${room ? ` in ${room.name}` : ''}`;
      return {
        data: { ok: true, changed: changed.map((name) => `${name}: ${setTo}`), ...(pending.length ? { confirmationPending: pending } : {}), ...(failed.length ? { notChanged: failed } : {}) },
        actions: [link(label, '/smarthome')],
      };
    },
  },
  {
    name: 'run_scene',
    area: 'smarthome',
    label: 'Setting the scene…',
    description:
      'Run one of the smart-home scenes the family has set up ("Movie night", "Good morning"), by its name as get_smart_home lists it. A scene can change several things at once, so only run one the person has asked for by name — never guess.',
    schema: {
      type: 'object',
      properties: { scene: { type: 'string', description: 'The scene, by name.', minLength: 1, maxLength: 80 } },
      required: ['scene'],
      additionalProperties: false,
    },
    async run(input: { scene: string }, ctx) {
      const view = await smartHome(ctx);
      requireWorkingHome(view);
      if (!view.can.scenes) throw new ToolError('Not allowed for this person: the household has not allowed them to run scenes.');
      const scene = pick(arr(view.scenes), familyName(input.scene, 'scene'), (s) => s.name, 'scene');
      const res = need(await call<SmartCommandResult>(ctx, 'POST', `/api/smarthome/scenes/${enc(scene.id)}/activate`, { body: {} }), 'the smart home');
      if (res.outcome === 'pending') {
        return { data: { ok: true, started: scene.name, note: 'Sent, but Home Assistant has not confirmed it yet. Say it is on its way, not that it is done.' }, actions: [link(`Started ${scene.name} (confirmation pending)`, '/smarthome')] };
      }
      return { data: { ok: true, ran: scene.name }, actions: [link(`Ran ${scene.name}`, '/smarthome')] };
    },
  },
  {
    name: 'set_heating',
    area: 'smarthome',
    label: 'Adjusting the heating…',
    description:
      "Change the heating or the hot water. For a heating zone (by name, as get_smart_home lists it — it can be left out only when there is just one): set the target temperature, start or stop a one-hour boost, or switch the zone on or off. For hot water: hotWater true or false. Only the family's grown-ups can do this unless the household has allowed children to. Never guess the zone or the temperature; afterwards say exactly what was changed.",
    schema: {
      type: 'object',
      properties: {
        zone: { type: 'string', description: 'The heating zone, by name ("Living room").', maxLength: 80 },
        target: { type: 'number', minimum: 0, maximum: 100, description: "The target temperature for the zone, in the home's own units (usually °C)." },
        boost: { type: 'boolean', description: 'true = boost the zone for an hour; false = stop boosting.' },
        on: { type: 'boolean', description: 'Switch the zone on or off.' },
        hotWater: { type: 'boolean', description: 'true = hot water on, false = off.' },
      },
      additionalProperties: false,
    },
    async run(input: { zone?: string; target?: number; boost?: boolean; on?: boolean; hotWater?: boolean }, ctx) {
      const heatingAsked = input.target !== undefined || input.boost !== undefined || input.on !== undefined;
      if (!heatingAsked && input.hotWater === undefined) throw new ToolError('Say what to change: a target temperature, boost, on/off, or hotWater.');
      const view = await smartHome(ctx);
      requireWorkingHome(view);
      if (!view.can.heating) throw new ToolError('Not allowed for this person: the heating and hot water are for the grown-ups (or people the household has allowed).');
      const zoneRef = input.zone && input.zone.trim() ? familyName(input.zone, 'heating zone') : null;
      const changed: string[] = [];
      const actions: AssistantAction[] = [];
      const problems: string[] = [];

      if (heatingAsked) {
        const zones = arr(view.heating);
        if (zones.length === 0) throw new ToolError('No heating is set up in Homewick.');
        const zone = zoneRef ? pick(zones, zoneRef, (z) => z.name, 'heating zone') : zones.length === 1 ? zones[0] : null;
        if (!zone) throw new ToolError(`Which heating zone? ${zones.map((z) => z.name).join(', ')}. Ask rather than guess.`);
        if (input.target !== undefined && (input.target < zone.min || input.target > zone.max)) {
          throw new ToolError(`${zone.name} can be set between ${zone.min}${zone.unit} and ${zone.max}${zone.unit}${zone.safeRange ? ' (the safe range the family has chosen)' : ''}.`);
        }
        if (input.boost === true && !zone.boost.available) throw new ToolError(`${zone.name} does not have a boost.`);
        await attempt(problems, async () => {
          const body = { ...(input.target !== undefined ? { target: input.target } : {}), ...(input.boost !== undefined ? { boost: input.boost } : {}), ...(input.on !== undefined ? { on: input.on } : {}) };
          const res = need(await call<SmartCommandResult>(ctx, 'POST', `/api/smarthome/heating/${enc(zone.id)}`, { body }), 'the smart home');
          const waiting = res.outcome === 'pending' ? ' (sent; Home Assistant has not confirmed it yet)' : '';
          const step = zone.step > 0 ? zone.step : 0.5;
          const bits = [
            ...(input.on !== undefined ? [input.on ? 'switched on' : 'switched off'] : []),
            ...(input.target !== undefined ? [`target ${Math.round(input.target / step) * step}${zone.unit}`] : []),
            ...(input.boost !== undefined ? [input.boost ? 'boost on for an hour' : 'boost stopped'] : []),
          ];
          changed.push(`${zone.name} heating: ${bits.join(', ')}${waiting}`);
          actions.push(link(`${zone.name} heating: ${bits.join(', ')}${waiting ? ' (confirmation pending)' : ''}`, '/smarthome'));
        });
      }
      if (input.hotWater !== undefined) {
        const on = input.hotWater;
        await attempt(problems, async () => {
          const tanks = arr(view.hotWater);
          if (tanks.length === 0) throw new ToolError('No hot water control is set up in Homewick.');
          const tank = tanks.length === 1 ? tanks[0] : zoneRef && !heatingAsked ? pick(tanks, zoneRef, (h) => h.name, 'hot water') : null;
          if (!tank) throw new ToolError(`Which hot water? ${tanks.map((h) => h.name).join(', ')}. Ask rather than guess.`);
          const res = need(await call<SmartCommandResult>(ctx, 'POST', `/api/smarthome/hot-water/${enc(tank.id)}`, { body: { on } }), 'the smart home');
          const waiting = res.outcome === 'pending';
          changed.push(`${tank.name}: ${on ? 'on' : 'off'}${waiting ? ' (sent; Home Assistant has not confirmed it yet)' : ''}`);
          actions.push(link(`Turned ${tank.name.toLowerCase()} ${on ? 'on' : 'off'}${waiting ? ' (confirmation pending)' : ''}`, '/smarthome'));
        });
      }
      if (actions.length === 0) throw new ToolError(problems[0] ?? 'Nothing was changed.');
      return { data: { ok: true, changed, ...(problems.length ? { notChanged: problems } : {}) }, actions };
    },
  },
];

registerTools(HOUSEHOLD_TOOLS);
