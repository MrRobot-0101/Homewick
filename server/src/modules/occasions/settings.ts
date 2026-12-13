/**
 * The occasions area's own settings, kept in its own table (`occasions_settings`, key/value).
 *
 * `childPriceLimit`: the most a child may put as the price of one of their own present ideas. It is a
 * planning limit for ideas, not permission to spend anything; a grown-up can change it.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { OccasionsSettings } from '@homewick/shared';
import { parse } from '../../core/util.js';
import { nameOf } from './notes.js';
import { activity } from './platform.js';
import { memberViewer } from './state.js';

export const DEFAULT_CHILD_PRICE_LIMIT = 500;
const MAX_CHILD_PRICE_LIMIT = 10_000;

const patchSchema = z.object({
  childPriceLimit: z.number().int('a whole number of pounds').min(0, 'cannot be negative').max(MAX_CHILD_PRICE_LIMIT, `up to £${MAX_CHILD_PRICE_LIMIT.toLocaleString('en-GB')}`),
}).partial();

export interface SettingsStore {
  get(): OccasionsSettings;
}

export function createSettings(app: FastifyInstance): SettingsStore {
  const read = app.db.prepare('SELECT value FROM occasions_settings WHERE key = ?');
  const write = app.db.prepare('INSERT INTO occasions_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  function get(): OccasionsSettings {
    const raw = (read.get('childPriceLimit') as { value: string } | undefined)?.value;
    const n = raw === undefined ? NaN : Number(raw);
    return { childPriceLimit: Number.isInteger(n) && n >= 0 && n <= MAX_CHILD_PRICE_LIMIT ? n : DEFAULT_CHILD_PRICE_LIMIT };
  }

  app.get('/api/occasions/settings', async (req): Promise<OccasionsSettings> => {
    memberViewer(req);
    return get();
  });

  app.put('/api/occasions/settings', { config: { adult: true } }, async (req): Promise<OccasionsSettings> => {
    const viewer = memberViewer(req);
    const input = parse(patchSchema, req.body ?? {});
    const before = get();
    if (input.childPriceLimit !== undefined && input.childPriceLimit !== before.childPriceLimit) {
      write.run('childPriceLimit', String(input.childPriceLimit));
      activity(app, {
        action: 'updated',
        recordType: 'occasions.settings',
        recordId: null,
        summary: `${nameOf(app, viewer.memberId)} changed the children’s price limit for present ideas`,
        changes: [{ field: 'Children’s price limit', from: `£${before.childPriceLimit}`, to: `£${input.childPriceLimit}` }],
        url: '/occasions/gifts',
        actor: req,
        adultOnly: true,
      });
      app.bus.publish('occasions');
    }
    return get();
  });

  return { get };
}
