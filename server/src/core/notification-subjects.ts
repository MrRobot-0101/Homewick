import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, NotificationActionId, Topic } from '@homewick/shared';

/**
 * What notifications are about.
 *
 * A notification can name the thing it is about: a chore on a day, a pet's meal, a job on a list. The area that owns
 * the thing registers a handler here, and the notifications module then asks that handler, never the notification's
 * words or anything a phone sends, two questions:
 *
 *  - Is it still waiting for this person? Asked again whenever the area says something changed, so however the thing
 *    was dealt with (ticked in the app, by someone else, on the wall display, deleted, moved, handed over) the
 *    notification goes.
 *  - Do this for me, please. A button on a notification runs the area's own code with the person's own request, so
 *    every rule that applies in the app applies here too.
 */
export interface NotificationAbout {
  /** Which handler looks after it, e.g. "chore". */
  type: string;
  id: string;
  /** The local day it belongs to, when the same thing comes round again. YYYY-MM-DD, or an occurrence's start. */
  date?: string;
  /** Which one that day: a time, or a person's turn. */
  slot?: string;
}

export type SubjectState =
  | { open: true; /** What `memberId` may do about it with one tap. Leave out for nothing. */ actions?: NotificationActionId[] }
  | { open: false; how: 'done' | 'gone' | 'expired'; /** Who did it, if known. */ by?: ID | null };

export interface SubjectHandler {
  /** Topics after which it may have changed. */
  topics: readonly Topic[];
  /**
   * Only reads. Say `open: true` when unsure: a notification that lingers is a nuisance, one that vanishes while the
   * thing still needs doing is a missed dose. Throwing counts as unsure. `cache` lasts for one round of questions.
   */
  state(about: NotificationAbout, memberId: ID, cache: Map<string, unknown>): SubjectState;
  /**
   * Do it, as the person making `req`, through the same code and rules as the app's own button. Throw an HttpError when it
   * cannot be done. Never read `req.body`: what to act on is `about`, which the server wrote down itself.
   */
  act?(req: FastifyRequest, about: NotificationAbout, action: NotificationActionId): unknown;
}

const registries = new WeakMap<FastifyInstance, Map<string, SubjectHandler>>();

function registry(app: FastifyInstance): Map<string, SubjectHandler> {
  let map = registries.get(app);
  if (!map) registries.set(app, (map = new Map()));
  return map;
}

/** Look after notifications about things of this type. Call from a module's `register`. */
export function handleSubject(app: FastifyInstance, type: string, handler: SubjectHandler): void {
  if (registry(app).has(type)) throw new Error(`notification subject "${type}" already has a handler`);
  registry(app).set(type, handler);
}

export const subjectHandler = (app: FastifyInstance, type: string): SubjectHandler | undefined => registry(app).get(type);

/** Every type that may have changed when `topic` is announced. */
export function typesForTopic(app: FastifyInstance, topic: Topic): string[] {
  return [...registry(app)].filter(([, h]) => h.topics.includes(topic)).map(([type]) => type);
}
