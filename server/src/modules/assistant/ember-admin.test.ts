import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantStatus, EmberActivity, EmberAdminState, EmberConfig, EmberDiagnostics, EmberProvider, EmberRule, EmberRuleTestResult } from '@homewick/shared';
import type { AppNotification, EmberUsageSummary } from '@homewick/shared';
import { getRuntime } from '../notifications/index.js';
import { setOutboundTransport } from '../../core/outbound.js';
import { createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { assistantState } from './state.js';
import { localDate } from '../../core/util.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  setOutboundTransport(null);
  await t.close();
});

const state = async () => (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body;
const saveConfig = (change: (c: EmberConfig) => EmberConfig) => state().then((s) => t.api<EmberConfig>('PUT', '/api/admin/ember/config', change(s.config)));
const status = async (cookie: string) => (await t.app.inject({ method: 'GET', url: '/api/assistant/status', headers: { cookie } })).json() as AssistantStatus;

describe('Settings → Ember AI', () => {
  it('is for admins only', async () => {
    const adult = await t.addMember({ name: 'Sam' });
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    for (const cookie of [adult.cookie, child.cookie]) {
      expect((await t.app.inject({ method: 'GET', url: '/api/admin/ember', headers: { cookie } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'PUT', url: '/api/admin/ember/config', headers: { cookie }, payload: {} })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'PUT', url: `/api/admin/ember/members/${child.member.id}`, headers: { cookie }, payload: { enabled: true } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'POST', url: '/api/admin/ember/rules/test', headers: { cookie }, payload: { text: 'hi', child: true } })).statusCode).toBe(403);
    }
  });

  it('starts with children off, grown-ups on, and money and smart home tools off', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const s = await state();
    expect(s.config.enabled).toBe(true);
    expect(s.members.find((m) => m.memberId === child.member.id)).toMatchObject({ role: 'child', enabled: false, approvedBy: null });
    expect(s.members.find((m) => m.memberId === t.admin.id)).toMatchObject({ enabled: true });
    expect(s.tools.filter((x) => x.group === 'money' || x.group === 'smarthome').every((x) => !x.enabled)).toBe(true);
    expect(s.tools.find((x) => x.id === 'get_lists')).toMatchObject({ enabled: true, access: 'read' });
    expect(s.catalog.map((c) => c.kind)).toEqual(expect.arrayContaining(['openai', 'anthropic', 'gemini', 'deepseek', 'groq', 'openrouter', 'ollama', 'lmstudio', 'custom']));
  });

  it('saves settings, refuses unknown models and fields, and records the change without content', async () => {
    const saved = await saveConfig((c) => ({ ...c, currency: 'EUR', limits: { ...c.limits, dailySpend: 0.5 }, tools: { ...c.tools, disabled: ['get_lists', 'no_such_tool'] } }));
    expect(saved.status).toBe(200);
    expect(saved.body.currency).toBe('EUR');
    expect(saved.body.tools.disabled).toEqual(['get_lists']);
    expect((await saveConfig((c) => ({ ...c, routing: { ...c.routing, economy: { providerId: 'nope', model: 'x' } } }))).status).toBe(400);
    expect((await saveConfig((c) => ({ ...c, surprise: true }) as EmberConfig)).status).toBe(400);
    expect((await saveConfig((c) => ({ ...c, limits: { ...c.limits, maxToolRounds: 50 } }))).status).toBe(400);

    const p = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://192.168.1.9:11434/v1', models: [{ id: 'small' }] });
    expect((await saveConfig((c) => ({ ...c, routing: { ...c.routing, economy: { providerId: p.body.id, model: 'big' } } }))).status).toBe(400);
    expect((await saveConfig((c) => ({ ...c, routing: { ...c.routing, economy: { providerId: p.body.id, model: 'small' } } }))).status).toBe(200);

    const log = (await t.api<EmberActivity[]>('GET', '/api/admin/ember/activity')).body;
    expect(log.some((a) => a.kind === 'settings' && a.summary.includes('currency'))).toBe(true);
  });

  it('takes only the settings that changed and leaves the rest as they are', async () => {
    const put = (url: string, payload: object) => t.api<any>('PUT', url, payload);
    expect((await put('/api/admin/ember/config', { tools: { money: true } })).status).toBe(200);
    expect((await put('/api/admin/ember/config', { privacy: { allowCloud: false } })).status).toBe(200);
    expect((await put('/api/admin/ember/config', { enabled: false })).status).toBe(200);
    expect((await put('/api/admin/ember/config', { tools: { smarthome: true } })).status).toBe(200);
    const { config } = await state();
    expect(config).toMatchObject({ enabled: false, tools: { money: true, smarthome: true, disabled: [] }, privacy: { allowCloud: false, memory: true, retentionDays: 90 } });

    expect((await put('/api/admin/ember/safety', { childRestricted: ['gambling'] })).body).toEqual({ childRestricted: ['gambling'], householdRestricted: [] });
    expect((await put('/api/admin/ember/safety', { householdRestricted: ['violence'] })).body).toEqual({ childRestricted: ['gambling'], householdRestricted: ['violence'] });

    await put('/api/admin/ember/config', { enabled: true });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const url = `/api/admin/ember/members/${sam.member.id}`;
    // Limits alone do not say whether they may use Ember: that stays as it was, following the household or switched off.
    expect((await put(url, { localOnly: true })).body).toMatchObject({ enabled: true, localOnly: true });
    await put(url, { enabled: false });
    expect((await put(url, { groups: ['lists'] })).body).toMatchObject({ enabled: false, localOnly: true, groups: ['lists'] });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await put(`/api/admin/ember/members/${mia.member.id}`, { dailyMessages: 5 })).body).toMatchObject({ enabled: false, approvedBy: null });

    const own = (payload: object) => t.app.inject({ method: 'PUT', url: '/api/assistant/personal', headers: { cookie: t.cookie }, payload });
    expect((await own({ localOnly: true })).statusCode).toBe(200);
    expect((await own({ length: 'short' })).json()).toMatchObject({ localOnly: true, length: 'short', memory: true, displayName: 'Ember' });
    expect((await own({ length: 'long' })).statusCode).toBe(400);
  });

  it('asks for the PIN to keep chats for less time, records it and tells the other admins', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const keep = async (retentionDays: number | null, parentPin?: string) => {
      const config = (await state()).config;
      return t.api<EmberConfig & { error?: string }>('PUT', '/api/admin/ember/config', { ...config, privacy: { ...config.privacy, retentionDays }, ...(parentPin ? { parentPin } : {}) });
    };
    const kept = async () => (await state()).config.privacy.retentionDays;
    const notes = async (cookie: string) => {
      await getRuntime(t.app).idle();
      const list = (await t.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })).json() as AppNotification[];
      return list.filter((n) => n.title.startsWith('Ember chats'));
    };

    // Longer, and the same again, need no PIN.
    expect((await keep(365)).status).toBe(200);
    expect((await keep(null)).status).toBe(200);
    expect((await keep(null)).status).toBe(200);

    const refused = await keep(1);
    expect([refused.status, refused.body.error]).toEqual([403, 'parent_pin_required']);
    expect((await keep(1, '0000')).status).not.toBe(200);
    expect(await kept()).toBeNull();
    expect(await notes(jo.cookie)).toEqual([]);

    expect((await keep(30, TEST_PIN)).status).toBe(200);
    expect(await kept()).toBe(30);
    expect((await state()).config).not.toHaveProperty('parentPin');
    expect((await keep(7)).status).toBe(403);

    const told = await notes(jo.cookie);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain('30 days (before: until deleted)');
    expect(await notes(t.cookie)).toEqual([]);
    expect(await notes(sam.cookie)).toEqual([]);
    const log = JSON.stringify((await t.api('GET', '/api/activity')).body);
    expect(log).toContain('Set Ember to keep chats for 30 days instead of until deleted');
    expect(log).not.toContain(TEST_PIN);
    expect(assistantState(t.app).ember.activity().map((a) => a.summary)).toContain('Ember chats are now kept for 30 days (before: until deleted)');
  });

  it('switching Ember off for the household hides it from everyone', async () => {
    expect((await status(t.cookie)).available).toBe(true);
    await saveConfig((c) => ({ ...c, enabled: false }));
    expect((await status(t.cookie)).available).toBe(false);
    expect((await t.api('POST', '/api/assistant/chat', { message: 'hello' })).status).toBe(403);
    const log = (await t.api<EmberActivity[]>('GET', '/api/admin/ember/activity')).body;
    expect(log.some((a) => a.summary === 'Switched Ember off for the household')).toBe(true);
  });

  it('records who approved a child, and forgets it when access is withdrawn', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await status(child.cookie)).available).toBe(false);
    // Letting a child use Ember needs the parent's PIN, like other safeguards.
    const noPin = await t.api('PUT', `/api/admin/ember/members/${child.member.id}`, { enabled: true });
    expect(noPin.body.error).toBe('parent_pin_required');
    expect((await t.api('PUT', `/api/admin/ember/members/${child.member.id}`, { enabled: true, parentPin: '000000' })).status).toBe(401);
    const on = await t.api('PUT', `/api/admin/ember/members/${child.member.id}`, { enabled: true, dailyMessages: 10, groups: ['lists', 'calendar', 'made-up'], localOnly: true, parentPin: TEST_PIN });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, approvedBy: t.admin.id, dailyMessages: 10, groups: ['lists', 'calendar'], localOnly: true });
    expect(on.body.approvedAt).toBeTruthy();
    expect(await status(child.cookie)).toMatchObject({ available: true, child: true });

    const off = await t.api('PUT', `/api/admin/ember/members/${child.member.id}`, { enabled: false });
    expect(off.body).toMatchObject({ enabled: false, approvedBy: null, approvedAt: null });
    expect((await status(child.cookie)).available).toBe(false);
    expect((await t.api('PUT', '/api/admin/ember/members/nobody', { enabled: true })).status).toBe(404);
  });

  it('adds, tests and removes blocked words, and the tester stores nothing', async () => {
    const add = await t.api<EmberRule>('POST', '/api/admin/ember/rules', { text: 'Fortnite', scope: 'children' });
    expect(add.status).toBe(200);
    expect(add.body.kind).toBe('word');
    expect((await t.api('POST', '/api/admin/ember/rules', { text: 'fortnite', scope: 'children' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/rules', { text: '', scope: 'children' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/rules', { text: 'x'.repeat(81), scope: 'children' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/rules', { text: 'energy drinks', scope: 'household' })).body.kind).toBe('phrase');

    const asChild = await t.api<EmberRuleTestResult>('POST', '/api/admin/ember/rules/test', { text: 'can I play f0rtn1te tonight', child: true });
    expect(asChild.body).toMatchObject({ outcome: 'block', matchedRules: ['Fortnite'] });
    expect((await t.api<EmberRuleTestResult>('POST', '/api/admin/ember/rules/test', { text: 'can I play f0rtn1te tonight', child: false })).body.outcome).toBe('allow');

    const log = (await t.api<EmberActivity[]>('GET', '/api/admin/ember/activity')).body;
    expect(JSON.stringify(log).toLowerCase()).not.toMatch(/fortnite|f0rtn1te|energy drinks/);

    expect((await t.api('DELETE', `/api/admin/ember/rules/${add.body.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('DELETE', `/api/admin/ember/rules/${add.body.id}`, { parentPin: TEST_PIN })).status).toBe(404);
    expect((await t.api<EmberRuleTestResult>('POST', '/api/admin/ember/rules/test', { text: 'can I play fortnite', child: true })).body.outcome).toBe('allow');
  });

  it('restricts extra categories, and only known ones', async () => {
    expect((await t.api('PUT', '/api/admin/ember/safety', { childRestricted: ['gambling', 'gambling'], householdRestricted: ['gambling'] })).body).toEqual({ childRestricted: ['gambling'], householdRestricted: ['gambling'] });
    expect((await t.api<EmberRuleTestResult>('POST', '/api/admin/ember/rules/test', { text: 'best online casino bonus', child: false })).body.outcome).toBe('block');
    expect((await t.api('PUT', '/api/admin/ember/safety', { childRestricted: ['anything'], householdRestricted: [] })).status).toBe(400);
  });

  it('diagnostics test each provider and point out problems', async () => {
    const none = (await t.api<EmberDiagnostics>('POST', '/api/admin/ember/diagnostics')).body;
    expect(none.problems.some((p) => p.includes('No model is chosen'))).toBe(true);

    setOutboundTransport(async () => new Response(JSON.stringify({ data: [{ id: 'small' }, { id: 'big' }] }), { headers: { 'content-type': 'application/json' } }));
    const p = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://192.168.1.9:11434/v1', models: [{ id: 'small' }] });
    await saveConfig((c) => ({ ...c, routing: { ...c.routing, economy: { providerId: p.body.id, model: 'small' } } }));
    const d = (await t.api<EmberDiagnostics>('POST', '/api/admin/ember/diagnostics')).body;
    expect(d.providers[0]).toMatchObject({ ok: true, models: ['big', 'small'] });
    expect(d.routing.economy).toContain('small');
    expect(d.problems).toEqual([]);

    const models = await t.api<{ ok: boolean; models: string[] }>('GET', `/api/admin/ember/providers/${p.body.id}/models`);
    expect(models.body).toMatchObject({ ok: true, models: ['big', 'small'] });
  });

  it('sums usage without content, keeping estimated and reported costs apart', async () => {
    const state = assistantState(t.app);
    const today = localDate('Europe/London', new Date());
    const base = { localDate: today, month: today.slice(0, 7), memberId: t.admin.id, kind: 'chat' as const, tier: 'economy' as const, providerId: null, providerLabel: 'Cloud', model: 'small', local: false, reservedCost: 0, estimatedCost: 0, reportedCost: null, inputTokens: 0, outputTokens: 0, usageReported: false, reason: null };
    state.ember.insertUsage({ ...base, status: 'ok', estimatedCost: 0.02, inputTokens: 1000, outputTokens: 200, usageReported: true });
    state.ember.insertUsage({ ...base, status: 'ok', estimatedCost: 0.03, reportedCost: 0.025, inputTokens: 1500, outputTokens: 100, usageReported: true });
    state.ember.insertUsage({ ...base, status: 'builtin' });
    state.ember.insertUsage({ ...base, status: 'blocked', reason: 'no price' });
    state.ember.insertUsage({ ...base, memberId: null, kind: 'briefing', status: 'ok', local: true, providerLabel: 'Local', model: 'm', inputTokens: 300, outputTokens: 50, usageReported: true });
    await saveConfig((c) => ({ ...c, limits: { ...c.limits, dailySpend: 0.05, monthlySpend: null } }));

    const u = (await t.api<EmberUsageSummary>('GET', '/api/admin/ember/usage?days=7')).body;
    expect(u.totals).toMatchObject({ requests: 5, builtIn: 1, blocked: 1, failed: 0, inputTokens: 2800, outputTokens: 350, estimatedCost: 0.05, reportedCost: 0.025, localRequests: 1 });
    // What counts towards the limit is the reported cost when there is one.
    expect(u.spentToday).toBe(0.045);
    expect(u.remainingToday).toBe(0.005);
    expect(u.remainingThisMonth).toBeNull();
    expect(u.byDay).toHaveLength(7);
    expect(u.byMember.map((r) => r.label).sort()).toEqual(['Alex', 'Household (briefings)']);
    expect(u.byModel.find((r) => r.key === 'Cloud: small')).toMatchObject({ requests: 2 });
    expect(u.warnings.some((w) => w.includes('daily limit'))).toBe(true);
    expect(u.warnings.some((w) => w.includes('no price'))).toBe(true);
    expect((await t.api('GET', '/api/admin/ember/usage?days=abc')).status).toBe(200);
  });
});

describe('the PIN for protecting children less', () => {
  type Refusal = { error?: string; message?: string };
  const send = (method: 'PUT' | 'DELETE', url: string, payload?: object) => t.api<Refusal & Record<string, any>>(method, url, payload);
  /** Refused without a PIN and with a wrong one, with nothing changed; accepted with the admin's own. */
  async function asks(method: 'PUT' | 'DELETE', url: string, body: object = {}) {
    const before = await state();
    const without = await send(method, url, method === 'DELETE' && !Object.keys(body).length ? undefined : body);
    expect([url, body, without.status, without.body.error]).toEqual([url, body, 403, 'parent_pin_required']);
    expect(without.body.message).toContain('reload Homewick');
    expect((await send(method, url, { ...body, parentPin: '000000' })).status).toBe(401);
    expect(await state()).toEqual(before);
    expect((await send(method, url, { ...body, parentPin: TEST_PIN })).status).toBe(200);
  }
  const free = async (method: 'PUT' | 'DELETE', url: string, body: object) => expect([url, body, (await send(method, url, body)).status]).toEqual([url, body, 200]);
  const CONFIG = '/api/admin/ember/config';
  const logged = async (summary: string) => (await t.api<EmberActivity[]>('GET', '/api/admin/ember/activity')).body.filter((a) => a.summary.includes(summary)).length;

  it('is asked to remove a blocked word, for everyone or for children', async () => {
    for (const scope of ['household', 'children']) {
      const rule = (await t.api<EmberRule>('POST', '/api/admin/ember/rules', { text: `marbles ${scope}`, scope })).body;
      await asks('DELETE', `/api/admin/ember/rules/${rule.id}`);
    }
    expect((await state()).rules).toEqual([]);
    expect(await logged('Removed a blocked word or phrase')).toBe(2);
  });

  it('is asked to lift a restriction from children, not to add one or move it between the lists', async () => {
    const url = '/api/admin/ember/safety';
    await free('PUT', url, { childRestricted: ['gambling', 'substances'] });
    await free('PUT', url, { householdRestricted: ['gambling'] });
    // Gambling is still restricted for children through the household's list.
    await free('PUT', url, { childRestricted: ['substances'] });
    await free('PUT', url, { childRestricted: ['gambling'], householdRestricted: ['substances'] });
    await asks('PUT', url, { childRestricted: [] });
    await asks('PUT', url, { householdRestricted: [] });
    expect((await state()).safety).toEqual({ childRestricted: [], householdRestricted: [] });
  });

  it('is not asked to raise the daily allowance where there are no children', async () => {
    await free('PUT', CONFIG, { limits: { memberDailyMessages: 10 } });
    await free('PUT', CONFIG, { limits: { memberDailyMessages: 50 } });
    expect((await state()).config).toMatchObject({ limits: { memberDailyMessages: 50 } });
  });

  it('is asked to raise the daily allowance or give children a tool back, and only then', async () => {
    await t.addMember({ name: 'Mia', role: 'child' });
    await free('PUT', CONFIG, { limits: { memberDailyMessages: 10 } });
    await free('PUT', CONFIG, { tools: { disabled: ['get_lists', 'get_money'], money: true, smarthome: true } });
    await free('PUT', CONFIG, { tools: { money: false, smarthome: false }, access: { adultsByDefault: false }, currency: 'EUR' });
    // Children may not use get_money, so switching it back on changes nothing for them.
    await free('PUT', CONFIG, { tools: { disabled: ['get_lists'] } });
    await asks('PUT', CONFIG, { tools: { disabled: [] } });
    await asks('PUT', CONFIG, { limits: { memberDailyMessages: 11 } });
    expect((await state()).config).toMatchObject({ limits: { memberDailyMessages: 11 }, tools: { disabled: [] } });
    expect((await state()).config).not.toHaveProperty('parentPin');
    expect(await logged('Changed Ember settings: tools')).toBeGreaterThan(0);
  });

  it('is asked to weaken or switch off the content check', async () => {
    const add = async (kind: string, extra: object) => (await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind, ...extra })).body;
    setOutboundTransport(async () => new Response('{}', { status: 200 }));
    const one = await add('openai', { apiKey: 'sk-made-up-one-000000', label: 'One' });
    const two = await add('openai', { apiKey: 'sk-made-up-two-000000', label: 'Two' });
    const check = (safeguarding: object) => ({ safeguarding });
    const on = { providerModeration: true, moderationProviderId: one.id };

    await free('PUT', CONFIG, check(on));
    await free('PUT', CONFIG, check({ requireModerationForChildren: true }));
    await asks('PUT', CONFIG, check({ requireModerationForChildren: false }));
    await asks('PUT', CONFIG, check({ moderationProviderId: two.id }));
    await free('PUT', CONFIG, check({ moderationProviderId: two.id }));
    await asks('PUT', CONFIG, check({ providerModeration: false }));
    await free('PUT', CONFIG, check(on));
    // Required for children: without a check their chats with AI stop, so switching it off is not weaker.
    await free('PUT', CONFIG, check({ requireModerationForChildren: true }));
    await free('PUT', CONFIG, check({ providerModeration: false }));
    await asks('PUT', CONFIG, check({ requireModerationForChildren: false }));

    // Switching the service off, or removing it, is the same change made another way.
    await free('PUT', CONFIG, check(on));
    // So is a new key for it. The same key, or one for a service that does no checking, is not.
    await free('PUT', `/api/admin/ember/providers/${one.id}`, { apiKey: 'sk-made-up-one-000000' });
    await asks('PUT', `/api/admin/ember/providers/${one.id}`, { apiKey: 'sk-made-up-one-111111' });
    await free('PUT', `/api/admin/ember/providers/${two.id}`, { apiKey: 'sk-made-up-two-111111' });
    await asks('PUT', `/api/admin/ember/providers/${one.id}`, { enabled: false });
    await free('PUT', `/api/admin/ember/providers/${one.id}`, { enabled: true });
    await free('PUT', `/api/admin/ember/providers/${two.id}`, { enabled: false });
    await free('DELETE', `/api/admin/ember/providers/${two.id}`, {});
    await asks('DELETE', `/api/admin/ember/providers/${one.id}`);
  });

  it('is asked to give a child more, not less', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const url = `/api/admin/ember/members/${mia.member.id}`;
    await free('PUT', url, { enabled: true, parentPin: TEST_PIN });
    // The household's limit is 40: a lower one of their own tightens, the same number changes nothing.
    await free('PUT', url, { dailyMessages: 10 });
    await free('PUT', url, { dailyMessages: 10, groups: ['lists'], localOnly: true });
    await asks('PUT', url, { dailyMessages: 11 });
    await asks('PUT', url, { dailyMessages: null });
    await free('PUT', url, { dailyMessages: 40 });
    await free('PUT', url, { dailyMessages: null });
    await asks('PUT', url, { groups: ['lists', 'meals'] });
    await asks('PUT', url, { groups: null });
    await asks('PUT', url, { localOnly: false });
    await free('PUT', url, { localOnly: true });
    await free('PUT', url, { enabled: false });
    expect((await state()).members.find((m) => m.memberId === mia.member.id)).toMatchObject({ localOnly: true, groups: null, dailyMessages: null });
    expect(await logged('Changed limits on Ember for Mia')).toBeGreaterThan(0);

    // A grown-up's limits are not a child's safeguard.
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await free('PUT', `/api/admin/ember/members/${sam.member.id}`, { dailyMessages: 500, localOnly: true });
    await free('PUT', `/api/admin/ember/members/${sam.member.id}`, { localOnly: false });
  });

  it('is asked to allow cloud AI again only where that reaches a child', async () => {
    await free('PUT', CONFIG, { privacy: { allowCloud: false } });
    await free('PUT', CONFIG, { privacy: { allowCloud: true } });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    await free('PUT', `/api/admin/ember/members/${mia.member.id}`, { enabled: true, parentPin: TEST_PIN });
    await free('PUT', CONFIG, { privacy: { allowCloud: false } });
    await asks('PUT', CONFIG, { privacy: { allowCloud: true } });

    // Mia's own local-only choice is hers to switch off again, so it is asked all the same.
    await free('PUT', CONFIG, { privacy: { allowCloud: false } });
    const own = await t.app.inject({ method: 'PUT', url: '/api/assistant/personal', headers: { cookie: mia.cookie }, payload: { localOnly: true } });
    expect(own.statusCode).toBe(200);
    await asks('PUT', CONFIG, { privacy: { allowCloud: true } });
  });
});

describe('provider keys and the public demo', () => {
  const custom = { kind: 'custom', label: 'Mine', location: 'local', baseUrl: 'http://192.168.1.50:8000/v1', apiKey: 'sk-local-abcdefghijklmnop', models: [] };

  it('clears a saved key when a custom provider is pointed somewhere else', async () => {
    const created = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', custom);
    expect(created.status).toBe(200);
    const row = () => assistantState(t.app).ember.provider(created.body.id)!;
    expect(row().apiKey).toBe(custom.apiKey);
    // The same address (or a new label) keeps the key; the masked value sent back changes nothing.
    await t.api('PUT', `/api/admin/ember/providers/${created.body.id}`, { label: 'Renamed', baseUrl: 'http://192.168.1.50:8000/v1/', apiKey: created.body.apiKey });
    expect(row().apiKey).toBe(custom.apiKey);
    // A new address without a new key does not carry the old key along.
    const moved = await t.api('PUT', `/api/admin/ember/providers/${created.body.id}`, { baseUrl: 'http://192.168.1.51:9000/v1', apiKey: created.body.apiKey });
    expect(moved.status).toBe(200);
    expect(row().apiKey).toBe('');
    // A new address with a new key is fine.
    await t.api('PUT', `/api/admin/ember/providers/${created.body.id}`, { baseUrl: 'http://192.168.1.52:9000/v1', apiKey: 'sk-new-abcdefghijklmnop' });
    expect(row().apiKey).toBe('sk-new-abcdefghijklmnop');
  });

  it('clears a saved key when an Ollama or LM Studio server is pointed somewhere else', async () => {
    for (const kind of ['ollama', 'lmstudio'] as const) {
      const created = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind, baseUrl: 'http://192.168.1.60:11434/v1', apiKey: 'sk-local-abcdefghijklmnop', models: [] });
      expect(created.status).toBe(200);
      const url = `/api/admin/ember/providers/${created.body.id}`;
      const key = () => assistantState(t.app).ember.provider(created.body.id)!.apiKey;
      await t.api('PUT', url, { baseUrl: 'http://192.168.1.60:11434/v1/', apiKey: created.body.apiKey });
      expect(key(), kind).toBe('sk-local-abcdefghijklmnop');
      await t.api('PUT', url, { baseUrl: 'http://192.168.1.61:11434/v1', apiKey: created.body.apiKey });
      expect(key(), kind).toBe('');
    }
  });

  it('refuses to add, change, test or list models for providers on the demo', async () => {
    const created = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', custom);
    t.app.config.demo = true;
    try {
      for (const [method, url, body] of [
        ['POST', '/api/admin/ember/providers', custom],
        ['PUT', `/api/admin/ember/providers/${created.body.id}`, { label: 'x' }],
        ['POST', `/api/admin/ember/providers/${created.body.id}/test`, undefined],
        ['GET', `/api/admin/ember/providers/${created.body.id}/models`, undefined],
        ['DELETE', `/api/admin/ember/providers/${created.body.id}`, undefined],
      ] as const) {
        const res = await t.api(method, url, body);
        expect(res.status, `${method} ${url}`).toBe(403);
        expect((res.body as { error: string }).error).toBe('demo');
      }
    } finally {
      t.app.config.demo = false;
    }
  });
});
