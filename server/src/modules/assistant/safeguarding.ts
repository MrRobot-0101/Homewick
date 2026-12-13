/**
 * Safeguarding for children's chats: admins can read them word for word (Settings → Ember AI →
 * Children's chats), messages Ember held back keep their reason, and every grown-up is alerted
 * when Ember stops something a child sent.
 */
import type { FastifyInstance } from 'fastify';
import type { EmberMessageFlag, ID, Member, SafeguardingChild, SafeguardingTranscript } from '@homewick/shared';
import { notFound } from '../../core/util.js';
import type { AssistantState } from './state.js';

/** One alert per conversation in this window, so a child retrying does not flood every phone. */
const ALERT_WINDOW_MS = 10 * 60_000;

const REASON: Partial<Record<EmberMessageFlag, string>> = {
  blocked: 'Ember stopped a message',
  support: 'Ember answered a message with support information',
  moderation: 'Ember stopped a message',
};

/** Flags that alert the grown-ups: something the child sent was held back. */
export const ALERTING: ReadonlySet<EmberMessageFlag> = new Set(['blocked', 'support', 'moderation']);

/** Where an admin reads the conversation. */
export const transcriptUrl = (conversationId: ID) => `/settings/ember-admin?chat=${encodeURIComponent(conversationId)}`;

/**
 * Tell every adult and admin, never the child. Says who and that it happened, never the words
 * (notifications show on lock screens); admins open the conversation, adults are told to ask one.
 */
export async function alertGrownUps(app: FastifyInstance, child: Member, conversationId: ID, flag: EmberMessageFlag, now: Date): Promise<void> {
  const notify = app.services.notify;
  const reason = REASON[flag];
  if (!notify || !reason) return;
  const grownUps = app.listMembers().filter((m) => m.id !== child.id && (m.role === 'admin' || m.role === 'adult'));
  const admins = grownUps.filter((m) => m.role === 'admin').map((m) => m.id);
  const adults = grownUps.filter((m) => m.role === 'adult').map((m) => m.id);
  const dedupeKey = `ember-safeguarding:${conversationId}:${Math.floor(now.getTime() / ALERT_WINDOW_MS)}`;
  const title = `Safeguarding: ${child.name}`;
  const body = `${reason} from ${child.name}.`;
  try {
    // An empty list would mean everyone, the child included: only ever send to named grown-ups.
    if (admins.length) await notify.send({ kind: 'system', title, body: `${body} Tap to read the conversation.`, url: transcriptUrl(conversationId), memberIds: admins, dedupeKey });
    if (adults.length) await notify.send({ kind: 'system', title, body: `${body} An admin can read the conversation.`, url: '/', memberIds: adults, dedupeKey });
  } catch (err) {
    app.log.warn({ err }, 'assistant: could not send safeguarding alert');
  }
}

/** An admin opening the same chat again (or it refreshing as the child types) is one line in Activity, not dozens. */
const READ_LOG_MS = 30 * 60_000;

/** Settings → Ember AI → Children's chats. Admins only; adults' own chats never appear here. */
export function registerSafeguarding(app: FastifyInstance, state: AssistantState): void {
  const admin = { config: { admin: true } } as const;
  const { store, ember } = state;
  const lastRead = new Map<string, number>();
  const children = () => app.listMembers().filter((m) => m.role === 'child');

  app.get('/api/admin/ember/children', admin, async (): Promise<SafeguardingChild[]> => {
    const kids = children();
    const all = store.safeguardingList(kids.map((k) => k.id));
    return kids.map((k) => ({
      memberId: k.id,
      name: k.name,
      conversations: all.filter((c) => c.memberId === k.id).map(({ memberId: _owner, ...c }) => c),
    }));
  });

  app.get<{ Params: { id: string } }>('/api/admin/ember/children/conversations/:id', admin, async (req): Promise<SafeguardingTranscript> => {
    const conversation = store.safeguardingGet(req.params.id);
    const child = conversation ? app.getMember(conversation.memberId) : null;
    // Only children's chats: a grown-up's conversation is private to them, so it reads as missing.
    if (!conversation || !child || child.role !== 'child') throw notFound('No such conversation');
    const reader = req.auth?.memberId ?? null;
    const key = `${reader}:${conversation.id}`;
    const now = state.now().getTime();
    if ((lastRead.get(key) ?? 0) < now - READ_LOG_MS) {
      lastRead.set(key, now);
      if (lastRead.size > 500) lastRead.clear();
      const who = reader ? app.getMember(reader)?.name : null;
      ember.log('safeguarding', reader, `${who ?? 'An admin'} read a conversation of ${child.name}'s`);
    }
    return { ...conversation, name: child.name, messages: store.flaggedMessages(conversation.id) };
  });
}
