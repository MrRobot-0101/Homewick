/**
 * `npm run seed` — fill a brand-new Homewick with a lively demo household
 * ("The Robinsons" of Larkmoor, a made-up town) so a fresh install has something to look at.
 * Everyone and everything in it is fictional: names, the address (made-up streets in made-up
 * Larkmoor, postcodes in the non-existent "LK" area), number plates that can never be issued, phone
 * numbers (Ofcom's drama ranges), e-mail addresses (example.com) and places (see demo-fiction.ts,
 * whose test checks all of it). Well-known brands and destinations are real. The photos are
 * painted here with sharp. Every date is relative to today, so the demo always looks current.
 *
 * Profiles:
 *   --profile family     (default) the household, for a development copy. The grown-ups get new PINs, printed at the end.
 *   --profile showcase   the same household in demo mode (HOMEWICK_DEMO=1), plus the simulated
 *                        integrations: a simulated Home Assistant, sample Discover events and
 *                        offers, and Ember's simulated replies. Used by the private preview.
 *
 * Safety: demo data never goes into a real household's folder. The seed only runs when the data
 * folder is empty, or already marked as a demo folder (the `.homewick-demo` file it writes first).
 * Any other folder is refused. On a demo folder that already has a household it leaves everything
 * as it is. It never deletes or overwrites data.
 *
 * Everything is created through the same HTTP routes the apps use (via
 * `app.inject`, no network port is opened), never by writing tables directly,
 * so the demo stays valid as the modules evolve. A feature whose routes are
 * missing (404/501) is reported as "skipped" and the rest carries on. What is part of Homewick Plus, or needs
 * Ember switched on, is left out and said so: that is not a failure.
 *
 *   npm run seed                                            # uses DATA_DIR (default ./data)
 *   DATA_DIR=/tmp/homewick-demo npm run seed                  # try it somewhere disposable
 *   DATA_DIR=/tmp/homewick-demo npm run seed -- --profile showcase
 */
import { randomInt } from 'node:crypto';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import type {
  Challenge,
  Plan,
  PlanConfirmPreview,
  EventOccurrence,
  Album,
  AlbumInput,
  AppNotification,
  Attachment,
  AuthStatus,
  Bin,
  BinInput,
  BucketListInput,
  BucketListItem,
  CalendarEvent,
  Category,
  ChargeEntry,
  ChargeInput,
  ChargingSetup,
  ChargingSetupInput,
  Chore,
  ChoreInput,
  ChoreOccurrence,
  DateIdea,
  DateIdeaInput,
  EnergyTariff,
  EnergyTariffInput,
  EventInput,
  FoodPrefsInput,
  GiftBudgetInput,
  GiftIdea,
  GiftIdeaInput,
  GiftRecipient,
  HouseChecklistItem,
  HouseContact,
  HouseContactInput,
  HouseEmergencyInfo,
  HouseEmergencyNumberInput,
  HouseItem,
  HouseItemInput,
  HouseJob,
  HouseJobDoneInput,
  HouseJobInput,
  HouseJobTemplate,
  HouseMeter,
  HouseMeterInput,
  HouseMortgageBalanceInput,
  HouseMortgageInput,
  HouseMortgageOverpaymentInput,
  HouseMortgageOverview,
  HouseMortgageView,
  HousePlaceInput,
  HouseProject,
  HouseProjectInput,
  HouseProjectQuoteInput,
  HouseProjectSpendInput,
  HousePropertyInput,
  HouseReadingInput,
  HouseSettings,
  HouseSettingsInput,
  HouseUtility,
  HouseUtilityInput,
  ID,
  InventoryInput,
  InventoryItem,
  List,
  ListInput,
  ListItem,
  ListItemInput,
  LocalEventPage,
  MealRequest,
  MealRequestInput,
  MealSettings,
  Member,
  MemberInput,
  MoneyCategory,
  MoneyCategoryInput,
  MoneyIncome,
  MoneyIncomeInput,
  MoneyPriceChange,
  MoneyPriceChangeInput,
  MoneySpend,
  MoneySpendInput,
  MoneySummary,
  OccasionGiftsView,
  OccasionInput,
  OccasionPerson,
  OccasionPersonInput,
  OccasionView,
  OdometerReading,
  Pet,
  PetAppointment,
  PetAppointmentInput,
  PetCostInput,
  PetDoseInput,
  PetHealthNoteInput,
  PetInput,
  PetInsuranceInput,
  PetMarkInput,
  PetMeal,
  PetMealInput,
  PetMedication,
  PetMedicationInput,
  PetRecord,
  PetRecordInput,
  PetWalkDue,
  PetWalkInput,
  PetWalkRotaInput,
  PetWalkSlot,
  PetWalkSlotsInput,
  PetWalkSwapInput,
  PetWeightInput,
  Photo,
  Place,
  PlaceInput,
  PlaceReminder,
  PlaceReminderInput,
  PlannedMeal,
  PlannedMealInput,
  Recipe,
  RecipeInput,
  RegularPayment,
  RegularPaymentInput,
  RenewalInput,
  RenewalView,
  SavingsGoal,
  SavingsGoalContributionInput,
  SavingsGoalDetail,
  SavingsGoalInput,
  SchoolHoliday,
  Session,
  SettingsPatch,
  SettleUpInput,
  SmartEnergyRole,
  SmartHomeSetup,
  SmartHomeStatus,
  SmartSetupCandidate,
  SetupInput,
  SharedExpense,
  SharedExpenseInput,
  TravelDocumentInput,
  TravelDocumentView,
  TripBooking,
  TripBookingInput,
  TripBudgetInput,
  TripBudgetView,
  TripDetail,
  TripIdea,
  TripIdeaInput,
  TripInput,
  TripPackingApplyInput,
  TripPackingItem,
  TripPackingItemInput,
  TripPassportRule,
  TripPlanItem,
  TripPlanItemInput,
  TripSpendInput,
  VehicleBatteryInput,
  VehicleCandidate,
  VehicleCandidateInput,
  VehicleDetail,
  VehicleFinanceInput,
  VehicleInput,
  VehicleKeyDate,
  VehicleKeyDateInput,
  VehicleOdometerInput,
  VehicleReplacementInput,
  VehicleServiceEntry,
  VehicleServiceInput,
  WishlistClaimInput,
  WishlistItem,
  WishlistItemInput,
} from '@homewick/shared';
import { buildApp } from './app.js';
import { discoverHandle } from './modules/discover/index.js';
import { loadConfig } from './core/config.js';
import { isDemoDataDir, isEmptyDir, markDemoDataDir } from './core/demo.js';
import { pauseDemoGuard } from './core/demo-guard.js';
import { demoPerson } from './core/demo-household.js';
import { restrictNewFiles } from './core/file-access.js';
import { pinProblem } from './core/pins.js';
import { HOUSEHOLD_OFF } from './modules/assistant/access.js';
import { HOME_ADDRESS, PLATES } from './demo-fiction.js';
import { termDay, termRuns, type TermBreak } from './core/demo-calendar.js';
import { addDays, localDate, weekday, zonedToUtc } from './core/util.js';
import { envValue } from './core/env.js';

// Keep the seed's own output readable: only warnings and errors from the server.
process.env.LOG_LEVEL ??= 'warn';

const TZ = 'Europe/London';
// Larkmoor is a made-up town. The coordinates only steer the (simulated) weather and the Discover radius.
const HOME = { latitude: 52.2, longitude: -1.2 };
const SCHOOL_NAME = 'Larkmoor Hill Primary School';

/* ───────────────────────────── HTTP plumbing ───────────────────────────── */

/** The route does not exist (yet): skip the rest of this step. */
class Skip extends Error {}
/** The route exists but refused this request. */
class ApiFailure extends Error {}
/** Refused because it is part of Homewick Plus, or because Ember is switched off: left out, which is not a fault. */
class NotIncluded extends ApiFailure {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

let app!: FastifyInstance;
let adminCookie = '';
const warnings: string[] = [];
/** Why each item was left out (Homewick Plus, or Ember off). */
const leftOut: string[] = [];

/** Keep a refused item for the summary. Only a warning makes the seed end with a failure. */
function noteRefused(err: ApiFailure, context = ''): void {
  if (err instanceof NotIncluded) leftOut.push(err.reason);
  else warnings.push(`${err.message}${context}`);
}

/** The session and trusted-device cookies a response set. */
const cookieFrom = (res: { cookies: { name: string; value: string }[] }): string =>
  res.cookies
    .filter((x) => (x.name === 'homewick_session' || x.name === 'homewick_device') && x.value)
    .map((x) => `${x.name}=${x.value}`)
    .join('; ');
/** Just the trusted-device part (the household computer the seed sets up on). */
const deviceOf = (cookie: string): string => cookie.split('; ').filter((p) => p.startsWith('homewick_device=')).join('; ');

function describeFailure(method: string, url: string, status: number, raw: string): string {
  let message = raw.slice(0, 200);
  try {
    const parsed = JSON.parse(raw) as { message?: string };
    if (parsed.message) message = parsed.message;
  } catch {
    /* not JSON: keep the raw text */
  }
  return `${method} ${url.split('?')[0]} returned ${status}${message ? ` (${message})` : ''}`;
}

function unwrap<T>(method: string, url: string, res: { statusCode: number; body: string }): T {
  if (res.statusCode === 404 || res.statusCode === 501) throw new Skip(describeFailure(method, url, res.statusCode, res.body));
  if (res.statusCode === 403) {
    const { error, message } = JSON.parse(res.body) as { error?: string; message?: string };
    if (error === 'plus_required' || message === HOUSEHOLD_OFF) throw new NotIncluded(describeFailure(method, url, res.statusCode, res.body), message ?? '');
  }
  if (res.statusCode < 200 || res.statusCode >= 300) throw new ApiFailure(describeFailure(method, url, res.statusCode, res.body));
  try {
    return JSON.parse(res.body) as T;
  } catch {
    return undefined as T;
  }
}

/** One authenticated JSON request. Throws `Skip` on 404/501 and `ApiFailure` on any other non-2xx. */
async function call<T>(method: Method, url: string, body?: unknown, cookie: string = adminCookie): Promise<T> {
  const res = await app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return unwrap<T>(method, url, res);
}

/**
 * Like `call`, but one refused item is not fatal: it is noted as a warning and
 * `null` comes back, so the rest of the step still runs. `Skip` still propagates.
 */
async function attempt<T>(method: Method, url: string, body?: unknown, cookie?: string): Promise<T | null> {
  try {
    return await call<T>(method, url, body, cookie);
  } catch (err) {
    if (err instanceof ApiFailure) {
      noteRefused(err);
      return null;
    }
    throw err;
  }
}

/** Multipart upload of JPEGs in the field `photos`. */
async function upload<T>(url: string, files: { name: string; data: Buffer }[]): Promise<T> {
  const boundary = `----homewick-seed-${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const f of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="${f.name}"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { cookie: adminCookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(chunks),
  });
  return unwrap<T>('POST', url, res);
}

/* ───────────────────────────── Step runner ───────────────────────────── */

interface StepResult {
  name: string;
  status: 'done' | 'skipped' | 'failed';
  detail: string;
}
const results: StepResult[] = [];

/** Run one self-contained part of the seed; whatever happens, the next part still runs. */
async function step(name: string, fn: () => Promise<string>): Promise<void> {
  const warned = warnings.length;
  const omitted = leftOut.length;
  try {
    let detail = await fn();
    const missing = leftOut.length - omitted;
    if (missing) detail += ` (${missing} item${missing === 1 ? '' : 's'} left out — see below)`;
    const problems = warnings.length - warned;
    results.push({ name, status: 'done', detail: problems ? `${detail} (${problems} item${problems === 1 ? '' : 's'} refused — see warnings)` : detail });
    console.log(`  done:    ${name} — ${detail}`);
  } catch (err) {
    if (err instanceof Skip || err instanceof NotIncluded) {
      results.push({ name, status: 'skipped', detail: err.message });
      console.log(`  skipped: ${name} — ${err.message}`);
    } else {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ name, status: 'failed', detail: message });
      console.log(`  FAILED:  ${name} — ${message}`);
    }
  }
}

/* ───────────────────────────── Date helpers ───────────────────────────── */

const today = localDate(TZ);
/** IsoDate `offset` days from today (household-local). */
const day = (offset: number): string => addDays(today, offset);
/** UTC instant of a wall-clock time on a day relative to today. */
const at = (offset: number, time: string): string => zonedToUtc(TZ, day(offset), time).toISOString();
/** Smallest offset >= `min` that falls on the given weekday (0 = Sunday … 6 = Saturday). */
const nextDow = (dow: number, min = 0): number => {
  let o = min;
  while (weekday(day(o)) !== dow) o++;
  return o;
};
/** Smallest offset >= `min` that is a Monday–Friday. */
const nextSchoolDay = (min = 0): number => {
  let o = min;
  while (weekday(day(o)) === 0 || weekday(day(o)) === 6) o++;
  return o;
};
/** Moves an offset a week on, as often as it takes, while it lands on Christmas Eve, Christmas Day or Boxing Day (nothing ordinary is booked then). */
const notChristmas = (offset: number): number => {
  let o = offset;
  while (['12-24', '12-25', '12-26'].includes(day(o).slice(5))) o += 7;
  return o;
};
/** A birthday whose anniversary is `offset` days from today, for someone who is / turns `age` on it. */
const birthdayFor = (offset: number, age: number): string => {
  const d = day(offset);
  const md = d.slice(5) === '02-29' ? '02-28' : d.slice(5);
  return `${Number(d.slice(0, 4)) - age}-${md}`;
};

const timed = (offset: number, start: string, end: string, rest: Omit<EventInput, 'start' | 'end' | 'allDay'>): EventInput => ({
  ...rest,
  allDay: false,
  start: at(offset, start),
  end: at(end <= start ? offset + 1 : offset, end),
});
const allDay = (offset: number, days: number, rest: Omit<EventInput, 'start' | 'end' | 'allDay'>): EventInput => ({
  ...rest,
  allDay: true,
  start: day(offset),
  end: day(offset + days - 1),
});

/** What a school break starting in a given month is usually called. */
function schoolBreakName(monday: string): string {
  const month = Number(monday.slice(5, 7));
  if (month === 12 || month === 1) return 'Christmas holidays';
  if (month === 2) return 'February half-term';
  if (month === 3 || month === 4) return 'Easter holidays';
  if (month === 5 || month === 6) return 'May half-term';
  if (month === 7 || month === 8) return 'Summer holidays';
  if (month === 9) return 'Autumn break';
  return 'October half-term';
}

/** Small deterministic PRNG so every seed run paints the same pictures and ticks the same chores. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ───────────────────── Placeholder "photos" painted with sharp ───────────────────── */

interface Palette {
  /** Sky from the top of the frame down to the horizon. */
  sky: [string, string, string];
  /** Sun or moon colour; null on an overcast day. */
  sun: string | null;
  /** Most distant land (hazy) and nearest land (dark). */
  far: string;
  near: string;
  /** Water at the horizon and at the bottom of the frame. */
  water: [string, string];
  sand: string;
  cloud: string;
}

const PALETTES: Record<string, Palette> = {
  dawn: { sky: ['#2b3f6e', '#e59a7c', '#ffe0ad'], sun: '#fff4d6', far: '#9a93b5', near: '#1f2944', water: ['#f2c3a0', '#3a5384'], sand: '#d9b48a', cloud: '#ffe9d6' },
  noon: { sky: ['#2472c8', '#79b6ee', '#dcf0fc'], sun: '#fffdf0', far: '#93b7cc', near: '#1e5b3c', water: ['#a9d8f0', '#1b6aa5'], sand: '#eedcae', cloud: '#ffffff' },
  golden: { sky: ['#3a4a7c', '#ee8a4e', '#ffd682'], sun: '#fff6cf', far: '#b98070', near: '#2b1f35', water: ['#f7ae66', '#3b406f'], sand: '#c9966a', cloud: '#ffd9b0' },
  dusk: { sky: ['#12183a', '#5a3f7c', '#f0a3a6'], sun: '#fff0f4', far: '#6f5f92', near: '#131027', water: ['#c495b6', '#1c2049'], sand: '#6e5a78', cloud: '#e7b7cf' },
  mist: { sky: ['#73879c', '#b4c2cf', '#edf0f2'], sun: null, far: '#a3b1bc', near: '#263a3b', water: ['#d2dae0', '#5a7381'], sand: '#b9b3a2', cloud: '#ffffff' },
  teal: { sky: ['#0e5a72', '#58b8aa', '#fbe6a6'], sun: '#fff8d8', far: '#62a09b', near: '#0d3030', water: ['#c4e9cc', '#125f6b'], sand: '#d8c08c', cloud: '#f4fbe8' },
};

interface Shot {
  scene: 'coast' | 'fells';
  palette: keyof typeof PALETTES;
  w: number;
  h: number;
  caption: string;
  favorite?: boolean;
  /** Days relative to the album date, and the time of day it was "taken". */
  dayOffset: number;
  time: string;
}

const hexToRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const mix = (a: string, b: string, t: number): string => {
  const [x, y] = [hexToRgb(a), hexToRgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const n = (v: number): string => v.toFixed(1);

/** A smooth closed silhouette: a wandering ridge line across the frame, filled down to the bottom edge. */
function ridge(rnd: () => number, w: number, h: number, base: number, amp: number, peaky: number, envelope: (x: number) => number = () => 1): string {
  const waves = [
    { f: 1.1 + rnd() * 0.9, p: rnd() * Math.PI * 2, a: 0.55 },
    { f: 2.6 + rnd() * 1.6, p: rnd() * Math.PI * 2, a: 0.3 },
    { f: 6 + rnd() * 3, p: rnd() * Math.PI * 2, a: 0.15 },
  ];
  const steps = 56;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    let v = 0;
    for (const s of waves) {
      const wave = Math.sin(x * s.f * Math.PI * 2 + s.p);
      // Blend a rounded hill with a sharper peak (1 - |sin|) for mountains.
      v += s.a * ((1 - peaky) * wave + peaky * (1 - 2 * Math.abs(wave)));
    }
    pts.push([x * w, (base - amp * envelope(x) * (0.5 + 0.5 * v)) * h]);
  }
  let d = `M0,${n(h)} L${n(pts[0][0])},${n(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${n(pts[i][0])},${n(pts[i][1])} ${n(mx)},${n(my)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${n(last[0])},${n(last[1])} L${n(w)},${n(h)} Z`;
}

function clouds(rnd: () => number, w: number, h: number, maxY: number, colour: string, count: number): string {
  let out = '';
  for (let c = 0; c < count; c++) {
    const cx = rnd() * w;
    const cy = (0.08 + rnd() * 0.75) * maxY;
    const scale = (0.06 + rnd() * 0.1) * w;
    const opacity = 0.28 + rnd() * 0.4;
    for (let k = 0; k < 5; k++) {
      const dx = (k - 2) * scale * 0.42 + (rnd() - 0.5) * scale * 0.2;
      const rx = scale * (0.55 + rnd() * 0.35);
      const ry = scale * (0.13 + rnd() * 0.09);
      out += `<ellipse cx="${n(cx + dx)}" cy="${n(cy + (rnd() - 0.5) * ry)}" rx="${n(rx)}" ry="${n(ry)}" fill="${colour}" opacity="${opacity.toFixed(2)}"/>`;
    }
  }
  return `<g filter="url(#soft)">${out}</g>`;
}

/** Build one landscape as SVG: layered gradients and silhouettes with a little atmosphere. */
function sceneSvg(shot: Shot, seed: number): string {
  const { w, h } = shot;
  const p = PALETTES[shot.palette];
  const rnd = mulberry32(seed);
  const unit = Math.min(w, h);
  const horizon = shot.scene === 'coast' ? 0.5 + rnd() * 0.1 : 0.62 + rnd() * 0.06;
  const sunX = (0.18 + rnd() * 0.64) * w;
  const lowSun = shot.palette === 'golden' || shot.palette === 'dawn' || shot.palette === 'dusk';
  const sunY = (lowSun ? horizon - 0.05 - rnd() * 0.08 : 0.12 + rnd() * 0.16) * h;
  const sunR = unit * (lowSun ? 0.055 : 0.04);

  const parts: string[] = [];
  parts.push(`<rect width="${w}" height="${h}" fill="url(#sky)"/>`);
  if (p.sun) {
    parts.push(`<circle cx="${n(sunX)}" cy="${n(sunY)}" r="${n(unit * 0.42)}" fill="url(#glow)"/>`);
    parts.push(`<circle cx="${n(sunX)}" cy="${n(sunY)}" r="${n(sunR)}" fill="${p.sun}" opacity="0.96"/>`);
  }
  parts.push(clouds(rnd, w, h, horizon * h, p.cloud, shot.palette === 'mist' ? 7 : 3 + Math.floor(rnd() * 3)));

  if (shot.scene === 'coast') {
    // A hazy headland tapering into the sea from one side.
    const fromLeft = rnd() < 0.5;
    const reach = 0.45 + rnd() * 0.25;
    const taper = (x: number) => {
      const along = fromLeft ? x : 1 - x;
      return along >= reach ? 0 : Math.pow(1 - along / reach, 1.4);
    };
    parts.push(`<path d="${ridge(rnd, w, h, horizon + 0.004, 0.16 + rnd() * 0.08, 0.15, taper)}" fill="${mix(p.far, p.sky[2], 0.35)}"/>`);
    parts.push(`<path d="${ridge(rnd, w, h, horizon + 0.004, 0.1 + rnd() * 0.05, 0.1, (x) => taper(x) * taper(x))}" fill="${mix(p.far, p.near, 0.45)}"/>`);
    // Sea.
    parts.push(`<rect y="${n(horizon * h)}" width="${w}" height="${n(h - horizon * h)}" fill="url(#water)"/>`);
    if (p.sun) {
      // The sun's path on the water.
      for (let i = 0; i < 14; i++) {
        const y = (horizon + 0.012 + (i / 14) * 0.3) * h;
        const rx = unit * (0.03 + i * 0.012) * (0.7 + rnd() * 0.6);
        parts.push(`<ellipse cx="${n(sunX + (rnd() - 0.5) * unit * 0.03)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(unit * 0.0035)}" fill="${p.sun}" opacity="${(0.5 - i * 0.03).toFixed(2)}"/>`);
      }
    }
    // A sail on the horizon.
    if (rnd() < 0.7) {
      const bx = (0.15 + rnd() * 0.7) * w;
      const by = (horizon + 0.012) * h;
      const s = unit * 0.022;
      parts.push(`<path d="M${n(bx)},${n(by - s * 2.2)} L${n(bx + s)},${n(by - s * 0.2)} L${n(bx - s * 0.15)},${n(by - s * 0.2)} Z" fill="#ffffff" opacity="0.92"/>`);
      parts.push(`<path d="M${n(bx - s)},${n(by - s * 0.1)} L${n(bx + s * 1.1)},${n(by - s * 0.1)} L${n(bx + s * 0.7)},${n(by + s * 0.25)} L${n(bx - s * 0.7)},${n(by + s * 0.25)} Z" fill="${mix(p.near, '#000000', 0.2)}" opacity="0.85"/>`);
    }
    // Rolling waves, then the beach with a line of foam.
    for (let i = 0; i < 6; i++) {
      const y = (horizon + 0.06 + i * 0.045 + rnd() * 0.01) * h;
      const sway = unit * 0.006;
      parts.push(
        `<path d="M0,${n(y)} C${n(w * 0.25)},${n(y - sway)} ${n(w * 0.5)},${n(y + sway)} ${n(w * 0.75)},${n(y - sway * 0.5)} S${n(w)},${n(y + sway)} ${n(w)},${n(y)}" fill="none" stroke="#ffffff" stroke-width="${n(unit * 0.0025)}" opacity="${(0.1 + i * 0.03).toFixed(2)}"/>`,
      );
    }
    const high = 0.76 + rnd() * 0.05;
    const low = 0.9 + rnd() * 0.05;
    const [yl, yr] = rnd() < 0.5 ? [high, low] : [low, high];
    const shore = `M0,${n(yl * h)} C${n(w * 0.3)},${n((yl + (yr - yl) * 0.1) * h - unit * 0.03)} ${n(w * 0.65)},${n((yl + (yr - yl) * 0.9) * h + unit * 0.03)} ${n(w)},${n(yr * h)}`;
    const sandNear = mix(p.sand, p.near, 0.25);
    parts.push(`<path d="${shore}" fill="none" stroke="#ffffff" stroke-width="${n(unit * 0.03)}" opacity="0.28" filter="url(#soft)"/>`);
    parts.push(`<path d="${shore} L${n(w)},${n(h)} L0,${n(h)} Z" fill="url(#sand)"/>`);
    parts.push(`<path d="${shore}" fill="none" stroke="#ffffff" stroke-width="${n(unit * 0.007)}" opacity="0.85"/>`);
    // Marram grass in one corner.
    const grassLeft = yl > yr;
    for (let i = 0; i < 46; i++) {
      const gx = (grassLeft ? rnd() * 0.3 : 0.7 + rnd() * 0.3) * w;
      const gh = unit * (0.05 + rnd() * 0.09);
      const lean = (rnd() - 0.5) * gh * 0.9;
      parts.push(`<path d="M${n(gx)},${n(h)} Q${n(gx + lean * 0.3)},${n(h - gh * 0.6)} ${n(gx + lean)},${n(h - gh)}" fill="none" stroke="${mix(sandNear, p.near, 0.4 + rnd() * 0.4)}" stroke-width="${n(unit * 0.004)}" stroke-linecap="round"/>`);
    }
  } else {
    // Fells: ridge behind ridge, each a little darker and lower, with mist between.
    const layers = 4;
    for (let i = 0; i < layers; i++) {
      const t = i / (layers - 1);
      const base = horizon - 0.02 + t * 0.06;
      // In a portrait frame the same ridge would tower; keep the skyline in proportion to the width.
      const amp = (0.34 - t * 0.14 + rnd() * 0.05) * Math.min(1, w / h);
      parts.push(`<path d="${ridge(rnd, w, h, base, amp, 0.55 - t * 0.35)}" fill="${mix(mix(p.far, p.sky[2], 0.3 * (1 - t)), p.near, t * 0.85)}"/>`);
      if (i < layers - 1) parts.push(`<rect y="${n((base - 0.12) * h)}" width="${w}" height="${n(0.16 * h)}" fill="url(#haze)" opacity="${(0.75 - t * 0.35).toFixed(2)}"/>`);
    }
    // The lake, holding a soft reflection of the hills.
    const lakeTop = horizon + 0.05;
    parts.push(`<rect y="${n(lakeTop * h)}" width="${w}" height="${n(h - lakeTop * h)}" fill="url(#water)"/>`);
    parts.push(`<rect y="${n(lakeTop * h)}" width="${w}" height="${n(0.13 * h)}" fill="url(#reflect)"/>`);
    if (p.sun) {
      for (let i = 0; i < 9; i++) {
        const y = (lakeTop + 0.015 + i * 0.024) * h;
        parts.push(`<ellipse cx="${n(sunX + (rnd() - 0.5) * unit * 0.04)}" cy="${n(y)}" rx="${n(unit * (0.05 + i * 0.012))}" ry="${n(unit * 0.003)}" fill="${p.sun}" opacity="${(0.34 - i * 0.03).toFixed(2)}"/>`);
      }
    }
    for (let i = 0; i < 5; i++) {
      const y = (lakeTop + 0.03 + rnd() * (1 - lakeTop - 0.06)) * h;
      const x = rnd() * w * 0.7;
      parts.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w * (0.12 + rnd() * 0.22))}" height="${n(unit * 0.002)}" fill="#ffffff" opacity="0.16"/>`);
    }
    // A near shore and a stand of pines framing one side.
    const shoreDark = mix(p.near, '#000000', 0.3);
    parts.push(`<path d="${ridge(rnd, w, h, 1.02, 0.1 + rnd() * 0.04, 0.05)}" fill="${shoreDark}"/>`);
    const left = rnd() < 0.5;
    const trees = 5 + Math.floor(rnd() * 4);
    for (let i = 0; i < trees; i++) {
      const tx = (left ? 0.02 + rnd() * 0.3 : 0.68 + rnd() * 0.3) * w;
      const th = unit * (0.2 + rnd() * 0.24);
      const tw = th * 0.3;
      const foot = h * (0.97 + rnd() * 0.03);
      let tree = `<rect x="${n(tx - tw * 0.06)}" y="${n(foot - th * 0.3)}" width="${n(tw * 0.12)}" height="${n(th * 0.3)}" fill="${shoreDark}"/>`;
      for (let k = 0; k < 5; k++) {
        const top = foot - th + (k * th * 0.72) / 5;
        const half = tw * (0.22 + k * 0.16);
        tree += `<path d="M${n(tx)},${n(top)} L${n(tx + half)},${n(top + th * 0.3)} L${n(tx - half)},${n(top + th * 0.3)} Z" fill="${shoreDark}"/>`;
      }
      parts.push(tree);
    }
  }

  // A few birds, and a gentle vignette to finish.
  const flock = 2 + Math.floor(rnd() * 4);
  const fx = (0.2 + rnd() * 0.6) * w;
  const fy = (0.14 + rnd() * 0.2) * h;
  for (let i = 0; i < flock; i++) {
    const bx = fx + (rnd() - 0.5) * unit * 0.22;
    const by = fy + (rnd() - 0.5) * unit * 0.09;
    const s = unit * (0.008 + rnd() * 0.006);
    parts.push(`<path d="M${n(bx - s)},${n(by)} Q${n(bx - s * 0.5)},${n(by - s * 0.7)} ${n(bx)},${n(by)} Q${n(bx + s * 0.5)},${n(by - s * 0.7)} ${n(bx + s)},${n(by)}" fill="none" stroke="${mix(p.near, '#000000', 0.2)}" stroke-width="${n(unit * 0.0022)}" stroke-linecap="round" opacity="0.7"/>`);
  }
  parts.push(`<rect width="${w}" height="${h}" fill="url(#vignette)"/>`);

  const glow = p.sun ?? '#ffffff';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="${horizon.toFixed(3)}">
    <stop offset="0" stop-color="${p.sky[0]}"/><stop offset="0.62" stop-color="${p.sky[1]}"/><stop offset="1" stop-color="${p.sky[2]}"/>
  </linearGradient>
  <radialGradient id="glow"><stop offset="0" stop-color="${glow}" stop-opacity="0.75"/><stop offset="0.35" stop-color="${glow}" stop-opacity="0.22"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
  <linearGradient id="water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.water[0]}"/><stop offset="1" stop-color="${p.water[1]}"/></linearGradient>
  <linearGradient id="sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sand}"/><stop offset="1" stop-color="${mix(p.sand, p.near, 0.45)}"/></linearGradient>
  <linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sky[2]}" stop-opacity="0"/><stop offset="0.7" stop-color="${p.sky[2]}" stop-opacity="0.55"/><stop offset="1" stop-color="${p.sky[2]}" stop-opacity="0"/></linearGradient>
  <linearGradient id="reflect" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.near}" stop-opacity="0.55"/><stop offset="1" stop-color="${p.near}" stop-opacity="0"/></linearGradient>
  <radialGradient id="vignette" cx="0.5" cy="0.5" r="0.75"><stop offset="0.55" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.32"/></radialGradient>
  <filter id="soft" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="${n(unit * 0.012)}"/></filter>
</defs>
${parts.join('\n')}
</svg>`;
}

/** Render a scene to a JPEG with a touch of film grain and an EXIF capture time. */
async function paint(shot: Shot, seed: number, takenLocal: { date: string; time: string }): Promise<Buffer> {
  const grain = await sharp({
    create: { width: shot.w, height: shot.h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 9 } },
  })
    .raw()
    .toBuffer();
  const stamp = `${takenLocal.date.replace(/-/g, ':')} ${takenLocal.time}:00`;
  return sharp(Buffer.from(sceneSvg(shot, seed)))
    .composite([{ input: grain, raw: { width: shot.w, height: shot.h, channels: 3 }, blend: 'soft-light' }])
    .withExif({ IFD0: { Make: 'Homewick', Model: 'Demo camera', DateTime: stamp }, IFD2: { DateTimeOriginal: stamp, DateTimeDigitized: stamp } })
    .jpeg({ quality: 86, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

interface DemoAlbum {
  title: string;
  description: string;
  /** Days from today of the album's date. */
  offset: number;
  shots: Shot[];
}

/** One year ago this week, so the "on this day" memories have something to show straight away. */
function yearAgoOffset(): number {
  const [y, m, d] = today.split('-').map(Number);
  const then = Date.UTC(y - 1, m - 1, m === 2 && d === 29 ? 28 : d);
  return Math.round((then - Date.UTC(y, m - 1, d)) / 86_400_000);
}

const DEMO_ALBUMS: DemoAlbum[] = [
  {
    title: 'A week in St Ives',
    description: 'Our seaside week in Cornwall — rock pools, pasties and one very brave paddle.',
    offset: yearAgoOffset(),
    shots: [
      { scene: 'coast', palette: 'noon', w: 1600, h: 1200, caption: 'First look at Porthmeor beach', favorite: true, dayOffset: -3, time: '11:20' },
      { scene: 'coast', palette: 'teal', w: 1200, h: 1600, caption: 'The harbour at high tide', dayOffset: -2, time: '16:05' },
      { scene: 'coast', palette: 'golden', w: 1800, h: 1200, caption: 'Chips on the sea wall', favorite: true, dayOffset: -2, time: '19:40' },
      { scene: 'coast', palette: 'dawn', w: 1600, h: 900, caption: 'Tom was up early for this one', dayOffset: -1, time: '06:10' },
      { scene: 'coast', palette: 'mist', w: 1400, h: 1400, caption: 'Sea mist rolling in', dayOffset: 0, time: '09:30' },
      { scene: 'coast', palette: 'noon', w: 1600, h: 1067, caption: 'Finn dug a moat right round the castle', dayOffset: 0, time: '13:15' },
      { scene: 'coast', palette: 'dusk', w: 1067, h: 1600, caption: 'Last light from the coast path', favorite: true, dayOffset: 1, time: '20:55' },
      { scene: 'coast', palette: 'golden', w: 1600, h: 1200, caption: 'One more paddle before home', dayOffset: 2, time: '18:25' },
    ],
  },
  {
    title: 'Lake District adventure',
    description: 'Four days of fells, tarns and soggy sandwiches near Keswick.',
    offset: -142,
    shots: [
      { scene: 'fells', palette: 'dawn', w: 1800, h: 1200, caption: 'Derwentwater before breakfast', favorite: true, dayOffset: 0, time: '06:45' },
      { scene: 'fells', palette: 'noon', w: 1600, h: 1200, caption: 'Halfway up Catbells', dayOffset: 0, time: '11:50' },
      { scene: 'fells', palette: 'mist', w: 1200, h: 1600, caption: 'The cloud came down on the way back', dayOffset: 1, time: '15:20' },
      { scene: 'fells', palette: 'teal', w: 1600, h: 900, caption: 'Maya spotted a heron from the jetty', dayOffset: 1, time: '17:35' },
      { scene: 'fells', palette: 'golden', w: 1600, h: 1067, caption: 'Golden hour at the campsite', favorite: true, dayOffset: 2, time: '19:10' },
      { scene: 'fells', palette: 'noon', w: 1400, h: 1400, caption: 'Picnic spot with a view', dayOffset: 2, time: '12:40' },
      { scene: 'fells', palette: 'dusk', w: 1600, h: 1200, caption: 'Counting stars over the lake', favorite: true, dayOffset: 2, time: '21:30' },
      { scene: 'fells', palette: 'golden', w: 1067, h: 1600, caption: 'One last look from the car park', dayOffset: 3, time: '17:05' },
    ],
  },
];

/* ───────────────── Helpers for the household areas (pets, meals, trips, home, cars, money) ───────────────── */

/** IsoDate `months` calendar months on from `date`; a day past the end of that month is pulled back to it. */
function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
/** IsoDate `months` calendar months from today (negative = ago). */
const monthsOn = (months: number): string => addMonths(today, months);
/** Whole days from today to `date` (negative = in the past). */
const offsetOf = (date: string): number => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
const firstOfMonth = (date: string): string => `${date.slice(0, 8)}01`;
const pence = (amount: number): number => Math.round(amount * 100) / 100;
const gbp = (amount: number): string => `${amount < 0 ? '-' : ''}£${Math.abs(amount).toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;
/** "2026-12-24" → "24 Dec 2026", for the paperwork. */
const longDate = (date: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

/** Offset of the first Saturday at least five weeks away that falls in spring (mid-April to mid-May). */
function springSaturday(): number {
  for (let o = 35; o < 420; o++) {
    const d = day(o);
    const month = Number(d.slice(5, 7));
    const dom = Number(d.slice(8, 10));
    if (weekday(d) === 6 && ((month === 4 && dom >= 10) || (month === 5 && dom <= 20))) return o;
  }
  return 120;
}

/** Whole calendar months from `from` to `to` (both IsoDates), counting a month once its day has come round. */
function monthsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
}

/** Monthly payment on a repayment mortgage (standard annuity sum, monthly compounding). */
function mortgagePayment(loan: number, ratePct: number, months: number): number {
  const r = ratePct / 100 / 12;
  return pence((loan * r) / (1 - (1 + r) ** -months));
}

/** What is left after `months` payments, with lump-sum overpayments made after the payment of the given month. */
function mortgageBalance(loan: number, ratePct: number, payment: number, months: number, lumps: Record<number, number> = {}): number {
  const r = ratePct / 100 / 12;
  let balance = loan;
  for (let m = 1; m <= months; m++) balance = balance * (1 + r) - payment - (lumps[m] ?? 0);
  return Math.round(balance);
}

/** Multipart upload of one file to the attachments feature. A refusal is a warning, not a failure. */
async function attach(ownerType: string, ownerId: ID, file: { name: string; mime: string; data: Buffer }, label?: string): Promise<Attachment | null> {
  const boundary = `----homewick-seed-${Math.random().toString(16).slice(2)}`;
  const field = (name: string, value: string): Buffer => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const payload = Buffer.concat([
    field('ownerType', ownerType),
    field('ownerId', ownerId),
    ...(label ? [field('label', label)] : []),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: 'POST',
    url: '/api/attachments',
    headers: { cookie: adminCookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  try {
    return unwrap<Attachment[]>('POST', '/api/attachments', res)[0] ?? null;
  } catch (err) {
    if (!(err instanceof ApiFailure)) throw err;
    noteRefused(err, ` [${ownerType}: ${file.name}]`);
    return null;
  }
}

/** A small, valid one-page PDF (A4, Helvetica) built by hand: a heading and a few lines of text. */
function makePdf(heading: string, lines: string[]): Buffer {
  // Standard fonts only know Latin-1; the pound sign is octal 243 in WinAnsi, anything else unusual becomes "?".
  const text = (s: string): string =>
    s
      .replace(/[’‘]/g, "'")
      .replace(/[–—]/g, '-')
      .replace(/[\\()]/g, (c) => `\\${c}`)
      .replace(/[^\x20-\x7e]/g, (c) => (c === '£' ? '\\243' : '?'));
  const body = [
    'BT /F2 18 Tf 56 770 Td',
    `(${text(heading)}) Tj`,
    '/F1 11 Tf 0 -14 Td',
    ...lines.map((line) => `0 -17 Td (${text(line)}) Tj`),
    'ET',
    '0.75 w 56 760 m 539 760 l S',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A placeholder food photo: a dish on a wooden table seen from above, speckled with `food` colours. */
async function paintDish(seed: number, food: string[], dish: string): Promise<Buffer> {
  const w = 1200;
  const h = 900;
  const rnd = mulberry32(seed);
  const cx = w / 2;
  const cy = h / 2 + 10;
  const r = 300;
  const parts: string[] = [`<rect width="${w}" height="${h}" fill="url(#table)"/>`];
  for (let i = 1; i < 6; i++) parts.push(`<rect x="0" y="${n((h / 6) * i + (rnd() - 0.5) * 20)}" width="${w}" height="3" fill="#3b2415" opacity="0.35"/>`);
  parts.push(`<ellipse cx="${cx + 14}" cy="${cy + 22}" rx="${r + 46}" ry="${r + 40}" fill="#000000" opacity="0.28" filter="url(#soft)"/>`);
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${r + 40}" fill="${dish}"/>`);
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${r + 8}" fill="${mix(dish, '#000000', 0.12)}"/>`);
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${food[0]}"/>`);
  for (let i = 0; i < 520; i++) {
    const angle = rnd() * Math.PI * 2;
    const dist = Math.sqrt(rnd()) * (r - 14);
    const size = 8 + rnd() * 22;
    const colour = mix(food[Math.floor(rnd() * food.length)], '#000000', rnd() * 0.18);
    parts.push(
      `<ellipse cx="${n(cx + Math.cos(angle) * dist)}" cy="${n(cy + Math.sin(angle) * dist)}" rx="${n(size)}" ry="${n(size * (0.55 + rnd() * 0.4))}" fill="${colour}" opacity="${(0.55 + rnd() * 0.4).toFixed(2)}" transform="rotate(${n(rnd() * 180)} ${n(cx + Math.cos(angle) * dist)} ${n(cy + Math.sin(angle) * dist)})"/>`,
    );
  }
  // A serving spoon resting on the rim.
  parts.push(`<g transform="rotate(-32 ${cx + r} ${cy + r - 120})"><rect x="${cx + r - 20}" y="${cy + r - 132}" width="250" height="18" rx="9" fill="#c9ccd1"/><ellipse cx="${cx + r - 40}" cy="${cy + r - 123}" rx="58" ry="38" fill="#d9dce0"/></g>`);
  parts.push(`<rect width="${w}" height="${h}" fill="url(#vignette)"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs>
  <linearGradient id="table" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8a5a36"/><stop offset="1" stop-color="#5e3a22"/></linearGradient>
  <radialGradient id="vignette" cx="0.5" cy="0.5" r="0.75"><stop offset="0.55" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.35"/></radialGradient>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
${parts.join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 84 }).toBuffer();
}

/* ───────────────────────────────── Main ───────────────────────────────── */

/** A six-digit PIN that passes the grown-ups' rules, for a household on an ordinary server. */
function newPin(birthdays: string[], taken: string[] = []): string {
  for (;;) {
    const pin = String(randomInt(1_000_000)).padStart(6, '0');
    if (!taken.includes(pin) && !pinProblem(pin, 'adult', birthdays)) return pin;
  }
}

type Profile = 'family' | 'showcase';
const PROFILES: Profile[] = ['family', 'showcase'];

/** `--profile showcase`, `--profile=showcase` or HOMEWICK_SEED_PROFILE; `family` by default. */
function profileFromArgs(argv: string[] = process.argv.slice(2)): Profile | null {
  let value = envValue('HOMEWICK_SEED_PROFILE') || 'family';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--profile') value = argv[i + 1] ?? '';
    else if (argv[i].startsWith('--profile=')) value = argv[i].slice('--profile='.length);
  }
  return (PROFILES as string[]).includes(value) ? (value as Profile) : null;
}

async function main(): Promise<number> {
  restrictNewFiles();
  const profile = profileFromArgs();
  if (!profile) {
    console.error(`Unknown profile. Use --profile ${PROFILES.join(' or --profile ')}.`);
    return 1;
  }
  // The showcase runs in demo mode: simulated integrations, and nothing ever leaves this machine.
  if (profile === 'showcase') process.env.HOMEWICK_DEMO = '1';

  // Demo data never goes into a real household's folder: empty, or already marked as a demo, only.
  const dataDir = loadConfig().dataDir;
  if (!isDemoDataDir(dataDir)) {
    if (!isEmptyDir(dataDir)) {
      console.error(
        [
          `Not seeding: ${dataDir} already holds data and is not a demo folder.`,
          '',
          'The demo seed only fills an empty folder (or one it made itself), so it can never mix made-up data into a real household.',
          'Point DATA_DIR at an empty folder instead, e.g.',
          `  DATA_DIR=/tmp/homewick-demo npm run seed${profile === 'showcase' ? ' -- --profile showcase' : ''}`,
        ].join('\n'),
      );
      return 1;
    }
    markDemoDataDir(dataDir, profile);
  }

  app = await buildApp({ disableJobs: true });
  await app.ready();
  // The sample household is built through the app's own routes, people and photos included: the demo's
  // visitor rules (core/demo-guard.ts) do not apply to the server building its own household.
  pauseDemoGuard(app);

  const status = await call<AuthStatus>('GET', '/api/auth/status');
  if (status.setupComplete) {
    console.log(
      [
        `This demo folder already has a household ("${status.householdName}") — leaving it exactly as it is.`,
        '',
        'The demo seed never changes or removes existing data.',
        `Data folder: ${app.config.dataDir}`,
        'To start again, use an empty folder (or empty this one: it only ever held demo data).',
      ].join('\n'),
    );
    return 0;
  }

  console.log(`Seeding the ${profile} demo household into ${app.config.dataDir}${app.config.demo ? ' (demo mode: integrations simulated)' : ''}\n`);

  /* ── Household and members ── */
  // Grown-ups must have a PIN (and an easy one like 1234 is refused); the children have none, as usual.
  // A demo server uses the PINs in core/demo-household.ts, which its sign-in page lists. Any other gets new ones.
  const members: Record<'kate' | 'tom' | 'maya' | 'finn', Member | null> = { kate: null, tom: null, maya: null, finn: null };
  // Dates the story hangs on (all relative to today).
  const sat0 = nextDow(6, 1); // the coming Saturday
  const awaySat = nextDow(6, 10); // a weekend away
  const partySat = awaySat + 7; // Finn's birthday party
  const finnBirthday = partySat - 2;
  const born = { kate: birthdayFor(75, 42), tom: birthdayFor(-60, 43), maya: birthdayFor(-150, 11), finn: birthdayFor(finnBirthday, 8) };
  let PINS: { kate: string; tom: string };
  if (app.config.demo) PINS = { kate: demoPerson('Kate')!.pin!, tom: demoPerson('Tom')!.pin! };
  else {
    const kate = newPin(Object.values(born));
    PINS = { kate, tom: newPin(Object.values(born), [kate]) };
  }
  const breakSat = partySat + 7; // a school break: Saturday to the Sunday nine days on
  const breakName = schoolBreakName(day(breakSat + 2));
  const insetDay = nextDow(5, 10);
  // No school on the inset day or during the break (nor at Christmas or in the summer: core/demo-calendar.ts).
  const termBreaks: TermBreak[] = [
    { start: day(insetDay), end: day(insetDay) },
    { start: day(breakSat), end: day(breakSat + 8) },
  ];

  {
    const setup: SetupInput = {
      householdName: 'The Robinsons',
      member: { name: 'Kate', color: '#D9603B', avatar: '🦊', birthday: born.kate, pin: PINS.kate },
      locationName: 'Larkmoor',
      latitude: HOME.latitude,
      longitude: HOME.longitude,
      timezone: TZ,
    };
    // A server started for seeding may have made itself a setup code: the seed is run by whoever runs the server.
    const res = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { ...setup, ...(app.config.setupToken ? { setupToken: app.config.setupToken } : {}) } });
    if (res.statusCode !== 200) {
      console.error(`Could not create the household: ${describeFailure('POST', '/api/auth/setup', res.statusCode, res.body)}`);
      return 1;
    }
    adminCookie = cookieFrom(res);
    members.kate = (res.json() as Session).member;
    console.log('  done:    Household — The Robinsons, Larkmoor (admin: Kate)');
  }

  await step('Family members', async () => {
    const inputs: [keyof typeof members, MemberInput][] = [
      ['tom', { name: 'Tom', role: 'adult', color: '#2F7F86', avatar: '🐻', birthday: born.tom, pin: PINS.tom }],
      ['maya', { name: 'Maya', role: 'child', color: '#8A5CB8', avatar: '🦄', birthday: born.maya }],
      ['finn', { name: 'Finn', role: 'child', color: '#3E8E5A', avatar: '🦁', birthday: born.finn }],
    ];
    // Adding people is confirmed with the admin's PIN.
    for (const [key, input] of inputs) members[key] = await attempt<Member>('POST', '/api/members', { ...input, parentPin: PINS.kate });
    const made = inputs.filter(([key]) => members[key]).map(([, input]) => input.name);
    return `Kate, ${made.join(', ')} (Finn turns 8 on ${day(finnBirthday)})`;
  });

  const id = (key: keyof typeof members): ID[] => (members[key] ? [members[key]!.id] : []);
  const ids = (...keys: (keyof typeof members)[]): ID[] => keys.flatMap(id);
  const one = (key: keyof typeof members): ID | null => members[key]?.id ?? null;
  const kids = ids('maya', 'finn');

  await step('Settings', async () => {
    const schoolHolidays: SchoolHoliday[] = [
      { name: 'Inset day', start: day(insetDay), end: day(insetDay) },
      { name: breakName, start: day(breakSat), end: day(breakSat + 8) },
    ];
    const patch: SettingsPatch = {
      interests: ['walking', 'musicals', 'castles', 'swimming', 'cycling', 'board games'],
      schoolHolidays,
      searchRadiusKm: 40,
    };
    await call('PATCH', '/api/settings', patch);
    return `6 interests, school holidays: Inset day (${day(insetDay)}) and ${breakName} (${day(breakSat)} to ${day(breakSat + 8)})`;
  });

  // The family has been here for years: no "Finish setting up" card on Today.
  await step('Guided set-up', async () => {
    await call('PUT', '/api/onboarding', { dismissed: true });
    return 'marked as finished (the household is already set up)';
  });

  /* ── Calendar ── */
  await step('Calendar events', async () => {
    const categories = await call<Category[]>('GET', '/api/categories');
    const cat = (name: string): ID | null => {
      const want = name.toLowerCase();
      const hit = categories.find((c) => c.name.toLowerCase() === want) ?? categories.find((c) => c.name.toLowerCase().startsWith(want.split(' ')[0]));
      return hit?.id ?? null;
    };
    const family = cat('Family');
    const school = cat('School');
    const work = cat('Work');
    const health = cat('Health');
    const sports = cat('Sports & clubs');
    const social = cat('Social');
    const travel = cat('Travel');
    const birthdays = cat('Birthdays');
    const tripTitle = /half-term/i.test(breakName) ? 'Half-term trip to Cornwall' : 'Holiday trip to Cornwall';

    // Term-time routines repeat weekly, but stop for the holidays and start again after them: one repeating event per stretch of term.
    const termly = (byday: string, weekdays: number[], make: (first: number, rrule: string) => EventInput): EventInput[] =>
      termRuns(today, termBreaks, weekdays).map((r) => make(r.first, `FREQ=WEEKLY;BYDAY=${byday}${r.until ? `;UNTIL=${r.until.replaceAll('-', '')}` : ''}`));

    const events: EventInput[] = [
      // Regular fixtures: school days, then the weekend's football and Sunday lunch.
      ...termly('MO,TU,WE,TH,FR', [1, 2, 3, 4, 5], (first, rrule) => timed(first, '08:30', '08:55', { title: 'School run', categoryId: school, memberIds: ids('tom', 'maya', 'finn'), location: SCHOOL_NAME, rrule, reminders: [15] })),
      ...termly('SA', [6], (first, rrule) => timed(first, '09:30', '10:30', { title: 'Football training', categoryId: sports, memberIds: id('finn'), location: 'Larkmoor Park', description: 'Boots, shin pads and a water bottle.', rrule, reminders: [60] })),
      ...termly('TU', [2], (first, rrule) => timed(first, '17:00', '17:45', { title: 'Swimming lessons', categoryId: sports, memberIds: kids, location: 'Larkmoor Leisure Pool', rrule, reminders: [45] })),
      ...termly('TH', [4], (first, rrule) => timed(first, '16:15', '16:45', { title: 'Piano lesson', categoryId: sports, memberIds: id('maya'), location: `Music room, ${SCHOOL_NAME}`, description: 'Grade 2 pieces — remember the practice diary.', rrule, reminders: [30] })),
      timed(nextDow(0, 0), '12:30', '14:30', { title: 'Sunday roast', categoryId: family, memberIds: [], location: 'Home', description: 'Tom cooks. Grandma and Grandad join on the first Sunday of the month.', rrule: 'FREQ=WEEKLY;BYDAY=SU' }),

      // Today.
      allDay(0, 1, { title: 'Library books due back', categoryId: school, memberIds: kids }),
      timed(0, '17:00', '17:30', { title: 'Video call with Grandma and Grandad', categoryId: family, memberIds: [] }),
      timed(0, '18:30', '20:15', { title: 'Family film night', categoryId: family, memberIds: [], location: 'Home', description: "Finn's turn to choose. Popcorn is on the shopping list." }),

      // Tomorrow.
      allDay(termDay(today, termBreaks, 1), 1, { title: 'PE kit day', categoryId: school, memberIds: kids, reminders: [900] }),
      timed(17, '09:00', '10:00', { title: 'Boiler service', categoryId: family, memberIds: id('kate'), location: 'Home', description: 'Engineer arriving between 9 and 10.' }),
      timed(1, '10:30', '15:30', { title: 'Client workshop', categoryId: work, memberIds: id('kate'), location: 'Kestrel Bridge Business Park, Larkmoor', reminders: [60] }),
      timed(1, '19:00', '20:00', { title: 'Five-a-side', categoryId: sports, memberIds: id('tom'), location: 'Larkmoor Sports Centre' }),

      // The next week or so.
      timed(notChristmas(nextSchoolDay(2)), '10:00', '11:00', { title: 'Coffee with Priya', categoryId: social, memberIds: id('kate'), location: 'High Street, Larkmoor' }),
      timed(notChristmas(nextSchoolDay(3)), '16:00', '16:40', { title: 'Dentist check-ups', categoryId: health, memberIds: ids('kate', 'maya', 'finn'), location: 'Larkspur Dental Practice, Larkmoor', reminders: [60, 1440] }),
      allDay(termDay(today, termBreaks, 3, [5]), 1, { title: 'School bake sale', categoryId: school, memberIds: kids, description: 'Bring a dozen cakes to the office before registration.', reminders: [900] }),
      timed(notChristmas(nextDow(5, 5)), '19:30', '22:30', { title: 'Date night', categoryId: social, memberIds: ids('kate', 'tom'), location: 'The Wharf, Larkmoor', description: 'Table booked for 7.45. Grandma is babysitting.', reminders: [120] }),
      timed(notChristmas(nextDow(4, 6)), '19:00', '22:00', { title: 'Work dinner', categoryId: work, memberIds: id('tom'), location: 'Old Town, Larkmoor' }),
      timed(termDay(today, termBreaks, 6, [3]), '17:30', '18:30', { title: "Parents' evening", categoryId: school, memberIds: ids('kate', 'tom'), location: SCHOOL_NAME, description: 'Maya 5.30pm with Mr Hughes, Finn 6.00pm with Miss Carter.', reminders: [120] }),
      timed(sat0, '09:00', '09:45', { title: 'Recycling centre run', categoryId: family, memberIds: id('tom'), location: 'Larkmoor Recycling Centre' }),
      timed(sat0, '11:00', '12:00', { title: 'Haircuts', categoryId: family, memberIds: kids, location: 'Wrenfield Parade, Larkmoor' }),
      timed(sat0 + 1, '14:30', '16:45', { title: 'Family matinee', categoryId: social, memberIds: [], location: 'Larkmoor Playhouse, Playhouse Yard', description: 'Tickets are on Kate\'s phone. Doors open at 2.', reminders: [90] }),
      allDay(nextDow(2, 9), 2, { title: 'Tom in Manchester', categoryId: work, memberIds: id('tom'), location: 'Manchester', description: '07.30 train from Larkmoor station on Tuesday, back late Wednesday.', reminders: [900] }),

      // Further out.
      allDay(awaySat, 2, { title: 'Weekend away on the Gower', categoryId: travel, memberIds: [], location: 'Rhossili, Gower Peninsula', description: 'Cottage from 3pm Saturday. Pack wellies and the kite.', reminders: [900] }),
      timed(notChristmas(nextDow(3, awaySat + 2)), '20:00', '21:30', { title: 'Book club', categoryId: social, memberIds: id('kate'), location: "Priya's house" }),
      timed(termDay(today, termBreaks, awaySat + 3), '09:00', '15:15', { title: 'School trip to the Maritime Museum', categoryId: school, memberIds: id('maya'), location: 'Larkmoor Maritime Museum', description: 'Packed lunch and a waterproof coat.', reminders: [720] }),
      timed(notChristmas(nextSchoolDay(awaySat + 4)), '15:45', '16:15', { title: 'Optician', categoryId: health, memberIds: id('maya'), location: 'Larkmoor Opticians, High Street', reminders: [60] }),
      timed(partySat, '14:00', '16:00', { title: "Finn's birthday party", categoryId: birthdays, memberIds: id('finn'), location: 'Larkmoor Trampoline Park', description: 'Twelve children. Cake and party bags to bring; socks essential.', reminders: [1440, 120] }),
      timed(partySat + 1, '10:00', '11:30', { title: 'Football match (home)', categoryId: sports, memberIds: id('finn'), location: 'Larkmoor Park', description: 'Kick-off at 10. Tom is on half-time oranges.' }),
      timed(notChristmas(nextSchoolDay(partySat + 2)), '08:30', '09:30', { title: 'Car MOT', categoryId: family, memberIds: id('tom'), location: 'Larkmoor Motors, Moorhen Lane', reminders: [1440] }),
      timed(partySat + 6, '17:30', '10:00', { title: "Sleepover at Ella's", categoryId: social, memberIds: id('maya'), description: 'Sleeping bag, toothbrush and a present for Ella.' }),
      allDay(breakSat + 2, 4, { title: tripTitle, categoryId: travel, memberIds: [], location: 'St Ives, Cornwall', description: 'Monday to Thursday. Check the packing list before we go.', reminders: [900] }),
      timed(breakSat + 6, '10:00', '15:00', { title: 'Day out at Larkmoor Wildlife Park', categoryId: family, memberIds: [], location: 'Larkmoor Wildlife Park' }),
      allDay(breakSat + 7, 2, { title: 'Grandma and Grandad staying', categoryId: family, memberIds: [], description: 'Arriving Saturday lunchtime. Spare room needs making up.' }),
    ];

    let made = 0;
    for (const input of events) if (await attempt<CalendarEvent>('POST', '/api/events', input)) made++;
    const recurring = events.filter((e) => e.rrule).length;
    return `${made} of ${events.length} events over the next six weeks (${recurring} recurring), using ${categories.length} categories`;
  });

  /* ── Lists ── */
  let shoppingListId: ID | null = null;
  await step('Lists', async () => {
    const lists = await call<List[]>('GET', '/api/lists');
    const findOrCreate = async (type: List['type'], input: ListInput): Promise<List | null> =>
      lists.find((l) => l.type === type && !l.archived) ?? (await attempt<List>('POST', '/api/lists', input));

    const addItems = async (list: List | null, items: (ListItemInput & { done?: boolean })[]): Promise<number> => {
      if (!list) return 0;
      let count = 0;
      for (const { done, ...input } of items) {
        const item = await attempt<ListItem>('POST', `/api/lists/${list.id}/items`, input);
        if (!item) continue;
        count++;
        if (done) await attempt<ListItem>('PATCH', `/api/lists/${list.id}/items/${item.id}`, { done: true });
      }
      return count;
    };

    const shopping = await findOrCreate('shopping', { name: 'Shopping', type: 'shopping', icon: '🛒' });
    shoppingListId = shopping?.id ?? null;
    const shoppingCount = await addItems(shopping, [
      { text: 'Semi-skimmed milk', quantity: '4 pints' },
      { text: 'Wholemeal bread' },
      { text: 'Eggs', quantity: '12' },
      { text: 'Bananas', quantity: '6' },
      { text: 'Apples' },
      { text: 'Broccoli' },
      { text: 'Carrots', quantity: '1kg', done: true },
      { text: 'Cheddar cheese' },
      { text: 'Yoghurts', quantity: '8' },
      { text: 'Butter', done: true },
      { text: 'Chicken thighs', quantity: '1kg' },
      { text: 'Pasta', quantity: '500g' },
      { text: 'Chopped tomatoes', quantity: '4 tins' },
      { text: 'Porridge oats' },
      { text: 'Popcorn', notes: 'For film night' },
      { text: 'Orange juice' },
      { text: 'Birthday candles', notes: "For Finn's cake" },
      { text: 'Washing-up liquid' },
      { text: 'Toothpaste' },
    ]);

    const todo = await findOrCreate('todo', { name: 'To-do', type: 'todo', icon: '✅' });
    const todoCount = await addItems(todo, [
      { text: 'Reply to school about the Maritime Museum trip', assigneeId: one('kate'), dueDate: day(2) },
      { text: 'Renew the library books', assigneeId: one('maya'), dueDate: day(1) },
      { text: 'Book the car in for its MOT', assigneeId: one('tom'), dueDate: day(5) },
      { text: "Order Finn's birthday cake", assigneeId: one('kate'), dueDate: day(Math.max(3, finnBirthday - 7)), notes: 'He has asked for a football pitch.' },
      { text: "Buy a present for Ella's sleepover", dueDate: day(partySat + 4) },
      { text: 'Fix the back gate latch', assigneeId: one('tom') },
      { text: 'Sort outgrown uniform for the swap shop' },
      { text: 'Send party invitations', assigneeId: one('finn'), dueDate: day(4) },
      { text: 'Book train tickets to Manchester', assigneeId: one('tom'), done: true },
      { text: 'Pay the window cleaner', done: true },
    ]);

    const packing = await attempt<List>('POST', '/api/lists', { name: 'Holiday packing', type: 'custom', icon: '🧳', color: '#2F7F86' } satisfies ListInput);
    const packingCount = await addItems(packing, [
      { text: 'Booking confirmation', section: 'Documents', done: true },
      { text: 'Car park pass', section: 'Documents' },
      { text: 'Waterproof coats', section: 'Clothes', quantity: '4' },
      { text: 'Walking boots', section: 'Clothes' },
      { text: 'Swimming costumes and towels', section: 'Clothes' },
      { text: 'Warm jumpers', section: 'Clothes' },
      { text: 'Wellies', section: 'Clothes', done: true },
      { text: 'Toothbrushes and toothpaste', section: 'Wash bag' },
      { text: 'Sun cream', section: 'Wash bag' },
      { text: 'First aid kit', section: 'Wash bag', done: true },
      { text: "Finn's teddy", section: 'Children', assigneeId: one('finn') },
      { text: 'Colouring books and pens', section: 'Children', assigneeId: one('maya') },
      { text: 'Kite', section: 'Children' },
      { text: 'Tablets and chargers', section: 'Children' },
      { text: 'Snacks for the journey', section: 'Car' },
      { text: 'Phone chargers', section: 'Car' },
      { text: 'Bucket and spades', section: 'Car' },
    ]);

    // Pin the shopping list to the wall display.
    if (shoppingListId) await attempt('PATCH', '/api/settings', { display: { pinnedListIds: [shoppingListId] } } satisfies SettingsPatch);

    return `Shopping (${shoppingCount} items), To-do (${todoCount}), Holiday packing (${packingCount}); Shopping pinned to the wall display`;
  });

  /* ── Chores ── */
  await step('Chores', async () => {
    const start = day(-14);
    const inputs: ChoreInput[] = [
      { title: 'Lay the table', icon: '🍽️', points: 2, assigneeIds: kids, rotation: 'rotate', rrule: 'FREQ=DAILY', startDate: start },
      { title: 'Load the dishwasher', icon: '🫧', points: 3, assigneeIds: ids('kate', 'tom', 'maya'), rotation: 'rotate', rrule: 'FREQ=DAILY', startDate: start },
      { title: 'Feed Biscuit the cat', icon: '🐈', points: 1, assigneeIds: kids, rotation: 'anyone', rrule: 'FREQ=DAILY', startDate: start },
      { title: 'Reading practice', icon: '📚', points: 2, assigneeIds: kids, rotation: 'fixed', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', startDate: start },
      { title: 'Water the plants', icon: '🪴', points: 2, assigneeIds: ids('finn', 'maya'), rotation: 'rotate', rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', startDate: start },
      { title: 'Put the bins out', icon: '🗑️', points: 3, assigneeIds: ids('tom', 'kate'), rotation: 'rotate', rrule: 'FREQ=WEEKLY;BYDAY=WE', startDate: start },
      { title: 'Tidy your bedroom', icon: '🛏️', points: 5, assigneeIds: kids, rotation: 'fixed', rrule: 'FREQ=WEEKLY;BYDAY=SA', startDate: start },
      { title: 'Hoover downstairs', icon: '🧹', points: 5, assigneeIds: ids('kate', 'tom'), rotation: 'rotate', rrule: 'FREQ=WEEKLY;BYDAY=SU', startDate: start },
    ];
    let made = 0;
    for (const input of inputs) if (await attempt<Chore>('POST', '/api/chores', input)) made++;

    // Tick off most of the past week (and a little of today) so the scores look lived-in.
    const schedule = await call<ChoreOccurrence[]>('GET', `/api/chores/schedule?from=${day(-7)}&to=${today}`);
    const rnd = mulberry32(20240611);
    const everyone = ids('kate', 'tom', 'maya', 'finn');
    let ticked = 0;
    for (const occ of schedule) {
      const roll = rnd();
      const picker = rnd();
      if (occ.done || roll > (occ.date === today ? 0.35 : 0.8)) continue;
      const doer = occ.assigneeId ?? (kids.length ? kids : everyone)[Math.floor(picker * (kids.length || everyone.length))];
      const body = { date: occ.date, memberId: doer, ...(occ.assigneeId ? { assigneeId: occ.assigneeId } : {}) };
      if (await attempt<ChoreOccurrence>('POST', `/api/chores/${occ.choreId}/complete`, body)) ticked++;
    }
    return `${made} chores with rotations, ${ticked} of ${schedule.length} turns from the past week ticked off`;
  });

  /* ── Bin days ── */
  await step('Bin days', async () => {
    const thursday = nextDow(4, 0);
    const inputs: BinInput[] = [
      { name: 'General waste', color: '#3B3F45', icon: '🗑️', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: day(thursday), notes: 'Black wheelie bin. Out by 7am.' },
      { name: 'Recycling', color: '#2F7F4F', icon: '♻️', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: day(thursday - 7), notes: 'Green and black boxes, blue bag for card. Alternates with general waste.' },
      { name: 'Food waste', color: '#9A6A3A', icon: '🥕', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: day(thursday - 7), notes: 'Brown caddy, every week.' },
    ];
    let made = 0;
    for (const input of inputs) if (await attempt<Bin>('POST', '/api/bins', input)) made++;
    return `${made} bins: general waste and recycling on alternate Thursdays, food waste weekly (next collection ${day(thursday)})`;
  });

  /* ── Places and place reminders ── */
  await step('Places and reminders', async () => {
    const home = await attempt<Place>('POST', '/api/places', {
      name: 'Home',
      kind: 'home',
      icon: '🏠',
      address: 'Larkmoor',
      latitude: HOME.latitude,
      longitude: HOME.longitude,
      radiusM: 120,
    } satisfies PlaceInput);
    const school = await attempt<Place>('POST', '/api/places', {
      name: 'School',
      kind: 'school',
      icon: '🏫',
      address: `${SCHOOL_NAME}, Larkmoor`,
      latitude: 52.2061,
      longitude: -1.2035,
      radiusM: 150,
    } satisfies PlaceInput);

    let reminders = 0;
    if (school) {
      const input: PlaceReminderInput = { placeId: school.id, trigger: 'arrive', text: 'Hand the signed trip form in at the office', memberId: one('tom'), repeat: false };
      if (await attempt<PlaceReminder>('POST', '/api/place-reminders', input)) reminders++;
    }
    if (home) {
      const input: PlaceReminderInput = { placeId: home.id, trigger: 'leave', text: 'Have you got the swimming bags?', memberId: one('kate'), repeat: true };
      if (await attempt<PlaceReminder>('POST', '/api/place-reminders', input)) reminders++;
    }
    return `${[home, school].filter(Boolean).length} saved places (Home, School), ${reminders} place reminder${reminders === 1 ? '' : 's'}`;
  });

  /* ── Renewals and bills (adults only) ── */
  await step('Renewals and bills', async () => {
    const inputs: RenewalInput[] = [
      { kind: 'broadband', title: 'Broadband contract ends', provider: 'Wendlebrook Fibre', renewalDate: day(9), repeatMonths: 18, price: 32, pricePeriod: 'month', currency: 'GBP', autoRenews: true, memberIds: id('tom'), notes: 'Out of contract after this date and the price goes up. Ring to haggle or switch.' },
      { kind: 'car-insurance', title: 'Car insurance — the Octavia', provider: 'Larkmoor Mutual', renewalDate: day(24), repeatMonths: 12, price: 486, pricePeriod: 'year', currency: 'GBP', autoRenews: true, memberIds: id('kate'), notes: 'Both of us are named drivers. Nine years no-claims.' },
      { kind: 'mot', title: 'MOT — the Octavia', provider: 'Larkmoor Motors', renewalDate: day(52), repeatMonths: 12, price: 54.85, pricePeriod: 'year', currency: 'GBP', autoRenews: false, memberIds: id('tom'), notes: 'Book a fortnight ahead; ask them to look at the rear wiper.' },
      { kind: 'home-insurance', title: 'Home insurance — buildings and contents', provider: 'Wendleshire Home Insurance', renewalDate: day(96), repeatMonths: 12, price: 312, pricePeriod: 'year', currency: 'GBP', autoRenews: true, memberIds: id('kate'), notes: 'Bikes are listed separately on the policy.' },
      { kind: 'tv-licence', title: 'TV licence', provider: 'TV Licensing', renewalDate: day(141), repeatMonths: 12, price: 174.5, pricePeriod: 'year', currency: 'GBP', autoRenews: true, notes: '' },
      { kind: 'boiler-service', title: 'Boiler service', provider: 'Local gas engineer', renewalDate: day(17), repeatMonths: 12, price: 90, pricePeriod: 'year', currency: 'GBP', autoRenews: false, memberIds: id('tom'), notes: 'Needs someone in between 8 and 12.' },
      { kind: 'passport', title: "Maya's passport expires", provider: 'HM Passport Office', renewalDate: day(205), repeatMonths: null, price: null, autoRenews: false, memberIds: id('kate'), notes: 'Child passports last five years. Renew before booking the summer holiday.' },
    ];
    let made = 0;
    for (const input of inputs) if (await attempt<RenewalView>('POST', '/api/renewals', input)) made++;

    const tariff: EnergyTariffInput = {
      supplier: 'Larkmoor Energy',
      tariffName: 'Fixed Saver 12 month',
      type: 'fixed',
      fixedUntil: day(40),
      electricityUnitRate: 25.4,
      electricityStandingCharge: 53.2,
      gasUnitRate: 6.3,
      gasStandingCharge: 31.6,
      annualElectricityKwh: 2900,
      annualGasKwh: 11500,
      exitFee: 50,
    };
    // The energy half may not exist yet even when renewals do; that is not a reason to call the whole step skipped.
    let energy: EnergyTariff | null = null;
    try {
      energy = await attempt<EnergyTariff>('PUT', '/api/energy/tariff', tariff);
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
    }
    return `${made} renewals (broadband, car insurance, MOT, home insurance and more)${energy ? `, energy deal fixed until ${day(40)}` : ''}`;
  });

  /* ── Photo albums ── */
  await step('Photo albums', async () => {
    let photoCount = 0;
    let favourites = 0;
    let albums = 0;
    for (const [a, demo] of DEMO_ALBUMS.entries()) {
      const albumDate = day(demo.offset);
      const album = await attempt<Album>('POST', '/api/albums', { title: demo.title, description: demo.description, date: albumDate } satisfies AlbumInput);
      if (!album) continue;
      albums++;

      const files: { name: string; data: Buffer }[] = [];
      for (const [i, shot] of demo.shots.entries()) {
        const data = await paint(shot, 1000 * (a + 1) + i * 37, { date: addDays(albumDate, shot.dayOffset), time: shot.time });
        files.push({ name: `${demo.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(i + 1).padStart(2, '0')}.jpg`, data });
      }

      // Upload four at a time; the server answers with the photos in upload order.
      const uploaded: (Photo | null)[] = [];
      for (let i = 0; i < files.length; i += 4) {
        const batch = files.slice(i, i + 4);
        try {
          uploaded.push(...(await upload<Photo[]>(`/api/albums/${album.id}/photos`, batch)));
        } catch (err) {
          if (!(err instanceof ApiFailure)) throw err;
          noteRefused(err);
          uploaded.push(...batch.map(() => null));
        }
      }
      let cover: ID | null = null;
      for (const [i, photo] of uploaded.entries()) {
        if (!photo) continue;
        photoCount++;
        const shot = demo.shots[i];
        if (shot.favorite) favourites++;
        if (shot.favorite && !cover) cover = photo.id;
        await attempt<Photo>('PATCH', `/api/photos/${photo.id}`, { caption: shot.caption, favorite: Boolean(shot.favorite) });
      }
      if (cover) await attempt<Album>('PATCH', `/api/albums/${album.id}`, { coverPhotoId: cover });
    }
    return `${albums} albums, ${photoCount} generated photos (${favourites} marked as favourites for the slideshow)`;
  });

  /* ───────────── Household areas: pets, meals, trips, occasions, home, cars, money ───────────── */

  type Who = keyof typeof members;
  // Sign-ins for the other members (grown-ups with their PIN, children without), made when first needed and closed at the end.
  // Everyone signs in on the household's trusted device the seed set it up on.
  const loginAs = (key: Who, member: Member) =>
    app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOf(adminCookie) }, payload: { memberId: member.id, ...(key in PINS ? { pin: PINS[key as keyof typeof PINS] } : {}) } });
  const sessions = new Map<Who, string>();
  const cookieOf = async (key: Who): Promise<string | null> => {
    if (key === 'kate') return adminCookie;
    const member = members[key];
    if (!member) return null;
    const known = sessions.get(key);
    if (known) return known;
    const res = await loginAs(key, member);
    if (res.statusCode !== 200) {
      warnings.push(`${describeFailure('POST', '/api/auth/login', res.statusCode, res.body)} [signing in as ${member.name}]`);
      return null;
    }
    const cookie = [cookieFrom(res), deviceOf(adminCookie)].filter(Boolean).join('; ');
    sessions.set(key, cookie);
    return cookie;
  };
  /** One request made as another member: null (with a warning) when they could not sign in or it was refused. */
  const asMember = async <T>(key: Who, method: Method, url: string, body?: unknown): Promise<T | null> => {
    const cookie = await cookieOf(key);
    return cookie ? attempt<T>(method, url, body, cookie) : null;
  };
  const nowHm = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const thisYear = Number(today.slice(0, 4));
  const plural = (count: number, word: string, many = `${word}s`): string => `${count} ${count === 1 ? word : many}`;

  /* ── Pets: Pickle the cockapoo and Biscuit the cat (the chores already have the children feeding Biscuit) ── */
  await step('Pets', async () => {
    const vet = { name: 'Kingfisher Vets', phone: '01632 960381', address: '14 Kingfisher Lane, Larkmoor LK4 2KV' };
    const dog = await call<Pet>('POST', '/api/pets', {
      name: 'Pickle',
      species: 'dog',
      breed: 'Cockapoo',
      dateOfBirth: monthsOn(-40),
      sex: 'male',
      neutered: true,
      markings: 'Apricot curly coat with a white patch on his chest',
      emoji: '🐶',
      color: '#C9873E',
      microchip: '999000009412653',
      vet,
      notes: 'Pulls on the lead when he sees a squirrel. Not allowed on the sofa (he knows).',
      walks: true,
      childrenCan: { feed: true, walk: true, medicate: false },
    } satisfies PetInput);
    const cat = await attempt<Pet>('POST', '/api/pets', {
      name: 'Biscuit',
      species: 'cat',
      breed: 'Domestic shorthair',
      dateOfBirth: monthsOn(-88),
      sex: 'female',
      neutered: true,
      markings: 'Ginger tabby with white socks',
      emoji: '🐈',
      color: '#E0A040',
      microchip: '999000008830147',
      vet,
      notes: 'In and out through the cat flap. Hides under the spare bed when the hoover comes out.',
      walks: false,
      childrenCan: { feed: true, walk: false, medicate: false },
    } satisfies PetInput);
    const pets = [dog, cat].filter((p): p is Pet => Boolean(p));

    // Feeding times. Today's breakfasts have been given (by the children, as the chores say).
    const mealPlan: [Pet | null, PetMealInput, Who | null][] = [
      [dog, { name: 'Breakfast', time: '07:30', food: 'Dry food (lamb and rice)', amount: '1 scoop (90 g)' }, 'finn'],
      [dog, { name: 'Tea', time: '17:30', food: 'Dry food with a spoon of wet', amount: '1 scoop (90 g)' }, null],
      [cat, { name: 'Breakfast', time: '07:00', food: 'Wet food pouch', amount: '1 pouch' }, 'maya'],
      [cat, { name: 'Supper', time: '18:00', food: 'Dry biscuits', amount: '30 g' }, null],
    ];
    let mealTimes = 0;
    let fed = 0;
    for (const [pet, input, fedBy] of mealPlan) {
      if (!pet) continue;
      const meal = await attempt<PetMeal>('POST', `/api/pets/${pet.id}/meals`, input);
      if (!meal) continue;
      mealTimes++;
      if (fedBy && (await attempt('POST', `/api/pets/meals/${meal.id}/fed`, { date: today, memberId: one(fedBy) } satisfies PetMarkInput))) fed++;
    }

    // Walks: Tom before work on weekdays, Kate at weekends; evenings shared round (the children go with a grown-up).
    const slots = (await attempt<PetWalkSlot[]>('PUT', '/api/pets/walks/slots', { slots: [{ name: 'Morning', time: '07:15' }, { name: 'Evening', time: '18:30' }] } satisfies PetWalkSlotsInput)) ?? [];
    const morning = slots.find((s) => s.name === 'Morning');
    const evening = slots.find((s) => s.name === 'Evening');
    const rota: Record<number, [Who, Who]> = { 0: ['kate', 'tom'], 1: ['tom', 'kate'], 2: ['tom', 'maya'], 3: ['tom', 'kate'], 4: ['tom', 'maya'], 5: ['tom', 'finn'], 6: ['kate', 'tom'] };
    let walks = 0;
    if (morning && evening) {
      const entries = Object.entries(rota).flatMap(([wd, [am, pm]]) => [
        { weekday: Number(wd), slotId: morning.id, memberId: one(am) },
        { weekday: Number(wd), slotId: evening.id, memberId: one(pm) },
      ]);
      await attempt('PUT', `/api/pets/${dog.id}/walks/rota`, { entries } satisfies PetWalkRotaInput);
      const rnd = mulberry32(7171);
      for (let o = -6; o <= 0; o++) {
        const [am, pm] = rota[weekday(day(o))];
        for (const [slot, who] of [[morning, am], [evening, pm]] as const) {
          if (o === 0 && slot.time > nowHm) continue;
          const minutes = slot === morning ? 25 + Math.round(rnd() * 15) : 35 + Math.round(rnd() * 25);
          if (await attempt<PetWalkDue>('POST', `/api/pets/${dog.id}/walks`, { date: day(o), slotId: slot.id, memberId: one(who), minutes } satisfies PetWalkInput)) walks++;
        }
      }
      // Tom has five-a-side tomorrow evening, so somebody else takes that walk.
      const usual = rota[weekday(day(1))][1];
      await attempt('POST', `/api/pets/${dog.id}/walks/swap`, { date: day(1), slotId: evening.id, memberId: one(usual === 'kate' ? 'maya' : 'kate')! } satisfies PetWalkSwapInput);
    }

    // A vet visit four days ago started a course of antibiotics, with a re-check next week.
    const recheck = nextDow(4, 7);
    let visits = 0;
    const earVisit = await attempt<PetAppointment>('POST', `/api/pets/${dog.id}/appointments`, {
      date: day(-4),
      time: '09:10',
      reason: 'Head shaking and a sore left ear',
      vet: vet.name,
      done: true,
      outcome: 'Ear infection. Ears cleaned, ten days of antibiotic tablets, re-check after the course.',
      cost: 86.4,
      followUpDate: day(recheck),
    } satisfies PetAppointmentInput);
    if (earVisit) {
      visits++;
      await attach('pets.appointment', earVisit.id, {
        name: 'kingfisher-vets-invoice.pdf',
        mime: 'application/pdf',
        data: makePdf('Kingfisher Vets - invoice', [
          `Date: ${longDate(day(-4))}`,
          'Patient: Pickle (canine, cockapoo)    Owner: Kate Robinson',
          '',
          'Consultation                                         £48.00',
          'Ear clean and cytology                               £18.50',
          'Clavaseptin 250 mg x 20 tablets                      £19.90',
          '',
          'Total paid by card                                   £86.40',
          '',
          `Re-check booked for ${longDate(day(recheck))}. Please finish the course.`,
        ]),
      }, 'Invoice');
    }
    const appointments: [Pet | null, PetAppointmentInput][] = [
      [dog, { date: day(recheck), time: '16:20', reason: 'Ear re-check after the antibiotics', vet: vet.name, notes: 'Kate to take him. Bring the empty tablet box.' }],
      [dog, { date: monthsOn(-7), time: '17:40', reason: 'Limping on his front right paw', vet: vet.name, done: true, outcome: 'Small cut between the pads. Cleaned and bandaged; fine within the week.', cost: 52 }],
      [cat, { date: day(-75), time: '11:00', reason: 'Annual health check and booster', vet: vet.name, done: true, outcome: 'All well. A little tartar on her back teeth to keep an eye on.', cost: 64 }],
    ];
    for (const [pet, input] of appointments) if (pet && (await attempt<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, input)) && input.done) visits++;

    const course = await attempt<PetMedication>('POST', `/api/pets/${dog.id}/medications`, {
      name: 'Antibiotic tablets (Clavaseptin 250 mg)',
      dose: '1 tablet',
      instructions: 'With food, morning and evening. Finish the whole course even if his ear looks better.',
      schedule: 'daily',
      times: ['08:00', '18:00'],
      startDate: day(-4),
      endDate: day(5),
      giverId: one('kate'),
      stock: 20,
      lowStockAt: 4,
    } satisfies PetMedicationInput);
    let doses = 0;
    if (course) {
      for (let o = -4; o <= 0; o++) {
        for (const time of ['08:00', '18:00']) {
          if (o === 0 && time > nowHm) continue;
          if (await attempt('POST', `/api/pets/medications/${course.id}/given`, { date: day(o), time, memberId: one(time === '08:00' ? 'kate' : 'tom') } satisfies PetDoseInput)) doses++;
        }
      }
    }
    for (const pet of pets) {
      const spotOn = await attempt<PetMedication>('POST', `/api/pets/${pet.id}/medications`, {
        name: pet === dog ? 'Flea and worm spot-on (dog 10–25 kg)' : 'Flea and worm spot-on (cat)',
        dose: '1 pipette',
        instructions: 'On the back of the neck where they cannot lick it. No bath for two days.',
        schedule: 'monthly',
        intervalMonths: 1,
        startDate: day(-12),
        giverId: one('tom'),
        stock: 2,
        lowStockAt: 1,
      } satisfies PetMedicationInput);
      if (spotOn) await attempt('POST', `/api/pets/medications/${spotOn.id}/given`, { date: day(-12), memberId: one('tom') } satisfies PetDoseInput);
    }

    // Vaccinations: Pickle's annual booster comes round next month.
    const boosterDue = addDays(monthsOn(1), 3);
    const records: [Pet | null, PetRecordInput][] = [
      [dog, { kind: 'vaccination', name: 'Annual booster (DHP and leptospirosis)', dateGiven: addMonths(boosterDue, -12), nextDue: boosterDue, vet: vet.name, batch: 'NBV-2291A' }],
      [dog, { kind: 'vaccination', name: 'Kennel cough (nasal)', dateGiven: addMonths(boosterDue, -12), nextDue: boosterDue, vet: vet.name, batch: 'KC-0457' }],
      [cat, { kind: 'vaccination', name: 'Annual booster (cat flu and enteritis)', dateGiven: day(-75), nextDue: addMonths(day(-75), 12), vet: vet.name, batch: 'FEL-8812' }],
    ];
    let recordCount = 0;
    for (const [pet, input] of records) if (pet && (await attempt<PetRecord>('POST', `/api/pets/${pet.id}/records`, input))) recordCount++;

    // One multi-pet policy, renewing in about seven weeks.
    const renewal = day(47);
    for (const pet of pets) {
      await attempt('POST', `/api/pets/${pet.id}/insurance`, {
        provider: 'Larkmoor Pet Cover',
        policyNumber: pet === dog ? 'PW-4471-2093' : 'PW-4471-2094',
        renewalDate: renewal,
        price: pet === dog ? 27.8 : 14.6,
        pricePeriod: 'month',
        excess: pet === dog ? 99 : 75,
        claimsPhone: '01632 960544',
        cover: 'Lifetime cover, up to £7,000 of vet fees a year',
        notes: 'Multi-pet discount: both pets are on the same renewal date.',
      } satisfies PetInsuranceInput);
    }
    const costs: [Pet | null, PetCostInput][] = [
      [dog, { kind: 'food', label: 'Dry food (12 kg sack)', amount: 42, frequency: 'monthly', notes: 'Ordered online, arrives around the 20th.' }],
      [dog, { kind: 'grooming', label: 'Groom at Waggy Tails', amount: 32.5, frequency: 'monthly', notes: '£45 every six weeks or so.' }],
      [cat, { kind: 'food', label: 'Pouches and biscuits', amount: 26, frequency: 'monthly' }],
    ];
    for (const [pet, input] of costs) if (pet) await attempt('POST', `/api/pets/${pet.id}/costs`, input);
    const weights: [Pet | null, PetWeightInput][] = [
      [dog, { date: monthsOn(-9), kg: 9.6 }],
      [dog, { date: monthsOn(-7), kg: 9.9, note: 'At the vet' }],
      [dog, { date: day(-4), kg: 10.4, note: 'At the vet: "a touch heavy, cut the treats"' }],
      [cat, { date: day(-75), kg: 4.3, note: 'At the vet' }],
    ];
    for (const [pet, input] of weights) if (pet) await attempt('POST', `/api/pets/${pet.id}/weights`, input);
    await attempt('POST', `/api/pets/${dog.id}/health`, { date: day(-4), type: 'illness', title: 'Ear infection (left ear)', notes: 'Shaking his head for two days before we took him in. Keep his ears dry after swimming.' } satisfies PetHealthNoteInput);

    return `Pickle the cockapoo${cat ? ' and Biscuit the cat' : ''}: ${plural(mealTimes, 'meal time')} (${fed} breakfasts fed today), walk rota with ${plural(walks, 'walk')} logged this week, antibiotics course (${plural(doses, 'dose')} given), re-check at the vet on ${day(recheck)}, ${plural(recordCount, 'vaccination')} (booster due ${boosterDue}), insurance renewing ${renewal}, ${plural(visits, 'past vet visit')} with costs`;
  });

  /* ── Meals: starter recipes, food rules, this week's plan, the freezer ── */
  await step('Meals', async () => {
    const starters = await call<Recipe[]>('POST', '/api/meals/starter-recipes/add', {});
    const recipe = (key: string): Recipe | null => starters.find((r) => r.starterKey === key) ?? null;

    const pizza = await attempt<Recipe>('POST', '/api/meals/recipes', {
      title: 'Friday homemade pizzas',
      description: 'Everyone tops their own. Ten minutes to make the dough, then an hour to rise.',
      servings: 4,
      prepMinutes: 25,
      cookMinutes: 12,
      tags: ['friday', 'kid favourite', 'vegetarian'],
      ingredients: [
        { quantity: 500, unit: 'g', name: 'strong white bread flour', section: 'cupboard' },
        { quantity: 7, unit: 'g', name: 'fast-action yeast', section: 'cupboard', note: 'one sachet' },
        { quantity: 2, unit: 'tbsp', name: 'olive oil', section: 'cupboard' },
        { quantity: 1, unit: 'tin', name: 'chopped tomatoes', section: 'tins', note: 'blitzed with a little garlic and oregano' },
        { quantity: 250, unit: 'g', name: 'mozzarella', section: 'dairy' },
        { quantity: 1, unit: '', name: 'red pepper', section: 'produce', note: 'sliced' },
        { quantity: 150, unit: 'g', name: 'sweetcorn', section: 'tins', optional: true },
        { quantity: null, unit: '', name: 'fresh basil', section: 'produce', optional: true },
      ],
      steps: [
        'Mix the flour, yeast and a teaspoon of salt. Add the oil and 300ml warm water and knead for 8 minutes until smooth.',
        'Cover and leave somewhere warm for an hour until doubled in size.',
        'Heat the oven as hot as it goes with the baking trays inside. Split the dough into four and roll each one thin.',
        'Spread with the tomato sauce, tear over the mozzarella and let everyone add their own toppings.',
        'Bake for 10 to 12 minutes until the edges are golden and the cheese bubbles.',
      ],
      rating: 5,
      favourite: true,
    } satisfies RecipeInput);
    const ratings: [string, number, boolean][] = [
      ['spag-bol', 5, true],
      ['chicken-fajitas', 5, true],
      ['cottage-pie', 4, false],
      ['veggie-chilli', 4, false],
      ['sausage-mash', 4, true],
      ['tomato-lentil-soup', 3, false],
    ];
    for (const [key, rating, favourite] of ratings) {
      const r = recipe(key);
      if (r) await attempt<Recipe>('PATCH', `/api/meals/recipes/${r.id}`, { rating, favourite } satisfies Partial<RecipeInput>);
    }
    let photos = 0;
    const dishes: [Recipe | null, string[], string][] = [
      [pizza, ['#d8432f', '#f3d27a', '#f7e7b4', '#3f8f3a', '#c2381f'], '#f2efe9'],
      [recipe('spag-bol'), ['#b5442c', '#e8c36a', '#d9a441', '#8f2f1d', '#f0e3c0'], '#ffffff'],
    ];
    for (const [i, [r, food, plate]] of dishes.entries()) {
      if (!r) continue;
      const data = await paintDish(900 + i, food, plate);
      if (await attach('meals.recipe', r.id, { name: `${r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.jpg`, mime: 'image/jpeg', data }, 'Photo')) photos++;
    }

    // Who eats what: Finn has a nut allergy, Tom will not touch mushrooms, Maya is not keen on "proper" fish.
    const prefs: [Who, FoodPrefsInput][] = [
      ['finn', { allergies: ['peanuts', 'nuts'], notes: 'Carries an adrenaline pen in his school bag. Check "may contain" labels.' }],
      ['tom', { dislikes: ['mushrooms', 'blue cheese'] }],
      ['maya', { dislikes: ['salmon'], notes: 'Happy with fish fingers, not keen on "proper" fish.' }],
      ['kate', { notes: 'Trying to eat less red meat in the week.' }],
    ];
    for (const [key, input] of prefs) if (one(key)) await attempt('PUT', `/api/meals/preferences/${one(key)}`, input);
    // Personal favourites, marked by each person themselves.
    const personal: [Who, (Recipe | null)[]][] = [
      ['kate', [recipe('veggie-chilli'), recipe('chickpea-curry')]],
      ['tom', [recipe('cottage-pie'), recipe('chicken-fajitas')]],
      ['maya', [pizza, recipe('chicken-fajitas')]],
      ['finn', [recipe('spag-bol'), recipe('sausage-mash'), pizza]],
    ];
    for (const [key, list] of personal) for (const r of list) if (r) await asMember<Recipe>(key, 'POST', `/api/meals/recipes/${r.id}/favourite`, { favourite: true });

    await attempt<MealSettings>('PUT', '/api/meals/settings', {
      slots: ['breakfast', 'dinner'],
      weeklyBudget: 140,
      defaultServings: null,
      defrostNudge: true,
      defrostTime: '08:00',
      tonightReminder: true,
      tonightReminderTime: '16:30',
      shoppingListId,
    } satisfies Partial<MealSettings>);

    // This week (Monday to Sunday) and the first half of next week; tonight is fajitas before film night.
    // Early in the week the last few days of the week before are filled in too, so there is some history.
    const monday = -((weekday(today) + 6) % 7);
    const lastWeek = ['tomato-lentil-soup', 'cottage-pie', 'jacket-potatoes'].slice(3 - Math.max(0, 3 + monday));
    const first = monday - lastWeek.length;
    const dinners: (string | Omit<PlannedMealInput, 'date'>)[] = [
      ...lastWeek,
      'spag-bol',
      'tray-chicken',
      'veggie-chilli',
      'tuna-pasta-bake',
      'pizza',
      { title: 'Takeaway curry', cost: 34, note: 'From the Indian on the High Street. Ask about nuts for Finn.' },
      'cottage-pie',
      'egg-fried-rice',
      'chickpea-curry',
      'sausage-mash',
      'baked-salmon',
    ];
    let planned = 0;
    let cooked = 0;
    let tonight = '';
    for (const [i, entry] of dinners.entries()) {
      const offset = first + i;
      const cookId = one(weekday(day(offset)) % 2 === 1 ? 'tom' : 'kate');
      let input: PlannedMealInput;
      if (offset === 0) input = { date: today, slot: 'dinner', recipeId: recipe('chicken-fajitas')?.id ?? null, cookId: one('tom'), note: 'Early tea before film night.' };
      else if (typeof entry !== 'string') input = { date: day(offset), slot: 'dinner', ...entry };
      else {
        const r = entry === 'pizza' ? pizza : recipe(entry);
        if (!r) continue;
        input = { date: day(offset), slot: 'dinner', recipeId: r.id, cookId };
      }
      const meal = await attempt<PlannedMeal>('PUT', '/api/meals/plan', input);
      if (!meal) continue;
      planned++;
      if (offset === 0) tonight = meal.title;
      if (offset < 0 && meal.recipeId && (await attempt('POST', `/api/meals/recipes/${meal.recipeId}/cooked`, { date: meal.date }))) cooked++;
    }
    const porridge = recipe('porridge');
    if (porridge) {
      for (let o = 0; o < 5; o++) {
        const wd = weekday(day(o));
        if (wd !== 0 && wd !== 6 && (await attempt<PlannedMeal>('PUT', '/api/meals/plan', { date: day(o), slot: 'breakfast', recipeId: porridge.id } satisfies PlannedMealInput))) planned++;
      }
    }

    // What is in: the spinach and cream need using in the next two days, tonight's chicken is in the freezer.
    const stock: InventoryInput[] = [
      { name: 'Chicken breasts', place: 'freezer', spot: 'Top drawer', quantity: 4, addedOn: day(-24), suggestDate: true, notes: 'For the fajitas' },
      { name: 'Beef mince', place: 'freezer', spot: 'Middle drawer', quantity: 750, unit: 'g', addedOn: day(-38), suggestDate: true },
      { name: 'Leftover bolognese', place: 'freezer', spot: 'Top drawer', quantity: 2, unit: 'portions', addedOn: day(monday), suggestDate: true },
      { name: 'Frozen peas', place: 'freezer', spot: 'Bottom drawer', quantity: 1, unit: 'kg', addedOn: day(-60), dateKind: 'best-before', expiresOn: monthsOn(9) },
      { name: 'Fish fingers', place: 'freezer', spot: 'Bottom drawer', quantity: 10, addedOn: day(-20), dateKind: 'best-before', expiresOn: monthsOn(6) },
      { name: 'Spinach', place: 'fridge', spot: 'Salad drawer', quantity: 200, unit: 'g', dateKind: 'use-by', expiresOn: day(1), notes: 'Into the curry, or a smoothie' },
      { name: 'Double cream', place: 'fridge', spot: 'Door', quantity: 150, unit: 'ml', dateKind: 'use-by', expiresOn: day(2), openedOn: day(-1) },
      { name: 'Red peppers', place: 'fridge', spot: 'Salad drawer', quantity: 3, dateKind: 'best-before', expiresOn: day(3) },
      { name: 'Semi-skimmed milk', place: 'fridge', spot: 'Door', quantity: 2, unit: 'l', dateKind: 'use-by', expiresOn: day(5) },
      { name: 'Natural yoghurt', place: 'fridge', quantity: 500, unit: 'g', dateKind: 'use-by', expiresOn: day(6) },
      { name: 'Mature cheddar', place: 'fridge', quantity: 300, unit: 'g', dateKind: 'best-before', expiresOn: day(24), openedOn: day(-3) },
      { name: 'Tortilla wraps', place: 'cupboard', quantity: 8, dateKind: 'best-before', expiresOn: day(6) },
      { name: 'Spaghetti', place: 'cupboard', quantity: 500, unit: 'g', dateKind: 'best-before', expiresOn: monthsOn(14) },
      { name: 'Chopped tomatoes', place: 'cupboard', quantity: 4, unit: 'tin', dateKind: 'best-before', expiresOn: monthsOn(20) },
      { name: 'Basmati rice', place: 'cupboard', quantity: 1, unit: 'kg', dateKind: 'best-before', expiresOn: monthsOn(11) },
      { name: 'Red lentils', place: 'cupboard', quantity: 500, unit: 'g', dateKind: 'best-before', expiresOn: monthsOn(10) },
    ];
    let items = 0;
    for (const input of stock) if (await attempt<InventoryItem>('POST', '/api/meals/inventory', input)) items++;

    // Finn has asked for something.
    const request = await asMember<MealRequest>('finn', 'POST', '/api/meals/requests', { title: 'Fish finger sandwiches', note: 'Like at Grandma’s, with ketchup' } satisfies MealRequestInput);

    return `${starters.length + (pizza ? 1 : 0)} recipes (${photos} with photos), food rules for 4 (Finn: nut allergy), ${plural(planned, 'meal')} planned (tonight: ${tonight || 'not set'}, ${cooked} past dinners marked cooked), £140 weekly budget, ${items} things in the fridge, freezer and cupboard${request ? ', 1 request from Finn' : ''}`;
  });

  /* ── Trips: a holiday abroad in about three weeks, a spring weekend, last summer ── */
  await step('Trips', async () => {
    // About three and a half weeks away: far enough that Maya's passport (it runs out on day 205, as Renewals
    // says) is short of the six months Dubai wants on arrival.
    const out = 25;
    const back = out + 7;
    const trip = await call<TripDetail>('POST', '/api/trips', {
      name: 'Family holiday in Dubai',
      destination: 'Dubai',
      country: 'United Arab Emirates',
      startDate: day(out),
      endDate: day(back),
      memberIds: [],
      emoji: '🏝️',
      color: '#D98E04',
      status: 'booked',
      notes: 'Our big trip this year. Grandma is having Biscuit; Pickle goes to Waggy Tails.',
    } satisfies TripInput);

    const bookingInputs: TripBookingInput[] = [
      { type: 'flight', title: 'Flight to Dubai', provider: 'Emirates', reference: 'DEMO4K', startDate: day(out), startTime: '07:40', endDate: day(out), endTime: '18:45', fromPlace: 'BHX', toPlace: 'DXB', flightNumber: 'EK40', checkInOpensHours: 48, cost: 2864, paid: 2864, contactUrl: 'https://www.emirates.com/uk/english/manage-booking/', notes: 'Return fares for four: the price covers both flights. 30 kg hold bag each.' },
      { type: 'flight', title: 'Flight home', provider: 'Emirates', reference: 'DEMO4K', startDate: day(back), startTime: '14:35', endDate: day(back), endTime: '18:50', fromPlace: 'DXB', toPlace: 'BHX', flightNumber: 'EK39', checkInOpensHours: 48, notes: 'Same booking as the flight out.' },
      { type: 'accommodation', title: 'Sandgrouse Apartments', provider: 'Sandgrouse Holiday Homes', reference: 'SG-88213', startDate: day(out), startTime: '15:00', endDate: day(back), endTime: '11:00', place: 'Jumeirah Beach Residence, Dubai Marina', cost: 1680, paid: 336, balanceDueDate: day(9), cancelBy: day(7), contactPhone: '01632 960712', notes: 'Two-bedroom apartment on the 12th floor with a pool and beach access. 20% deposit paid.' },
      { type: 'car-hire', title: 'Hire car', provider: 'Hertz', reference: 'DEMO-5530', startDate: day(out), startTime: '19:30', endDate: day(back), endTime: '11:30', place: 'Dubai International Airport, Terminal 3', cost: 268, paid: 268, notes: 'Mid-size SUV with two booster seats. Tom is the named driver: bring his driving licence.' },
    ];
    const bookings: TripBooking[] = [];
    // The family's big trip replaces the generic school-holiday getaway the calendar step adds, and goes on
    // the calendar through the trip itself (so moving the trip moves the event).
    const clash = (await call<EventOccurrence[]>('GET', `/api/events?from=${day(out - 14)}&to=${day(back + 14)}`)).filter((e) => /trip to Cornwall/i.test(e.title));
    for (const e of clash) await attempt('DELETE', `/api/events/${e.id}`);
    await attempt('POST', `/api/trips/${trip.id}/calendar`);
    for (const input of bookingInputs) {
      const b = await attempt<TripBooking>('POST', `/api/trips/${trip.id}/bookings`, input);
      if (b) bookings.push(b);
    }
    const stay = bookings.find((b) => b.type === 'accommodation');
    if (stay) {
      await attach('trips.booking', stay.id, {
        name: 'sandgrouse-booking-confirmation.pdf',
        mime: 'application/pdf',
        data: makePdf('Booking confirmation - Sandgrouse Apartments', [
          'Booking reference: SG-88213',
          'Lead guest: Kate Robinson (2 adults, 2 children)',
          `Check-in: ${longDate(day(out))} from 15:00`,
          `Check-out: ${longDate(day(back))} by 11:00`,
          'Two-bedroom apartment, sea view, 12th floor',
          '',
          'Total price                                   £1,680.00',
          'Deposit paid                                    £336.00',
          `Balance due by ${longDate(day(9))}           £1,344.00`,
          '',
          `Free cancellation until ${longDate(day(7))}. After that the deposit is not refundable.`,
          'Tourism Dirham fee is paid locally on arrival.',
        ]),
      }, 'Booking confirmation');
    }

    const plan: TripPlanItemInput[] = [
      { date: day(out), time: '04:45', title: 'Taxi to Birmingham Airport', place: 'Home', notes: 'Booked with Larkmoor Cabs. Passports are in the blue folder.' },
      { date: day(out + 1), time: null, title: 'Lazy pool and beach day', place: 'JBR beach' },
      { date: day(out + 1), time: '18:00', title: 'Marina walk and dinner', place: 'Dubai Marina' },
      { date: day(out + 2), time: '10:00', title: 'Dubai Aquarium and Underwater Zoo', place: 'The Dubai Mall' },
      { date: day(out + 2), time: '17:30', title: 'Burj Khalifa: At the Top', place: 'Downtown Dubai', notes: 'Tickets booked for 5.30pm to see the sunset.' },
      { date: day(out + 3), time: '15:00', title: 'Desert safari with barbecue dinner', notes: 'Pick-up from the apartment at 3pm. Long trousers for the evening.' },
      { date: day(out + 4), time: '09:30', title: 'Old Dubai: abra boat ride and the spice souk', place: 'Al Fahidi' },
      { date: day(out + 6), time: null, title: 'Last beach day and packing', place: 'JBR beach' },
    ];
    let planItems = 0;
    for (const input of plan) if (await attempt<TripPlanItem>('POST', `/api/trips/${trip.id}/plan`, input)) planItems++;

    // Ideas, some added by the children, with everyone's hearts.
    const ideaInputs: [Who, TripIdeaInput, Who[]][] = [
      ['maya', { title: 'Aquaventure water park', url: 'https://www.atlantis.com/dubai/aquaventure-waterpark', cost: 480, notes: 'The tall slide through the shark tank!' }, ['maya', 'finn', 'tom']],
      ['finn', { title: 'Penguin encounter at Ski Dubai', cost: 320 }, ['finn', 'maya']],
      ['kate', { title: 'Dhow dinner cruise on the creek', cost: 150 }, ['kate', 'tom']],
      ['kate', { title: 'Dubai Miracle Garden', cost: 70, notes: 'Only open in the cooler months.' }, ['kate']],
      ['tom', { title: 'Global Village', cost: 40 }, ['maya', 'tom']],
    ];
    let ideas = 0;
    let hearts = 0;
    for (const [by, input, fans] of ideaInputs) {
      // Children may not put a price on an idea: a grown-up adds the rough cost afterwards.
      const child = members[by]?.role === 'child';
      const idea = await asMember<TripIdea>(by, 'POST', `/api/trips/${trip.id}/ideas`, child ? { ...input, cost: undefined } : input);
      if (!idea) continue;
      ideas++;
      if (child && input.cost != null) await attempt<TripIdea>('PATCH', `/api/trips/${trip.id}/ideas/${idea.id}`, { cost: input.cost } satisfies Partial<TripIdeaInput>);
      for (const fan of fans) if (await asMember<TripIdea>(fan, 'POST', `/api/trips/${trip.id}/ideas/${idea.id}/heart`, { on: true })) hearts++;
      if (input.title === 'Aquaventure water park') await attempt<TripPlanItem>('POST', `/api/trips/${trip.id}/ideas/${idea.id}/promote`, { date: day(out + 5), time: '10:00' });
    }

    // Packing: the beach list, partly ticked, plus the children's own extras.
    const applied = await attempt<{ added: number }>('POST', `/api/trips/${trip.id}/packing/apply`, { template: 'beach' } satisfies TripPackingApplyInput);
    const extras: [Who, TripPackingItemInput][] = [
      ['maya', { name: 'Sketchbook and pencils', memberId: one('maya'), category: 'kids' }],
      ['finn', { name: 'Football', memberId: one('finn'), category: 'kids' }],
      ['finn', { name: 'Ted', memberId: one('finn'), category: 'kids' }],
    ];
    for (const [by, input] of extras) await asMember<TripPackingItem>(by, 'POST', `/api/trips/${trip.id}/packing`, input);
    const packingNow = await attempt<TripDetail>('GET', `/api/trips/${trip.id}`);
    let packed = 0;
    for (const [i, item] of (packingNow?.packing.items ?? []).entries()) {
      if (i % 6 !== 0 && item.category !== 'documents') continue;
      const by: Who = item.memberId === one('maya') ? 'maya' : item.memberId === one('finn') ? 'finn' : 'kate';
      if (await asMember<TripPackingItem>(by, 'PATCH', `/api/trips/${trip.id}/packing/${item.id}`, { packed: true })) packed++;
    }

    // The budget, and a few things already paid for.
    await attempt<TripBudgetView>('PUT', `/api/trips/${trip.id}/budget`, {
      lines: [
        { category: 'travel', planned: 3200 },
        { category: 'accommodation', planned: 1700 },
        { category: 'food', planned: 900 },
        { category: 'activities', planned: 1100 },
        { category: 'spending', planned: 400 },
        { category: 'other', planned: 150 },
      ],
      currency: 'AED',
      rate: 4.62,
    } satisfies TripBudgetInput);
    const spends: TripSpendInput[] = [
      { date: day(-20), amount: 186, category: 'activities', paidBy: one('kate'), note: 'Burj Khalifa tickets, booked ahead' },
      { date: day(-12), amount: 95, category: 'travel', paidBy: one('tom'), note: 'Taxi to Birmingham Airport, paid in advance' },
      { date: day(-2), amount: 64.5, category: 'other', paidBy: one('kate'), note: 'Sun cream, swim shorts and a beach bag' },
      { date: day(-1), foreignAmount: 500, foreignCurrency: 'AED', rate: 4.62, category: 'spending', paidBy: one('tom'), note: 'Dirhams from the Post Office' },
    ];
    let spent = 0;
    for (const input of spends) if (await attempt('POST', `/api/trips/${trip.id}/spends`, input)) spent++;

    // Passports: Maya's (a five-year child passport) runs out within six months of getting home.
    const passports: [Who, string, string, string][] = [
      ['kate', addMonths(monthsOn(52), -120), monthsOn(52), ''],
      ['tom', addMonths(monthsOn(31), -120), monthsOn(31), ''],
      ['maya', addMonths(day(205), -60), day(205), 'Child passport: five years.'],
      ['finn', addMonths(monthsOn(44), -60), monthsOn(44), 'Child passport: five years.'],
    ];
    let docs = 0;
    for (const [key, issueDate, expiryDate, notes] of passports) {
      const memberId = one(key);
      if (memberId && (await attempt<TravelDocumentView>('POST', '/api/trips/documents', { memberId, type: 'passport', country: 'United Kingdom', issueDate, expiryDate, notes } satisfies TravelDocumentInput))) docs++;
    }
    if (one('tom')) {
      if (await attempt<TravelDocumentView>('POST', '/api/trips/documents', { memberId: one('tom')!, type: 'driving-licence', issueDate: monthsOn(-50), expiryDate: monthsOn(70), notes: 'Photocard. Needed for the hire car.' } satisfies TravelDocumentInput)) docs++;
    }

    // A spring weekend in Wales, booked, with a balance to pay nearer the time.
    const spring = springSaturday();
    const weekend = await attempt<TripDetail>('POST', '/api/trips', {
      name: 'Spring weekend in Tenby',
      destination: 'Tenby',
      country: 'United Kingdom',
      startDate: day(spring - 1),
      endDate: day(spring + 1),
      emoji: '🏖️',
      color: '#2F7F86',
      status: 'booked',
      notes: 'Pickle comes too: the cottage takes dogs.',
    } satisfies TripInput);
    if (weekend) {
      await attempt<TripBooking>('POST', `/api/trips/${weekend.id}/bookings`, {
        type: 'accommodation',
        title: 'Harbour View Cottage',
        provider: 'Puffin Quay Cottages',
        reference: 'CCC-30917',
        startDate: day(spring - 1),
        startTime: '16:00',
        endDate: day(spring + 1),
        endTime: '10:00',
        place: 'Tenby, Pembrokeshire',
        cost: 395,
        paid: 100,
        balanceDueDate: day(spring - 42),
        cancelBy: day(spring - 42),
        notes: 'Dog-friendly. Parking permit in the kitchen drawer.',
      } satisfies TripBookingInput);
      const boat = await asMember<TripIdea>('finn', 'POST', `/api/trips/${weekend.id}/ideas`, { title: 'Boat trip to Caldey Island' } satisfies TripIdeaInput);
      if (boat) await attempt<TripIdea>('PATCH', `/api/trips/${weekend.id}/ideas/${boat.id}`, { cost: 60 } satisfies Partial<TripIdeaInput>);
    }

    // Last summer's holiday, for the memories.
    const pastStart = day(-150);
    const past = await attempt<TripDetail>('POST', '/api/trips', {
      name: 'Camping in Brittany',
      destination: 'Bénodet',
      country: 'France',
      startDate: pastStart,
      endDate: addDays(pastStart, 13),
      emoji: '⛺',
      color: '#3E8E5A',
      status: 'done',
      notes: 'Mobile home by the beach. Finn learnt to body-board; Maya wants to go back.',
    } satisfies TripInput);
    if (past) {
      await attempt('POST', `/api/trips/${past.id}/bookings`, { type: 'ferry', title: 'Ferry to Roscoff', provider: 'Brittany Ferries', reference: 'DEMO-7712', startDate: pastStart, startTime: '08:45', endDate: pastStart, endTime: '17:00', fromPlace: 'Plymouth', toPlace: 'Roscoff', cost: 612, paid: 612, notes: 'Return crossing with the car.' } satisfies TripBookingInput);
      await attempt('POST', `/api/trips/${past.id}/bookings`, { type: 'accommodation', title: 'Camping Penn ar Lark', provider: 'Camping Penn ar Lark', reference: 'CP-2291', startDate: pastStart, startTime: '15:00', endDate: addDays(pastStart, 13), endTime: '10:00', place: 'Bénodet, Finistère', cost: 1140, paid: 1140 } satisfies TripBookingInput);
    }

    const rule: TripPassportRule | null = (await attempt<TripDetail>('GET', `/api/trips/${trip.id}`))?.documents.rule ?? null;
    return `Dubai from ${day(out)} to ${day(back)} (${bookings.length} bookings, ${planItems} plan items, ${ideas} ideas with ${hearts} hearts, ${applied?.added ?? 0} packing items from the beach list, ${packed} packed, ${spent} spends; passport rule: ${rule ?? 'unknown'}), ${docs} travel documents, Tenby weekend from ${day(spring - 1)}${past ? ', Brittany last summer' : ''}`;
  });

  /* ── Occasions: an anniversary, Grandma's birthday next week, Finn's birthday and Christmas presents, wishlists, date nights, bucket list ── */
  await step('Occasions and presents', async () => {
    const anniversary = await call<OccasionView>('POST', '/api/occasions', {
      kind: 'anniversary',
      title: 'Our wedding anniversary',
      date: birthdayFor(52, 14),
      yearKnown: true,
      icon: '💍',
      memberIds: ids('kate', 'tom'),
      notes: 'Married at Arnos Vale. Book a babysitter if we go out.',
    } satisfies OccasionInput);
    const grandma = await attempt<OccasionPerson>('POST', '/api/occasions/people', { name: 'Grandma Sue', relationship: 'Grandma (Kate’s mum)', birthday: birthdayFor(8, 71), birthYearKnown: true, notes: 'Loves her garden and anything that smells of lavender.' } satisfies OccasionPersonInput);
    await attempt<OccasionPerson>('POST', '/api/occasions/people', { name: 'Grandad Pete', relationship: 'Grandad (Kate’s dad)', birthday: birthdayFor(160, 73), birthYearKnown: true, notes: 'Cricket, crosswords and real ale.' } satisfies OccasionPersonInput);
    await attempt<OccasionPerson>('POST', '/api/occasions/people', { name: 'Auntie Jo', relationship: 'Tom’s sister', birthday: birthdayFor(-34, 39), birthYearKnown: false } satisfies OccasionPersonInput);

    const member = (key: Who): GiftRecipient | null => (one(key) ? { type: 'member', id: one(key)! } : null);
    let gifts = 0;
    const gift = async (by: Who, input: Omit<GiftIdeaInput, 'recipient'> & { recipient: GiftRecipient | null }): Promise<GiftIdea | null> => {
      if (!input.recipient) return null;
      const made = await asMember<GiftIdea>(by, 'POST', '/api/occasions/gifts', input);
      if (made) gifts++;
      return made;
    };

    // Grandma's birthday next week: one idea, one bought, one wrapped.
    if (grandma) {
      const occasionId = `birthday-p-${grandma.id}`;
      const recipient: GiftRecipient = { type: 'person', id: grandma.id };
      await gift('kate', { recipient, occasionId, name: 'Garden centre voucher', price: 30, shop: 'Blaise Garden Centre', status: 'idea' });
      await gift('kate', { recipient, occasionId, name: 'Photo book of the year', price: 34.99, shop: 'Photobox', buyerId: one('kate'), status: 'bought', notes: 'Arrives on Thursday.' });
      await gift('tom', { recipient, occasionId, name: 'Lavender hand cream and soap set', price: 18, shop: 'Boots', buyerId: one('tom'), status: 'wrapped' });
      await attempt<OccasionGiftsView>('PUT', `/api/occasions/${occasionId}/budget`, { recipient, amount: 80 } satisfies GiftBudgetInput);
    }

    // Finn's birthday (hidden from Finn automatically).
    const finn = member('finn');
    if (finn) {
      const occasionId = `birthday-m-${finn.id}`;
      await gift('kate', { recipient: finn, occasionId, name: 'Football boots (size 1)', price: 45, shop: 'Decathlon', buyerId: one('kate'), status: 'bought' });
      await gift('tom', { recipient: finn, occasionId, name: 'Pop-up football goal for the garden', price: 35, shop: 'Argos', buyerId: one('tom'), status: 'wrapped' });
      await gift('kate', { recipient: finn, occasionId, name: 'Lego City fire station', price: 70, status: 'idea', notes: 'Or ask Grandad to go halves.' });
      await gift('maya', { recipient: finn, occasionId, name: 'Glow-in-the-dark football', price: 12, buyerId: one('maya'), status: 'bought', notes: 'From my pocket money!' });
      await attempt<OccasionGiftsView>('PUT', `/api/occasions/${occasionId}/budget`, { recipient: finn, amount: 150 } satisfies GiftBudgetInput);
    }

    // Christmas: presents for the children are hidden from both of them; Tom's present from Kate is hidden from Tom.
    const christmas = 'christmas';
    await gift('kate', { recipient: member('tom'), occasionId: christmas, name: 'Turntable', price: 129, shop: 'Richer Sounds', buyerId: one('kate'), status: 'bought', hideFromChildren: true, notes: 'Hidden in the loft behind the suitcases.' });
    await gift('kate', { recipient: member('maya'), occasionId: christmas, name: 'Easel and art set', price: 45, shop: 'Hobbycraft', buyerId: one('kate'), status: 'bought' });
    await gift('kate', { recipient: member('maya'), occasionId: christmas, name: 'The Wild Robot books (box set)', price: 24, status: 'idea' });
    await gift('tom', { recipient: member('finn'), occasionId: christmas, name: 'Remote-control monster truck', price: 35, shop: 'Smyths', buyerId: one('tom'), status: 'wrapped' });
    await gift('tom', { recipient: member('finn'), occasionId: christmas, name: 'Larkmoor Rovers home shirt', price: 55, status: 'idea' });
    if (grandma) await gift('kate', { recipient: { type: 'person', id: grandma.id }, occasionId: christmas, name: 'Sheepskin slippers', price: 32, buyerId: one('kate'), status: 'idea', hideFromChildren: false });
    await gift('maya', { recipient: member('kate'), occasionId: christmas, name: 'Bath bombs', price: 8, buyerId: one('maya'), status: 'idea', notes: 'Finn says he will help pay.' });
    // Tom's anniversary present for Kate: Kate (the admin) must never see it.
    await gift('tom', { recipient: member('kate'), occasionId: anniversary.id, name: 'Pottery class for two', price: 90, shop: 'Clay Studio, Stokes Croft', buyerId: one('tom'), status: 'bought', hideFromChildren: true, notes: 'Saturday morning class. Grandma is babysitting.' });
    await attempt<OccasionGiftsView>('PUT', `/api/occasions/${christmas}/budget`, { recipient: null, amount: 650 } satisfies GiftBudgetInput);

    // Wishlists, written by the children themselves; Tom quietly claims Maya's roller skates.
    const wishes: [Who, WishlistItemInput][] = [
      ['maya', { title: 'Roller skates (size 2)', price: 45, want: 3, notes: 'Purple ones please' }],
      ['maya', { title: 'Sylvanian Families treehouse', price: 60, want: 3 }],
      ['maya', { title: 'Watercolour paints', price: 15, want: 2 }],
      ['maya', { title: 'The Worst Witch books', price: 12, want: 1 }],
      ['finn', { title: 'Lego Technic monster truck', price: 40, want: 3 }],
      ['finn', { title: 'Goalkeeper gloves', price: 18, want: 2 }],
      ['finn', { title: 'Dinosaur fossil dig kit', price: 15, want: 2 }],
      ['finn', { title: 'Head torch', price: 10, want: 1, notes: 'For reading under the covers' }],
    ];
    let wishCount = 0;
    let claimed = 0;
    for (const [key, input] of wishes) {
      const item = await asMember<WishlistItem>(key, 'POST', '/api/occasions/wishlists/items', input);
      if (!item) continue;
      wishCount++;
      if (input.title.startsWith('Roller skates') && (await asMember<GiftIdea>('tom', 'POST', `/api/occasions/wishlists/items/${item.id}/claim`, { occasionId: christmas } satisfies WishlistClaimInput))) claimed++;
    }

    // Date nights for Kate and Tom.
    const dateIdeas: DateIdeaInput[] = [
      { title: 'Cinema and a curry', setting: 'out', suits: 'evening', roughCost: 60 },
      { title: 'Cook something new together', setting: 'home', suits: 'evening', roughCost: 25, notes: 'After the children are in bed.' },
      { title: 'Walk over the Suspension Bridge and a pub lunch', setting: 'out', suits: 'day', roughCost: 40 },
      { title: 'Comedy night at The Wardrobe', setting: 'out', suits: 'evening', roughCost: 36 },
      { title: 'Board games, cheese and wine', setting: 'home', suits: 'evening', roughCost: 15 },
      { title: 'Paddleboarding on the harbour', setting: 'out', suits: 'day', roughCost: 70, notes: 'Summer only.' },
    ];
    let dates = 0;
    for (const input of dateIdeas) {
      const idea = await attempt<DateIdea>('POST', '/api/occasions/date-ideas', input);
      if (!idea) continue;
      dates++;
      if (input.title.startsWith('Walk over')) await attempt<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/done`, { date: day(-23) });
    }

    // The bucket list: everyone adds and hearts things; Cheddar Gorge is done.
    const bucket: [Who, BucketListInput, Who[], { date: string; notes: string } | null][] = [
      ['kate', { title: 'See the Northern Lights', category: 'travel', targetSeason: 'winter', targetYear: thisYear + 2 }, ['kate', 'tom', 'maya'], null],
      ['maya', { title: 'See a musical in the West End', category: 'days-out', notes: 'Matilda or Wicked' }, ['maya', 'kate', 'finn'], null],
      ['tom', { title: 'Climb Pen y Fan', category: 'outdoors', targetSeason: 'summer', targetYear: thisYear + 1 }, ['tom', 'finn', 'kate'], null],
      ['finn', { title: 'Sleep in a tent in the garden', category: 'adventure' }, ['finn', 'maya', 'tom'], null],
      ['kate', { title: 'Learn to paddleboard', category: 'learn' }, ['kate', 'maya'], null],
      ['finn', { title: 'Go to Legoland', category: 'days-out' }, ['finn', 'maya'], null],
      ['maya', { title: 'Bake a three-tier cake', category: 'make' }, ['maya'], null],
      ['tom', { title: 'Explore the caves at Cheddar Gorge', category: 'days-out' }, ['tom', 'kate', 'maya', 'finn'], { date: day(-47), notes: 'Finn counted forty stalactites; Maya liked the cheese shop best.' }],
    ];
    let bucketCount = 0;
    let votes = 0;
    let bucketPhoto = 0;
    for (const [by, input, fans, done] of bucket) {
      const item = await asMember<BucketListItem>(by, 'POST', '/api/occasions/bucket', input);
      if (!item) continue;
      bucketCount++;
      for (const fan of fans) if (await asMember<BucketListItem>(fan, 'POST', `/api/occasions/bucket/${item.id}/vote`, { on: true })) votes++;
      if (done && (await attempt<BucketListItem>('POST', `/api/occasions/bucket/${item.id}/done`, done))) {
        const shot: Shot = { scene: 'fells', palette: 'mist', w: 1600, h: 1067, caption: 'Cheddar Gorge', dayOffset: 0, time: '13:20' };
        const data = await paint(shot, 4747, { date: done.date, time: shot.time });
        if (await attach('occasions.bucket', item.id, { name: 'cheddar-gorge.jpg', mime: 'image/jpeg', data }, 'Photo')) bucketPhoto++;
      }
    }

    return `anniversary on ${day(52)}, ${grandma ? `Grandma Sue's birthday on ${day(8)} and 2 more people` : 'no extra people'}, ${plural(gifts, 'present')} (Grandma, Finn, Christmas, one for Kate she cannot see), ${wishCount} wishlist items (${claimed} claimed), ${dates} date-night ideas, ${bucketCount} bucket-list items with ${votes} hearts (1 done${bucketPhoto ? ', with a photo' : ''})`;
  });

  /* ── Our home: contents, upkeep, the mortgage, bills and meters, trades, emergency info, a project ── */
  await step('Our home', async () => {
    const movedIn = monthsOn(-55);
    const settings = await call<HouseSettings>('PATCH', '/api/house/settings', { movedInOn: movedIn, meterReminder: true, meterReminderDay: 1 } satisfies HouseSettingsInput);
    const room = (...names: string[]): string | null => {
      for (const name of names) {
        const hit = settings.rooms.find((r) => r.toLowerCase() === name.toLowerCase()) ?? settings.rooms.find((r) => r.toLowerCase().includes(name.toLowerCase()));
        if (hit) return hit;
      }
      return null;
    };

    // Trades the family uses.
    const contactInputs: HouseContactInput[] = [
      { name: 'Dave Hughes', trade: 'Gas engineer', company: 'Larkmoor Boiler and Heating', phone: '07700 900418', email: 'dave.hughes@example.com', notes: 'Gas Safe registered. Services the boiler every year.', rating: 5, lastUsed: addMonths(day(17), -12), wouldUseAgain: true },
      { name: 'Mark Taylor', trade: 'Plumber', company: 'Fernhollow Plumbing and Bathrooms', phone: '07700 900275', notes: 'Fitting the new bathroom.', rating: 4, lastUsed: day(-10), wouldUseAgain: true },
      { name: 'Leon Baptiste', trade: 'Electrician', company: 'Ashby Wendle Electrical', phone: '07700 900631', notes: 'Fitted the car charger. NICEIC registered.', rating: 5, lastUsed: monthsOn(-22), wouldUseAgain: true },
      { name: 'Ellis and Son', trade: 'Bathroom fitter', company: 'Ellis Bathrooms of Kestrel Bridge', phone: '01632 960820', website: 'https://ellis-bathrooms.example.com', notes: 'Quoted for the bathroom; dearer and could not start until spring.', rating: 3, wouldUseAgain: null },
      { name: 'Little Oakham Window Cleaning', trade: 'Window cleaner', phone: '07700 900112', notes: 'Every four weeks. Pay by bank transfer.', rating: 4, lastUsed: day(-9), wouldUseAgain: true },
    ];
    const contacts: HouseContact[] = [];
    for (const input of contactInputs) {
      const c = await attempt<HouseContact>('POST', '/api/house/contacts', input);
      if (c) contacts.push(c);
    }
    const contact = (name: string): ID | null => contacts.find((c) => c.name === name)?.id ?? null;

    // Contents, with purchase dates and warranties; the washing machine's runs out within the month.
    const washerWarranty = day(19);
    const itemInputs: HouseItemInput[] = [
      { name: 'Washing machine', room: room('Utility', 'Kitchen'), category: 'appliance', brand: 'Bosch', model: 'Serie 6 WGG24409GB', serialNumber: 'DEMO-WM-0001', purchaseDate: addMonths(washerWarranty, -24), price: 499, retailer: 'Currys', warrantyEnds: washerWarranty, manualLocation: 'Kitchen drawer (the one with the batteries)', notes: 'Two-year guarantee. Worth an extended warranty?' },
      { name: 'Fridge freezer', room: room('Kitchen'), category: 'appliance', brand: 'Samsung', model: 'RB38C7B5', purchaseDate: monthsOn(-14), price: 749, retailer: 'John Lewis', warrantyEnds: addMonths(monthsOn(-14), 60), notes: 'Five-year guarantee from John Lewis.' },
      { name: 'Dishwasher', room: room('Kitchen'), category: 'appliance', brand: 'Beko', model: 'DVN05C20W', purchaseDate: monthsOn(-50), price: 329, retailer: 'AO.com', warrantyEnds: addMonths(monthsOn(-50), 24) },
      { name: 'Combi boiler', room: room('Kitchen'), category: 'appliance', brand: 'Worcester Bosch', model: 'Greenstar 4000 30kW', serialNumber: 'DEMO-BOILER-0002', purchaseDate: monthsOn(-40), price: 2350, retailer: 'Larkmoor Boiler and Heating', warrantyEnds: addMonths(monthsOn(-40), 120), notes: 'Ten-year guarantee as long as it is serviced every year.' },
      { name: 'Television', room: room('Living room', 'Lounge'), category: 'electronics', brand: 'LG', model: 'OLED55C4', purchaseDate: monthsOn(-8), price: 1099, retailer: 'Richer Sounds', warrantyEnds: addMonths(monthsOn(-8), 72), notes: 'Six-year Richer Sounds guarantee.' },
      { name: 'Sofa', room: room('Living room', 'Lounge'), category: 'furniture', brand: 'Loaf', model: 'Bumpaclump three-seater', purchaseDate: monthsOn(-30), price: 1250, retailer: 'Loaf', warrantyEnds: addMonths(monthsOn(-30), 120), notes: 'Frame guaranteed for ten years.' },
      { name: 'Family laptop', room: room('Study', 'Office'), category: 'electronics', brand: 'Apple', model: 'MacBook Air 13"', serialNumber: 'DEMO-LAPTOP-0003', purchaseDate: monthsOn(-20), price: 999, retailer: 'Apple', warrantyEnds: addMonths(monthsOn(-20), 12) },
      { name: 'Lawnmower', room: room('Garden', 'Shed', 'Garage'), category: 'tool', brand: 'Bosch', model: 'Rotak 37', purchaseDate: monthsOn(-33), price: 139, retailer: 'B&Q', warrantyEnds: addMonths(monthsOn(-33), 24) },
      { name: 'Engagement ring', room: room('Main bedroom', 'Bedroom'), category: 'valuables', purchaseDate: birthdayFor(52, 15), price: 2400, notes: 'Named on the home insurance as a valuable.' },
      { name: 'Tom’s road bike', room: room('Garage', 'Shed', 'Hall'), category: 'other', brand: 'Boardman', model: 'SLR 8.9', purchaseDate: monthsOn(-26), price: 850, retailer: 'Larkmoor Cycles', notes: 'Frame number on the receipt. Listed separately on the insurance.' },
    ];
    const items: HouseItem[] = [];
    for (const input of itemInputs) {
      const item = await attempt<HouseItem>('POST', '/api/house/items', input);
      if (item) items.push(item);
    }
    const washer = items.find((i) => i.name === 'Washing machine');
    let receipts = 0;
    if (washer) {
      const bought = washer.purchaseDate ?? monthsOn(-24);
      if (
        await attach('house.item', washer.id, {
          name: 'currys-receipt-washing-machine.pdf',
          mime: 'application/pdf',
          data: makePdf('Currys - receipt', [
            `Date: ${longDate(bought)}    Order: DEMO-4410-7729`,
            '',
            'Bosch Serie 6 WGG24409GB 9kg washing machine          £499.00',
            'Delivery, installation and removal of old machine        £0.00',
            '',
            'Total paid (Visa debit)                                £499.00',
            '',
            `Manufacturer guarantee: 2 years, until ${longDate(washerWarranty)}.`,
            'Keep this receipt as proof of purchase.',
          ]),
        }, 'Receipt')
      )
        receipts++;
    }

    // Upkeep from the starter templates: the monthly smoke-alarm test is overdue, the boiler service is soon.
    const templates = (await attempt<HouseJobTemplate[]>('GET', '/api/house/jobs/templates')) ?? [];
    const jobPlan: { key: string; lastDone: string | null; nextDue: string | null; contactId?: ID | null; typicalCost?: number | null; notes?: string }[] = [
      { key: 'boiler-service', lastDone: addMonths(day(17), -12), nextDue: day(17), contactId: contact('Dave Hughes'), typicalCost: 90, notes: 'Dave needs someone in between 8 and 12.' },
      { key: 'smoke-alarms', lastDone: day(-41), nextDue: day(-11) },
      { key: 'bleed-radiators', lastDone: monthsOn(-12), nextDue: day(-1) },
      { key: 'gutters', lastDone: monthsOn(-9), nextDue: monthsOn(3) },
      { key: 'ev-charger', lastDone: monthsOn(-10), nextDue: monthsOn(2), contactId: contact('Leon Baptiste') },
      { key: 'descale', lastDone: monthsOn(-2), nextDue: monthsOn(1) },
      { key: 'garden-spring', lastDone: null, nextDue: day(springSaturday() - 14) },
    ];
    const jobs: HouseJob[] = [];
    for (const plan of jobPlan) {
      const template = templates.find((t) => t.key === plan.key);
      if (!template) {
        warnings.push(`GET /api/house/jobs/templates has no "${plan.key}" template`);
        continue;
      }
      const job = await attempt<HouseJob>('POST', '/api/house/jobs', {
        title: template.title,
        templateKey: template.key,
        lastDone: plan.lastDone,
        nextDue: plan.nextDue,
        ...(plan.contactId ? { contactId: plan.contactId } : {}),
        ...(plan.typicalCost !== undefined ? { typicalCost: plan.typicalCost } : {}),
        ...(plan.notes ? { notes: plan.notes } : {}),
      } satisfies HouseJobInput);
      if (job) jobs.push(job);
    }
    // The radiators were bled yesterday: that rolls the job on and starts its history.
    const radiators = jobs.find((j) => j.templateKey === 'bleed-radiators');
    if (radiators) await attempt<HouseJob>('POST', `/api/house/jobs/${radiators.id}/done`, { date: day(-1), who: 'Tom', notes: 'Living-room radiator was cold at the top. Topped the boiler pressure back up to 1.3 bar.' } satisfies HouseJobDoneInput);

    // The mortgage: a five-year fix ending in about five months, with one overpayment last spring.
    const loan = 310_000;
    const rate = 1.89;
    const term = 300;
    const payment = mortgagePayment(loan, rate, term);
    const overpaidAt = Math.max(1, monthsBetween(movedIn, monthsOn(-7)));
    const lumps = { [overpaidAt]: 5000 };
    const elapsed = monthsBetween(movedIn, today);
    await attempt<HouseMortgageOverview>('PUT', '/api/house/mortgage/property', { value: 425_000, valuedOn: monthsOn(-3), purchasePrice: 365_000, purchaseDate: movedIn } satisfies HousePropertyInput);
    const mortgage = await attempt<HouseMortgageView>('POST', '/api/house/mortgage/parts', {
      name: 'Main mortgage',
      lender: 'Larkmoor Building Society',
      accountRef: '…4417',
      startDate: movedIn,
      originalLoan: loan,
      interestRate: rate,
      rateType: 'fixed',
      repaymentType: 'repayment',
      fixedEnds: monthsOn(5),
      followOnRate: 7.49,
      monthlyPayment: payment,
      paymentDay: 1,
      termEnds: addMonths(movedIn, term),
      overpaymentAllowancePct: 10,
      allowanceYear: 'anniversary',
      ercNotes: '2% early repayment charge until the fix ends, then none.',
      productFee: 999,
      brokerName: 'Amira Khan, Larkmoor Wharf Mortgages',
      brokerPhone: '01632 960533',
      brokerEmail: 'amira.khan@example.com',
      notes: 'Amira said to get in touch six months before the fix ends.',
    } satisfies HouseMortgageInput);
    let balances = 0;
    if (mortgage) {
      for (const months of [12, 24, 36, 48]) {
        if (months >= elapsed) continue;
        if (await attempt('POST', `/api/house/mortgage/parts/${mortgage.id}/balances`, { date: addMonths(movedIn, months), balance: mortgageBalance(loan, rate, payment, months, lumps), note: 'Annual statement' } satisfies HouseMortgageBalanceInput)) balances++;
      }
      await attempt('POST', `/api/house/mortgage/parts/${mortgage.id}/overpayments`, { date: addMonths(movedIn, overpaidAt), amount: 5000, note: 'From Kate’s bonus', adjustBalance: false } satisfies HouseMortgageOverpaymentInput);
      if (await attempt('POST', `/api/house/mortgage/parts/${mortgage.id}/balances`, { date: firstOfMonth(today), balance: mortgageBalance(loan, rate, payment, elapsed, lumps), note: 'From the banking app' } satisfies HouseMortgageBalanceInput)) balances++;
    }

    // Bills Our home keeps: water, broadband and council tax (energy is in Renewals).
    const utilityInputs: HouseUtilityInput[] = [
      { kind: 'water', supplier: 'Larkmoor Water', accountNumber: '3301 2287 41', tariff: 'Metered', phone: '01632 960100', paymentMethod: 'direct-debit', cost: 41.5, costPeriod: 'month', paymentDay: 15, notes: 'Water and sewerage on one bill.' },
      { kind: 'broadband', supplier: 'Wendlebrook Fibre', accountNumber: 'AF-1029384', tariff: 'Fibre 500', phone: '01632 960222', paymentMethod: 'direct-debit', cost: 32, costPeriod: 'month', paymentDay: 3, contractEnds: day(9), notes: 'Out of contract soon: ring to haggle.' },
      { kind: 'council-tax', supplier: 'Larkmoor Borough Council', accountNumber: '50018273', tariff: 'Band C', paymentMethod: 'direct-debit', cost: 2104.6, costPeriod: 'year', paymentDay: 1, notes: 'Paid in ten instalments, April to January.' },
    ];
    let utilities = 0;
    for (const input of utilityInputs) if (await attempt<HouseUtility>('POST', '/api/house/utilities', input)) utilities++;

    // Meters with nine monthly readings: more gas in winter, electricity includes charging the car.
    const electricity = await attempt<HouseMeter>('POST', '/api/house/meters', { kind: 'electricity', serial: 'DEMO-E-0001', supplyNumber: '00 0000 0000 001', location: 'Cupboard under the stairs', unit: 'kWh' } satisfies HouseMeterInput);
    const gas = await attempt<HouseMeter>('POST', '/api/house/meters', { kind: 'gas', serial: 'DEMO-G-0002', supplyNumber: '0000 0000 02', location: 'Box on the front wall', unit: 'm³' } satisfies HouseMeterInput);
    const elecShape = [1.25, 1.15, 1.05, 0.95, 0.85, 0.8, 0.8, 0.82, 0.9, 1.0, 1.15, 1.25];
    const gasShape = [1.8, 1.6, 1.3, 0.9, 0.5, 0.25, 0.2, 0.2, 0.35, 0.8, 1.4, 1.75];
    let readings = 0;
    for (const [meter, start, perMonth, shape] of [
      [electricity, 41_872, 455, elecShape],
      [gas, 9_316, 1040 / 12, gasShape],
    ] as const) {
      if (!meter) continue;
      let value = start;
      const rnd = mulberry32(meter.kind === 'gas' ? 31 : 37);
      for (let k = 8; k >= 0; k--) {
        const date = addMonths(day(-2), -k);
        if (k < 8) value += Math.round(perMonth * shape[Number(date.slice(5, 7)) - 1] * (0.94 + rnd() * 0.12));
        if (await attempt('POST', `/api/house/meters/${meter.id}/readings`, { date, value } satisfies HouseReadingInput)) readings++;
      }
    }

    // What to do in an emergency, for everyone in the house.
    await attempt<HouseEmergencyInfo>('PUT', '/api/house/emergency/address', { address: HOME_ADDRESS });
    const emergency = await attempt<HouseEmergencyInfo>('GET', '/api/house/emergency');
    // Fill in the starter "where things are" lines; add any the starter set does not have.
    const where: [string, string, boolean][] = [
      ['Stopcock', 'Under the kitchen sink, behind the bleach. Turn clockwise to close.', false],
      ['Fuse box', 'Cupboard under the stairs, top left. The main switch is the big red one.', false],
      ['Gas shut-off valve', 'Yellow lever by the gas meter in the box on the front wall. Turn it so it is across the pipe.', false],
      ['Electricity meter', 'Cupboard under the stairs, next to the fuse box.', false],
      ['Water meter', 'Under the small square cover in the pavement by the front gate.', false],
      ['Boiler', 'Kitchen, in the cupboard next to the fridge.', false],
      ['Loft hatch', 'On the landing. The pole is in the airing cupboard.', false],
      ['First aid kit', 'Top shelf of the bathroom cabinet. Finn’s spare adrenaline pen is there too.', false],
      ['Torch', 'Kitchen drawer by the back door, with spare batteries.', false],
      ['Spare keys', 'Key safe by the back door. The code is in Kate’s and Tom’s phones.', true],
    ];
    let placesFilled = 0;
    for (const [label, text, adultsOnly] of where) {
      const place = emergency?.places.find((p) => p.label.toLowerCase() === label.toLowerCase());
      const done = place
        ? place.where
          ? null
          : await attempt('PATCH', `/api/house/emergency/places/${place.id}`, { where: text })
        : await attempt('POST', '/api/house/emergency/places', { label, where: text, adultsOnly } satisfies HousePlaceInput);
      if (done) placesFilled++;
    }
    let numbers = 0;
    const fillNumber: [RegExp, string, string][] = [
      [/water/i, '01632 960101', 'Larkmoor Water, 24 hours'],
      [/insurance/i, '01632 960610', 'Wendleshire Home Insurance. Policy number is on the renewal letter.'],
    ];
    for (const n of emergency?.numbers ?? []) {
      const fill = fillNumber.find(([re]) => re.test(n.label));
      if (fill && !n.number && (await attempt('PATCH', `/api/house/emergency/numbers/${n.id}`, { number: fill[1], note: fill[2] }))) numbers++;
    }
    const moreNumbers: HouseEmergencyNumberInput[] = [
      { label: 'Dave Hughes (gas engineer)', number: '07700 900418', note: 'For the boiler. Not for a gas leak: ring the gas emergency line.' },
      { label: 'Kingfisher Vets (out of hours)', number: '01632 960399' },
      { label: 'Grandma Sue', number: '07700 900733', note: 'Ten minutes away by car.' },
      { label: 'Alarm company', number: '01632 960455', note: 'Password is on the fridge door, top right magnet.', adultsOnly: true },
    ];
    for (const input of moreNumbers) if (await attempt('POST', '/api/house/emergency/numbers', input)) numbers++;

    // The bathroom refit: two quotes (one accepted), tiles bought, deposit paid.
    let project: HouseProject | null = await attempt<HouseProject>('POST', '/api/house/projects', {
      name: 'Bathroom refit',
      room: room('Bathroom'),
      status: 'in-progress',
      budget: 9500,
      startDate: day(-20),
      targetDate: day(60),
      description: 'New suite, shower over the bath, tiles floor to ceiling and a heated towel rail.',
      notes: 'Mark starts after the holiday. Two weeks with no bath: showers at the leisure centre.',
    } satisfies HouseProjectInput);
    if (project) {
      const tasks: [string, boolean][] = [
        ['Get three quotes', true],
        ['Choose the tiles', true],
        ['Pick a vanity unit', true],
        ['Order the shower screen', false],
        ['Book the plasterer', false],
        ['Clear the airing cupboard', false],
      ];
      const projectId = project.id;
      for (const [title, done] of tasks) {
        const next: HouseProject | null = await attempt<HouseProject>('POST', `/api/house/projects/${projectId}/tasks`, { title });
        if (!next) continue;
        project = next;
        const task = next.tasks.find((t) => t.title === title);
        if (done && task) project = (await attempt<HouseProject>('PATCH', `/api/house/projects/${projectId}/tasks/${task.id}`, { done: true })) ?? project;
      }
      const quotes: HouseProjectQuoteInput[] = [
        { contactId: contact('Mark Taylor'), amount: 8450, date: day(-30), accepted: true, notes: 'Includes tiling and plastering. Six to eight working days.' },
        { contactId: contact('Ellis and Son'), amount: 9900, date: day(-26), accepted: false, notes: 'Could not start until spring.' },
      ];
      for (const input of quotes) project = (await attempt<HouseProject>('POST', `/api/house/projects/${projectId}/quotes`, input)) ?? project;
      const spending: HouseProjectSpendInput[] = [
        { date: day(-14), amount: 612.4, description: 'Tiles and adhesive from Topps Tiles' },
        { date: day(-10), amount: 1500, description: 'Deposit to Mark Taylor' },
      ];
      for (const input of spending) project = (await attempt<HouseProject>('POST', `/api/house/projects/${projectId}/spending`, input)) ?? project;
    }

    // "Getting settled": a few lines ticked off.
    const checklist = (await attempt<HouseChecklistItem[]>('GET', '/api/house/checklist')) ?? [];
    let ticked = 0;
    for (const line of checklist.filter((l) => !l.done && /stopcock|fuse box|gas shut-off|meter readings|mortgage|bin days/i.test(l.title))) {
      if (await attempt('PATCH', `/api/house/checklist/${line.id}`, { done: true })) ticked++;
    }

    const value = items.reduce((sum, i) => sum + (i.price ?? 0), 0);
    return `${items.length} items worth ${gbp(value)} (washing machine guarantee ends ${washerWarranty}${receipts ? ', receipt attached' : ''}), ${jobs.length} upkeep jobs, mortgage ${gbp(payment)}/month fixed until ${monthsOn(5)} with ${balances} balances and an overpayment, ${utilities} bills, 2 meters with ${readings} readings, ${contacts.length} trades, ${placesFilled} emergency places and ${numbers} numbers, bathroom project with 2 quotes, ${ticked} checklist ticks`;
  });

  /* ── Vehicles: an electric car on PCP and an older petrol estate ── */
  await step('Vehicles', async () => {
    const registered = monthsOn(-22);
    const ev = await call<VehicleDetail>('POST', '/api/vehicles', {
      nickname: 'The Niro',
      registration: PLATES.niro,
      make: 'Kia',
      model: 'Niro EV 4',
      year: Number(registered.slice(0, 4)),
      colour: 'Steel grey',
      fuel: 'electric',
      driverIds: ids('kate', 'tom'),
      batteryKwh: 64.8,
      milesPerKwh: 3.6,
      chargerKw: 7.4,
      targetPercent: 80,
      readyBy: '07:30',
      currentValue: 21_500,
      valuedOn: monthsOn(-1),
      notes: 'Kate’s commuter and the family car for trips. Cable in the boot well.',
    } satisfies VehicleInput);
    const octaviaReg = monthsOn(-112);
    const octavia = await attempt<VehicleDetail>('POST', '/api/vehicles', {
      nickname: 'The Octavia',
      registration: PLATES.octavia,
      make: 'Skoda',
      model: 'Octavia Estate 1.4 TSI',
      year: Number(octaviaReg.slice(0, 4)),
      colour: 'Silver',
      fuel: 'petrol',
      driverIds: ids('tom', 'kate'),
      mpg: 47,
      currentValue: 4800,
      valuedOn: monthsOn(-2),
      notes: 'Tom’s car. The big boot is handy for the tip and the camping kit.',
    } satisfies VehicleInput);

    // PCP over three years: the optional final payment falls due in about fourteen months.
    const financed = await attempt<VehicleDetail>('PUT', `/api/vehicles/${ev.id}/finance`, {
      type: 'pcp',
      lender: 'Kia Finance',
      agreementNumber: 'DEMO-30418827',
      startDate: registered,
      termMonths: 36,
      monthlyPayment: 389,
      paymentDay: 12,
      deposit: 4000,
      apr: 6.9,
      balloon: 17_850,
      annualMileage: 10_000,
      excessPencePerMile: 8,
      startMiles: 12,
      notes: 'Hand back, part-exchange or pay the final amount to keep it.',
    } satisfies VehicleFinanceInput);

    // Key dates: the Niro's road tax is due within the month; the Octavia's mirror Renewals (same insurer and garage).
    const dateInputs: [VehicleDetail | null, VehicleKeyDateInput][] = [
      [ev, { kind: 'tax', title: 'Road tax', dueDate: day(21), repeatMonths: 12, cost: 195, costPeriod: 'year', notes: 'Electric cars pay road tax since April 2025.' }],
      [ev, { kind: 'insurance', title: 'Insurance', dueDate: monthsOn(4), repeatMonths: 12, provider: 'Larkmoor Mutual', policyNumber: 'SM-EV-881204', cost: 612, costPeriod: 'year' }],
      [ev, { kind: 'mot', title: 'First MOT', dueDate: addMonths(registered, 36), repeatMonths: 12, cost: 54.85, costPeriod: 'year', notes: 'Not needed until it is three years old.' }],
      [ev, { kind: 'service', title: 'Service', dueDate: addMonths(monthsOn(-10), 12), repeatMonths: 12, intervalMiles: 20_000, lastDoneDate: monthsOn(-10), lastDoneMiles: 10_420, cost: 159, costPeriod: 'year', provider: 'Larkmoor EV Centre' }],
      [ev, { kind: 'battery-warranty', title: 'Battery warranty ends', dueDate: addMonths(registered, 84), intervalMiles: null, notes: 'Seven years or 100,000 miles.' }],
      [octavia, { kind: 'mot', title: 'MOT', dueDate: day(52), repeatMonths: 12, provider: 'Larkmoor Motors', cost: 54.85, costPeriod: 'year' }],
      [octavia, { kind: 'insurance', title: 'Insurance', dueDate: day(24), repeatMonths: 12, provider: 'Larkmoor Mutual', policyNumber: 'SM-77310452', cost: 486, costPeriod: 'year' }],
      [octavia, { kind: 'tax', title: 'Road tax', dueDate: monthsOn(7), repeatMonths: 12, cost: 195, costPeriod: 'year' }],
      [octavia, { kind: 'service', title: 'Service', dueDate: monthsOn(4), repeatMonths: 12, intervalMiles: 10_000, lastDoneDate: monthsOn(-8), lastDoneMiles: 69_850, provider: 'Larkmoor Motors', cost: 230, costPeriod: 'year' }],
    ];
    let keyDates = 0;
    for (const [v, input] of dateInputs) if (v && (await attempt<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, input))) keyDates++;

    // A year of mileage: the Niro is running a little over its 10,000-mile allowance.
    let readings = 0;
    const rnd = mulberry32(5150);
    const evPerMonth = 10_700 / 12;
    for (let k = 12; k >= 0; k--) {
      const date = addDays(monthsOn(-k), -3);
      const miles = Math.round(12 + evPerMonth * monthsBetween(registered, date) + (rnd() - 0.5) * 120);
      if (await attempt<OdometerReading>('POST', `/api/vehicles/${ev.id}/odometer`, { date, miles } satisfies VehicleOdometerInput)) readings++;
    }
    if (octavia) {
      for (let k = 12; k >= 0; k -= 3) {
        const miles = Math.round(74_900 - (6_200 / 12) * k + (rnd() - 0.5) * 80);
        if (await attempt<OdometerReading>('POST', `/api/vehicles/${octavia.id}/odometer`, { date: addDays(monthsOn(-k), -5), miles, note: k === 0 ? '' : 'From the service book' } satisfies VehicleOdometerInput)) readings++;
      }
    }

    const services: [VehicleDetail | null, VehicleServiceInput][] = [
      [ev, { date: monthsOn(-10), miles: 10_420, garage: 'Larkmoor EV Centre', work: 'First annual service: cabin filter, brake fluid check, software update.', cost: 159 }],
      [ev, { date: monthsOn(-3), miles: Math.round(12 + evPerMonth * monthsBetween(registered, monthsOn(-3))), garage: 'Larkmoor Motors', work: 'Two new front tyres (EV-rated).', cost: 286 }],
      [octavia, { date: monthsOn(-8), miles: 69_850, garage: 'Larkmoor Motors', work: 'Full service: oil and filter, air filter, spark plugs.', cost: 230 }],
      [octavia, { date: monthsOn(-5), miles: 71_420, garage: 'Larkmoor Motors', work: 'Rear brake pads and discs.', cost: 265 }],
      [octavia, { date: monthsOn(-14), miles: 67_300, garage: 'Larkmoor Motors', work: 'MOT pass with an advisory: rear wiper blade.', cost: 54.85 }],
    ];
    let serviceCount = 0;
    for (const [v, input] of services) if (v && (await attempt<VehicleServiceEntry>('POST', `/api/vehicles/${v.id}/services`, input))) serviceCount++;

    // Electricity for charging: a cheap overnight rate.
    const setup = await attempt<ChargingSetup>('PUT', '/api/vehicles/charging/setup', {
      mode: 'overnight',
      offPeakStart: '00:30',
      offPeakEnd: '05:30',
      offPeakRate: 7.5,
      eveningNotify: true,
      eveningNotifyTime: '20:00',
      lowBatteryNudge: false,
      petrolPence: 136.9,
      dieselPence: 142.9,
    } satisfies ChargingSetupInput);

    // Three months of charging, mostly at home overnight, a few rapid charges on longer trips.
    let charges = 0;
    const crnd = mulberry32(8080);
    for (let o = -90; o < 0; o += 3 + Math.floor(crnd() * 2)) {
      const publicCharge = crnd() < 0.1;
      const kwh = publicCharge ? 30 + Math.round(crnd() * 15) : 18 + Math.round(crnd() * 16);
      const input: ChargeInput = publicCharge
        ? { date: day(o), kwh, cost: pence(kwh * 0.79), location: 'public', note: 'Rapid charger at Michaelwood services (M5)' }
        : { date: day(o), kwh, location: 'home' };
      if (await attempt<ChargeEntry>('POST', `/api/vehicles/${ev.id}/charges`, input)) charges++;
    }
    await attempt<VehicleDetail>('PUT', `/api/vehicles/${ev.id}/battery`, { percent: 46, charging: 'not-charging' } satisfies VehicleBatteryInput);

    // Thinking ahead to when the PCP ends.
    await attempt<VehicleDetail>('PUT', `/api/vehicles/${ev.id}/replacement`, { replaceOn: null, budget: 6000, savedSoFar: 2200, notes: 'Probably hand it back and get another electric one on a new deal.' } satisfies VehicleReplacementInput);
    const candidates: VehicleCandidateInput[] = [
      { name: 'Kia EV3 Long Range', link: 'https://www.kia.com/uk/new-cars/ev3/', price: 39_000, rangeMiles: 375, fuel: 'electric', monthlyFinance: 429, milesPerKwh: 4.0, taxPerYear: 195, insurancePerYear: 640, pros: 'Longer range, smaller to park, same dealer', cons: 'Smaller boot than the Niro' },
      { name: 'Skoda Elroq 85', link: 'https://www.skoda.co.uk/new-cars/elroq', price: 38_500, rangeMiles: 350, fuel: 'electric', monthlyFinance: 409, milesPerKwh: 3.8, taxPerYear: 195, insurancePerYear: 600, pros: 'Big boot, cheaper each month', cons: 'Longer wait for delivery' },
    ];
    let candidateCount = 0;
    for (const input of candidates) if (await attempt<VehicleCandidate>('POST', `/api/vehicles/${ev.id}/candidates`, input)) candidateCount++;

    return `The Niro (electric, PCP final payment due ${financed?.finance?.endDate ?? 'not set'}) and The Octavia (petrol): ${keyDates} key dates (Niro road tax due ${day(21)}), ${readings} odometer readings, ${serviceCount} service entries, ${charges} charges over three months, overnight rate ${setup?.offPeakRate ?? '?'}p, battery at 46%, ${candidateCount} replacement candidates`;
  });

  /* ── Money: pay, budgets, the regular payments only Money knows about, spending, sharing, savings ── */
  await step('Money', async () => {
    const incomes: MoneyIncomeInput[] = [
      { memberId: one('kate'), label: 'Salary', amount: 3150, frequency: 'monthly', payDay: 28, notes: 'Take-home, after pension.' },
      { memberId: one('tom'), label: 'Salary', amount: 2840, frequency: 'monthly', payDay: 25 },
      { memberId: null, label: 'Child benefit', amount: 173.2, frequency: 'four-weekly', nextDate: day(nextDow(1, 1)), notes: 'For Maya and Finn.' },
    ];
    let incomeCount = 0;
    for (const input of incomes) if (await call<MoneyIncome>('POST', '/api/money/incomes', input)) incomeCount++;

    // Monthly limits on the built-in categories, plus the family's own everyday ones.
    const limits: [string, number][] = [
      ['food', 650],
      ['transport', 750],
      ['utilities', 420],
      ['children', 380],
      ['subscriptions', 70],
      ['pets', 160],
      ['gifts', 150],
      ['holidays', 300],
    ];
    for (const [category, monthlyLimit] of limits) await attempt<MoneyCategory>('PATCH', `/api/money/categories/${category}`, { monthlyLimit });
    const own: MoneyCategoryInput[] = [
      { name: 'Eating out', emoji: '🍕', monthlyLimit: 120 },
      { name: 'Fun and days out', emoji: '🎡', monthlyLimit: 100 },
      { name: 'Clothes and shoes', emoji: '👟', monthlyLimit: 90 },
      { name: 'Home and garden', emoji: '🪴', monthlyLimit: 60 },
    ];
    const made = new Map<string, string>();
    for (const input of own) {
      const c = await attempt<MoneyCategory>('POST', '/api/money/categories', input);
      if (c) made.set(input.name, c.id);
    }
    const cat = (name: string, fallback: string): string => made.get(name) ?? fallback;

    // Regular payments that no other area already records (no renewals, mortgage, car finance or pet insurance here).
    const nextOn = (dom: number): string => {
      const thisMonth = `${today.slice(0, 8)}${String(dom).padStart(2, '0')}`;
      return thisMonth > today ? thisMonth : addMonths(thisMonth, 1);
    };
    const payments: RegularPaymentInput[] = [
      { name: 'Netflix', kind: 'subscription', category: 'subscriptions', amount: 12.99, frequency: 'monthly', paymentDay: 14, nextDate: nextOn(14), account: 'Joint account', essential: false, cancelUrl: 'https://www.netflix.com/cancelplan', lastReviewed: monthsOn(-5) },
      { name: 'Spotify Family', kind: 'subscription', category: 'subscriptions', amount: 19.99, frequency: 'monthly', paymentDay: 6, nextDate: nextOn(6), account: 'Kate’s current account', essential: false, notes: 'Kate, Tom and Maya use it.', lastReviewed: monthsOn(-14) },
      { name: 'Disney+', kind: 'subscription', category: 'subscriptions', amount: 9.99, frequency: 'monthly', nextDate: day(6), trialEnds: day(6), account: 'Joint account', essential: false, notes: 'Free week for the films over the holidays. Cancel before it starts charging?', cancelUrl: 'https://www.disneyplus.com/account' },
      { name: 'Amazon Prime', kind: 'subscription', category: 'subscriptions', amount: 95, frequency: 'yearly', nextDate: day(68), account: 'Joint account', essential: false, lastReviewed: monthsOn(-11) },
      { name: 'Kate’s mobile', kind: 'direct-debit', category: 'utilities', amount: 24, frequency: 'monthly', paymentDay: 19, nextDate: nextOn(19), account: 'Kate’s current account', memberIds: id('kate'), contractEnd: day(45), noticeDays: 30, essential: true, notes: '24-month contract on the phone. Go SIM-only after it ends.' },
      { name: 'Tom’s mobile (SIM only)', kind: 'direct-debit', category: 'utilities', amount: 10, frequency: 'monthly', paymentDay: 2, nextDate: nextOn(2), account: 'Tom’s current account', memberIds: id('tom'), essential: true },
      { name: 'Gym membership', kind: 'direct-debit', category: cat('Fun and days out', 'other'), amount: 38, frequency: 'monthly', paymentDay: 1, nextDate: nextOn(1), account: 'Tom’s current account', memberIds: id('tom'), contractEnd: monthsOn(5), noticeDays: 30, essential: false, notes: 'Twelve-month minimum term, then monthly.' },
      { name: 'Life insurance', kind: 'direct-debit', category: 'insurance', amount: 24.5, frequency: 'monthly', paymentDay: 8, nextDate: nextOn(8), account: 'Joint account', memberIds: ids('kate', 'tom'), essential: true, notes: 'Joint policy, decreasing cover to match the mortgage.' },
      { name: 'Swimming lessons', kind: 'direct-debit', category: 'children', amount: 58, frequency: 'monthly', paymentDay: 1, nextDate: nextOn(1), account: 'Joint account', memberIds: kids, essential: false },
      { name: 'Piano lessons', kind: 'standing-order', category: 'children', amount: 64, frequency: 'four-weekly', nextDate: day(nextDow(4, 2)), account: 'Joint account', memberIds: id('maya'), essential: false },
      { name: 'After-school club', kind: 'direct-debit', category: 'children', amount: 142, frequency: 'monthly', paymentDay: 1, nextDate: nextOn(1), account: 'Joint account', memberIds: kids, essential: true, notes: 'Tuesdays and Thursdays.' },
      { name: 'Pocket money', kind: 'standing-order', category: 'children', amount: 10, frequency: 'weekly', nextDate: day(nextDow(6, 1)), account: 'Joint account', memberIds: kids, essential: false, notes: '£5 each, every Saturday.' },
      { name: 'Window cleaner', kind: 'other', category: cat('Home and garden', 'other'), amount: 15, frequency: 'four-weekly', nextDate: day(19), account: 'Joint account', essential: false, notes: 'Shine Window Cleaning, by bank transfer.' },
      { name: 'Wildlife park family membership', kind: 'card', category: cat('Fun and days out', 'other'), amount: 189, frequency: 'yearly', nextDate: monthsOn(3), account: 'Kate’s credit card', essential: false },
      { name: 'WaterAid', kind: 'direct-debit', category: 'other', amount: 10, frequency: 'monthly', paymentDay: 22, nextDate: nextOn(22), account: 'Joint account', essential: false },
    ];
    const madePayments: RegularPayment[] = [];
    for (const input of payments) {
      const p = await attempt<RegularPayment>('POST', '/api/money/payments', input);
      if (p) madePayments.push(p);
    }
    // Spotify goes up next month.
    const spotify = madePayments.find((p) => p.name === 'Spotify Family');
    const rise = spotify
      ? await attempt<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: `money:pay-${spotify.id}`, effectiveDate: firstOfMonth(monthsOn(1)), newAmount: 21.99, note: 'Email from Spotify: family plan going up.' } satisfies MoneyPriceChangeInput)
      : null;

    // This month's spending so far. The weekly shop goes in Food, which stands in for the meal plan's food budget.
    const dom = Number(today.slice(8, 10));
    const monthDay = (d: number): string => `${today.slice(0, 8)}${String(d).padStart(2, '0')}`;
    const spends: [number, number, string, Who, string][] = [
      [1, 96.4, 'food', 'tom', 'Big shop, Sainsbury’s'],
      [2, 14.2, cat('Eating out', 'other'), 'kate', 'Coffee and cake with Priya'],
      [3, 23.85, 'food', 'kate', 'Top-up at Lidl'],
      [4, 62, 'transport', 'tom', 'Petrol for the Octavia'],
      [5, 34, cat('Eating out', 'other'), 'tom', 'Takeaway curry'],
      [6, 12, 'children', 'kate', 'School trip contribution (Maya)'],
      [7, 18.5, cat('Home and garden', 'other'), 'tom', 'Light bulbs and a door hinge'],
      [8, 101.2, 'food', 'kate', 'Big shop, Sainsbury’s'],
      [9, 42, cat('Clothes and shoes', 'other'), 'kate', 'School shoes for Finn'],
      [10, 27, cat('Fun and days out', 'other'), 'tom', 'Bowling'],
      [12, 19.6, 'food', 'tom', 'Top-up at the Co-op'],
      [13, 8.5, 'pets', 'kate', 'Dog treats and poo bags'],
      [14, 88.75, 'food', 'tom', 'Big shop, Sainsbury’s'],
      [16, 46, cat('Eating out', 'other'), 'kate', 'Pizza after swimming'],
      [17, 24.99, 'gifts', 'kate', 'Present for Ella’s sleepover'],
      [19, 58, 'transport', 'tom', 'Petrol for the Octavia'],
      [20, 31.4, 'food', 'kate', 'Top-up at Lidl'],
      [22, 94.1, 'food', 'tom', 'Big shop, Sainsbury’s'],
      [24, 35, cat('Clothes and shoes', 'other'), 'kate', 'Winter coat for Maya (sale)'],
      [26, 22, cat('Fun and days out', 'other'), 'kate', 'Cinema'],
    ];
    let spendCount = 0;
    let spentTotal = 0;
    for (const [d, amount, category, who, note] of spends) {
      if (d > dom) continue;
      if (await attempt<MoneySpend>('POST', '/api/money/spends', { amount, category, date: monthDay(d), memberId: one(who), note } satisfies MoneySpendInput)) {
        spendCount++;
        spentTotal += amount;
      }
    }

    // Kate and Tom keep track of who paid for shared things.
    let shared = 0;
    if (one('kate') && one('tom')) {
      const expenses: SharedExpenseInput[] = [
        { description: 'Big shop, Sainsbury’s', amount: 96.4, paidBy: one('tom')!, date: day(-6) },
        { description: 'Window cleaner', amount: 15, paidBy: one('kate')!, date: day(-9) },
        { description: 'Birthday present for Auntie Jo', amount: 40, paidBy: one('kate')!, date: day(-20) },
        { description: 'Takeaway curry', amount: 34, paidBy: one('tom')!, date: day(-2) },
        { description: 'Bathroom tiles', amount: 612.4, paidBy: one('kate')!, date: day(-14), splitMode: 'shares', split: [{ memberId: one('kate')!, value: 1 }, { memberId: one('tom')!, value: 1 }], note: 'Half each.' },
      ];
      for (const input of expenses) if (await attempt<SharedExpense>('POST', '/api/money/expenses', input)) shared++;
      if (await attempt<SharedExpense>('POST', '/api/money/expenses/settle', { from: one('tom')!, to: one('kate')!, amount: 200, date: day(-1), note: 'Bank transfer' } satisfies SettleUpInput)) shared++;
    }

    // Savings goals at three different stages.
    const goals: (SavingsGoalInput & { top?: [number, number][] })[] = [
      { name: 'Rainy-day fund', emoji: '☂️', target: 8000, targetDate: monthsOn(11), monthlyContribution: 250, startDate: monthsOn(-14), startingAmount: 4700, top: [[-2, 250], [-1, 250]] },
      { name: 'Summer holiday next year', emoji: '☀️', target: 2500, targetDate: monthsOn(7), monthlyContribution: 300, startDate: monthsOn(-1), startingAmount: 150 },
      { name: 'Finn’s new bike', emoji: '🚲', target: 280, monthlyContribution: null, startDate: monthsOn(-5), startingAmount: 280 },
    ];
    let goalCount = 0;
    for (const { top, ...input } of goals) {
      const goal = await attempt<SavingsGoal>('POST', '/api/money/goals', input);
      if (!goal) continue;
      goalCount++;
      for (const [months, amount] of top ?? []) await attempt<SavingsGoalDetail>('POST', `/api/money/goals/${goal.id}/contributions`, { amount, date: monthsOn(months), memberId: one('kate') } satisfies SavingsGoalContributionInput);
    }

    const summary = await attempt<MoneySummary>('GET', '/api/money/summary');
    return `${incomeCount} incomes, ${limits.length + made.size} budget limits (${made.size} own categories), ${madePayments.length} regular payments${rise ? ' (Spotify rising next month)' : ''}, ${spendCount} spends this month (${gbp(pence(spentTotal))}), ${shared} shared expenses incl. a settle-up, ${goalCount} savings goals${summary ? `; this month: in ${gbp(summary.income)}, committed ${gbp(summary.committed)}, left ${gbp(summary.left)}` : ''}`;
  });

  // The family profile leaves the smart home alone: it needs a real Home Assistant to talk to.
  // The showcase runs in demo mode, where Homewick has a simulated one of its own.
  if (profile === 'showcase') {
    /* ── Smart home: the simulated Home Assistant (modules/smarthome/demo.ts) ── */
    await step('Smart home (simulated)', async () => {
      let status: SmartHomeStatus | null = null;
      for (let i = 0; i < 60 && !status?.connected; i++) {
        status = await call<SmartHomeStatus>('GET', '/api/smarthome/status');
        if (!status.connected) await new Promise((r) => setTimeout(r, 250));
      }
      if (!status?.connected) throw new ApiFailure('the simulated Home Assistant did not answer');
      await call('POST', '/api/smarthome/setup/reset', { parentPin: PINS.kate });
      const setup = await call<SmartHomeSetup>('GET', '/api/smarthome/setup');
      // Pick a sensor for every energy role the proposal left empty, when there is an obvious one.
      const roles: Partial<Record<SmartEnergyRole, ID>> = {};
      for (const [role, candidates] of Object.entries(setup.energyCandidates) as [SmartEnergyRole, SmartSetupCandidate[]][]) {
        if (!setup.energy.roles[role] && candidates.length === 1) roles[role] = candidates[0].id;
      }
      if (Object.keys(roles).length) await attempt('PUT', '/api/smarthome/setup/energy', { roles });
      // Everyone in the family may see who is home; Kate and Tom are the people Home Assistant knows.
      const done = await call<SmartHomeStatus>('POST', '/api/smarthome/setup/done');
      return `connected to the simulated house "${done.houseName ?? 'Hazel Cottage'}" with ${done.thingCount} things in ${setup.rooms.length} rooms`;
    });

    /* ── Discover: sample events and offers from the simulated sources (modules/discover/sources/demo.ts) ── */
    await step('Discover samples (simulated)', async () => {
      // The page for running sources by hand is a diagnostics page, which a demo never has.
      const read = await discoverHandle(app)!.sources.syncNow();
      const bad = read.find((o) => !o.ok);
      if (bad) throw new Error(`the simulated source ${bad.sourceId} did not run`);
      const page = await call<LocalEventPage>('GET', `/api/discover/local?from=${today}&to=${day(60)}`);
      return `${read.length} simulated sources synced, ${page.total} sample events in the next two months, all marked "Sample (demo)"`;
    });

    /* ── Plan my day (0.9.0): plans, votes, a confirmed outing, a past one with a memory, challenges, profiles ── */
    await step('Plan my day samples', async () => {
      const tom = await cookieOf('tom');
      const maya = await cookieOf('maya');
      const saturday = day((6 - weekday(today) + 7) % 7 || 7);
      const friday = addDays(saturday, 6);
      const notes: string[] = [];
      // The planner plans round the seeded calendar, so a day can genuinely have no free window: try a few.
      // Sample outings never fall on Christmas Eve to Boxing Day or New Year's Day, when most places are shut: a later
      // weekend stands in, so the story still makes sense whenever the demo is reset.
      const festive = (d: string) => ['12-24', '12-25', '12-26', '12-31', '01-01'].includes(d.slice(5));
      const firstWithPlans = async (body: { text: string; request: Record<string, unknown> }, days: string[], cookie?: string): Promise<Plan | null> => {
        const usable = days.filter((d) => !festive(d));
        for (const extra of [14, 15, 21, 22]) if (usable.length < days.length) usable.push(addDays(saturday, extra));
        for (const d of usable) {
          const p = await call<Plan>('POST', '/api/discover/plans', { ...body, request: { ...body.request, date: d } }, cookie);
          if (p.options[0]) return p;
          await call('DELETE', `/api/discover/plans/${p.id}`, undefined, cookie);
        }
        return null;
      };

      // What Kate and Tom told Ember (explicit choices; the demo never learns from visitors).
      await call('PUT', '/api/discover/taste', { explicit: { interests: ['Wildlife', 'Walks', 'Food'], foodDislikes: ['olives'], memberships: ['National Trust'], crowds: 'avoid' }, onboarded: true });
      if (tom) await call('PUT', '/api/discover/taste', { explicit: { interests: ['History', 'Sport'], energy: 'active' }, onboarded: true }, tom);

      // Challenges first, so the past outing below counts towards them.
      const free = await call<Challenge>('POST', '/api/discover/challenges', { template: 'ten-free-outings', startDate: day(-30) });
      const dates = await call<Challenge>('POST', '/api/discover/challenges', { template: 'twelve-dates', startDate: day(-60) });
      await call('POST', `/api/discover/challenges/${dates.id}/entries`, { title: 'Dinner at the harbour', date: day(-24) });
      await call('POST', '/api/discover/challenges', { template: 'seasonal-adventures', startDate: day(-30) });
      if (maya) {
        const mine = await call<Challenge>('POST', '/api/discover/challenges', { template: 'custom', title: 'Try five new sports', target: 5, scope: 'personal' }, maya);
        for (const [title, ago] of [['Climbing wall', -30], ['Badminton', -12]] as const) await call('POST', `/api/discover/challenges/${mine.id}/entries`, { title, date: day(ago) }, maya);
      }
      notes.push('4 challenges');

      // 1. The family Saturday: shared with Tom, his vote, then confirmed to the calendar.
      const family = await call<Plan>('POST', '/api/discover/plans', {
        text: 'Saturday, the four of us, £80 all in, no more than 45 minutes each way, home by five',
        request: { date: saturday, memberIds: ids('kate', 'tom', 'maya', 'finn') },
      });
      if (family.options[0]) {
        let p = await call<Plan>('POST', `/api/discover/plans/${family.id}/share`, { version: family.version, memberIds: ids('tom') });
        if (tom) await call('POST', `/api/discover/plans/${family.id}/vote`, { optionId: p.options[0]!.id, vote: 'yes' }, tom);
        p = await call<Plan>('GET', `/api/discover/plans/${family.id}`);
        const preview = await call<PlanConfirmPreview>('POST', `/api/discover/plans/${family.id}/confirm/preview`, { version: p.version, optionId: p.options[0]!.id });
        if (!preview.problems.some((x) => x.blocking)) {
          await call('POST', `/api/discover/plans/${family.id}/confirm`, { version: p.version, optionId: p.options[0]!.id, confirmKey: preview.confirmKey, acceptWarnings: true });
          notes.push(`family Saturday on the calendar (${p.options[0]!.title})`);
        }
      }

      // 2. A date night Kate is still deciding on, shared with Tom (he says maybe to the first idea).
      const date = await firstWithPlans({ text: 'An evening out, just Tom and me, about £50', request: { memberIds: ids('kate', 'tom'), modes: ['date-night'] } }, [friday, addDays(saturday, 7), addDays(saturday, 1), addDays(friday, 1)]);
      if (date) {
        await call('POST', `/api/discover/plans/${date.id}/share`, { version: date.version, memberIds: ids('tom') });
        if (tom) await call('POST', `/api/discover/plans/${date.id}/vote`, { optionId: date.options[0]!.id, vote: 'maybe' }, tom);
        notes.push(`a shared date-night draft (${date.request.date})`);
      }

      // 3. Tom's own private draft: a rainy-day idea with the children.
      if (tom) {
        const rainy = await firstWithPlans({ text: 'An afternoon with the kids, indoors in case it rains', request: { memberIds: ids('tom', 'maya', 'finn'), modes: ['rainy-day'] } }, [addDays(saturday, 1), addDays(saturday, 7), addDays(saturday, 8), day(2)], tom);
        if (rainy) notes.push(`Tom's private rainy-day draft (${rainy.request.date})`);
      }

      // 4. A free outing that has already happened, with Kate's memory, for Remember when and the challenges.
      //    No route can make a plan in the past (by design), so this one is moved back nine days directly,
      //    the only direct write in the seed; everything after it goes through the routes again.
      const past = await firstWithPlans({ text: 'The four of us, somewhere with no entry fees', request: { memberIds: ids('kate', 'tom', 'maya', 'finn'), modes: ['free-days-out'] } }, [addDays(saturday, 1), addDays(saturday, 7), addDays(saturday, 8), day(1)]);
      if (past) {
        await call('POST', `/api/discover/plans/${past.id}/share`, { version: past.version, memberIds: ids('tom') });
        const when = day(-9);
        app.db
          .prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]'), confirmed_version = version WHERE id = ?")
          .run(when, when, past.id);
        await call('POST', `/api/discover/plans/${past.id}/feedback`, { outcome: 'went', verdict: 'would-return', memory: 'Finn spotted a heron and Maya found the best climbing tree. Back before the rain.' });
        if (tom) await call('POST', `/api/discover/plans/${past.id}/feedback`, { outcome: 'went', verdict: 'liked-it' }, tom);
        notes.push('a past outing with a memory');
      }
      const counted = (await call<Challenge[]>('GET', '/api/discover/challenges')).find((c) => c.id === free.id)?.progress ?? 0;
      return `${notes.join(', ')}; ten free outings at ${counted}/10; sample suggestion and sample learned topics come from demo mode`;
    });

    /* ── Ember: one short conversation, with simulated replies (modules/assistant/demo.ts) ── */
    await step('Ember conversation (simulated)', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: adminCookie }, payload: { message: "What's on this week?" } });
      if (res.statusCode !== 200) throw new ApiFailure(describeFailure('POST', '/api/assistant/chat', res.statusCode, res.body));
      if (!res.body.includes('"type":"done"')) throw new ApiFailure('Ember did not finish her simulated reply');
      return 'Kate asked "What\'s on this week?" and got a simulated reply';
    });
  }

  for (const cookie of sessions.values()) await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });

  /* ── Leave a couple of notifications unread rather than a wall of them ── */
  await step('Notifications tidy-up', async () => {
    let kept = 0;
    for (const key of ['kate', 'tom', 'maya', 'finn'] as const) {
      const member = members[key];
      if (!member) continue;
      let cookie = adminCookie;
      if (key !== 'kate') {
        const login = await loginAs(key, member);
        if (login.statusCode !== 200) continue;
        cookie = [cookieFrom(login), deviceOf(adminCookie)].filter(Boolean).join('; ');
      }
      try {
        const all = await call<AppNotification[]>('GET', '/api/notifications?limit=200', undefined, cookie);
        const unread = all.filter((x) => !x.read).sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1));
        const older = unread.slice(2).map((x) => x.id);
        kept += Math.min(2, unread.length);
        if (older.length) await attempt('POST', '/api/notifications/read', { ids: older }, cookie);
      } finally {
        if (key !== 'kate') await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
      }
    }
    return `${kept} recent notification${kept === 1 ? '' : 's'} left unread across the family`;
  });

  /* ── A first briefing from Ember for the wall display (rule-based unless an API key is configured) ── */
  await step('Ember briefing', async () => {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Skip('timed out after 20 seconds (it will be written on schedule instead)')), 20_000).unref());
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    const kind = hour >= 15 ? 'evening' : 'morning';
    const briefing = await Promise.race([
      call<{ headline?: string } | null>('POST', '/api/assistant/briefing/generate', { kind, scope: 'household' }),
      timeout,
    ]);
    return briefing?.headline ? `${kind} briefing: "${briefing.headline}"` : `${kind} briefing requested`;
  });

  await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: adminCookie } });

  /* ── Summary ── */
  const done = results.filter((r) => r.status === 'done');
  const skipped = results.filter((r) => r.status === 'skipped');
  const failed = results.filter((r) => r.status === 'failed');
  console.log('\nSummary');
  console.log(`  Household "The Robinsons" created in ${app.config.dataDir}`);
  console.log(`  ${done.length} step${done.length === 1 ? '' : 's'} completed, ${skipped.length} skipped, ${failed.length} failed`);
  for (const r of skipped) console.log(`  skipped: ${r.name} — ${r.detail}`);
  for (const r of failed) console.log(`  FAILED:  ${r.name} — ${r.detail}`);
  if (leftOut.length) {
    console.log('  Left out, as part of Homewick Plus or with Ember off:');
    for (const reason of new Set(leftOut)) console.log(`    - ${reason}`);
  }
  if (warnings.length) {
    console.log(`  ${warnings.length} warning${warnings.length === 1 ? '' : 's'}:`);
    for (const w of [...new Set(warnings)].slice(0, 20)) console.log(`    - ${w}`);
    if (new Set(warnings).size > 20) console.log('    - …and more');
  }
  console.log(app.config.demo ? '\nDemo sign-ins (made-up people, fixed demo PINs):' : '\nSign-ins (made-up people). Write the PINs down now: they are not shown again.');
  console.log(`  Kate (admin)  PIN ${PINS.kate}`);
  console.log(`  Tom (adult)   PIN ${PINS.tom}`);
  console.log('  Maya, Finn (children)  no PIN');
  console.log(
    profile === 'showcase'
      ? '\nStart Homewick with HOMEWICK_DEMO=1 on this folder (or restart it). Every integration is simulated: nothing here talks to the outside world.'
      : '\nStart Homewick (or restart it if it was already running) and choose Kate on the sign-in screen. You can change the PINs in Settings → Me.',
  );
  return failed.length || warnings.length ? 1 : 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (err) {
  console.error('Seeding stopped unexpectedly:', err);
} finally {
  try {
    if (app) await app.close();
  } catch {
    /* already closed */
  }
}
process.exit(exitCode);
