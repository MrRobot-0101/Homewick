import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, AssistantStreamEvent, Conversation, SafeguardingChild, SafeguardingTranscript } from '@homewick/shared';
import { localDate } from '../../core/util.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/index.js';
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

  const req = (method: 'GET' | 'POST' | 'DELETE', cookie: string, url: string, payload?: object) =>
    t.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const chat = async (cookie: string, message: string, conversationId?: string) => {
    const events = frames((await req('POST', cookie, '/api/assistant/chat', { message, ...(conversationId ? { conversationId } : {}) })).body);
    return (events.find((e) => e.type === 'start') as Extract<AssistantStreamEvent, { type: 'start' }>).conversationId;
  };
  const notifications = async (cookie: string) => {
    await getRuntime(t.app).idle();
    return (await req('GET', cookie, '/api/notifications')).json() as AppNotification[];
  };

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
