/**
 * "Sam added 10 things to Shopping" — batches the items one member adds to
 * one list into a single notification for everybody else.
 *
 * Each addition restarts a short quiet-period timer; the batch is sent when
 * the member stops adding (or after `maxWaitMs`, so a long shopping-list
 * session still tells people within a couple of minutes).
 */
import type { FastifyInstance } from 'fastify';
import type { ID } from '@homewick/shared';

export interface AddNotifierOptions {
  /** Send once nothing has been added for this long. */
  quietMs?: number;
  /** Never hold a batch longer than this after its first item. */
  maxWaitMs?: number;
}

interface Batch {
  listId: ID;
  memberId: ID;
  startedAt: number;
  /** itemId → text as added, in order. */
  items: Map<ID, string>;
  timer: NodeJS.Timeout;
}

export interface AddNotifier {
  /** Record that `memberId` put an item on a list. */
  added(listId: ID, memberId: ID, item: { id: ID; text: string }): void;
  /** Drop everything that is waiting (shutdown). */
  cancel(): void;
}

/** "Milk", "Milk and eggs", "Milk, eggs, bread and 7 more". */
export function previewOf(texts: string[]): string {
  if (texts.length <= 1) return texts[0] ?? '';
  if (texts.length === 2) return `${texts[0]} and ${texts[1]}`;
  if (texts.length === 3) return `${texts[0]}, ${texts[1]} and ${texts[2]}`;
  return `${texts.slice(0, 3).join(', ')} and ${texts.length - 3} more`;
}

export function createAddNotifier(app: FastifyInstance, options: AddNotifierOptions = {}): AddNotifier {
  const quietMs = options.quietMs ?? 20_000;
  const maxWaitMs = options.maxWaitMs ?? 120_000;
  const batches = new Map<string, Batch>();

  const listOf = app.db.prepare('SELECT name FROM lists WHERE id = ?');
  const itemStillThere = app.db.prepare('SELECT 1 FROM list_items WHERE id = ? AND list_id = ?');

  async function send(key: string): Promise<void> {
    const batch = batches.get(key);
    if (!batch) return;
    batches.delete(key);
    clearTimeout(batch.timer);
    try {
      const notify = app.services.notify;
      if (!notify) return;
      const list = listOf.get(batch.listId) as { name: string } | undefined;
      if (!list) return; // the list was deleted in the meantime
      // Things added and then removed again straight away are not news.
      const texts = [...batch.items].filter(([id]) => itemStillThere.get(id, batch.listId)).map(([, text]) => text);
      if (!texts.length) return;
      const who = app.getMember(batch.memberId).name;
      await notify.send({
        kind: 'list',
        title: `${who} added ${texts.length === 1 ? '1 thing' : `${texts.length} things`} to ${list.name}`,
        body: previewOf(texts),
        url: `/lists/${batch.listId}`,
        exceptMemberId: batch.memberId,
        dedupeKey: `list-add:${batch.listId}:${batch.memberId}:${batch.startedAt}`,
      });
    } catch (err) {
      // A notification must never break (or crash after) the request that caused it.
      app.log.warn({ err }, 'list notification failed');
    }
  }

  return {
    added(listId, memberId, item) {
      const key = `${listId}:${memberId}`;
      const now = Date.now();
      let batch = batches.get(key);
      if (batch) clearTimeout(batch.timer);
      else {
        batch = { listId, memberId, startedAt: now, items: new Map(), timer: undefined as unknown as NodeJS.Timeout };
        batches.set(key, batch);
      }
      batch.items.set(item.id, item.text);
      const wait = Math.max(0, Math.min(quietMs, batch.startedAt + maxWaitMs - now));
      batch.timer = setTimeout(() => void send(key), wait);
      batch.timer.unref?.();
    },
    cancel() {
      for (const batch of batches.values()) clearTimeout(batch.timer);
      batches.clear();
    },
  };
}
