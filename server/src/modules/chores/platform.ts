/**
 * Chores' part in the household platform: activity lines, Recently deleted and search.
 * A deleted chore keeps its completions (points stay on the leaderboard), so putting it back only needs
 * the chore row; its history lines up again by id without any points being counted twice.
 */
import type { FastifyInstance } from 'fastify';
import type { SearchHit } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { whoDid } from '../../core/platform/names.js';
import { httpError } from '../../core/util.js';

export const CHORE_TRASH_TYPE = 'chores.chore';

interface ChoreSnapshot {
  chore: Record<string, unknown> & { id: string; title: string };
}

type ChoreLike = { id: string; title: string; points: number; active: boolean | number; rrule: string | null };

export function choresPlatform(app: FastifyInstance) {
  const db = app.db;

  app.services.trash?.handler(CHORE_TRASH_TYPE, {
    module: 'chores',
    restore(snapshot) {
      const s = snapshot as ChoreSnapshot;
      if (!s?.chore?.id) throw httpError(409, 'broken', 'This chore can’t be put back');
      if (db.prepare('SELECT 1 FROM chores WHERE id = ?').get(s.chore.id)) throw httpError(409, 'already_exists', `“${s.chore.title}” is already back`);
      // Only columns the table really has: the saved copy is never allowed to name anything else.
      const known = new Set((db.prepare('PRAGMA table_info(chores)').all() as { name: string }[]).map((c) => c.name));
      const cols = Object.keys(s.chore).filter((c) => known.has(c));
      db.prepare(`INSERT INTO chores (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(cols.map((c) => [c, s.chore[c]])));
      app.bus.publish('chores');
    },
  });

  const find = db.prepare(`SELECT id, title, icon, active, created_at FROM chores WHERE title LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 30`);
  app.services.search?.provider('chores', (q, viewer) => {
    const grownUp = viewer.role === 'admin' || viewer.role === 'adult';
    const rows = find.all(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) as { id: string; title: string; icon: string; active: number; created_at: string }[];
    return rows.map(
      (r): SearchHit => ({
        module: 'chores',
        type: 'chore',
        id: r.id,
        title: r.title,
        subtitle: `${r.icon} Chore${r.active ? '' : ' · paused'}`,
        url: grownUp ? '/chores/manage' : '/chores?view=week',
        date: r.created_at.slice(0, 10),
      }),
    );
  });

  const record = (actor: Actor, action: string, id: string, summary: string, changes?: { field: string; from: string | null; to: string | null }[]) =>
    app.services.activity?.record({ module: 'chores', action, recordType: CHORE_TRASH_TYPE, recordId: id, summary, changes, url: action === 'deleted' ? null : '/chores', actor });

  const pts = (n: number) => (n === 1 ? '1 point' : `${n} points`);
  const day = (d: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

  return {
    created(actor: Actor, c: ChoreLike) {
      record(actor, 'created', c.id, `${whoDid(app, actor)} added the chore “${c.title}”`, [{ field: 'Points', from: null, to: pts(c.points) }]);
    },
    updated(actor: Actor, before: ChoreLike, after: ChoreLike) {
      const changes = [
        { field: 'Name', from: before.title, to: after.title },
        { field: 'Points', from: pts(before.points), to: pts(after.points) },
        { field: 'Paused', from: before.active ? 'No' : 'Yes', to: after.active ? 'No' : 'Yes' },
      ].filter((c) => c.from !== c.to);
      if (!changes.length && before.rrule === after.rrule) return;
      record(actor, 'updated', after.id, `${whoDid(app, actor)} changed the chore “${after.title}”`, changes);
    },
    deleted(actor: Actor, row: ChoreSnapshot['chore']) {
      app.services.trash?.put({ recordType: CHORE_TRASH_TYPE, recordId: row.id, title: row.title, snapshot: { chore: row } satisfies ChoreSnapshot, actor });
      record(actor, 'deleted', row.id, `${whoDid(app, actor)} deleted the chore “${row.title}”`);
    },
    completed(actor: Actor, c: { id: string; title: string }, doneBy: string | null, date: string, points: number) {
      const doer = doneBy ? whoDid(app, { memberId: doneBy }) : whoDid(app, actor);
      const by = whoDid(app, actor);
      const credited = doneBy && by !== doer ? ` (ticked off by ${by})` : '';
      record(actor, 'completed', c.id, `${doer} did “${c.title}”${credited}`, [{ field: 'Points', from: null, to: pts(points) }, { field: 'For', from: null, to: day(date) }]);
    },
    undone(actor: Actor, c: { id: string; title: string }, date: string) {
      record(actor, 'updated', c.id, `${whoDid(app, actor)} unticked “${c.title}”`, [{ field: 'For', from: null, to: day(date) }]);
    },
  };
}
