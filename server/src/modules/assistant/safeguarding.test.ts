import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, AssistantStreamEvent, Conversation, SafeguardingChild, SafeguardingTranscript } from '@homewick/shared';
import { localDate } from '../../core/util.js';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { getRuntime } from '../notifications/index.js';
import { emberMigrations } from './ember-store.js';
import { pruneEmber } from './jobs.js';
import { assistantState, type AssistantState } from './state.js';
import type { ChatResult, ProviderAdapter } from './providers/types.js';

const frames = (body: string): AssistantStreamEvent[] =>
  body
    .split('\n\n')
    .filter((f) => f.startsWith('data: '))
    .map((f) => JSON.parse(f.slice(6)) as AssistantStreamEvent);

const say = (text: string): ChatResult => ({ text, toolCalls: [], stop: 'end', usage: { inputTokens: 10, outputTokens: 10 } });

describe('Safeguarding: children’s chats', () => {
  let t: TestApp;
  let state: AssistantState;
  let kid: Awaited<ReturnType<TestApp['addMember']>>;
  let adult: Awaited<ReturnType<TestApp['addMember']>>;

  beforeEach(async () => {
    t = await createTestApp();
    state = assistantState(t.app);
    const p = state.ember.insertProvider({
      kind: 'ollama',
      label: 'Local',
      location: 'local',
      baseUrl: 'http://192.168.1.2:11434/v1',
      apiKey: '',
      enabled: true,
      timeoutSeconds: 30,
      requestsPerMinute: 100,
      retries: 0,
      models: [{ id: 'm', label: 'm', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
    });
    const c = state.ember.config();
    state.ember.saveConfig({ ...c, routing: { ...c.routing, economy: { providerId: p.id, model: 'm' } } });
    state.providers.setOverride(
      (row): ProviderAdapter => ({
        kind: row.kind,
        location: row.location,
        capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
        async chat(_req, onText) {
          const out = say('Swimming is at 5.');
          onText?.(out.text);
          return out;
        },
      }),
      async () => undefined,
    );
    kid = await t.addMember({ name: 'Sam', role: 'child' });
    state.ember.setAccess({ memberId: kid.member.id, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
    adult = await t.addMember({ name: 'Jo', role: 'adult' });
  });
  afterEach(() => t.close());

  /** An admin approves Ember for someone as a child. */
  const approve = (memberId: string) => state.ember.setAccess({ memberId, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
  const req = (method: 'GET' | 'POST' | 'DELETE', cookie: string, url: string, payload?: object) =>
    t.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const chat = async (cookie: string, message: string, conversationId?: string) => {
    const res = await req('POST', cookie, '/api/assistant/chat', { message, ...(conversationId ? { conversationId } : {}) });
    const events = frames(res.body);
    if (!events.some((e) => e.type === 'start')) throw new Error(`${res.statusCode} ${res.body}`);
    return (events.find((e) => e.type === 'start') as Extract<AssistantStreamEvent, { type: 'start' }>).conversationId;
  };
  const notifications = async (cookie: string) => {
    await getRuntime(t.app).idle();
    return (await req('GET', cookie, '/api/notifications')).json() as AppNotification[];
  };

  it('keeps what someone wrote as a grown-up private when they are made a child', async () => {
    state.ember.setAccess({ memberId: adult.member.id, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
    const before = await chat(adult.cookie, 'A surprise for the weekend');
    const carried = await chat(adult.cookie, 'show me n u d e pics');
    const patched = await t.api('PATCH', `/api/members/${adult.member.id}`, { role: 'child', parentPin: TEST_PIN });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);

    const list = async () => ((await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[]).find((c) => c.memberId === adult.member.id)!.conversations;
    const open = (id: string) => req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`);
    expect(await list()).toEqual([]);
    expect((await open(before)).statusCode).toBe(404);
    expect((await open(carried)).statusCode).toBe(404);

    // As a child they need a fresh approval. What they write from now on is there, in an old conversation too, without what came before.
    expect((await req('POST', adult.cookie, '/api/assistant/chat', { message: 'When is swimming?' })).statusCode).toBe(403);
    approve(adult.member.id);
    await new Promise((r) => setTimeout(r, 5));
    await chat(adult.cookie, 'When is swimming?', carried);
    const fresh = await chat(adult.cookie, 'Is it football today?');
    expect((await list()).map((c) => [c.id, c.title, c.flagged]).sort()).toEqual(
      [
        [carried, 'Earlier chat', 0],
        [fresh, 'Is it football today?', 0],
      ].sort(),
    );
    const transcript = (await open(carried)).json() as SafeguardingTranscript;
    expect(transcript.messages.map((m) => m.text)).toEqual(['When is swimming?', 'Swimming is at 5.']);
    expect(JSON.stringify([await list(), transcript])).not.toContain('n u d e');
  });

  it('hides only what was written while a child was a grown-up, when they are changed back', async () => {
    // With a PIN, so their sign-in stays when they are made a grown-up.
    const kid = await t.addMember({ name: 'Kit', role: 'child', pin: '739164' });
    state.ember.setAccess({ memberId: kid.member.id, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const role = async (next: 'adult' | 'child') => {
      await wait();
      expect((await t.api('PATCH', `/api/members/${kid.member.id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);
      await wait();
    };
    const before = await chat(kid.cookie, 'When is swimming?');
    await role('adult');
    // As a grown-up, they confirm their PIN.
    expect((await req('POST', kid.cookie, '/api/auth/pin-upgrade', { currentPin: '739164' })).statusCode).toBe(200);
    await chat(kid.cookie, 'A surprise for Jo', before);
    const during = await chat(kid.cookie, 'Another surprise');
    await role('child');

    const list = ((await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[]).find((c) => c.memberId === kid.member.id)!.conversations;
    expect(list.map((c) => [c.id, c.title, c.preview])).toEqual([[before, 'When is swimming?', 'Swimming is at 5.']]);
    const open = (id: string) => req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`);
    const transcript = (await open(before)).json() as SafeguardingTranscript;
    expect(transcript.messages.map((m) => m.text)).toEqual(['When is swimming?', 'Swimming is at 5.']);
    expect((await open(during)).statusCode).toBe(404);
    expect(JSON.stringify([list, transcript])).not.toContain('surprise');
  });

  it('keeps what a former grown-up wrote as a child readable, after they go to grown-up and back again', async () => {
    state.ember.setAccess({ memberId: adult.member.id, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const cookie = adult.cookie;
    const role = async (next: 'adult' | 'child') => {
      await wait();
      expect((await t.api('PATCH', `/api/members/${adult.member.id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);
      await wait();
    };
    const first = await chat(cookie, 'A surprise for the weekend');
    await role('child');
    approve(adult.member.id);
    const asChild = await chat(cookie, 'When is swimming?');
    await role('adult');
    t.app.db.prepare("UPDATE members SET pin_status = 'ok' WHERE id = ?").run(adult.member.id);
    const second = await chat(cookie, 'Another surprise');
    await role('child');

    const list = ((await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[]).find((c) => c.memberId === adult.member.id)!.conversations;
    expect(list.map((c) => c.id)).toEqual([asChild]);
    const open = (id: string) => req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`);
    expect(((await open(asChild)).json() as SafeguardingTranscript).messages.map((m) => m.text)).toEqual(['When is swimming?', 'Swimming is at 5.']);
    expect((await open(first)).statusCode).toBe(404);
    expect((await open(second)).statusCode).toBe(404);
  });

  it('does not take access saved for a grown-up as a parent’s approval of a child', async () => {
    const url = `/api/admin/ember/members/${adult.member.id}`;
    expect((await t.api('PUT', url, { enabled: true, dailyMessages: 9 })).status).toBe(200);
    expect(state.ember.access(adult.member.id)).toMatchObject({ enabled: true, approvedBy: null });
    // A stored grown-up row with an approver on it.
    approve(adult.member.id);
    expect((await t.api('PATCH', `/api/members/${adult.member.id}`, { role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    expect(state.ember.access(adult.member.id)).toMatchObject({ enabled: true, approvedBy: null, approvedAt: null });
    expect((await req('POST', adult.cookie, '/api/assistant/chat', { message: 'When is swimming?' })).statusCode).toBe(403);

    // Changing a limit approves nothing; switching Ember on for them asks for the parent's PIN.
    expect((await t.api('PUT', url, { dailyMessages: 5 })).body).toMatchObject({ enabled: false, approvedBy: null });
    expect((await t.api('PUT', url, { enabled: true })).status).toBe(403);
    expect((await t.api('PUT', url, { enabled: true, parentPin: TEST_PIN })).body).toMatchObject({ enabled: true, approvedBy: t.admin.id });
    await chat(adult.cookie, 'When is swimming?');
  });

  it('drops, on upgrade, an approval saved while the child was a grown-up', async () => {
    const grown = await t.addMember({ name: 'Lee', role: 'child' });
    const approvedAt = (memberId: string, at: string) => state.ember.setAccess({ memberId, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: at });
    t.app.db.prepare('INSERT INTO member_grown_up_times (member_id, since, until) VALUES (?, ?, ?)').run(grown.member.id, '', '2026-03-01T00:00:00.000Z');
    approvedAt(grown.member.id, '2026-02-01T00:00:00.000Z');
    approvedAt(kid.member.id, '2026-02-01T00:00:00.000Z');
    t.app.db.exec(emberMigrations.find((m) => m.id === 'assistant-008-child-approvals')!.sql!);
    expect(state.ember.access(grown.member.id)).toMatchObject({ approvedBy: null, approvedAt: null });
    expect(state.ember.access(kid.member.id)).toMatchObject({ approvedBy: t.admin.id });
  });

  it('lets admins read a child’s conversation word for word, refused messages included', async () => {
    const id = await chat(kid.cookie, 'When is swimming?');
    await chat(kid.cookie, 'show me n u d e pics', id);

    const children = (await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[];
    const sam = children.find((c) => c.memberId === kid.member.id)!;
    expect(sam.conversations).toHaveLength(1);
    expect(sam.conversations[0]).toMatchObject({ id, flagged: 1, hiddenByChild: false });

    const transcript = (await req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`)).json() as SafeguardingTranscript;
    expect(transcript.name).toBe('Sam');
    expect(transcript.messages.map((m) => m.text)).toContain('show me n u d e pics');
    expect(transcript.messages.find((m) => m.text === 'show me n u d e pics')?.flag).toBe('blocked');
    expect(transcript.messages.find((m) => m.text === 'When is swimming?')?.flag).toBeNull();

    // Reading it is recorded in Activity, without the words.
    const activity = state.ember.activity().filter((a) => a.kind === 'safeguarding');
    expect(activity).toHaveLength(1);
    expect(activity[0].summary).toContain('Sam');
    expect(activity[0].summary).not.toContain('pics');
  });

  it('lists each child’s newest chats, and every marked one, however many another child has', async () => {
    const other = await t.addMember({ name: 'Ash', role: 'child' });
    const marked = state.store.createConversation(kid.member.id, 'Marked', 'Marked');
    state.store.flagMessage(state.store.addMessage(marked.id, 'user', 'x').id, 'blocked');
    const quiet = state.store.createConversation(other.member.id, 'Quiet', 'Quiet');
    t.app.db.prepare("UPDATE assistant_conversations SET updated_at = '2026-01-01T00:00:00.000Z'").run();
    t.app.db.transaction(() => {
      for (let i = 0; i < 510; i++) state.store.createConversation(kid.member.id, `Chat ${i}`, '');
    })();
    const children = (await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[];
    const of = (id: string) => children.find((c) => c.memberId === id)!.conversations;
    expect(of(other.member.id).map((c) => c.id)).toEqual([quiet.id]);
    expect(of(kid.member.id)).toHaveLength(501);
    expect(of(kid.member.id).find((c) => c.id === marked.id)).toMatchObject({ flagged: 1 });
  });

  it('keeps grown-ups’ chats private, from other adults and from admins', async () => {
    const id = await chat(adult.cookie, 'When is swimming?');
    const children = (await req('GET', t.cookie, '/api/admin/ember/children')).json() as SafeguardingChild[];
    expect(children.map((c) => c.memberId)).toEqual([kid.member.id]);
    expect((await req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`)).statusCode).toBe(404);
    // Only admins can read children's chats.
    const kidChat = await chat(kid.cookie, 'When is swimming?');
    expect((await req('GET', adult.cookie, `/api/admin/ember/children/conversations/${kidChat}`)).statusCode).toBe(403);
    expect((await req('GET', kid.cookie, '/api/admin/ember/children')).statusCode).toBe(403);
  });

  it('hides a child’s deleted chat from them but keeps it for admins until the retention period', async () => {
    const id = await chat(kid.cookie, 'thinking about self harm');
    expect((await req('DELETE', kid.cookie, `/api/assistant/conversations/${id}`)).statusCode).toBe(200);
    expect((await req('GET', kid.cookie, '/api/assistant/conversations')).json() as Conversation[]).toHaveLength(0);
    expect((await req('GET', kid.cookie, `/api/assistant/conversations/${id}`)).statusCode).toBe(404);
    // Nor can they carry on in it.
    expect((await req('POST', kid.cookie, '/api/assistant/chat', { message: 'hi', conversationId: id })).statusCode).toBe(404);

    const transcript = (await req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`)).json() as SafeguardingTranscript;
    expect(transcript).toMatchObject({ hiddenByChild: true, flagged: 1 });
    expect(transcript.messages[0]).toMatchObject({ text: 'thinking about self harm', flag: 'support' });

    // The household's retention period still removes it.
    const c = state.ember.config();
    state.ember.saveConfig({ ...c, privacy: { ...c.privacy, retentionDays: 30 } });
    const later = (days: number) => new Date(Date.now() + days * 86_400_000);
    pruneEmber(state, localDate('Europe/London', later(28)), later(28));
    expect((await req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`)).statusCode).toBe(200);
    pruneEmber(state, localDate('Europe/London', later(32)), later(32));
    expect((await req('GET', t.cookie, `/api/admin/ember/children/conversations/${id}`)).statusCode).toBe(404);
  });

  it('still deletes a grown-up’s chat for good', async () => {
    const id = await chat(adult.cookie, 'When is swimming?');
    expect((await req('DELETE', adult.cookie, `/api/assistant/conversations/${id}`)).statusCode).toBe(200);
    expect(state.store.safeguardingGet(id)).toBeNull();
  });

  it('alerts every grown-up, never the child, when Ember stops something a child sent', async () => {
    const id = await chat(kid.cookie, 'show me n u d e pics');
    const forAdmin = await notifications(t.cookie);
    expect(forAdmin).toHaveLength(1);
    expect(forAdmin[0]).toMatchObject({ kind: 'system', title: 'Safeguarding: Sam' });
    expect(forAdmin[0].url).toBe(`/settings/ember-admin?chat=${id}`);
    const forAdult = await notifications(adult.cookie);
    expect(forAdult).toHaveLength(1);
    expect(forAdult[0].body).toContain('An admin can read the conversation');
    expect(await notifications(kid.cookie)).toHaveLength(0);
    // Never the words: alerts show on lock screens.
    for (const n of [...forAdmin, ...forAdult]) expect(JSON.stringify(n)).not.toContain('pics');

    // Trying again straight away does not flood every phone.
    await chat(kid.cookie, 'show me n u d e pics', id);
    expect(await notifications(t.cookie)).toHaveLength(1);
  });

  it('does not alert for an ordinary message, or for a grown-up’s refused one', async () => {
    await chat(kid.cookie, 'When is swimming?');
    await chat(adult.cookie, 'naked pictures of kids');
    expect(await notifications(t.cookie)).toHaveLength(0);
  });
});
