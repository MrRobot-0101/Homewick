/**
 * Confirmations. A significant or hard-to-undo action Ember proposes (deleting an event, changing the
 * heating, logging spending…) is saved as pending and shown as a card. It runs only when the person
 * taps Confirm in the app: a fresh request from their own signed-in session, checked again against
 * their current permissions. Single use, and it expires. The model has no way to confirm anything.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AssistantAction, CalendarEvent, EmberPendingAction, ID, Role } from '@homewick/shared';
import { httpError, localDate, notFound } from '../../core/util.js';
import { policyFor, requireEmber, type EmberAccess } from './access.js';
import { memoryOn } from './memory.js';
import { oneLine } from './format.js';
import { describeAction } from './action-summary.js';
import type { AssistantState } from './state.js';
import { call, pinToolInput, runTool, toolBasis, type CardBasis, type ToolContext } from './tools.js';
import type { EmberConfig } from '@homewick/shared';

export const PENDING_MINUTES = 15;

function forwardHeaders(req: FastifyRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  if (typeof req.headers.cookie === 'string') headers.cookie = req.headers.cookie;
  if (typeof req.headers.authorization === 'string') headers.authorization = req.headers.authorization;
  return headers;
}

export function toolContextFor(app: FastifyInstance, state: AssistantState, req: FastifyRequest, who: { memberId: ID; role: Role; access: EmberAccess; config: EmberConfig }): ToolContext {
  const settings = app.settings.get();
  return {
    app,
    inject: state.inject,
    headers: forwardHeaders(req),
    memberId: who.memberId,
    role: who.role,
    tz: settings.timezone,
    timeFormat: settings.timeFormat,
    today: localDate(settings.timezone, state.now()),
    cache: new Map(),
    policy: { ...policyFor(who.access, who.config), memory: memoryOn(who.config, state.ember.personal(who.memberId), who.access.child) },
  };
}

/** Save an action for the person to confirm. Null, and nothing saved, when `allows` turns down the words on its card. */
export async function proposeAction(
  state: AssistantState,
  ctx: ToolContext,
  conversationId: ID | null,
  tool: string,
  asked: unknown,
  allows: (summary: string) => boolean,
): Promise<EmberPendingAction | null> {
  const input = await pinToolInput(tool, asked, ctx);
  const expiresAt = new Date(state.now().getTime() + PENDING_MINUTES * 60_000).toISOString();
  let eventTitle: string | undefined;
  let recurring = false;
  const eventId = (input as { eventId?: string } | null)?.eventId;
  if ((tool === 'update_event' || tool === 'delete_event') && eventId) {
    const current = await call<CalendarEvent>(ctx, 'GET', `/api/events/${encodeURIComponent(eventId)}`);
    if (current.ok && current.data) {
      eventTitle = current.data.title;
      recurring = Boolean(current.data.rrule);
    }
  }
  const summary = describeAction(tool, input, { tz: ctx.tz, timeFormat: ctx.timeFormat, today: ctx.today, eventTitle, recurring });
  if (!allows(summary)) return null;
  // Kept beside the input under a name no tool takes, so it only ever comes from here.
  const basis = await toolBasis(tool, input, ctx);
  const stored = basis ? { ...(input as object), _basis: basis } : input;
  const row = state.ember.addPending({ memberId: ctx.memberId, conversationId, tool, input: stored, summary, expiresAt });
  return { id: row.id, summary: row.summary, tool: row.tool, expiresAt: row.expiresAt };
}

export async function confirmPending(app: FastifyInstance, state: AssistantState, req: FastifyRequest, id: string): Promise<{ ok: boolean; message: string; actions: AssistantAction[] }> {
  const who = requireEmber(app, state.ember, req);
  const row = state.ember.pending(id, who.memberId);
  if (!row) throw notFound('Nothing waiting to confirm');
  if (row.expiresAt <= state.now().toISOString()) {
    state.ember.finishPending(id, who.memberId, 'expired');
    throw httpError(410, 'expired', 'That has expired. Ask Ember again if you still want it.');
  }
  // Claimed before running, so a double tap or a replayed request can never run it twice.
  if (!state.ember.finishPending(id, who.memberId, 'done')) throw httpError(409, 'already_done', 'That has already been confirmed or cancelled.');

  const { _basis: basis, ...given } = (row.input ?? {}) as { _basis?: CardBasis };
  const ctx = { ...toolContextFor(app, state, req, who), confirmed: true, basis };
  const input = row.tool === 'delete_event' ? { ...given, confirmed: true } : given;
  const outcome = await runTool(row.tool, input, ctx);
  let message: string;
  if (outcome.isError) {
    let error = 'That did not work.';
    try {
      error = (JSON.parse(outcome.content) as { error?: string }).error ?? error;
    } catch {
      /* keep the plain message */
    }
    message = `That didn't work: ${error}`;
  } else {
    // Report actual outcomes, not the proposed arguments (including for old pending cards).
    const labels = outcome.actions.map((a) => a.label);
    if (row.tool === 'update_event') {
      let title: string | undefined;
      try { title = (JSON.parse(outcome.content) as { event?: { title?: string } }).event?.title; } catch { /* use the generic result */ }
      message = title ? `Updated ${oneLine(title, 200)} in your calendar.` : 'Your calendar has been updated.';
    } else if (['control_lights', 'run_scene', 'set_heating', 'plan_meals'].includes(row.tool)) {
      // These operations can be partial or awaiting a device, so do not claim every requested change succeeded.
      message = labels.length ? labels.join('. ') + '.' : 'Request processed. Check the relevant section for the result.';
    } else {
      message = labels.length ? labels.join('. ') + '.' : row.tool === 'remember' ? 'Saved to memory.' : 'All done.';
    }
  }
  if (row.conversationId && state.store.getConversation(row.conversationId, who.memberId)) {
    // The message can repeat titles and names from household records: it goes back to a model as data.
    const stored = state.store.addMessage(row.conversationId, 'assistant', message, outcome.actions, true);
    // Left out of later requests once the tool behind it is switched off.
    state.store.setDrew(stored.id, { tools: [row.tool], diet: [] });
    state.store.touchConversation(row.conversationId, oneLine(message, 120));
  }
  state.ember.log('action', null, `${outcome.isError ? 'Confirmed action failed' : 'Confirmed action'}: ${row.tool}`);
  app.bus.publish('assistant');
  return { ok: !outcome.isError, message, actions: outcome.actions };
}
