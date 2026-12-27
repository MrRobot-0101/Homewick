import type { FastifyInstance } from 'fastify';
import { hostReaches } from '../../core/reach.js';
import type { ClientCredentials } from './google.js';

/** The Google client this server signs people in with (GOOGLE_CLIENT_ID and _SECRET, or a pair saved by an earlier version). Null: none. */
export function googleClientOf(app: FastifyInstance): ClientCredentials | null {
  const { googleClientId, googleClientSecret } = app.settings.get().integrations;
  const clientId = (googleClientId ?? '').trim();
  const clientSecret = (googleClientSecret ?? '').trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Can a person here connect Google Calendar? Only where it is set up and offered. Somebody already connected always keeps it. */
export function googleOffered(app: FastifyInstance): boolean {
  if (!googleClientOf(app)) return false;
  if (hostReaches(app.config, 'google-calendar') || app.config.googleClientId) return true;
  return !!app.db.prepare('SELECT 1 FROM gcal_accounts LIMIT 1').get();
}
