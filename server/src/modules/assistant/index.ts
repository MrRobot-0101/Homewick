/**
 * The assistant module — "Ember", the family's helper.
 *
 *   model.ts     the Claude API client seam, request shape, model constant
 *   prompt.ts    Ember's system prompt (stable persona + per-turn household context)
 *   tools.ts     the tools Ember can call, each a wrapper over Homewick's own routes, and
 *                toolsFor(): the list offered to one person (switched-off areas and grown-ups' tools left out)
 *   tools-household.ts  the tools for meals, pets, trips, occasions, home, money, vehicles, smart home
 *   chat.ts      POST /api/assistant/chat: the streamed agentic turn
 *   briefing.ts  facts → rules-based or AI-written briefings
 *   jobs.ts      scheduled briefings and proactive nudges, as a function of the clock
 *   store.ts     SQLite persistence
 */
import { z } from 'zod';
import type { AssistantPrefs, AssistantStatus, Briefing, Conversation, ConversationWithMessages, EmberPendingAction, ID, Role } from '@homewick/shared';
import { accessFor, emberAllowedFor, requireEmber } from './access.js';
import { confirmPending } from './confirm.js';
import type { FastifyRequest } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { forbidden, httpError, localDate, notFound, parse } from '../../core/util.js';
import { BRIEFING_AREAS, discoverLineKey, generateBriefing } from './briefing.js';
import { handleChat } from './chat.js';
import { runTick } from './jobs.js';
import { simulatedClientFactory } from './demo.js';
import { ASSISTANT_NAME } from './prompt.js';
import { route } from './routing.js';
import { assistantState, initState } from './state.js';
import { assistantMigrations, createStore } from './store.js';
import { emberMigrations } from './ember-store.js';
import { registerEmberAdmin } from './ember-admin.js';
import { registerEmberMember } from './ember-member.js';
import { registerDietaryConsent } from './dietary-consent.js';
import { upgradeEmber } from './upgrade.js';
import { registerSafeguarding, safeguardingMigrations } from './safeguarding.js';
import { entitled } from '../../core/licensing/index.js';
import { hasConsent } from './consent.js';

export { assistantState } from './state.js';
export { runTick } from './jobs.js';
export { DEFAULT_MODEL } from './model.js';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 07:15');

const prefsSchema = z
  .object({
    morningBriefing: z.boolean(),
    morningTime: HHMM,
    eveningBriefing: z.boolean(),
    eveningTime: HHMM,
    weeklyPreview: z.boolean(),
    proactiveNudges: z.boolean(),
  })
  .partial()
  .strict();

const generateSchema = z.object({
  kind: z.enum(['morning', 'evening', 'weekly']),
  scope: z.enum(['me', 'household']).optional(),
});

const scopeSchema = z.object({ scope: z.enum(['me', 'household']).optional() });

/** The signed-in family member, or a 403 for wall displays (which have no member). */
function memberOf(req: FastifyRequest): ID {
  const auth = req.auth;
  if (!auth || auth.role === 'display' || !auth.memberId) throw forbidden('Ember keeps this for family members — open Homewick on a phone');
  return auth.memberId;
}

const stripLocalDate = (b: Briefing & { localDate?: string }): Briefing => ({
  id: b.id,
  kind: b.kind,
  memberId: b.memberId,
  text: b.text,
  headline: b.headline,
  generatedBy: b.generatedBy,
  createdAt: b.createdAt,
});

const mod: HomewickModule = {
  name: 'assistant',
  migrations: [...assistantMigrations, ...emberMigrations, ...safeguardingMigrations],
  register(app) {
    const store = createStore(app.db);
    const state = initState(app, store);
    // Demo server: Ember's replies are simulated here, whatever key is saved (./demo.ts).
    if (app.config.demo) state.llmFactory = simulatedClientFactory(app);
    upgradeEmber(app, state.ember);
    state.budget.releaseStale();
    registerEmberAdmin(app, state);
    registerSafeguarding(app, state);
    registerEmberMember(app, state);
    registerDietaryConsent(app, state);

    app.get('/api/assistant/status', async (req): Promise<AssistantStatus> => {
      upgradeEmber(app, state.ember);
      const config = state.ember.config();
      const auth = req.auth;
      const memberId = auth?.memberId ?? null;
      const role = memberId ? ((app.getMember(memberId)?.role ?? auth?.role) as Role) : null;
      const access = memberId && role ? accessFor(state.ember, config, memberId, role) : null;
      const available = Boolean(access?.allowed);
      const allowCloud = config.privacy.allowCloud && !access?.localOnly && !(memberId && state.ember.personal(memberId).localOnly);
      // Every model a message may be sent to: routing picks by what is asked, so both the everyday and the advanced one.
      const calls = available ? ['', 'plan'].flatMap((message) => route(state.providers, config, message, allowCloud).calls) : [];
      const check = config.safeguarding.providerModeration && config.safeguarding.moderationProviderId ? state.ember.provider(config.safeguarding.moderationProviderId) : null;
      const cloud = calls.find((c) => c.row.location === 'cloud')?.row ?? (calls.length && allowCloud && check?.enabled && check.location === 'cloud' ? check : null);
      const name = (memberId && state.ember.personal(memberId).displayName) || ASSISTANT_NAME;
      const chat = calls.length > 0 && entitled(app, 'ember.aiChat');
      return {
        available,
        chat,
        enabled: available && chat,
        name,
        child: role === 'child',
        cloudProvider: cloud?.label ?? null,
        ...(memberId && !allowCloud ? { localOnly: true } : {}),
        ...(access?.reason ? { reason: access.reason } : !memberId ? { reason: 'Ember is for family members.' } : {}),
        // No admin has agreed to the privacy note yet: no model is used (built-in answers still work).
        ...(available && !hasConsent(state.ember) ? { consentNeeded: true } : {}),
        ...(app.config.demo ? { simulated: true } : {}),
        // Homewick Cloud: whether the household's allowance is used up. Never waits for the gateway.
        ...(state.cloud && available ? { cloud: state.cloud.status() } : {}),
      };
    });

    /** Grown-up-confirmed actions: the model can propose them, only the person can say yes. */
    app.get('/api/assistant/pending', async (req): Promise<EmberPendingAction[]> => {
      const { memberId } = requireEmber(app, state.ember, req);
      return state.ember.openPending(memberId, state.now().toISOString());
    });
    app.post<{ Params: { id: string } }>('/api/assistant/pending/:id/confirm', async (req) => confirmPending(app, state, req, req.params.id));
    app.post<{ Params: { id: string } }>('/api/assistant/pending/:id/cancel', async (req) => {
      const { memberId } = requireEmber(app, state.ember, req);
      if (!state.ember.finishPending(req.params.id, memberId, 'cancelled')) throw notFound('Nothing waiting to confirm');
      return { ok: true };
    });

    app.post('/api/assistant/chat', (req, reply) => handleChat(app, state, req, reply));

    app.get('/api/assistant/conversations', async (req): Promise<Conversation[]> => store.listConversations(requireEmber(app, state.ember, req).memberId));

    app.get<{ Params: { id: string } }>('/api/assistant/conversations/:id', async (req): Promise<ConversationWithMessages> => {
      const conversation = store.getConversation(req.params.id, requireEmber(app, state.ember, req).memberId);
      if (!conversation) throw notFound('No such conversation');
      return { ...conversation, messages: store.messages(conversation.id) };
    });

    app.delete<{ Params: { id: string } }>('/api/assistant/conversations/:id', async (req) => {
      const memberId = memberOf(req);
      // A child's chat leaves their history but stays readable by admins until the retention period (safeguarding).
      const child = app.getMember(memberId)?.role === 'child';
      if (!store.deleteConversation(req.params.id, memberId, child)) throw notFound('No such conversation');
      app.bus.publish('assistant');
      return { ok: true };
    });

    app.get('/api/assistant/prefs', async (req): Promise<AssistantPrefs> => store.getPrefs(requireEmber(app, state.ember, req).memberId));

    app.put('/api/assistant/prefs', async (req): Promise<AssistantPrefs> => {
      const { memberId } = requireEmber(app, state.ember, req);
      const patch = parse(prefsSchema, req.body ?? {});
      const next = store.setPrefs(memberId, { ...store.getPrefs(memberId), ...patch });
      app.bus.publish('assistant');
      return next;
    });

    app.get('/api/assistant/briefing', async (req): Promise<Briefing | null> => {
      const { scope } = parse(scopeSchema, req.query ?? {});
      const memberId = req.auth?.memberId ?? null;
      if (!state.ember.config().enabled) return null;
      // A person needs Ember for either briefing. A wall display has no member.
      if (memberId && !emberAllowedFor(app, state.ember, memberId)) return null;
      if (scope !== 'household' && memberId) {
        const mine = store.latestBriefing(memberId);
        return mine ? stripLocalDate(mine) : null;
      }
      // The wall display shows this all day, so never hand it yesterday's news, or "nothing in the calendar"
      // once something has been added: when the latest household briefing is from another day (or missing),
      // or the calendar or the bins have changed since it was written, write a fresh rules-based one on the spot.
      const now = state.now();
      const today = localDate(app.settings.get().timezone, now);
      const latest = store.latestBriefing(null);
      // A display that may not see the chores or lists in the briefing never gets the shared one: its own is made without them.
      const areas = req.auth?.role === 'display' ? (req.homewickDisplay?.config.areas ?? null) : null;
      let displayAreas = areas && BRIEFING_AREAS.every((area) => areas.includes(area)) ? null : areas;
      // Nor does one that may not show Discover get a shared briefing with a line from it.
      const noDiscover = areas !== null && !areas.includes('discover');
      if (!displayAreas && latest && latest.localDate === today && state.householdBriefingVersion >= state.eventsVersion) {
        if (!noDiscover || !state.ember.cacheGet(discoverLineKey(latest.id), now.toISOString())) return stripLocalDate(latest);
      }
      if (noDiscover) displayAreas = areas;
      return generateBriefing(app, state, { kind: 'morning', memberId: null, now, allowAi: false, ...(displayAreas ? { displayAreas } : {}) });
    });

    app.post('/api/assistant/briefing/generate', async (req): Promise<Briefing> => {
      const { memberId, role, access } = requireEmber(app, state.ember, req);
      const body = parse(generateSchema, req.body ?? {});
      // The household briefing is what the wall display shows: grown-ups only.
      if (body.scope === 'household' && role === 'child') throw forbidden('Only a grown-up can rewrite the household briefing');
      const limit = state.generateLimiter.take(memberId, state.now().getTime());
      if (!limit.ok) throw httpError(429, 'rate_limited', 'Ember has written a lot of briefings just now — try again in a few minutes.');
      return generateBriefing(app, state, {
        kind: body.kind,
        memberId: body.scope === 'household' ? null : memberId,
        now: state.now(),
        // "Only local AI" holds for the household briefing too: the model is only asked when this person allows cloud models.
        // Nor is it asked for someone with no AI messages a day.
        allowAi: !access.localOnly && !state.ember.personal(memberId).localOnly && (access.dailyMessages ?? state.ember.config().limits.memberDailyMessages) > 0,
      });
    });

    app.services.assistant = {
      latestBriefing(memberId) {
        if (!state.ember.config().enabled) return null;
        if (memberId && !emberAllowedFor(app, state.ember, memberId)) return null;
        const latest = store.latestBriefing(memberId);
        return latest ? stripLocalDate(latest) : null;
      },
    };

    // A calendar change (here, from a feed or from Google), or one to the bins, which it says to put out until someone
    // has, makes the wall display's briefing stale: count it, and
    // tell screens showing it to ask again (the request above then rewrites it).
    const publish = app.bus.publish.bind(app.bus);
    app.bus.publish = (topic) => {
      publish(topic);
      if (topic === 'events' || topic === 'bins') {
        state.eventsVersion += 1;
        publish('assistant');
      }
    };

    app.scheduler.every('assistant-tick', 60_000, () => runTick(app, assistantState(app), state.now()), { runAtStart: true });
  },
};

export default mod;
