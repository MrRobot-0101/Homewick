/**
 * Ember's memory tools: remember a short note (only after the person confirms it in the app) and
 * forget one. Grown-ups only; never anything sensitive (memory.ts checks every note).
 */
import { ToolError, norm, registerTools, type ToolContext, type ToolDef } from './tools.js';
import { MAX_HOUSEHOLD_MEMORIES, MAX_PERSONAL_MEMORIES, MEMORY_MAX_CHARS, memoryOn, memoryProblem } from './memory.js';
import { assistantState } from './state.js';

function memoryStore(ctx: ToolContext) {
  if (ctx.role === 'child') throw new ToolError('Ember does not keep memories for children.');
  const ember = assistantState(ctx.app).ember;
  if (!memoryOn(ember.config(), ember.personal(ctx.memberId), false)) throw new ToolError('Memory is switched off, so Ember cannot remember or forget things. It can be switched on in Settings → Ember.');
  return ember;
}

export const MEMORY_TOOLS: ToolDef[] = [
  {
    name: 'remember',
    label: 'Remembering…',
    description:
      'Keep a short note for later, only when the person asks you to remember something. "me" keeps it just for them; "household" shares it with the grown-ups. Never for health details, passwords, PINs, bank or card numbers, ID numbers or addresses: those are refused. The person confirms it in the app before it is kept.',
    schema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'The note, short and in plain words, e.g. "Sam prefers the 7am train".', minLength: 1, maxLength: MEMORY_MAX_CHARS },
        for: { type: 'string', enum: ['me', 'household'], description: 'Who it is for.' },
      },
      required: ['note', 'for'],
      additionalProperties: false,
    },
    precheck(input: { note: string }, ctx) {
      const ember = memoryStore(ctx);
      return memoryProblem(input.note, { safety: ember.safety(), rules: ember.rules() });
    },
    async run(input: { note: string; for: 'me' | 'household' }, ctx) {
      const ember = memoryStore(ctx);
      const problem = memoryProblem(input.note, { safety: ember.safety(), rules: ember.rules() });
      if (problem) throw new ToolError(problem);
      const scope = input.for === 'household' ? 'household' : 'personal';
      const existing = ember.memories({ memberId: ctx.memberId, includeHousehold: true }).filter((m) => m.scope === scope);
      if (existing.length >= (scope === 'household' ? MAX_HOUSEHOLD_MEMORIES : MAX_PERSONAL_MEMORIES)) throw new ToolError('Ember is remembering as much as it can. Remove some in Settings → Ember first.');
      if (existing.some((m) => norm(m.text) === norm(input.note))) return { data: { ok: true, note: 'Already remembered.' } };
      ember.addMemory(scope, scope === 'personal' ? ctx.memberId : null, input.note.trim(), ctx.memberId);
      return { data: { ok: true, remembered: input.note.trim(), for: input.for } };
    },
  },
  {
    name: 'forget',
    label: 'Forgetting…',
    description: 'Forget a note you were asked to remember, when the person asks or says it is wrong. Give the note as written in your notes, or words from it.',
    schema: {
      type: 'object',
      properties: { note: { type: 'string', description: 'The note, or words from it.', minLength: 2, maxLength: MEMORY_MAX_CHARS } },
      required: ['note'],
      additionalProperties: false,
    },
    async run(input: { note: string }, ctx) {
      const ember = memoryStore(ctx);
      const want = norm(input.note);
      const visible = ember.memories({ memberId: ctx.memberId, includeHousehold: true });
      const exact = visible.filter((m) => norm(m.text) === want);
      const matches = exact.length ? exact : visible.filter((m) => norm(m.text).includes(want));
      if (!matches.length) throw new ToolError('There is no note like that.');
      if (matches.length > 1) throw new ToolError(`That matches ${matches.length} notes; say which one.`);
      ember.deleteMemory(matches[0].id);
      return { data: { ok: true, forgot: matches[0].text } };
    },
  },
];

registerTools(MEMORY_TOOLS);
