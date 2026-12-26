/**
 * Which API routes belong to which Plus capability. One table, checked by one hook (core/licensing/index.ts)
 * for every request: the web app, the Android app, an offline change being replayed, and Ember's tools (which
 * call these same routes as the person asking). Hidden buttons are only a courtesy; this is the enforcement.
 *
 * Matching: the longest matching path prefix wins, so a Free exception inside a Plus area (emergency
 * information inside Our home) is a longer prefix marked `free`.
 *
 *   write: changes (anything but GET/HEAD) need the capability. Reading stays open: on Free, existing
 *          records can be viewed and exported, never lost.
 *   all:   every method needs it (the route talks to an outside service or runs the premium automation).
 *   free:  part of Homewick Free, whatever the surrounding area.
 *   remove: Free may still disconnect it and delete stored credentials (DELETE only); otherwise as `all`.
 */
import type { FeatureId } from '@homewick/shared';

export type RuleMode = 'write' | 'all' | 'free' | 'remove';

export interface RouteRule {
  prefix: string;
  feature: FeatureId | null;
  mode: RuleMode;
  /** Only these methods (default: any). */
  methods?: readonly string[];
}

const r = (prefix: string, feature: FeatureId | null, mode: RuleMode, methods?: readonly string[]): RouteRule => ({ prefix, feature, mode, ...(methods ? { methods } : {}) });

export const ROUTE_RULES: readonly RouteRule[] = [
  // Calendar: ICS import and subscriptions are Free; Google Calendar is Plus (disconnecting stays possible).
  r('/api/gcal', 'calendar.googleSync', 'all'),
  r('/api/gcal/status', null, 'free', ['GET']),
  r('/api/gcal/connection', 'calendar.googleSync', 'remove'),
  r('/api/gcal/callback', 'calendar.googleSync', 'all'),

  // Meals: recipes, planning, dietary checks and shopping are Free.
  r('/api/meals/recipes/import', 'meals.recipeImport', 'all'),
  r('/api/meals/inventory', 'meals.pantry', 'write'),
  r('/api/meals/inventory/suggest-date', 'meals.pantry', 'all'),
  r('/api/meals/use-it-up', 'meals.useItUp', 'all'),

  // Pets: profiles, feeding, walks, medicines and health notes are Free; vet visits, insurance, weights and costs are Plus.
  r('/api/pets/appointments', 'pets.advanced', 'write'),
  r('/api/pets/costs', 'pets.advanced', 'write'),
  r('/api/pets/insurance', 'pets.advanced', 'write'),
  r('/api/pets/weights', 'pets.advanced', 'write'),
  // Per-pet creation routes (/api/pets/:id/costs etc.) are matched by `petSubroute` below.

  // Bins: manual schedules are Free; the council lookup is Plus (removing it stays possible).
  r('/api/bins/council', 'bins.councilIntegration', 'all'),
  r('/api/bins/council', 'bins.councilIntegration', 'remove', ['DELETE']),

  // Renewals: reminders are Free; tariff and price-cap checks are Plus.
  r('/api/energy', 'renewals.advanced', 'all'),

  // Discover: suggestions, free days and interests are Free; local listings, offers and memberships are Plus.
  r('/api/discover/local', 'discover.localIntegrations', 'all'),
  r('/api/discover/catalogue', 'discover.localIntegrations', 'all'),
  r('/api/discover/events', 'discover.localIntegrations', 'all'),
  r('/api/discover/deals', 'discover.localIntegrations', 'all'),
  r('/api/discover/layer', 'discover.localIntegrations', 'all'),
  r('/api/discover/feeds', 'discover.localIntegrations', 'all'),
  // Feed links keep working when Plus ends, so their security controls are on every plan: seeing what exists, switching
  // a link off, and replacing one that is live. The routes themselves refuse to make a new link without Plus
  // (modules/discover/events/routes.ts).
  r('/api/discover/feeds', 'discover.localIntegrations', 'remove', ['DELETE']),
  r('/api/discover/feeds/links', null, 'free', ['GET']),
  r('/api/discover/feeds/personal', null, 'free', ['POST']),
  r('/api/discover/feeds/household/rotate', null, 'free', ['POST']),
  r('/api/discover/offers/import', 'discover.localIntegrations', 'all'),
  r('/api/discover/offers/prices', 'discover.localIntegrations', 'all'),
  r('/api/discover/admin', 'discover.localIntegrations', 'all'),
  r('/api/discover/admin/sources', 'discover.localIntegrations', 'remove', ['DELETE']),

  // Whole Plus areas: records stay readable on Free.
  r('/api/occasions', 'occasions.manage', 'write'),
  r('/api/occasions/date-ideas', 'occasions.dateNights', 'write'),
  r('/api/occasions/date-nights', 'occasions.dateNights', 'write'),
  r('/api/trips', 'trips.manage', 'write'),
  r('/api/house', 'house.property', 'write'),
  r('/api/house/items', 'house.projects', 'write'),
  r('/api/house/rooms', 'house.projects', 'write'),
  r('/api/house/projects', 'house.projects', 'write'),
  r('/api/house/moving', 'house.moving', 'write'),
  // Emergency information is Free for everyone, inside Our home.
  r('/api/house/emergency', null, 'free'),
  r('/api/vehicles', 'vehicles.manage', 'write'),
  // DVLA lookups are part of vehicles; removing the stored DVLA key stays possible.
  r('/api/vehicles/dvla/key', 'vehicles.manage', 'remove', ['DELETE']),
  r('/api/money', 'money.budget', 'write'),
  // The forecast is a calculation, not a stored record: every method needs it.
  r('/api/money/forecast', 'money.forecast', 'all'),

  // Home Assistant: Plus; disconnecting stays possible.
  r('/api/smarthome', 'integrations.homeAssistant', 'all'),
  r('/api/smarthome/connection', 'integrations.homeAssistant', 'remove', ['DELETE']),
  // "This isn't me": anyone can still undo their own match.
  r('/api/smarthome/presence/match', 'integrations.homeAssistant', 'remove', ['DELETE']),

  // Location: family sharing is Free; saved places, place reminders and time-to-leave are Plus.
  r('/api/place-reminders', 'location.reminders', 'write'),
  r('/api/location/travel', 'location.reminders', 'all'),

  // Ember: built-in answers, briefings and safeguarding are Free; AI providers are Plus (removing one stays possible).
  r('/api/admin/ember/providers', 'ember.aiProviders', 'write'),
  r('/api/admin/ember/providers', 'ember.aiProviders', 'remove', ['DELETE']),
  r('/api/admin/ember/diagnostics', 'ember.aiProviders', 'all'),
  r('/api/assistant/pending', 'ember.advancedTools', 'write'),

  // Wall displays: saved layouts are Free; their time-of-day schedule is checked in the settings patch.
];

/** Quote routes live inside projects: /api/house/projects/:id/quotes… */
const QUOTES = /^\/api\/house\/projects\/[^/]+\/quotes(\/|$)/;
/** Per-pet Plus records: /api/pets/:id/(appointments|costs|insurance|weights) */
const PET_PLUS = /^\/api\/pets\/[^/]+\/(appointments|costs|insurance|weights)(\/|$)/;
/** EV charging prices, charging set-up and the forecourt fuel feed: /api/vehicles/charging… */
const EV = /^\/api\/vehicles\/charging(\/|$)/;

/**
 * Reads that are not records: they run a premium calculation or ask an outside service, so every method
 * needs the capability (audited route by route; see docs/licensing/enforcement-coverage.md).
 */
const COMPUTED: readonly [RegExp, FeatureId][] = [
  // A vehicle's "what if" charging plan, from the cached tariff prices.
  [/^\/api\/vehicles\/[^/]+\/plan$/, 'vehicles.evCharging'],
  // The mortgage overpayment and rate "what if" calculator.
  [/^\/api\/house\/mortgage\/parts\/[^/]+\/estimate$/, 'house.property'],
  // Listing an AI provider's models calls that provider with the stored key.
  [/^\/api\/admin\/ember\/providers\/[^/]+\/models$/, 'ember.aiProviders'],
];

export interface Requirement {
  feature: FeatureId;
  /** True when only changes need the capability (reading existing records stays open). */
  writeOnly: boolean;
}

/** What this request needs, or null when Homewick Free covers it. */
export function requirementFor(method: string, path: string): Requirement | null {
  const m = method.toUpperCase();
  const write = m !== 'GET' && m !== 'HEAD';
  if (QUOTES.test(path)) return write ? { feature: 'house.quotes', writeOnly: true } : null;
  if (PET_PLUS.test(path)) return write ? { feature: 'pets.advanced', writeOnly: true } : null;
  if (EV.test(path)) return { feature: 'vehicles.evCharging', writeOnly: false };
  for (const [re, feature] of COMPUTED) if (re.test(path)) return { feature, writeOnly: false };

  let best: RouteRule | null = null;
  for (const rule of ROUTE_RULES) {
    if (rule.methods && !rule.methods.includes(m)) continue;
    if (path !== rule.prefix && !path.startsWith(`${rule.prefix}/`)) continue;
    if (!best || rule.prefix.length > best.prefix.length || (rule.prefix.length === best.prefix.length && rule.methods)) best = rule;
  }
  if (!best || best.mode === 'free' || !best.feature) return null;
  if (best.mode === 'remove') return m === 'DELETE' ? null : { feature: best.feature, writeOnly: false };
  if (best.mode === 'write') return write ? { feature: best.feature, writeOnly: true } : null;
  return { feature: best.feature, writeOnly: false };
}

/**
 * How one registered route is available, in words, for the reviewed route audit
 * (docs/licensing/route-audit.json; `npm run licence:routes -w server` writes it, and a test fails when a route
 * is added or changes without it being regenerated and reviewed).
 */
export function routeAccess(method: string, url: string): string {
  const path = url.replace(/:[^/]+/g, 'x1');
  const req = requirementFor(method, path);
  if (req) return `Plus: ${req.feature}`;
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') {
    const write = requirementFor('POST', path);
    if (write?.writeOnly) return `Free to read: ${write.feature} records`;
  }
  if (m === 'DELETE' && requirementFor('POST', path)) return `Free to remove: ${requirementFor('POST', path)!.feature}`;
  return 'Free';
}

/** Every API route, classified (method and URL pattern → access). */
export function routeAudit(routes: readonly { method: string; url: string }[]): Record<string, string> {
  const rows = routes.filter((r) => r.method !== 'HEAD').map((r) => [`${r.method} ${r.url}`, routeAccess(r.method, r.url)] as const);
  return Object.fromEntries(rows.sort(([a], [b]) => a.localeCompare(b)));
}
