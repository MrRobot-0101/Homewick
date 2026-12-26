/**
 * Files can only hang off a record that exists. Without a guard, a grown-up could park files against a
 * made-up id (where nothing would ever show or clear them up), and the files of a record that is only in
 * "Recently deleted" would still be listed. Each area with files calls this once from `register()`:
 *
 *   guardRecordsExist(app, 'pets.', { 'pets.pet': 'pets', 'pets.record': 'pets_records' });
 *
 * Owner types under the prefix that are not in the map have no records, so their files are refused.
 * `also` narrows it further for records that are private to some people, and `onlyFor` names those people
 * (see `guard` in core/types.ts). Registered once the app is ready,
 * so it does not depend on the order areas register in.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, SessionRole } from '@homewick/shared';

type Viewer = { role: SessionRole; memberId: ID | null };

export function guardRecordsExist(
  app: FastifyInstance,
  prefix: string,
  tables: Record<string, string>,
  also?: (ownerType: string, ownerId: ID, viewer: Viewer, access: 'read' | 'write') => boolean,
  onlyFor?: (ownerType: string, ownerId: ID) => ID[] | null,
): void {
  app.addHook('onReady', async () => {
    const exists = Object.fromEntries(Object.entries(tables).map(([type, table]) => [type, app.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`)]));
    app.services.attachments?.guard?.(prefix, (ownerType, ownerId, viewer, access) => {
      if (!exists[ownerType]?.get(ownerId)) return false;
      return also ? also(ownerType, ownerId, viewer, access) : true;
    }, { onlyFor });
  });
}
