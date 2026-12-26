/**
 * Smart home (Home Assistant) — API contract.
 * Owned by the smarthome module: its request/response types live in this file only.
 *
 * Homewick is a friendly, curated front for the family's Home Assistant. Three rules shape
 * everything here:
 *  - The access token and Home Assistant's own identifiers never leave the server. Things are
 *    addressed by Homewick IDs; nothing in this file carries an entity id.
 *  - Only things an admin has included can be read or controlled (the server keeps the list).
 *  - Homewick itself only ever operates lights, plugs, heating, hot water, scenes and
 *    individually chosen scripts ("routines"). It never operates a lock, alarm, garage door,
 *    blind or camera directly: those are status only. A scene or routine the family includes
 *    CAN change such things inside Home Assistant, which is why any scene that touches more
 *    than lights — and every routine and every plain plug — is for grown-ups only.
 *
 * Topic: 'smarthome'. Notification kind: 'smarthome' (pref `smartHomeAlerts`).
 */
import type { ID, IsoDateTime } from './index.js';

/* ───────────────────────────── Connection ───────────────────────────── */

export type SmartHomeConnectionState =
  /** No address/token saved. */
  | 'not_set_up'
  /** Saved, first contact still in progress. */
  | 'connecting'
  | 'connected'
  /** Saved, but Home Assistant is not answering (Homewick keeps trying). */
  | 'unreachable'
  /** Home Assistant refused the token. */
  | 'bad_token';

/** GET /api/smarthome/status — safe for everyone; never contains the token. */
export interface SmartHomeStatus {
  /** An address and token are saved. */
  configured: boolean;
  state: SmartHomeConnectionState;
  connected: boolean;
  /** True when changes arrive instantly; false when Homewick is checking every 20 seconds instead. */
  live: boolean;
  /** What Home Assistant calls the house, e.g. "Home". */
  houseName: string | null;
  /** The saved address — admins only, null for everyone else. */
  address: string | null;
  /** An admin has reviewed the proposed set-up. */
  setupDone: boolean;
  /** When Homewick last heard from Home Assistant. */
  lastUpdated: IsoDateTime | null;
  /** A plain sentence when something is wrong, e.g. "Home Assistant is not answering…". */
  problem: string | null;
  /** How many things are included. */
  thingCount: number;
  /** Admins only, on a household's own server: the saved address is an http one out on the internet, and what to do. */
  addressWarning?: string;
  /** Demo server only: the house is a simulated Home Assistant running inside Homewick. */
  simulated?: boolean;
}

/** POST /api/smarthome/connection/test and PUT /api/smarthome/connection (admin). */
export interface SmartHomeConnectionInput {
  /** e.g. "http://homeassistant.local:8123". When left off, "http://" is assumed, or "https://" for a name that is clearly on the internet; anything after the port is dropped. */
  url: string;
  /**
   * Long-lived access token. May be left out only when the address is the one already saved:
   * the saved token is never sent to a different address.
   */
  token?: string;
}

export interface SmartHomeConnectionTest {
  ok: boolean;
  /** Plain words: what worked or what to check. */
  message: string;
  houseName: string | null;
  /** Home Assistant's version, e.g. "2026.11.2". */
  version: string | null;
}

/* ───────────────────────────── Things ───────────────────────────── */

export type SmartThingKind =
  | 'light'
  | 'switch'
  | 'heating'
  | 'hot_water'
  | 'scene'
  | 'script'
  | 'temperature'
  | 'humidity'
  | 'power'
  | 'energy'
  | 'gas'
  | 'cost'
  | 'battery'
  | 'door'
  | 'window'
  | 'garage'
  | 'lock'
  | 'alarm'
  | 'person'
  /** A sensor that says what something is doing ("Running", "Finished") — used for appliances. */
  | 'status';

/** What the signed-in person (or wall display) may do. The server enforces the same rules. */
export interface SmartHomeCan {
  /** Lights, plugs an admin has marked as lamps, and "all off". */
  lights: boolean;
  /** Scenes that only change lights. */
  scenes: boolean;
  /** Heating and hot water. */
  heating: boolean;
  /** Plain plugs and switches. Grown-ups only. */
  plugs: boolean;
  /** Routines, and scenes that change more than lights (or whose contents Homewick cannot read). Grown-ups only. */
  scripts: boolean;
  /** Admin: connect, review, change the set-up. */
  setup: boolean;
}

export interface SmartLight {
  id: ID;
  name: string;
  roomId: ID | null;
  /** 'switch' = a plain plug (only ever sent to grown-ups). A plug marked as a lamp is a 'light'. */
  kind: 'light' | 'switch';
  on: boolean;
  /** False when Home Assistant cannot reach it right now. */
  available: boolean;
  dimmable: boolean;
  /** 1–100 when on and dimmable; otherwise null. */
  brightness: number | null;
  /** Warm–cool white, when the light supports it (kelvin). */
  colourTemp: { kelvin: number | null; min: number; max: number } | null;
  /** Whether the person (or wall display) looking may change it. Children and displays only get the things an adult has allowed them. */
  canControl?: boolean;
  /** The last change someone asked for, while Home Assistant has not yet shown it happened (or it did not). */
  confirmation?: SmartConfirmation | null;
}

/** 'heat' = on, holding the target; 'auto' = following its schedule. */
export type SmartHeatingMode = 'off' | 'heat' | 'auto';

export interface SmartHeatingZone {
  id: ID;
  name: string;
  roomId: ID | null;
  available: boolean;
  current: number | null;
  target: number | null;
  /** The device's own limits; targets outside them are refused. */
  min: number;
  max: number;
  /** Always 0.5 unless the device only does whole degrees. */
  step: number;
  /** "°C" or "°F", as Home Assistant reports. */
  unit: string;
  on: boolean;
  /** True while it is actually calling for heat; null when the device does not say. */
  heatingNow: boolean | null;
  mode: SmartHeatingMode;
  /** The modes this device offers. */
  modes: SmartHeatingMode[];
  /** `blocked`: this viewer may not start one (a child, where the family has set a highest temperature). */
  boost: { available: boolean; active: boolean; until: IsoDateTime | null; blocked?: boolean };
  canControl?: boolean;
  confirmation?: SmartConfirmation | null;
  /** The family's safe range, when grown-ups have set one: `min`/`max` above are already narrowed to it. */
  safeRange?: { min: number; max: number } | null;
  /** When Home Assistant last had a reading from it. */
  updatedAt?: IsoDateTime | null;
  /** True when the reading is old enough that it may no longer be right. */
  stale?: boolean;
}

export interface SmartHotWater {
  id: ID;
  name: string;
  roomId: ID | null;
  available: boolean;
  on: boolean;
  current: number | null;
  target: number | null;
  unit: string;
  canControl?: boolean;
  confirmation?: SmartConfirmation | null;
}

export interface SmartScene {
  id: ID;
  name: string;
  /** A single emoji. */
  icon: string;
  roomId: ID | null;
  kind: 'scene' | 'script';
  /** True for routines and for scenes that change more than lights. Never sent to children or displays. */
  grownUpsOnly: boolean;
  canControl?: boolean;
  confirmation?: SmartConfirmation | null;
  /** On a wall display: running it needs someone to confirm who they are with their PIN. */
  needsPin?: boolean;
  /** With `needsPin`: the people who may run it themselves, so only they are offered. */
  pinMemberIds?: ID[];
}

export type SmartOpeningKind = 'door' | 'window' | 'garage' | 'lock' | 'alarm';

export interface SmartOpening {
  id: ID;
  name: string;
  roomId: ID | null;
  kind: SmartOpeningKind;
  available: boolean;
  /** Open or unlocked; for an alarm, only when it has been set off. */
  open: boolean;
  /** "Open", "Closed", "Locked", "Unlocked", "Set", "Not set", "No signal". */
  stateText: string;
  /** While open: since when Homewick has seen it open. Otherwise when it last changed. */
  since: IsoDateTime | null;
}

export interface SmartRoom {
  id: ID;
  name: string;
  icon: string;
  temperature: number | null;
  humidity: number | null;
  /** "°C" / "°F". */
  unit: string;
  lightsOn: number;
  lightsTotal: number;
  /** Names of doors/windows open in this room. */
  open: string[];
  /** Target of the room's heating, when it has its own. */
  heatingTarget: number | null;
  /** True when there is something to control here (lights, heating or scenes). */
  hasControls: boolean;
  /** When the temperature/humidity above was last reported. */
  readingAt?: IsoDateTime | null;
  /** The reading is old: the sensor may have stopped reporting. */
  stale?: boolean;
}

export interface SmartPresence {
  /** Homewick ID of the person entry. */
  id: ID;
  name: string;
  /** The family member this is. People not matched to a member are never listed. */
  memberId: ID;
  /** Null when Home Assistant does not know. */
  home: boolean | null;
  /** A named place when away and Home Assistant knows one, e.g. "Work". */
  place: string | null;
  since: IsoDateTime | null;
}

export interface SmartEnergyUse {
  kwh: number;
  /** Pounds, so far today; null when unknown, and always null for children and displays. */
  cost: number | null;
  /** Set when Homewick has only been counting since this time today (it started part-way through the day). */
  since: IsoDateTime | null;
}

export interface SmartSparkPoint {
  t: IsoDateTime;
  /** Watts. */
  w: number;
}

export interface SmartEnergyNow {
  /** Watts being used right now; null when there is no live reading. */
  powerNow: number | null;
  /** "About the same as boiling 2 kettles." */
  comparison: string | null;
  electricityToday: SmartEnergyUse | null;
  gasToday: SmartEnergyUse | null;
  /** Electricity + gas so far today, pounds (unit rates only — no standing charge). Adults only. */
  costToday: number | null;
  /** Where the cost came from. */
  costSource: 'home_assistant' | 'tariff' | null;
  /** Electricity power over the last few hours, oldest first. */
  spark: SmartSparkPoint[];
  /** When the live power reading was last reported, and whether that is too long ago to trust. */
  powerAt?: IsoDateTime | null;
  stale?: boolean;
}

export interface SmartSolar {
  /** Watts. */
  solarNow: number | null;
  /** kWh generated today. */
  solarToday: number | null;
  batteryLevel: number | null;
  batteryState: 'charging' | 'discharging' | 'idle' | null;
  /** Watts flowing into (charging) or out of the battery, always positive. */
  batteryPower: number | null;
  grid: { direction: 'import' | 'export' | 'idle'; watts: number } | null;
  /** "Running on sunshine: solar is covering the house and charging the battery." */
  summary: string;
  spark: SmartSparkPoint[];
}

export type SmartApplianceKind = 'washer' | 'dryer' | 'dishwasher' | 'other';
export type SmartApplianceState = 'idle' | 'running' | 'finished' | 'unknown';

export interface SmartAppliance {
  id: ID;
  name: string;
  icon: string;
  kind: SmartApplianceKind;
  state: SmartApplianceState;
  startedAt: IsoDateTime | null;
  /** When the last cycle ended (kept until the next one starts or the door is opened). */
  finishedAt: IsoDateTime | null;
  /** Watts, when it is watched by a power sensor. */
  powerNow: number | null;
}

/** GET /api/smarthome — the whole dashboard, already filtered for the viewer. */
export interface SmartHomeView {
  status: SmartHomeStatus;
  can: SmartHomeCan;
  /** The viewer's own "show whether I'm home" switch (off until they turn it on); null for displays and for members not matched to a person. */
  me: { presenceShown: boolean } | null;
  /** The viewer is matched to a Home Assistant person and can undo that themselves. */
  canReleaseMatch?: boolean;
  /**
   * Home Assistant people an admin cannot yet show as home or out, because they were matched to somebody else before,
   * and which the viewer can answer about (POST /api/smarthome/presence/not-theirs). `own`: the viewer is one of those
   * earlier people; otherwise they are another grown-up.
   */
  matchQuestions?: { id: ID; name: string; memberId: ID; earlier: ID[]; own: boolean }[];
  presence: SmartPresence[];
  energy: SmartEnergyNow | null;
  rooms: SmartRoom[];
  heating: SmartHeatingZone[];
  hotWater: SmartHotWater[];
  lights: SmartLight[];
  /** Light-only scenes for everyone; scenes that do more and opted-in routines only for grown-ups. */
  scenes: SmartScene[];
  appliances: SmartAppliance[];
  openings: SmartOpening[];
  solar: SmartSolar | null;
}

/** GET /api/smarthome/summary — a few headline facts for Today, the wall display and Ember. Filtered for the viewer. */
export interface SmartHomeSummary {
  connected: boolean;
  /** One calm sentence, e.g. "Everyone is home · 420 W · all closed". Empty when not set up. */
  headline: string;
  home: { name: string; memberId: ID }[];
  away: { name: string; memberId: ID }[];
  powerNow: number | null;
  /** Names of doors, windows and locks that are open/unlocked. */
  open: string[];
  lightsOn: number;
  appliances: Pick<SmartAppliance, 'id' | 'name' | 'icon' | 'state' | 'finishedAt'>[];
  /** "Heating is on in 2 rooms · Living room 19.5° → 20°"; null when there is no heating. */
  heating: string | null;
  solar: string | null;
  /** Whether this viewer has any light or scene to press (a wall display asks for its buttons only then). Older servers leave it out. */
  controls?: boolean;
}

/* ───────────────────────────── Control ───────────────────────────── */

/** POST /api/smarthome/lights/:id (displayWritable; display only when the admin allows it). */
export interface SmartLightCommand {
  on?: boolean;
  /** 1–100. Turns the light on. */
  brightness?: number;
  /** Kelvin, within the light's own range. Turns the light on. */
  colourTemp?: number;
}

/** POST /api/smarthome/lights/all-off (displayWritable). Omit `roomId` for the whole house. */
export interface SmartAllOffInput {
  roomId?: ID | null;
}

/** POST /api/smarthome/heating/:id — at least one field. */
export interface SmartHeatingCommand {
  /** Within the zone's min/max; rounded to its step. */
  target?: number;
  on?: boolean;
  mode?: SmartHeatingMode;
  /** True = boost for an hour (only where the device has a boost setting); false = stop boosting. */
  boost?: boolean;
}

/** POST /api/smarthome/hot-water/:id */
export interface SmartHotWaterCommand {
  on: boolean;
}

/**
 * How a change someone asked for turned out.
 *  - 'confirmed': Home Assistant did it (or showed the new state).
 *  - 'pending': sent, but Home Assistant has not answered yet ("Confirmation pending"). Homewick
 *    keeps watching the device's real state for a while and then settles on one of the others.
 *  - 'unsuccessful': Home Assistant answered, but the device did not change.
 *  - 'unknown': Homewick could not tell (the device or Home Assistant went quiet).
 */
export type SmartConfirmation = 'confirmed' | 'pending' | 'unsuccessful' | 'unknown';

/** Every control route answers with this. */
export interface SmartCommandResult {
  ok: true;
  /** How many things were told to change (for "all off"). */
  changed: number;
  /**
   * False when the instruction was sent but Home Assistant had not answered within a few
   * seconds (a slow device). Never shown as success: see `outcome`.
   */
  confirmed: boolean;
  /** 'pending' = "Confirmation pending": follow it with GET /api/smarthome/commands/:commandId. */
  outcome?: 'confirmed' | 'pending';
  /** Set while the outcome is pending. */
  commandId?: ID | null;
}

/** GET /api/smarthome/commands/:id — only for the session that sent it. Kept for ten minutes. */
export interface SmartCommandStatus {
  id: ID;
  outcome: SmartConfirmation;
  /** Plain words, e.g. "Hallway light did not turn on." */
  message: string;
  /** When it settled; null while pending. */
  settledAt: IsoDateTime | null;
}

/* ───────────────────────────── Set-up (admin) ───────────────────────────── */

export interface SmartSetupThing {
  id: ID;
  kind: SmartThingKind;
  /** The name the family sees. */
  name: string;
  /** What Home Assistant calls it (shown as a hint when renamed). */
  originalName: string;
  icon: string;
  roomId: ID | null;
  included: boolean;
  /** A friendly reading for the review screen: "On", "19.5°", "420 W", "Closed". */
  reading: string;
  /** False when Home Assistant no longer has it. */
  present: boolean;
  /** Plugs only: an admin has said this plug has a lamp on it, so it is treated as a light. */
  lamp: boolean;
  /** Only grown-ups can use it: plain plugs, routines, and scenes that change more than lights. */
  grownUpsOnly: boolean;
  /**
   * Scenes only: a plain warning when the scene does more than change lights, e.g.
   * "This scene also changes: Front door lock and House alarm." Null for light-only scenes.
   */
  caution: string | null;
}

export interface SmartSetupRoom {
  id: ID;
  name: string;
  icon: string;
  hidden: boolean;
  things: SmartSetupThing[];
}

/** The measurements Homewick needs one sensor each for. */
export type SmartEnergyRole =
  | 'electricityPower'
  | 'electricityToday'
  | 'electricityCost'
  | 'gasToday'
  | 'gasCost'
  | 'solarPower'
  | 'solarToday'
  | 'batteryLevel'
  | 'batteryPower'
  | 'gridPower';

export interface SmartSetupCandidate {
  id: ID;
  name: string;
  roomName: string | null;
  reading: string;
  /** For sensors that say what an appliance is doing: the states it can report, when it lists them. */
  states?: string[];
}

export interface SmartEnergySetup {
  /** Chosen thing for each role; null = none. */
  roles: Record<SmartEnergyRole, ID | null>;
  /**
   * How each "today" sensor counts: 'daily' = starts again from zero each day,
   * 'meter' = counts up for ever (Homewick works out today's share itself).
   */
  counting: Partial<Record<SmartEnergyRole, 'daily' | 'meter'>>;
  /** True when the battery sensor reads positive while DIScharging. */
  batteryPositiveIsDischarging: boolean;
  /** True when the grid sensor reads positive while EXporting. */
  gridPositiveIsExport: boolean;
}

export interface SmartSetupPerson {
  /** The person entry's Homewick ID. */
  id: ID;
  name: string;
  included: boolean;
  /** Only a person matched to someone in the household is ever shown on the dashboard. */
  memberId: ID | null;
  home: boolean | null;
  /** The matched member has switched on "show whether I'm home" (until then `home` is null). */
  shared: boolean;
  /** Matched to another grown-up who has since chosen whether to show it: only they can undo it. */
  locked?: boolean;
}

export interface SmartApplianceConfig {
  id: ID;
  name: string;
  icon: string;
  kind: SmartApplianceKind;
  /** 'power' = watch a power sensor; 'state' = watch a sensor that says what it is doing. */
  mode: 'power' | 'state';
  /** The sensor to watch (a thing of kind 'power' or 'status'). */
  sensorId: ID;
  /** Power mode: counts as running once it has drawn at least this many watts… */
  startWatts: number;
  /** …for this many minutes. */
  startMinutes: number;
  /** Power mode: counts as finished once it has drawn less than this many watts… */
  stopWatts: number;
  /** …for this many minutes (long enough to ride out pauses between rinses). */
  stopMinutes: number;
  /**
   * State mode: which of the sensor's own states mean "running". Empty = Homewick's built-in
   * list of running words; a state Homewick does not recognise then neither starts nor ends a cycle.
   */
  runningStates: string[];
  /** Who is told when it finishes; empty = everyone. */
  notifyMemberIds: ID[];
  notify: boolean;
  /** A door sensor on the machine, for the "still not emptied" nudge. */
  doorId: ID | null;
  /** Minutes after finishing to nudge again if the door has not been opened; null = no nudge. */
  nudgeMinutes: number | null;
}

export type SmartApplianceInput = Omit<SmartApplianceConfig, 'id'>;

export interface SmartAlertSettings {
  /** Tell people when a door or window has been open this many minutes; null = off. */
  leftOpenMinutes: number | null;
  /** Who gets door and window alerts; empty = all the grown-ups. Never children by default, never wall displays. */
  memberIds: ID[];
  /** "Everyone has left and something is open." Needs people matched in set-up. */
  everyoneLeft: boolean;
  /** A check at bedtime: "3 things still open". */
  bedtimeCheck: boolean;
  /** "HH:mm" local. */
  bedtimeTime: string;
}

export interface SmartPermissions {
  /**
   * What children may control. 'lights' = lights, lamps on plugs, and scenes that only change
   * lights. Never plain plugs, routines or scenes that do more. Adults can always control
   * everything that is included.
   */
  children: 'none' | 'lights' | 'lights_heating';
  /** What a touch wall display may do: the same "lights" group as children, never more. */
  display: 'view' | 'lights_scenes';
}

/** GET /api/smarthome/setup (admin) — everything the set-up screens need. */
export interface SmartHomeSetup {
  status: SmartHomeStatus;
  rooms: SmartSetupRoom[];
  /** Things Home Assistant has not put in a room. */
  unassigned: SmartSetupThing[];
  energy: SmartEnergySetup;
  /** Sensors that could fill each role (already-chosen one included). */
  energyCandidates: Record<SmartEnergyRole, SmartSetupCandidate[]>;
  people: SmartSetupPerson[];
  appliances: SmartApplianceConfig[];
  /** Sensors an appliance could be watched by. */
  applianceSensors: { power: SmartSetupCandidate[]; state: SmartSetupCandidate[]; doors: SmartSetupCandidate[] };
  alerts: SmartAlertSettings;
  permissions: SmartPermissions;
  /** How long readings are kept. */
  history?: SmartHistorySettings;
  /** Things that may be kept for longer (never doors, locks, people or anything sensitive). */
  historyCandidates?: SmartSetupCandidate[];
}

/* ───────────────────────────── History ───────────────────────────── */

/** GET|PUT /api/smarthome/setup/history (admin). */
export interface SmartHistorySettings {
  /** How long readings are kept, in hours (1–48). Default 48. */
  hours: number;
  /** Chosen non-sensitive sensors are kept this many days instead (7, 30 or 90). */
  longerDays: number;
  /** The sensors kept for longer: temperatures, humidity, power, energy and heating only. */
  longer: ID[];
}

/** GET /api/smarthome/history/:id?hours= (grown-ups) — the readings Homewick has kept for one sensor. */
export interface SmartHistory {
  id: ID;
  name: string;
  /** "°C", "%", "W", "kWh"… */
  unit: string;
  /** How far back readings are kept for this sensor. */
  keptHours: number;
  points: { t: IsoDateTime; v: number }[];
}

/* ───────────────────────────── Who may use what ───────────────────────────── */

/** Something a child or a wall display can be allowed to use. */
export interface SmartAccessChoice {
  id: ID;
  name: string;
  kind: 'light' | 'scene' | 'heating' | 'hot_water';
  roomName: string | null;
  /** Children may be given it (with the matching permission below). */
  forChildren: boolean;
  /** A wall display may be given it (lights and lamps, and light-only scenes). */
  forDisplays: boolean;
}

export interface SmartHeatingLimit {
  id: ID;
  name: string;
  /** The family's safe range; null = only the device's own limits. */
  min: number | null;
  max: number | null;
  /** What the device itself allows. */
  deviceMin: number;
  deviceMax: number;
  step: number;
  unit: string;
}

/**
 * GET /api/smarthome/access (grown-ups). Children and wall displays can only ever use the things
 * chosen for them here, and only within `permissions`. Wall displays need a grown-up's (or the
 * chosen child's) PIN for anything beyond ordinary lights.
 */
export interface SmartAccess {
  permissions: SmartPermissions;
  children: { memberId: ID; name: string; thingIds: ID[] }[];
  displays: { displayId: ID; name: string; thingIds: ID[] }[];
  choices: SmartAccessChoice[];
  heating: SmartHeatingLimit[];
}

/** PUT /api/smarthome/access/members/:memberId and /api/smarthome/access/displays/:displayId (grown-ups). */
export interface SmartAllowListInput {
  thingIds: ID[];
}

/** PUT /api/smarthome/access/heating/:id (grown-ups) — both null clears the range. */
export interface SmartHeatingLimitInput {
  min: number | null;
  max: number | null;
}

/** PATCH /api/smarthome/things/:id (admin). */
export interface SmartThingPatch {
  name?: string;
  icon?: string;
  included?: boolean;
  roomId?: ID | null;
  /** Plugs only: this plug has a lamp on it. */
  lamp?: boolean;
}

/** POST /api/smarthome/things/include (admin) — include or leave out several things at once. */
export interface SmartThingsIncludeInput {
  ids: ID[];
  included: boolean;
}

/** PATCH /api/smarthome/rooms/:id (admin). */
export interface SmartRoomPatch {
  name?: string;
  icon?: string;
  hidden?: boolean;
}

/** PUT /api/smarthome/setup/people (admin) — the complete list. */
export interface SmartPeopleInput {
  people: { id: ID; memberId: ID | null; included: boolean }[];
}

/** PUT /api/smarthome/presence/me — a member's own switch. */
export interface SmartPresencePrefInput {
  hidden: boolean;
}
