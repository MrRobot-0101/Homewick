/**
 * Sharing allergies and diets with Ember: each grown-up's own yes (UK GDPR Article 9(2)(a), explicit consent).
 *
 * Allergies tied to a person are health information (and some diets say something about health or beliefs).
 * Ember's meal tools send them only for the people who have a current yes (consent.ts → dietarySharers), and never
 * in the system prompt.
 *
 *  - A grown-up (admin or adult) agrees for themselves only. Nobody can agree for another grown-up, an admin
 *    included. It is off until they switch it on.
 *  - Children's are never shared, for launch: nobody can agree for a child, and any record for a child is ignored,
 *    until how a parent's or guardian's authority is checked has been signed off by a solicitor.
 *  - The person can stop it at any time, from Meals → Who eats what or Ember's own settings. It applies from the
 *    next request.
 *  - The household gate (Settings → Ember AI → "Let people share their allergies and diets") can switch it off for
 *    everyone; it never switches it on for anyone.
 *
 *   GET    /api/assistant/dietary-sharing             → EmberDietaryState
 *   POST   /api/assistant/dietary-sharing/:memberId   (EmberDietaryConsentInput; the asker's own id) → EmberDietaryState
 *   DELETE /api/assistant/dietary-sharing/:memberId   (the asker's own id) → EmberDietaryState
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { EMBER_DIETARY_CONSENT_VERSION, type EmberDietaryConsent, type EmberDietaryPerson, type EmberDietaryState, type Member } from '@homewick/shared';
import { forbidden, httpError, notFound, nowIso, parse } from '../../core/util.js';
import { dietaryConsentCounts, dietarySharers, hasConsent, hostingOf } from './consent.js';
import type { AssistantState } from './state.js';

const grownUp = (m: Pick<Member, 'role'>): boolean => m.role === 'admin' || m.role === 'adult';

/** The family member asking (not a wall display). */
function asker(app: FastifyInstance, req: FastifyRequest): Member {
  const auth = req.auth;
  const me = auth && auth.role !== 'display' && auth.memberId ? app.getMember(auth.memberId) : null;
  if (!me) throw forbidden('This is kept for family members — open Homewick on a phone');
  return me;
}

/** May `me` agree for `who`? Only a grown-up, for themselves. */
export const mayGive = (me: Member, who: Member): boolean => who.id === me.id && grownUp(me);
/** May `me` stop it for `who`? Only for themselves. */
export const mayWithdraw = (me: Member, who: Member): boolean => who.id === me.id;

const giveSchema = z.object({ version: z.string().max(40), accept: z.literal(true) }).strict();

export function registerDietaryConsent(app: FastifyInstance, state: AssistantState): void {
  const ember = state.ember;

  const view = (me: Member): EmberDietaryState => {
    const records = ember.dietaryConsents();
    const sharing = dietarySharers(app, ember);
    // Everyone sees themselves and the children (never shared); admins also see whether each grown-up shares, not their record.
    const visible = app.listMembers().filter((m) => m.id === me.id || m.role === 'child' || me.role === 'admin');
    const people: EmberDietaryPerson[] = visible.map((m) => ({
      memberId: m.id,
      name: m.name,
      role: m.role,
      sharing: sharing.has(m.id),
      record: m.id === me.id ? (records[m.id] ?? null) : null,
      canGive: mayGive(me, m),
      canWithdraw: mayWithdraw(me, m),
    }));
    return { allowed: ember.config().privacy.dietaryOptIn, emberAgreed: hasConsent(ember), version: EMBER_DIETARY_CONSENT_VERSION, hosting: hostingOf(app), people };
  };

  const target = (id: string): Member => {
    const who = app.getMember(id);
    if (!who) throw notFound('No such family member');
    return who;
  };

  app.get('/api/assistant/dietary-sharing', async (req): Promise<EmberDietaryState> => view(asker(app, req)));

  app.post<{ Params: { memberId: string } }>('/api/assistant/dietary-sharing/:memberId', async (req): Promise<EmberDietaryState> => {
    const me = asker(app, req);
    const who = target(req.params.memberId);
    // Children's allergies and diets are never shared with Ember, by anyone (for launch: see the top of this file).
    if (who.role === 'child') throw forbidden('Children’s allergies and diets are not shared with Ember.');
    if (!mayGive(me, who)) throw forbidden(`Only ${who.name} can agree to share their own allergies and diets.`);
    const input = parse(giveSchema, req.body ?? {});
    if (input.version !== EMBER_DIETARY_CONSENT_VERSION) throw httpError(409, 'consent_outdated', 'This has changed. Read it again, then agree.');
    if (!hasConsent(ember)) throw httpError(409, 'consent_required', 'An admin needs to read and agree to Ember’s privacy note first.');
    if (!ember.config().privacy.dietaryOptIn) throw httpError(409, 'dietary_off', 'An admin has switched off sharing allergies and diets with Ember for this household.');
    const record: EmberDietaryConsent = {
      memberId: who.id,
      basis: 'self',
      givenBy: me.id,
      givenByName: me.name,
      version: EMBER_DIETARY_CONSENT_VERSION,
      hosting: hostingOf(app),
      at: nowIso(),
      withdrawnAt: null,
      withdrawnBy: null,
      withdrawnByName: null,
    };
    ember.saveDietaryConsent(record);
    ember.log('settings', me.id, `${me.name} agreed to share their own allergies and diets with Ember (version ${record.version})`);
    app.bus.publish('assistant');
    return view(me);
  });

  app.delete<{ Params: { memberId: string } }>('/api/assistant/dietary-sharing/:memberId', async (req): Promise<EmberDietaryState> => {
    const me = asker(app, req);
    const who = target(req.params.memberId);
    if (!mayWithdraw(me, who)) throw forbidden(`Only ${who.name} can change this for themselves.`);
    const current: EmberDietaryConsent | undefined = ember.dietaryConsents()[who.id];
    if (current && !current.withdrawnAt) {
      const counted = dietaryConsentCounts(app, who, current);
      ember.saveDietaryConsent({ ...current, withdrawnAt: nowIso(), withdrawnBy: me.id, withdrawnByName: me.name });
      ember.log('settings', me.id, `${me.name} stopped sharing their allergies and diets with Ember`);
      if (counted) app.bus.publish('assistant');
    }
    return view(me);
  });
}
