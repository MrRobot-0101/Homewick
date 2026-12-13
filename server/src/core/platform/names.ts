import type { FastifyInstance } from 'fastify';
import type { Actor } from '../types.js';
import { actorOf } from './visibility.js';

/** "Kate", "The wall display" or "Homewick": who did something, for an activity summary. */
export function whoDid(app: FastifyInstance, actor: Actor | null | undefined): string {
  const { memberId, viaDisplay } = actorOf(actor);
  if (memberId) {
    const m = app.listMembers().find((x) => x.id === memberId);
    if (m) return m.name;
    return 'Someone';
  }
  return viaDisplay ? 'The wall display' : 'Homewick';
}
