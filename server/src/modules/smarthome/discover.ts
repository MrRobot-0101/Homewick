/**
 * Working out what is in the house: which Home Assistant entities are worth showing a
 * family, what kind of thing each one is, and a sensible first set-up (what to include,
 * which sensor is the main electricity meter, which plug is the washing machine).
 *
 * Everything here is a pure function of what Home Assistant reported, so it is easy to test
 * and safe to re-run: a re-scan never overrides a choice an admin has made.
 */
import type { SmartApplianceInput, SmartApplianceKind, SmartEnergyRole, SmartThingKind } from '@homewick/shared';
import type { HaEntityEntry, HaState } from './ha.js';

export interface Classified {
  kind: SmartThingKind;
  /** Whether the first proposal shows it. */
  included: boolean;
}

const attr = (s: HaState, key: string): unknown => s.attributes[key];
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const domainOf = (entityId: string): string => entityId.slice(0, entityId.indexOf('.'));

/** "sensor.living_room_temperature" → "Living room temperature". */
export function nameOf(s: HaState): string {
  const friendly = str(attr(s, 'friendly_name')).trim();
  if (friendly) return friendly.slice(0, 80);
  const object = s.entity_id.slice(s.entity_id.indexOf('.') + 1).replace(/_/g, ' ').trim();
  return (object.charAt(0).toUpperCase() + object.slice(1)).slice(0, 80) || 'Unnamed';
}

const APPLIANCE_WORDS = /wash|dryer|drier|tumble|dish\s*washer/i;
const NOT_A_HOUSE_DOOR = /wash|dryer|drier|tumble|dish\s*washer|fridge|freezer|oven|microwave|cupboard|cabinet|wardrobe|drawer|safe\b|mail|letter|post ?box/i;
const isNumeric = (state: string): boolean => state.trim() !== '' && Number.isFinite(Number(state));

/** What kind of thing an entity is, or null when a family dashboard has no use for it. */
export function classify(s: HaState, entry: HaEntityEntry | null, hasRoom: boolean): Classified | null {
  if (entry?.disabled_by || entry?.hidden_by) return null;
  if (entry?.entity_category === 'config' || entry?.entity_category === 'diagnostic') return null;
  const domain = domainOf(s.entity_id);
  const dc = str(attr(s, 'device_class'));
  const unit = str(attr(s, 'unit_of_measurement'));
  const name = nameOf(s);

  switch (domain) {
    case 'light':
      return { kind: 'light', included: true };
    case 'switch':
      // Most switches in Home Assistant are settings, not things you flick. Even a real plug may
      // have the freezer, the fish tank or a heater on it, so plugs start left out: an admin
      // includes the ones that matter (and can mark one as a lamp so it behaves as a light).
      return { kind: 'switch', included: false };
    case 'climate':
      return { kind: 'heating', included: true };
    case 'water_heater':
      return { kind: 'hot_water', included: true };
    case 'scene':
      // Only a scene that just changes lights is proposed; one that also unlocks a door, sets an
      // alarm or opens the garage waits for an admin (and is then for grown-ups only).
      return { kind: 'scene', included: sceneContents(s) !== null && sceneContents(s)!.every((id) => domainOf(id) === 'light') };
    case 'script':
      return { kind: 'script', included: false };
    case 'person':
      return { kind: 'person', included: true };
    case 'lock':
      return { kind: 'lock', included: true };
    case 'alarm_control_panel':
      return { kind: 'alarm', included: true };
    case 'cover':
      if (dc === 'garage' || dc === 'gate') return { kind: 'garage', included: true };
      if (dc === 'door') return { kind: 'door', included: true };
      if (dc === 'window') return { kind: 'window', included: true };
      return null;
    case 'binary_sensor':
      // The door of a machine or a cupboard is not one of the house's doors (but an appliance can use it).
      if (dc === 'door') return { kind: 'door', included: !NOT_A_HOUSE_DOOR.test(name) };
      if (dc === 'window') return { kind: 'window', included: true };
      if (dc === 'garage_door') return { kind: 'garage', included: true };
      if (dc === 'opening') return { kind: /window/i.test(name) ? 'window' : 'door', included: true };
      if (dc === 'lock') return { kind: 'lock', included: true };
      if ((dc === '' || dc === 'running' || dc === 'power') && APPLIANCE_WORDS.test(name)) return { kind: 'status', included: false };
      return null;
    case 'sensor': {
      if (dc === 'temperature') return { kind: 'temperature', included: hasRoom };
      if (dc === 'humidity') return { kind: 'humidity', included: hasRoom };
      if (dc === 'power' || (!dc && (unit === 'W' || unit === 'kW'))) return { kind: 'power', included: false };
      if (dc === 'gas' || (dc === 'energy' && /\bgas\b/i.test(name))) return { kind: 'gas', included: false };
      if (dc === 'energy' || (!dc && (unit === 'kWh' || unit === 'Wh'))) return { kind: 'energy', included: false };
      if (dc === 'monetary') return { kind: 'cost', included: false };
      if (dc === 'battery' && unit === '%') return { kind: 'battery', included: false };
      if (dc === 'enum' || (!dc && !unit && !isNumeric(s.state) && APPLIANCE_WORDS.test(name))) return { kind: 'status', included: false };
      return null;
    }
    default:
      return null;
  }
}

/**
 * What a scene changes, as Home Assistant lists it (`attributes.entity_id`), or null when it
 * does not say — a scene whose contents cannot be read is treated as one that does more.
 * Scripts never say what they do, which is why they are always for grown-ups.
 */
export function sceneContents(s: HaState | null | undefined): string[] | null {
  const raw = s?.attributes.entity_id;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
  if (!list || !list.length || !list.every((x) => typeof x === 'string' && x.includes('.'))) return null;
  return list as string[];
}

/* ───────────────────────────── Icons ───────────────────────────── */

const ROOM_ICONS: [RegExp, string][] = [
  [/kitchen/i, '🍳'],
  [/living|lounge|sitting|snug|family room/i, '🛋️'],
  [/dining/i, '🍽️'],
  [/bath|shower|en-?suite|toilet|cloak|wc/i, '🛁'],
  [/bed|nursery/i, '🛏️'],
  [/hall|landing|stairs|porch|entrance/i, '🚪'],
  [/office|study/i, '💻'],
  [/utility|laundry/i, '🧺'],
  [/garage|drive/i, '🚗'],
  [/garden|patio|yard|outside|outdoor|shed/i, '🌳'],
  [/play|games/i, '🧸'],
  [/loft|attic/i, '📦'],
  [/conservatory|sun ?room/i, '🪴'],
];

export function roomIcon(name: string): string {
  return ROOM_ICONS.find(([re]) => re.test(name))?.[1] ?? '🏠';
}

const SCENE_ICONS: [RegExp, string][] = [
  [/movie|film|cinema|tv/i, '🎬'],
  [/morning|wake|sunrise/i, '🌅'],
  [/night|bed|sleep/i, '🌙'],
  [/cosy|cozy|relax|evening|chill/i, '🕯️'],
  [/dinner|supper|meal|cook/i, '🍽️'],
  [/party|disco/i, '🎉'],
  [/read/i, '📖'],
  [/away|leav|holiday|goodbye/i, '👋'],
  [/home|arriv|welcome/i, '🏡'],
  [/bright|work|focus/i, '💡'],
  [/garden|water/i, '🌱'],
];

export const KIND_ICONS: Record<SmartThingKind, string> = {
  light: '💡',
  switch: '🔌',
  heating: '🌡️',
  hot_water: '🚿',
  scene: '✨',
  script: '▶️',
  temperature: '🌡️',
  humidity: '💧',
  power: '⚡',
  energy: '⚡',
  gas: '🔥',
  cost: '💷',
  battery: '🔋',
  door: '🚪',
  window: '🪟',
  garage: '🚗',
  lock: '🔒',
  alarm: '🛡️',
  person: '🙂',
  status: '🔎',
};

export function iconFor(kind: SmartThingKind, name: string): string {
  if (kind === 'scene' || kind === 'script') return SCENE_ICONS.find(([re]) => re.test(name))?.[1] ?? KIND_ICONS[kind];
  return KIND_ICONS[kind];
}

/* ───────────────────────────── Energy roles ───────────────────────────── */

export interface NamedThing {
  id: string;
  kind: SmartThingKind;
  name: string;
}

const NOT_WHOLE_HOUSE = /solar|\bpv\b|battery|inverter|wash|dryer|drier|tumble|dish|plug|socket|oven|kettle|fridge|freezer|\btv\b|\bcar\b|charger|heat ?pump|immersion|server|computer|\bpc\b|export/i;
const PORTABLE = /phone|tablet|watch|\bcar\b|ipad|iphone|pixel|galaxy|laptop|macbook|remote|sensor|motion|door|window|lock|doorbell|thermostat|radiator|\btrv\b|button|keypad|smoke|leak/i;
const DAILY = /today|daily|\bday\b|this day/i;

export const ENERGY_ROLES: SmartEnergyRole[] = [
  'electricityPower',
  'electricityToday',
  'electricityCost',
  'gasToday',
  'gasCost',
  'solarPower',
  'solarToday',
  'batteryLevel',
  'batteryPower',
  'gridPower',
];

/** Which kinds of thing can fill each role. */
export const ROLE_KINDS: Record<SmartEnergyRole, SmartThingKind[]> = {
  electricityPower: ['power'],
  electricityToday: ['energy'],
  electricityCost: ['cost'],
  gasToday: ['gas', 'energy'],
  gasCost: ['cost'],
  solarPower: ['power'],
  solarToday: ['energy'],
  batteryLevel: ['battery'],
  batteryPower: ['power'],
  gridPower: ['power'],
};

/** How well a thing fits a role: 0 = not a candidate worth proposing. */
export function roleScore(role: SmartEnergyRole, t: NamedThing): number {
  if (!ROLE_KINDS[role].includes(t.kind)) return 0;
  const n = t.name;
  const bump = (re: RegExp, by: number) => (re.test(n) ? by : 0);
  switch (role) {
    case 'electricityPower':
      if (NOT_WHOLE_HOUSE.test(n)) return 0;
      return bump(/smart meter|mains|whole house|house|home|electric/i, 3) + bump(/consumption|load|usage|demand|total/i, 2) + bump(/grid/i, 1);
    case 'electricityToday':
      if (NOT_WHOLE_HOUSE.test(n) || /\bgas\b/i.test(n)) return 0;
      return bump(/smart meter|mains|house|home|electric|import|consumption|grid/i, 2) + bump(DAILY, 3) + bump(/total|meter/i, 1);
    case 'electricityCost':
      if (/\bgas\b/i.test(n)) return 0;
      return bump(/electric|energy|power/i, 2) + bump(DAILY, 1);
    case 'gasToday':
      if (t.kind === 'energy' && !/\bgas\b/i.test(n)) return 0;
      return 1 + bump(DAILY, 2);
    case 'gasCost':
      return /\bgas\b/i.test(n) ? 2 + bump(DAILY, 1) : 0;
    case 'solarPower':
      return /solar|\bpv\b/i.test(n) ? 2 + bump(/total|power/i, 1) : 0;
    case 'solarToday':
      return /solar|\bpv\b/i.test(n) ? 2 + bump(DAILY, 2) : 0;
    case 'batteryLevel':
      if (PORTABLE.test(n)) return 0;
      return bump(/home|house|solar|powerwall|storage|inverter/i, 2) + bump(/^battery\b/i, 2) + bump(/level|charge|soc/i, 1);
    case 'batteryPower':
      return /battery|powerwall|storage/i.test(n) && !PORTABLE.test(n) ? 2 : 0;
    case 'gridPower':
      return /\bgrid\b/i.test(n) ? 2 + bump(/power/i, 1) : 0;
  }
}

/** The best-fitting thing for each role, or null. A lone whole-house power sensor is taken even without a telling name. */
export function proposeRoles(things: NamedThing[]): Record<SmartEnergyRole, string | null> {
  const out = {} as Record<SmartEnergyRole, string | null>;
  for (const role of ENERGY_ROLES) {
    const scored = things.map((t) => ({ t, score: roleScore(role, t) })).filter((x) => x.score > 0);
    scored.sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));
    out[role] = scored[0]?.t.id ?? null;
  }
  if (!out.electricityPower) {
    const plain = things.filter((t) => t.kind === 'power' && !NOT_WHOLE_HOUSE.test(t.name));
    if (plain.length === 1) out.electricityPower = plain[0].id;
  }
  // One sensor cannot be both the house's use and the signed grid flow when there is solar.
  if (out.gridPower && out.gridPower === out.electricityPower) out[out.solarPower ? 'electricityPower' : 'gridPower'] = null;
  return out;
}

export const countsDaily = (name: string): boolean => DAILY.test(name);

/* ───────────────────────────── Appliances ───────────────────────────── */

const APPLIANCES: { kind: SmartApplianceKind; re: RegExp; name: string; icon: string }[] = [
  { kind: 'dishwasher', re: /dish\s*washer/i, name: 'Dishwasher', icon: '🍽️' },
  { kind: 'dryer', re: /tumble|dryer|drier/i, name: 'Tumble dryer', icon: '♨️' },
  { kind: 'washer', re: /wash(ing)?\s*machine|washer/i, name: 'Washing machine', icon: '🧺' },
];

export function applianceKindOf(name: string): (typeof APPLIANCES)[number] | null {
  return APPLIANCES.find((a) => a.re.test(name)) ?? null;
}

/** Sensible defaults for watching a power sensor: generous enough that a pause between rinses is not "finished". */
export const POWER_DEFAULTS = { startWatts: 10, startMinutes: 2, stopWatts: 5, stopMinutes: 4 };

/** One appliance per kind found, watched by its own state sensor when it has one, otherwise by its power sensor. */
export function proposeAppliances(things: NamedThing[]): SmartApplianceInput[] {
  const out: SmartApplianceInput[] = [];
  for (const a of APPLIANCES) {
    const match = (t: NamedThing) => applianceKindOf(t.name)?.kind === a.kind;
    const state = things.find((t) => t.kind === 'status' && match(t));
    const power = things.find((t) => t.kind === 'power' && match(t));
    const sensor = state ?? power;
    if (!sensor) continue;
    const door = things.find((t) => t.kind === 'door' && match(t));
    out.push({
      name: a.name,
      icon: a.icon,
      kind: a.kind,
      mode: state ? 'state' : 'power',
      sensorId: sensor.id,
      ...POWER_DEFAULTS,
      runningStates: [],
      notify: true,
      notifyMemberIds: [],
      doorId: door?.id ?? null,
      nudgeMinutes: door ? 30 : null,
    });
  }
  return out;
}
