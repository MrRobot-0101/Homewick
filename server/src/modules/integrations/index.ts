import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ConnectionState,
  HouseholdConnection,
  HouseholdIssue,
  IntegrationHealth,
  IntegrationsView,
  LookupChoice,
  LookupId,
  OptionalSource,
  OptionalSourceId,
  ProviderCategory,
  ProviderId,
  SavedKeyId,
  SourceCredit,
} from '@homewick/shared';
import type { HealthService } from '../../core/health.js';
import { entitled, requirePlus } from '../../core/licensing/index.js';
import { PROVIDERS } from '../../core/providers/registry.js';
import { hostReaches } from '../../core/reach.js';
import { SERVICE_KEYS } from '../../core/settings.js';
import type { HomewickModule } from '../../core/types.js';
import { badRequest, notFound, parse } from '../../core/util.js';
import { discoverHandle } from '../discover/index.js';
import { parsePublicUrl } from '../discover/safeFetch.js';
import { feedAddresses } from '../discover/sources/routes.js';
import { googleClientOf, googleOffered } from '../gcal/client.js';
import { operatorTiles } from '../places/config.js';
import { gcalState } from '../gcal/state.js';
import { smarthomeRuntime } from '../smarthome/runtime.js';

/**
 * Settings → Integrations, decided here (admins).
 *   GET    /api/integrations                  → IntegrationsView
 *   GET    /api/integrations/credits          → SourceCredit[] (everyone)
 *   PATCH  /api/integrations/sources/:id      { on?, addresses? } → IntegrationsView
 *   PATCH  /api/integrations/lookups/:id      { on } → IntegrationsView
 *   DELETE /api/integrations/saved-keys/:id   → IntegrationsView
 *
 * One answer to "what can this household connect or choose, and is anything wrong with what it uses?", from where
 * Homewick runs (config.cloud), its plan, the areas it has on, and what is set up. What is not on offer is left out of
 * the answer altogether, so neither the page, the settings search nor a request made by hand can show it.
 *
 * Whether a provider may run stays with core/providers: a switch here can only do what that allows.
 */

const LOCAL_LISTINGS = 'discover.localIntegrations';
const HOUR = 3_600_000;

const KEY_NAMES: Record<SavedKeyId, string> = { ticketmaster: 'Ticketmaster', anthropic: 'Anthropic', 'google-calendar': 'Google Calendar', dvla: 'DVLA look-up' };

/** What Homewick looks up online, as a household thinks of it, and the providers behind each. */
const LOOKUPS: Record<LookupId, ProviderId[]> = {
  weather: ['met-norway', 'open-meteo-forecast'],
  maps: ['osm-tiles'],
  'place-search': ['osm-nominatim', 'open-meteo-geocoding', 'postcodes-io', 'postcodes-io-places'],
  'bank-holidays': ['gov-uk-bank-holidays'],
};
const LOOKUP_NAMES: Record<LookupId, string> = { weather: 'Weather forecast', maps: 'Maps', 'place-search': 'Address and postcode search', 'bank-holidays': 'Bank holidays' };

/** Sources set up on the server: listed only once they are, with a switch. */
const SERVER_SOURCES: { id: OptionalSourceId; provider: ProviderId; adapter: string; name: string; description: string }[] = [
  { id: 'ticketmaster', provider: 'ticketmaster', adapter: 'ticketmaster', name: 'Ticketmaster', description: 'Concerts, theatre and family shows near you.' },
  { id: 'skiddle', provider: 'skiddle-affiliate', adapter: 'skiddle-feed', name: 'Skiddle', description: 'Gigs and nights out near you.' },
  { id: 'awin', provider: 'awin', adapter: 'awin', name: 'Awin', description: 'Offers from shops and attractions.' },
];
const MAX_ADDRESSES = 20;

const sourcePatch = z.object({ on: z.boolean().optional(), addresses: z.array(z.string().max(2000)).max(60).optional() }).strict();
const lookupPatch = z.object({ on: z.boolean() }).strict();

export function integrationsView(app: FastifyInstance, memberId: string | null): IntegrationsView {
  const cloud = Boolean(app.config.cloud);
  return {
    issues: app.config.demo ? [] : issues(app, memberId),
    connections: connections(app, memberId),
    sources: sources(app),
    pictures: app.moduleEnabled('discover'),
    lookups: lookups(app),
    savedKeys: cloud || app.config.demo ? [] : app.settings.savedKeys().map((id) => ({ id, name: KEY_NAMES[id], onServer: onServer(app, id), reconnect: id === 'google-calendar' && onServer(app, id) && app.settings.get().integrations.googleClientId.trim() !== app.config.googleClientId })),
    diagnostics: app.config.diagnostics && !cloud && !app.config.demo,
  };
}

const onServer = (app: FastifyInstance, id: SavedKeyId): boolean =>
  ({ ticketmaster: app.config.ticketmasterApiKey, anthropic: app.config.anthropicApiKey, 'google-calendar': app.config.googleClientId, dvla: app.config.dvlaApiKey })[id] !== '';

/* ───────────────────────────── Connections ───────────────────────────── */

const smartHomeOn = (app: FastifyInstance) => app.moduleEnabled('smarthome') && entitled(app, 'integrations.homeAssistant');

function connections(app: FastifyInstance, memberId: string | null): HouseholdConnection[] {
  const out: HouseholdConnection[] = [];
  const account = memberId ? gcalState(app).store.accountOf(memberId) : null;
  if ((googleOffered(app) || account) && entitled(app, 'calendar.googleSync')) {
    // The admin's own account only: who else has connected theirs, and how it is doing, is that person's business.
    out.push({
      id: 'google-calendar',
      name: 'Google Calendar',
      detail: account?.email || (account ? null : 'Each grown-up connects their own.'),
      state: !account ? 'not-connected' : !googleClientOf(app) ? 'unavailable' : account.needsReconnect ? 'attention' : 'connected',
      to: '/settings/calendars',
    });
  }
  if (smartHomeOn(app)) {
    const rt = smarthomeRuntime(app);
    if (rt.configured()) {
      const status = rt.status({ sessionId: '', role: 'admin', memberId });
      const state: ConnectionState = status.state === 'unreachable' ? 'unavailable' : status.state === 'bad_token' ? 'attention' : 'connected';
      out.push({ id: 'home-assistant', name: 'Home Assistant', detail: status.houseName, state, to: '/smarthome/setup' });
    } else if (hostReaches(app.config, 'home-assistant')) {
      out.push({ id: 'home-assistant', name: 'Home Assistant', detail: 'Lights, heating and sensors in your home.', state: 'not-connected', to: '/smarthome/setup' });
    }
  }
  return out;
}

/* ─────────────────────────── Optional sources ─────────────────────────── */

function sources(app: FastifyInstance): OptionalSource[] {
  const discover = discoverHandle(app);
  if (!discover || app.config.demo || !app.moduleEnabled('discover')) return [];
  const { sources: runner } = discover;
  const plus = entitled(app, LOCAL_LISTINGS);
  // Where new ones cannot be added, a household can still see and remove what it added.
  const mayAdd = plus && hostReaches(app.config, 'feeds');
  const out: OptionalSource[] = [];

  const calendars = runner.state.get('icsfeeds');
  if ((mayAdd && app.providers.switchable('ics-feeds')) || calendars.config.length) {
    const on = runner.isOn('icsfeeds') && app.providers.permits('ics-feeds');
    out.push({
      id: 'community-calendars',
      name: 'Community calendars',
      description: 'Events from a school, club or council calendar, shown in Discover.',
      kind: 'addresses',
      on,
      addresses: calendars.config,
      canAdd: mayAdd && app.providers.switchable('ics-feeds'),
      state: runner.failing('icsfeeds') ? 'attention' : calendars.config.length && on ? 'connected' : 'not-connected',
    });
  }
  const { dealFeeds } = app.settings.get().integrations;
  if (mayAdd || dealFeeds.length) {
    const failed = dealFeeds.length > 0 && ['error', 'warning'].includes(health(app, 'deal-feeds')?.status ?? '');
    out.push({
      id: 'deal-feeds',
      name: 'Deal feeds',
      description: 'Offers from websites that publish a feed, shown in Discover.',
      kind: 'addresses',
      on: dealFeeds.length > 0,
      addresses: dealFeeds,
      canAdd: mayAdd,
      state: failed ? 'attention' : dealFeeds.length ? 'connected' : 'not-connected',
    });
  }
  if (!plus) return out;
  if (app.providers.switchable('osm-overpass')) {
    const on = app.providers.permits('osm-overpass') && runner.isOn('osm-places');
    out.push({
      id: 'nearby-places',
      name: 'Places near you',
      description: 'Parks, beaches, museums and cafés from OpenStreetMap. It is sent your home’s position, about once a day.',
      kind: 'switch',
      on,
      addresses: [],
      canAdd: false,
      state: !on ? 'not-connected' : runner.failing('osm-places') ? 'unavailable' : 'connected',
    });
  }
  for (const s of SERVER_SOURCES) {
    if (!app.providers.configured(s.provider)) continue;
    const on = app.providers.permits(s.provider) && runner.isOn(s.adapter);
    out.push({ id: s.id, name: s.name, description: s.description, kind: 'switch', on, addresses: [], canAdd: false, state: !on ? 'not-connected' : runner.failing(s.adapter) ? 'unavailable' : 'connected' });
  }
  return out;
}

/* ────────────────────────────── Look-ups ────────────────────────────── */

const lookupProviders = (app: FastifyInstance, id: LookupId): ProviderId[] => LOOKUPS[id].filter((p) => app.providers.switchable(p));

function lookups(app: FastifyInstance): LookupChoice[] {
  return (Object.keys(LOOKUPS) as LookupId[])
    // A server with its own tile service (HOMEWICK_MAP_TILE_URL) shows maps from there: this switch would do nothing.
    .filter((id) => lookupProviders(app, id).length > 0 && (id !== 'bank-holidays' || app.settings.get().country === 'GB') && (id !== 'maps' || !operatorTiles()))
    // On while any part of it is: a household that switched one part off before is never told nothing is sent.
    .map((id) => ({ id, on: LOOKUPS[id].some((p) => app.providers.permits(p)) }));
}

/* ─────────────────────────────── Issues ─────────────────────────────── */

const health = (app: FastifyInstance, name: string): IntegrationHealth | null => (app.services.health as HealthService | undefined)?.get(name) ?? null;

/** Not working now, and has not for `hours`. What a service said days ago and has not been asked since is history, not news. */
function downFor(app: FastifyInstance, name: string, hours: number): boolean {
  const h = health(app, name);
  if (h?.status !== 'error') return false;
  const heard = Date.parse(String(h.detail.lastHeardAt ?? ''));
  if (!(Date.now() - heard < 3 * 24 * HOUR)) return false;
  return !h.lastSuccessAt || Date.now() - Date.parse(h.lastSuccessAt) > hours * HOUR;
}

/**
 * What is worth telling an admin: something this household uses is not working now, and either there is something they
 * can do or a part of Homewick is missing for the moment. In fixed words; the reasons stay in the server's log.
 */
function issues(app: FastifyInstance, memberId: string | null): HouseholdIssue[] {
  const out: HouseholdIssue[] = [];
  const calendars = { label: 'Calendars', to: '/settings/calendars' };

  if (memberId && entitled(app, 'calendar.googleSync')) {
    const gs = gcalState(app).store;
    const account = gs.accountOf(memberId);
    if (account && !googleClientOf(app)) out.push({ id: 'google-off', message: 'Google Calendar isn’t available on this Homewick at the moment, so your calendars aren’t being refreshed.', action: calendars });
    else if (account?.needsReconnect) out.push({ id: 'google-reconnect', message: 'Your Google Calendar needs reconnecting.', action: { label: 'Reconnect', to: calendars.to } });
    else if (account && gs.linksOf(account.id).some((l) => l.lastError && (!l.lastSyncedAt || Date.now() - Date.parse(l.lastSyncedAt) > 6 * HOUR)))
      out.push({ id: 'google-sync', message: 'Your Google Calendar could not be refreshed. We’ll try again automatically.', action: calendars });
  }

  if (smartHomeOn(app)) {
    const rt = smarthomeRuntime(app);
    const state = rt.configured() ? rt.status({ sessionId: '', role: 'admin', memberId }).state : 'not_set_up';
    if (state === 'unreachable') out.push({ id: 'home-assistant', message: 'Homewick can’t reach your Home Assistant. Check that it’s switched on.', action: { label: 'Manage', to: '/smarthome/setup' } });
    if (state === 'bad_token') out.push({ id: 'home-assistant', message: 'Your Home Assistant needs reconnecting.', action: { label: 'Reconnect', to: '/smarthome/setup' } });
  }

  const feeds = app.db.prepare('SELECT id, name FROM calendar_feeds WHERE last_error IS NOT NULL ORDER BY name COLLATE NOCASE').all() as { id: string; name: string }[];
  if (feeds.length === 1) out.push({ id: 'calendar-link', message: `Your calendar subscription “${feeds[0]!.name}” could not be refreshed.`, action: calendars });
  else if (feeds.length > 1) out.push({ id: 'calendar-link', message: `${feeds.length} of your calendar subscriptions could not be refreshed.`, action: calendars });

  if (downFor(app, 'council-bins', 48)) out.push({ id: 'council-bins', message: 'Your council’s bin days could not be refreshed.', action: { label: 'Bin days', to: '/settings/bins' } });

  const discover = discoverHandle(app);
  if (discover && app.moduleEnabled('discover') && entitled(app, LOCAL_LISTINGS)) {
    const { sources: runner } = discover;
    if (runner.failing('icsfeeds')) out.push({ id: 'community-calendars', message: 'A community calendar could not be refreshed. Check its address below.', action: null });
    if (app.settings.get().integrations.dealFeeds.length && downFor(app, 'deal-feeds', 24)) out.push({ id: 'deal-feeds', message: 'Your deal feeds could not be refreshed. Check their addresses below.', action: null });
    if (app.settings.get().latitude !== null && (discover.listingsFailing() || SERVER_SOURCES.some((s) => runner.failing(s.adapter))))
      out.push({ id: 'local-events', message: 'Some local events are temporarily unavailable. We’ll try again automatically.', action: null });
  }

  if (downFor(app, 'weather', 6)) out.push({ id: 'weather', message: 'The weather forecast is temporarily unavailable. We’ll try again automatically.', action: null });
  // A refused key or a missing model is there until somebody changes it; anything else may have passed already.
  const refused = [401, 403, 404].includes(Number(health(app, 'anthropic')?.detail.httpStatus));
  if (downFor(app, 'anthropic', refused ? 0 : 24)) out.push({ id: 'ember', message: 'Ember can’t reach your AI provider.', action: { label: 'Ember AI', to: '/settings/ember-admin' } });
  return out;
}

/* ─────────────────────────────── Credits ─────────────────────────────── */

const CREDIT_USE: Record<ProviderCategory, string> = { weather: 'Weather', maps: 'Maps', geocoding: 'Place search', postcodes: 'Postcodes', holidays: 'Bank holidays', places: 'Places', events: 'Events', offers: 'Offers' };

function credits(app: FastifyInstance): SourceCredit[] {
  if (app.config.demo) return [];
  const seen = new Set<string>();
  return PROVIDERS.flatMap((p): SourceCredit[] => {
    // Bank holidays already fetched stay on the calendar when the look-up is switched off, and so does their credit.
    const kept = p.id === 'gov-uk-bank-holidays' && app.settings.get().country === 'GB' && !!app.services.holidays?.bankHolidaysKnownTo?.();
    if (!p.attribution || !(app.providers.permits(p.id) || kept)) return [];
    const credit = { use: CREDIT_USE[p.category], text: p.attribution.text, url: p.attribution.url, licence: p.attribution.licence ?? null };
    const key = `${credit.use}|${credit.text}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [credit];
  });
}

/* ─────────────────────────────── Routes ─────────────────────────────── */

const mod: HomewickModule = {
  name: 'integrations',
  migrations: [],
  register(app) {
    const admin = { config: { admin: true } } as const;
    const view = (req: FastifyRequest) => integrationsView(app, req.auth?.memberId ?? null);
    const log = (req: FastifyRequest, action: string, recordId: string, summary: string) => {
      try {
        app.services.activity?.record({ module: 'settings', action, recordType: 'integration', recordId, summary, url: '/settings/integrations', actor: req, adminOnly: true });
      } catch (err) {
        app.log.warn({ err }, 'could not write to the activity log');
      }
    };
    const changed = () => (['settings', 'discover', 'weather', 'holidays'] as const).forEach((topic) => app.bus.publish(topic));

    app.get('/api/integrations', admin, async (req): Promise<IntegrationsView> => view(req));

    // Credits are for everyone: licences ask for them to be shown. Only sources in use here, once each.
    app.get('/api/integrations/credits', async (): Promise<SourceCredit[]> => credits(app));

    app.patch<{ Params: { id: string } }>('/api/integrations/sources/:id', admin, async (req): Promise<IntegrationsView> => {
      const { on, addresses } = parse(sourcePatch, req.body ?? {});
      // Only what is on the page for this household: anything else does not exist here.
      const source = view(req).sources.find((s) => s.id === req.params.id);
      if (!source) throw notFound('No such source');
      const { sources: runner } = discoverHandle(app)!;

      if (addresses !== undefined) {
        if (source.kind !== 'addresses') throw badRequest('This source has no addresses to change');
        const lines = feedAddresses(addresses);
        const added = lines.filter((l) => !source.addresses.includes(l));
        if (added.length) {
          requirePlus(app, LOCAL_LISTINGS);
          if (!hostReaches(app.config, 'feeds')) throw badRequest('New addresses can’t be added here.');
          if (lines.length > MAX_ADDRESSES) throw badRequest(`${MAX_ADDRESSES} addresses at most`);
        }
        for (const line of added) {
          try {
            parsePublicUrl(line);
          } catch {
            throw badRequest('That address can’t be used. It should be a web address that anyone can open.');
          }
        }
        if (source.id === 'deal-feeds') app.settings.patch({ integrations: { dealFeeds: lines } });
        else {
          runner.setConfig('icsfeeds', lines);
          if (added.length) {
            // Asking for one is asking for it to be read, also where they were switched off before.
            app.providers.setEnabled('ics-feeds', true, req.auth?.memberId ?? null);
            runner.setEnabled('icsfeeds', true);
            runner.readNow('icsfeeds');
          }
        }
        // Never the address itself: it may hold a private token.
        log(req, 'source-addresses', source.id, `${added.length ? 'Added to' : 'Removed from'} ${source.name.toLowerCase()}`);
      }
      if (on !== undefined && on !== source.on && source.id !== 'deal-feeds') {
        if (on) requirePlus(app, LOCAL_LISTINGS);
        const known = SERVER_SOURCES.find((s) => s.id === source.id);
        const [provider, adapter]: [ProviderId, string] = known ? [known.provider, known.adapter] : source.id === 'nearby-places' ? ['osm-overpass', 'osm-places'] : ['ics-feeds', 'icsfeeds'];
        app.providers.setEnabled(provider, on, req.auth?.memberId ?? null);
        runner.setEnabled(adapter, on);
        // The household's own calendars are read at once. Every other source keeps its provider's interval and waiting time.
        if (on && adapter === 'icsfeeds') runner.readNow(adapter);
        log(req, on ? 'source-on' : 'source-off', source.id, `${source.name} switched ${on ? 'on' : 'off'}`);
      }
      changed();
      return view(req);
    });

    app.patch<{ Params: { id: string } }>('/api/integrations/lookups/:id', admin, async (req): Promise<IntegrationsView> => {
      const { on } = parse(lookupPatch, req.body);
      const choice = view(req).lookups.find((l) => l.id === req.params.id);
      if (!choice) throw notFound('No such choice');
      for (const provider of lookupProviders(app, choice.id)) app.providers.setEnabled(provider, on, req.auth?.memberId ?? null);
      log(req, on ? 'lookup-on' : 'lookup-off', choice.id, `${LOOKUP_NAMES[choice.id]} switched ${on ? 'on' : 'off'}`);
      changed();
      return view(req);
    });

    app.delete<{ Params: { id: string } }>('/api/integrations/saved-keys/:id', admin, async (req): Promise<IntegrationsView> => {
      const id = req.params.id as SavedKeyId;
      if (app.config.cloud || !app.settings.savedKeys().includes(id)) throw notFound('No such key');
      app.settings.patch({ integrations: Object.fromEntries(SERVICE_KEYS[id].map((field) => [field, ''])) });
      log(req, 'key-removed', id, `Removed the ${KEY_NAMES[id]} details saved in Homewick`);
      changed();
      app.bus.publish('feeds');
      return view(req);
    });
  },
};

export default mod;
