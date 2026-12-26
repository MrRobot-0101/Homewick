/**
 * Each person's own Ember settings (name, reply length and style, memory, local only) and what Ember
 * remembers for them. Personal memories are only ever visible to their owner, never to admins.
 * People can always see and delete their memories, even when Ember or memory is switched off.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EmberMemory, EmberMemoryState, EmberPersonal, ID, Role } from '@homewick/shared';
import { badRequest, forbidden, notFound, parse } from '../../core/util.js';
import { requireEmber } from './access.js';
import { DEFAULT_PERSONAL } from './ember-store.js';
import { MAX_HOUSEHOLD_MEMORIES, MAX_PERSONAL_MEMORIES, MEMORY_MAX_CHARS, memoryOn, memoryProblem } from './memory.js';
import { checkInput } from './safety/index.js';
import type { AssistantState } from './state.js';

function member(app: FastifyInstance, req: FastifyRequest): { memberId: ID; role: Role } {
  const auth = req.auth;
  if (!auth || auth.role === 'display' || !auth.memberId) throw forbidden('Ember keeps this for family members — open Homewick on a phone');
  return { memberId: auth.memberId, role: (app.getMember(auth.memberId)?.role ?? auth.role) as Role };
}

const personalSchema = z
  .object({
    displayName: z.string().trim().min(1).max(24).regex(/^[\p{L}\p{N}' -]+$/u, 'Use letters, numbers and spaces'),
    length: z.enum(['short', 'normal', 'detailed']),
    style: z.enum(['friendly', 'concise']),
    memory: z.boolean(),
    localOnly: z.boolean(),
  })
  .strict();

const memorySchema = z.object({ text: z.string().max(MEMORY_MAX_CHARS * 2), scope: z.enum(['personal', 'household']) }).strict();

export function registerEmberMember(app: FastifyInstance, state: AssistantState): void {
  const ember = state.ember;

  app.get('/api/assistant/personal', async (req): Promise<EmberPersonal> => ember.personal(requireEmber(app, ember, req).memberId));

  app.put('/api/assistant/personal', async (req): Promise<EmberPersonal> => {
    const who = requireEmber(app, ember, req);
    // A page sends only what it changed; the rest stays as it is.
    const input: EmberPersonal = { ...ember.personal(who.memberId), ...parse(personalSchema.partial(), req.body ?? {}) };
    if (checkInput(input.displayName, { child: who.access.child, safety: ember.safety(), rules: ember.rules() }).outcome !== 'allow') throw badRequest('Choose a different name.');
    // Children keep the name Ember and have no memory.
    const next: EmberPersonal = who.access.child ? { ...input, displayName: DEFAULT_PERSONAL.displayName, memory: false } : input;
    return ember.setPersonal(who.memberId, next);
  });

  const visible = (memberId: ID, role: Role): EmberMemory[] => (role === 'child' ? [] : ember.memories({ memberId, includeHousehold: true }));

  /** May this person change or delete this memory? Owners for personal notes; grown-ups for household ones. */
  const owned = (id: string, memberId: ID, role: Role): EmberMemory => {
    const m = ember.memory(id);
    if (!m || role === 'child' || (m.scope === 'personal' && m.memberId !== memberId)) throw notFound('No such memory');
    return m;
  };

  app.get('/api/assistant/memory', async (req): Promise<EmberMemoryState> => {
    const { memberId, role } = member(app, req);
    const all = visible(memberId, role);
    const config = ember.config();
    return {
      householdOn: config.privacy.memory,
      personalOn: memoryOn(config, ember.personal(memberId), role === 'child'),
      personal: all.filter((m) => m.scope === 'personal'),
      household: all.filter((m) => m.scope === 'household'),
    };
  });

  app.post('/api/assistant/memory', async (req): Promise<EmberMemory> => {
    const who = requireEmber(app, ember, req);
    if (who.access.child) throw forbidden('Ember does not keep memories for children.');
    if (!memoryOn(who.config, ember.personal(who.memberId), false)) throw forbidden('Memory is switched off.');
    const input = parse(memorySchema, req.body ?? {});
    const problem = memoryProblem(input.text, { safety: ember.safety(), rules: ember.rules() });
    if (problem) throw badRequest(problem);
    const same = visible(who.memberId, who.role).filter((m) => m.scope === input.scope);
    if (same.length >= (input.scope === 'household' ? MAX_HOUSEHOLD_MEMORIES : MAX_PERSONAL_MEMORIES)) throw badRequest('That is as many as Ember keeps. Remove some first.');
    return ember.addMemory(input.scope, input.scope === 'personal' ? who.memberId : null, input.text.trim(), who.memberId);
  });

  app.put<{ Params: { id: string } }>('/api/assistant/memory/:id', async (req): Promise<EmberMemory> => {
    // Rewording a note is writing one, so it needs Ember and memory switched on. Seeing and deleting do not.
    const who = requireEmber(app, ember, req);
    const m = owned(req.params.id, who.memberId, who.role);
    if (!memoryOn(who.config, ember.personal(who.memberId), who.access.child)) throw forbidden('Memory is switched off.');
    const { text } = parse(z.object({ text: z.string().max(MEMORY_MAX_CHARS * 2) }).strict(), req.body ?? {});
    const problem = memoryProblem(text, { safety: ember.safety(), rules: ember.rules() });
    if (problem) throw badRequest(problem);
    ember.updateMemory(m.id, text.trim());
    return ember.memory(m.id)!;
  });

  app.delete<{ Params: { id: string } }>('/api/assistant/memory/:id', async (req) => {
    const { memberId, role } = member(app, req);
    ember.deleteMemory(owned(req.params.id, memberId, role).id);
    return { ok: true };
  });

  /** Forget everything Ember remembers just for me. */
  app.delete('/api/assistant/memory', async (req) => {
    const { memberId } = member(app, req);
    return { ok: true, removed: ember.clearPersonalMemory(memberId) };
  });
}
