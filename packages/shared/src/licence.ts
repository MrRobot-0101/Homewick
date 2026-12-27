/**
 * Editions, Plus capabilities and the feature comparison: the one list the server's entitlement service, the
 * Settings → Licence page, the website's comparison table, the documentation and the tests all read.
 *
 * `docs/licensing/feature-matrix.json` is generated from this file (npm run licence:matrix) and a test fails if
 * the two drift apart.
 */

/** Editions Homewick understands. `cloud` is prepared for a managed service and cannot be activated today. */
export type Edition = 'free' | 'trial' | 'plus' | 'cloud' | 'transition' | 'demo';

/**
 * Plus capabilities. Anything not listed here is part of Homewick Free. A capability the server does not know
 * is never granted (see `isFeatureId`).
 */
export const PLUS_FEATURES = [
  'calendar.googleSync',
  'meals.recipeImport',
  'meals.pantry',
  'meals.useItUp',
  'pets.advanced',
  'bins.councilIntegration',
  'renewals.advanced',
  'discover.localIntegrations',
  'occasions.manage',
  'occasions.dateNights',
  'trips.manage',
  'house.property',
  'house.projects',
  'house.moving',
  'house.quotes',
  'vehicles.manage',
  'vehicles.evCharging',
  'money.budget',
  'money.forecast',
  'integrations.homeAssistant',
  'location.reminders',
  'displays.multiple',
  'displays.scheduledLayouts',
  'ember.aiChat',
  'ember.aiProviders',
  'ember.advancedTools',
] as const;

export type FeatureId = (typeof PLUS_FEATURES)[number];

export const isFeatureId = (value: unknown): value is FeatureId => typeof value === 'string' && (PLUS_FEATURES as readonly string[]).includes(value);

/**
 * What a capability holds, which decides what is left after a downgrade:
 *   records: the household's own records. Kept, and readable and exportable on Free; not changed.
 *   integration: talks to an outside service. Paused on Free; connections can still be removed.
 *   automation: something Homewick does on its own (nudges, schedules, AI). Paused on Free.
 *   limit: a number (wall displays).
 */
export type FeatureKind = 'records' | 'integration' | 'automation' | 'limit';

export interface FeatureInfo {
  name: string;
  /** One short sentence for the locked-feature card. */
  summary: string;
  kind: FeatureKind;
}

export const FEATURE_INFO: Record<FeatureId, FeatureInfo> = {
  'calendar.googleSync': { name: 'Google Calendar sync', summary: 'Two-way sync with Google Calendar for adults.', kind: 'integration' },
  'meals.recipeImport': { name: 'Recipe import', summary: 'Save a recipe from a website in one step.', kind: 'integration' },
  'meals.pantry': { name: 'Pantry, fridge and freezer', summary: 'Track stock in the cupboard, fridge and freezer, with use-by dates.', kind: 'records' },
  'meals.useItUp': { name: 'Defrost and use-it-up', summary: 'Morning defrost nudges and ideas for food that needs using.', kind: 'automation' },
  'pets.advanced': { name: 'Vet visits, insurance and costs', summary: 'Vet appointments, insurance, weights and what each pet costs.', kind: 'records' },
  'bins.councilIntegration': { name: 'Council bin dates', summary: 'Fetch collection dates from supported UK councils automatically.', kind: 'integration' },
  'renewals.advanced': { name: 'Energy tariff checks', summary: 'Compare your energy tariff with the price cap and keep references.', kind: 'integration' },
  'discover.localIntegrations': { name: 'Local events and offers', summary: 'Local event listings, offers, memberships and their calendar feeds.', kind: 'integration' },
  'occasions.manage': { name: 'Occasions and gifts', summary: 'Birthdays, anniversaries and Christmas, with gift ideas, budgets and a bucket list.', kind: 'records' },
  'occasions.dateNights': { name: 'Date nights', summary: 'Date-night ideas and plans for the grown-ups.', kind: 'records' },
  'trips.manage': { name: 'Trips and holidays', summary: 'Bookings, day-by-day plans, packing lists and trip budgets.', kind: 'records' },
  'house.property': { name: 'Our home', summary: 'Receipts and guarantees, maintenance, mortgage, bills, meters and tradespeople.', kind: 'records' },
  'house.projects': { name: 'Home inventory and projects', summary: 'What you own and where it is, and home projects with tasks and spending.', kind: 'records' },
  'house.moving': { name: 'Moving house', summary: 'A dated plan to moving day and a change-of-address list.', kind: 'records' },
  'house.quotes': { name: 'Quote comparison', summary: 'Compare quotes side by side, including total cost over the contract.', kind: 'records' },
  'vehicles.manage': { name: 'Vehicles', summary: 'MOT, tax, insurance, servicing, finance and mileage for each vehicle.', kind: 'records' },
  'vehicles.evCharging': { name: 'EV charging and fuel prices', summary: 'The cheapest time to charge, and local fuel prices.', kind: 'integration' },
  'money.budget': { name: 'Household budgets', summary: 'Budgets, regular payments, spending, shared expenses and savings goals.', kind: 'records' },
  'money.forecast': { name: 'Financial forecast', summary: 'A twelve-month forecast with each bill counted once.', kind: 'records' },
  'integrations.homeAssistant': { name: 'Home Assistant', summary: 'Rooms, lights, heating, presence and energy from Home Assistant.', kind: 'integration' },
  'location.reminders': { name: 'Location reminders', summary: 'Time-to-leave nudges and reminders at saved places.', kind: 'automation' },
  'displays.multiple': { name: 'More wall displays', summary: 'Pair as many wall displays as you like.', kind: 'limit' },
  'displays.scheduledLayouts': { name: 'Scheduled display layouts', summary: 'Change what the wall display shows by time of day.', kind: 'automation' },
  'ember.aiChat': { name: 'Ember AI conversation', summary: 'Chat with Ember using an AI model you choose.', kind: 'automation' },
  'ember.aiProviders': { name: 'Ember AI providers', summary: 'Connect cloud or local AI models to Ember.', kind: 'integration' },
  'ember.advancedTools': { name: 'Ember actions', summary: 'Ember can add events, update lists and more, with your confirmation.', kind: 'automation' },
};

/** Numerical limits. `null` = no limit. */
export interface EditionLimits {
  wallDisplays: number | null;
}

export const FREE_LIMITS: EditionLimits = { wallDisplays: 1 };
export const PLUS_LIMITS: EditionLimits = { wallDisplays: null };

/** Editions as people see them. `available: false` = never activated inside a self-hosted app (Homewick Cloud is bought and hosted separately). */
export const EDITIONS: Record<'free' | 'trial' | 'plus' | 'cloud', { name: string; price: string; summary: string; available: boolean }> = {
  free: { name: 'Homewick Free', price: '£0', summary: 'Everything you need for everyday organisation. Free forever, no account needed.', available: true },
  trial: { name: 'Plus trial', price: '£0 for 30 days', summary: 'Every Plus feature for 30 days on this server. No payment details. Ends automatically.', available: true },
  plus: { name: 'Homewick Plus', price: '£39.99 once', summary: 'Every current and future self-hosted feature for your household. No subscription.', available: true },
  cloud: { name: 'Homewick Cloud', price: '£6.99 a month or £69.99 a year', summary: 'Homewick hosted for you, with updates and backups.', available: false },
};

/* ─────────────────────────────── Feature comparison ─────────────────────────────── */

export type MatrixGroup = 'Everyday' | 'Calendar' | 'Lists and chores' | 'Meals' | 'Pets' | 'Photos' | 'At home' | 'Plans and occasions' | 'Home and money' | 'Wall displays' | 'Appearance' | 'Ember' | 'Privacy and control' | 'Running Homewick';

export interface MatrixRow {
  id: string;
  group: MatrixGroup;
  label: string;
  /** true, false, or a number / word for limits. */
  free: boolean | string;
  plus: boolean | string;
  /** On Homewick Cloud today: the same as Plus unless it says otherwise. */
  cloud: boolean | string;
  /** The Plus capability that unlocks this row (rows that are Free in both editions have none). */
  feature?: FeatureId;
}

const row = (group: MatrixGroup, id: string, label: string, feature?: FeatureId, free: boolean | string = !feature, plus: boolean | string = true, cloud: boolean | string = plus): MatrixRow => ({
  id,
  group,
  label,
  free,
  plus,
  cloud,
  ...(feature ? { feature } : {}),
});

const NOT_YET = 'Not available yet';
const OWN_SERVER = 'Self-hosted only';
const OWN_PRICES = 'Using prices you enter';

/** The agreed commercial policy, row by row. */
export const FEATURE_MATRIX: readonly MatrixRow[] = [
  row('Everyday', 'today', 'Today dashboard'),
  row('Everyday', 'dashboard-layouts', 'Custom dashboard layouts'),
  row('Everyday', 'members', 'Household members', undefined, 'Unlimited', 'Unlimited'),
  row('Everyday', 'search', 'Household search'),
  row('Everyday', 'offline', 'Supported offline functionality'),
  row('Everyday', 'medicines', 'Medicine tracking for the family, with reminders'),
  row('Calendar', 'calendars', 'Shared and personal calendars'),
  row('Calendar', 'recurring-events', 'Recurring events'),
  row('Calendar', 'ics', 'Calendar file (ICS) import'),
  row('Calendar', 'calendar-links', 'Subscribing to calendar links', undefined, true, true, NOT_YET),
  row('Calendar', 'google-sync', 'Google Calendar synchronisation', 'calendar.googleSync', false, true, 'Planned'),
  row('Lists and chores', 'shopping-lists', 'Shopping lists'),
  row('Lists and chores', 'todo-lists', 'To-do lists'),
  row('Lists and chores', 'chores', 'Chores and recurring tasks'),
  row('Lists and chores', 'chore-rewards', 'Chore rewards and leaderboard'),
  row('Meals', 'recipes', 'Recipe library'),
  row('Meals', 'meal-planning', 'Manual meal planning'),
  row('Meals', 'dietary-checks', 'Dietary and allergy checks'),
  row('Meals', 'plan-shopping', 'Shopping lists from meal plans'),
  row('Meals', 'recipe-import', 'Website recipe importing', 'meals.recipeImport', false, true, NOT_YET),
  row('Meals', 'pantry', 'Advanced pantry management', 'meals.pantry'),
  row('Meals', 'fridge-freezer', 'Fridge and freezer management', 'meals.pantry'),
  row('Meals', 'stock-expiry', 'Stock expiry tracking', 'meals.pantry'),
  row('Meals', 'use-it-up', 'Defrost and use-it-up suggestions', 'meals.useItUp'),
  row('Pets', 'pet-profiles', 'Basic pet profiles'),
  row('Pets', 'pet-care', 'Pet feeding and walking'),
  row('Pets', 'pet-medication', 'Existing pet medication and safety information'),
  row('Pets', 'pet-advanced', 'Advanced pet management and costs', 'pets.advanced'),
  row('Photos', 'albums', 'Photo albums'),
  row('Photos', 'memories', 'Photo favourites and memories'),
  row('At home', 'weather', 'Weather'),
  row('At home', 'bins-manual', 'Manual bin collection schedules'),
  row('At home', 'bins-council', 'Council bin dates', 'bins.councilIntegration', false, 'Supported councils', 'Supported councils'),
  row('At home', 'renewals', 'Basic renewal reminders'),
  row('At home', 'renewals-advanced', 'Advanced renewal management', 'renewals.advanced'),
  row('At home', 'energy-tariffs', 'Energy tariff checks', 'renewals.advanced', false, true, OWN_PRICES),
  row('At home', 'discover', 'Basic Discover suggestions'),
  row('At home', 'plan-my-day', 'Plan my day (plans from places, your calendar and the weather)'),
  row('At home', 'discover-offers', 'Member offers and memberships you add yourself'),
  row('At home', 'discover-local', 'Local events and places', 'discover.localIntegrations', false, 'With your own sources', 'In supported areas'),
  row('At home', 'community-calendars', 'Community calendars in Discover', 'discover.localIntegrations', false, true, NOT_YET),
  row('At home', 'deal-feeds', 'Your own deal (RSS) feeds', 'discover.localIntegrations', false, true, OWN_SERVER),
  row('At home', 'offer-emails', 'Offers pasted from an email', 'discover.localIntegrations'),
  row('At home', 'home-assistant', 'Home Assistant integration', 'integrations.homeAssistant', false, true, OWN_SERVER),
  row('At home', 'location-sharing', 'Family location sharing and saved places'),
  row('At home', 'location-reminders', 'Location-based reminders', 'location.reminders'),
  row('Plans and occasions', 'occasions', 'Occasions and gift planning', 'occasions.manage'),
  row('Plans and occasions', 'date-nights', 'Date night planning', 'occasions.dateNights'),
  row('Plans and occasions', 'trips', 'Trips and holidays', 'trips.manage'),
  row('Home and money', 'property', 'Property management', 'house.property'),
  row('Home and money', 'inventory-projects', 'Home inventory and project management', 'house.projects'),
  row('Home and money', 'moving', 'Moving house', 'house.moving'),
  row('Home and money', 'quotes', 'Quote comparison', 'house.quotes'),
  row('Home and money', 'vehicles', 'Advanced vehicle management', 'vehicles.manage'),
  row('Home and money', 'number-plates', 'DVLA number-plate look-up', 'vehicles.manage', false, 'With your own key', NOT_YET),
  row('Home and money', 'ev-charging', 'EV charging costs and times', 'vehicles.evCharging', false, true, OWN_PRICES),
  row('Home and money', 'budgeting', 'Household budgeting', 'money.budget'),
  row('Home and money', 'forecasting', 'Financial forecasting', 'money.forecast'),
  row('Wall displays', 'wall-displays', 'Wall displays', 'displays.multiple', '1', 'Unlimited'),
  row('Wall displays', 'scheduled-layouts', 'Scheduled wall display layouts', 'displays.scheduledLayouts'),
  row('Wall displays', 'seasonal-appearance', 'Seasonal wall display appearance'),
  row('Appearance', 'themes', 'All six themes'),
  row('Appearance', 'appearance', 'Light, dark and system appearance'),
  row('Ember', 'ember-briefings', 'Basic Ember briefings'),
  row('Ember', 'ember-builtin', 'Deterministic Ember functionality'),
  row('Ember', 'ember-chat', 'Ember AI conversation', 'ember.aiChat', false, true, 'Monthly allowance'),
  row('Ember', 'ember-external', 'Ember external AI providers', 'ember.aiProviders', false, true, 'Managed for you'),
  row('Ember', 'ember-local', 'Ember local AI providers', 'ember.aiProviders', false, true, OWN_SERVER),
  row('Ember', 'ember-tools', 'Ember advanced AI tools', 'ember.advancedTools'),
  row('Privacy and control', 'notifications', 'Notifications and essential reminders'),
  row('Privacy and control', 'roles', 'Household roles and permissions'),
  row('Privacy and control', 'safeguarding', 'Parental and safeguarding controls'),
  row('Privacy and control', 'emergency', 'Emergency information'),
  row('Running Homewick', 'backups', 'Backups and restoration'),
  row('Running Homewick', 'exports', 'Data exports'),
  row('Running Homewick', 'security-updates', 'Security updates'),
  row('Running Homewick', 'android-pwa', 'Android and PWA access'),
];

/* ─────────────────────────────── API contract ─────────────────────────────── */

/** How a capability is available right now. `readOnly`: existing records can be viewed and exported, not changed. */
export type FeatureAccess = 'full' | 'readOnly' | 'none';

export type LicenceProblem = 'expired' | 'invalid' | 'untrusted_key' | 'wrong_installation' | 'unsupported';

/** The signed licence's public details (never the signed text itself, except from the download route). */
export interface LicenceDetails {
  edition: 'plus' | 'trial' | 'cloud';
  licenceId: string;
  entitlementId: string;
  keyId: string;
  issuedAt: string;
  expiresAt: string | null;
  importedAt: string;
}

/** GET /api/licence: safe for every signed-in member; admins get the extra fields. */
export interface LicenceSummary {
  edition: Edition;
  /** Every Plus capability and how it is available now. */
  features: Record<FeatureId, FeatureAccess>;
  limits: EditionLimits;
  trial: { expiresAt: string; daysLeft: number } | null;
  /** Transition period for households that used these features before licensing (see docs/licensing). */
  transition: { endsAt: string | null } | null;
  /** True when this person may see licence management and upgrade options (admins only; never children). */
  canManage: boolean;
  /** Wall displays only: this display is paused (Free includes one wall display; an admin chooses which). */
  displayPaused?: boolean;
  /** Homewick Cloud households only: the licence is managed for them (no adding or removing licences here). */
  cloud?: CloudLicenceState;
  /** Admins only. */
  admin?: {
    installationId: string;
    /** When this household's first member was added, as recorded when licensing arrived (null for a household set up since). Quoted in a permanent Plus grant request. */
    householdSince: string | null;
    licence: LicenceDetails | null;
    /** A stored licence that no longer gives Plus, and why (an ended trial, say). */
    lapsed: { edition: 'plus' | 'trial' | 'cloud'; problem: LicenceProblem; expiresAt: string | null } | null;
    /** Where to buy, start a trial or recover a licence; `account`: subscriptions and billing (Homewick Cloud). */
    portal: { trial: string; plus: string; recover: string; account: string };
    /** Wall displays: which one stays on with Free. */
    primaryDisplayId: string | null;
    trustedKeyIds: string[];
  };
}

/**
 * A Homewick Cloud household's managed licence. `active`: within its billing period. `grace`: past it, still
 * working for a few days while the renewal arrives. `lapsed`: ended (the household is on Free, nothing deleted).
 * `missing`: no Cloud licence delivered yet. Also written to the Cloud status file for the Cloud engine.
 */
export interface CloudLicenceState {
  status: 'active' | 'grace' | 'lapsed' | 'missing';
  subscriptionId: string | null;
  licenceId: string | null;
  expiresAt: string | null;
  graceEndsAt: string | null;
  /** The last time the engine's licence file was read: whether it was added, and why not. */
  lastFile: { ok: boolean; problem: string | null; message: string; at: string } | null;
}

export interface LicenceImportResult {
  summary: LicenceSummary;
  /** What happened, in a sentence. */
  message: string;
}

/** The `details` of a 403 `plus_required` refusal. */
export interface PlusRequiredDetails {
  feature: FeatureId;
  featureName: string;
  /** Existing records stay readable and exportable. */
  readOnly: boolean;
}
