/**
 * The central registry of what each of Ember's tools is allowed to do, and for whom. Every tool must be
 * listed here: a tool without a policy is never offered and never runs (fail closed; a test checks the list).
 *
 * This sits on top of, never instead of, the app's own permissions: each tool still calls Homewick's routes
 * as the person asking, so the server decides with their identity. The policy narrows further: children's
 * limits, the household's switched-off tool groups, and which actions need the person's own confirmation
 * in the app (the model can never confirm for them).
 *
 * There are no tools for SQL, shell, code, arbitrary web requests, locks, alarms, garage doors or medical
 * and care records, and none will be added here.
 */
import type { EmberConfig, EmberToolGroup, ModuleKey } from '@homewick/shared';

export type Sensitivity = 'normal' | 'personal' | 'location' | 'financial' | 'health' | 'device';

export interface ToolPolicy {
  group: EmberToolGroup;
  access: 'read' | 'write';
  sensitivity: Sensitivity;
  /** Significant or hard-to-undo: runs only after the person confirms it in the app. */
  confirm: boolean;
  /** Needs the person's confirmation only for some inputs (say, a medicine or a reminder about someone else). */
  confirmWhen?: (input: unknown) => boolean;
  /** May be offered to a child who has Ember. */
  children: boolean;
  /** Most calls per member per hour. */
  perHour: number;
}

const read = (group: EmberToolGroup, children: boolean, sensitivity: Sensitivity = 'normal', perHour = 120): ToolPolicy => ({
  group,
  access: 'read',
  sensitivity,
  confirm: false,
  children,
  perHour,
});
const write = (group: EmberToolGroup, children: boolean, opts: { confirm?: boolean; confirmWhen?: (input: unknown) => boolean; sensitivity?: Sensitivity; perHour?: number } = {}): ToolPolicy => ({
  group,
  access: 'write',
  sensitivity: opts.sensitivity ?? 'normal',
  confirm: opts.confirm ?? false,
  ...(opts.confirmWhen ? { confirmWhen: opts.confirmWhen } : {}),
  children,
  perHour: opts.perHour ?? 40,
});

const field = (input: unknown, key: string): unknown => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined);
/** A person named in the input who is not the one asking. Names are matched later, so anything but "me" counts. */
const namesSomeoneElse = (input: unknown, key: string): boolean => {
  const v = field(input, key);
  if (v === undefined || v === null) return false;
  return typeof v !== 'string' || !['', 'me', 'myself', 'i'].includes(v.trim().toLowerCase());
};

export const TOOL_POLICY: Record<string, ToolPolicy> = {
  // Calendar
  get_family: read('calendar', true, 'personal'),
  get_events: read('calendar', true),
  create_event: write('calendar', false),
  update_event: write('calendar', false, { confirm: true }),
  delete_event: write('calendar', false, { confirm: true, perHour: 20 }),
  get_holidays: read('calendar', true),
  get_free_days: read('calendar', true),
  get_coming_up: read('calendar', true),
  get_weather: read('calendar', true),
  get_bins: read('calendar', true),
  // Lists and chores
  get_lists: read('lists', true),
  get_list: read('lists', true),
  add_list_items: write('lists', true),
  set_list_item_done: write('lists', true),
  get_chores_schedule: read('chores', true),
  // Ticking something off for another person is in their name: ask first, unless the request was plainly the
  // person's own (tools.ts: mustConfirm).
  complete_chore: write('chores', true, { confirmWhen: (i) => namesSomeoneElse(i, 'member') }),
  // Meals
  get_meals: read('meals', true),
  get_meal_planning_context: read('meals', false),
  plan_meals: write('meals', false, { confirm: true, perHour: 10 }),
  add_meal_request: write('meals', true),
  add_meal_shopping: write('meals', false),
  // Trips
  get_trip: read('trips', true),
  add_to_trip: write('trips', false),
  get_trip_budget: read('trips', false, 'financial'),
  // Occasions (gift ideas stay with the grown-ups: no spoilers)
  get_occasions: read('occasions', true),
  get_gift_ideas: read('occasions', false, 'personal'),
  add_gift_idea: write('occasions', false),
  get_date_night_ideas: read('occasions', false),
  get_bucket_list: read('occasions', true),
  // Pets
  get_pets: read('pets', true),
  // Medicine is a health record, and ticking something off for another person is in their name: both ask first.
  mark_pet_care: write('pets', true, { confirmWhen: (i) => field(i, 'what') === 'medicine' || namesSomeoneElse(i, 'member') }),
  // Home
  get_home_summary: read('home', false),
  mark_home_job_done: write('home', false),
  find_home_item: read('home', true),
  log_meter_reading: write('home', false, { confirm: true }),
  get_moving_plan: read('home', false),
  // Who to ring and where the stopcock is: for everyone, children included (it holds no medical records).
  get_emergency_info: read('home', true, 'personal', 30),
  // Renewals and bills
  get_renewals: read('renewals', false, 'financial'),
  add_renewal: write('renewals', false, { confirm: true, sensitivity: 'financial' }),
  mark_renewed: write('renewals', false, { confirm: true, sensitivity: 'financial' }),
  get_energy_comparison: read('renewals', false, 'financial'),
  // Vehicles
  get_vehicles: read('vehicles', false),
  update_vehicle: write('vehicles', false, { confirm: true }),
  // Money: only when an admin switches it on
  get_money: read('money', false, 'financial'),
  get_mortgage: read('money', false, 'financial'),
  log_spending: write('money', false, { confirm: true, sensitivity: 'financial' }),
  // Smart home: only when an admin switches it on. Lights, scenes and heating only.
  get_smart_home: read('smarthome', false, 'device'),
  control_lights: write('smarthome', false, { confirm: true, sensitivity: 'device', perHour: 30 }),
  run_scene: write('smarthome', false, { confirm: true, sensitivity: 'device', perHour: 30 }),
  set_heating: write('smarthome', false, { confirm: true, sensitivity: 'device', perHour: 20 }),
  // Discover: suggestions from the household's own feeds
  find_nearby_events: read('discover', false),
  find_local_events: read('discover', false),
  // Things to do (0.9.3): ranked candidates, and the pick cards the app draws from its own data.
  find_things_to_do: read('discover', false),
  show_picks: read('discover', false),
  find_offers: read('discover', false),
  get_deals: read('discover', false),
  get_suggestions: read('discover', true),
  // Plan my day: saves a private draft only; the calendar is confirmed in the app by a grown-up.
  plan_my_day: read('discover', false, undefined, 20),
  change_plan: read('discover', false, undefined, 40),
  // Places and locations: other people's whereabouts are never for children
  get_family_locations: read('places', false, 'location', 30),
  get_travel_estimate: read('places', false, 'location'),
  list_places: read('places', false, 'location'),
  create_place_reminder: write('places', false, { sensitivity: 'location', confirmWhen: (i) => namesSomeoneElse(i, 'member') }),
  // Memory: grown-ups only; a new note is kept only after the person confirms it
  remember: write('memory', false, { confirm: true, sensitivity: 'personal', perHour: 20 }),
  forget: write('memory', false, { confirm: true, sensitivity: 'personal', perHour: 20 }),
};

export interface PolicyAudience {
  child: boolean;
  config: EmberConfig;
  /** The member's own allowed groups (null: all the role allows). */
  groups: EmberToolGroup[] | null;
  /** Memory on for this person (household and personal switches). Undefined: follow the household. */
  memory?: boolean;
}

/** The tool group whose switches cover each area of Homewick. Null: Ember is never given that area's lines. */
export const AREA_GROUPS: Record<ModuleKey, EmberToolGroup | null> = {
  lists: 'lists',
  chores: 'chores',
  meals: 'meals',
  photos: null,
  discover: 'discover',
  occasions: 'occasions',
  trips: 'trips',
  pets: 'pets',
  medicines: null,
  house: 'home',
  smarthome: 'smarthome',
  vehicles: 'vehicles',
  money: 'money',
  renewals: 'renewals',
};

/** Whether Ember's switches let it pass on this group's lines to this person: for tools that gather from several areas. */
export function groupOpen(group: EmberToolGroup, who: PolicyAudience): boolean {
  if (group === 'money' && !who.config.tools.money) return false;
  if (group === 'smarthome' && !who.config.tools.smarthome) return false;
  return !who.groups || who.groups.includes(group);
}

/** Tools that put words where other people in the family can read them. */
export const WRITES_WORDS: ReadonlySet<string> = new Set(['add_list_items', 'create_event', 'add_meal_request', 'add_to_trip', 'add_gift_idea', 'mark_home_job_done', 'create_place_reminder']);

/** Tools whose answer holds nothing that someone else wrote, and nothing that not everyone may see. */
const NOTHING_OF_OTHERS: ReadonlySet<string> = new Set(['get_family', 'get_weather']);

/**
 * Whether what a tool sent back counts as household text. Anything not named here does. The tools that add words
 * only repeat what they were just given; an error from any tool counts, whatever this says (chat.ts).
 */
export const readsHousehold = (name: string): boolean => !NOTHING_OF_OTHERS.has(name) && !WRITES_WORDS.has(name);

/** Why a tool is not for this person, in words Ember can relay — or null when it is. */
export function policyRefusal(name: string, who: PolicyAudience): string | null {
  const p = TOOL_POLICY[name];
  if (!p) return 'That tool is not available.';
  if (who.config.tools.disabled.includes(name)) return 'An admin has switched that off for Ember.';
  if (p.group === 'money' && !who.config.tools.money) return 'Ember has not been given access to money. An admin can switch it on in Settings → Ember.';
  if (p.group === 'smarthome' && !who.config.tools.smarthome) return 'Ember has not been given access to the smart home. An admin can switch it on in Settings → Ember.';
  if (p.group === 'memory' && (!who.config.privacy.memory || who.memory === false)) return 'Memory is switched off.';
  if (who.groups && !who.groups.includes(p.group)) return 'That is not switched on for you in Ember.';
  if (who.child && !p.children) return 'Not allowed for this person: that is looked after by the grown-ups.';
  return null;
}

/**
 * `fromElsewhere`: the words to be written are not all the person's own, and the model has had household or outside
 * text in front of it, in this turn or earlier in the chat (tools.ts: mustConfirm). Adding them is then shown to the
 * person first; a plain "add milk to the shopping list" is not.
 */
export const needsConfirmation = (name: string, input?: unknown, fromElsewhere = false): boolean => {
  const p = TOOL_POLICY[name];
  if (!p) return true;
  return p.confirm || (p.confirmWhen?.(input) ?? false) || (fromElsewhere && WRITES_WORDS.has(name));
};

/** In-memory per-member hourly counts. */
export class ToolRateLimiter {
  private hits = new Map<string, number[]>();

  take(memberId: string, name: string, now: number): boolean {
    const p = TOOL_POLICY[name];
    if (!p) return false;
    const key = `${memberId}:${name}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= p.perHour) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
