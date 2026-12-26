/**
 * Children and learned interests (0.9.1): nothing is learned about a child, and Ember suggests nothing to them
 * unprompted, until an admin turns it on for that child. Only an admin can; the child can always turn it off.
 * What was learned about children before this rule is removed once, when Homewick is upgraded.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChildLearning, ProactiveSettings, TasteProfile } from '@homewick/shared';
import { runMigrations } from '../../../core/db.js';
import { createTestApp, type TestApp, TEST_PIN } from '../../../test/helpers.js';
import { discoverMigrations } from '../store.js';

let t: TestApp;
let robin: { cookie: string; member: { id: string } };
let jo: { cookie: string; member: { id: string } };

const as = async <T = any>(cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : null) as T };
};
const count = (table: string, member: string) => (t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE member_id = ?`).get(member) as { n: number }).n;
const taste = async (cookie: string) => (await as<TasteProfile>(cookie, 'GET', '/api/discover/taste')).body;

beforeAll(async () => {
  t = await createTestApp();
  robin = await t.addMember({ name: 'Robin', role: 'child', birthday: '2016-04-02' });
  jo = await t.addMember({ name: 'Jo', role: 'adult' });
});
afterAll(async () => {
  await t.close();
});

describe('learning about a child', () => {
  it('is off to begin with: nothing is recorded, and the child cannot turn it on', async () => {
    const p = await taste(robin.cookie);
    expect(p).toMatchObject({ learning: false, needsParent: true, inferred: [] });

    expect((await as(robin.cookie, 'POST', '/api/discover/taste/saved', { categories: ['museum'] })).status).toBe(200);
    expect((await as(robin.cookie, 'POST', '/api/discover/suggestions/idea-cinema/open')).status).toBe(200);
    expect(count('planner_signals', robin.member.id)).toBe(0);
    expect(count('discover_idea_taps', robin.member.id)).toBe(0);

    expect((await as(robin.cookie, 'POST', '/api/discover/taste/action', { action: 'learning-on' })).status).toBe(403);
    expect((await as(robin.cookie, 'PUT', '/api/discover/personalisation', { enabled: true })).status).toBe(403);
    expect((await as(robin.cookie, 'GET', '/api/discover/personalisation')).body).toEqual({ available: false, enabled: false });
    expect((await taste(robin.cookie)).learning).toBe(false);

    // No unprompted suggestions either.
    expect((await as<ProactiveSettings>(robin.cookie, 'GET', '/api/discover/proactive/settings')).body.enabled).toBe(false);
    expect((await as(robin.cookie, 'GET', '/api/discover/proactive')).body).toBeNull();
    expect(count('planner_proactive', robin.member.id)).toBe(0);

    // What the child tells Ember themselves still counts.
    expect((await as(robin.cookie, 'PUT', '/api/discover/taste', { explicit: { interests: ['dinosaurs'] } })).status).toBe(200);
    expect((await taste(robin.cookie)).explicit.interests).toEqual(['dinosaurs']);
  });

  it('leaves grown-ups as they were: on unless they turn it off', async () => {
    expect(await taste(jo.cookie)).toMatchObject({ learning: true });
    expect((await taste(jo.cookie)).needsParent).toBeUndefined();
    await as(jo.cookie, 'POST', '/api/discover/taste/saved', { categories: ['museum'] });
    expect(count('planner_signals', jo.member.id)).toBe(1);
    expect((await as<ProactiveSettings>(jo.cookie, 'GET', '/api/discover/proactive/settings')).body.enabled).toBe(true);
  });

  it('only an admin can turn it on, and only for a child', async () => {
    const url = `/api/discover/planner/children/${robin.member.id}`;
    expect((await as(robin.cookie, 'PUT', url, { learning: true })).status).toBe(403);
    expect((await as(jo.cookie, 'PUT', url, { learning: true })).status).toBe(403);
    expect((await as(jo.cookie, 'GET', '/api/discover/planner/children')).status).toBe(403);
    expect((await t.api('PUT', `/api/discover/planner/children/${jo.member.id}`, { learning: true })).status).toBe(400);
    expect((await t.api('PUT', '/api/discover/planner/children/nobody', { learning: true })).status).toBe(404);
    expect((await t.api<ChildLearning[]>('GET', '/api/discover/planner/children')).body).toEqual([{ memberId: robin.member.id, name: 'Robin', learning: false }]);

    const on = await t.api<ChildLearning[]>('PUT', url, { learning: true });
    expect(on.status).toBe(200);
    expect(on.body).toEqual([{ memberId: robin.member.id, name: 'Robin', learning: true }]);

    const p = await taste(robin.cookie);
    expect(p.learning).toBe(true);
    expect(p.needsParent).toBeUndefined();
    await as(robin.cookie, 'POST', '/api/discover/taste/saved', { categories: ['museum'] });
    expect(count('planner_signals', robin.member.id)).toBe(1);
    expect((await taste(robin.cookie)).inferred.map((x) => x.topic)).toContain('museum');
    expect((await as<ProactiveSettings>(robin.cookie, 'GET', '/api/discover/proactive/settings')).body.enabled).toBe(true);
  });

  it('the child can turn it off, and back on while the admin allows it', async () => {
    expect((await as(robin.cookie, 'POST', '/api/discover/taste/action', { action: 'learning-off' })).status).toBe(200);
    expect((await taste(robin.cookie)).learning).toBe(false);
    expect(count('planner_signals', robin.member.id)).toBe(0);
    expect((await as(robin.cookie, 'POST', '/api/discover/taste/action', { action: 'learning-on' })).status).toBe(200);
    expect((await taste(robin.cookie)).learning).toBe(true);
  });

  it('an admin turning it off removes what was learned and stops it again', async () => {
    await as(robin.cookie, 'POST', '/api/discover/taste/saved', { categories: ['farm'] });
    await as(robin.cookie, 'POST', '/api/discover/suggestions/idea-cinema/open');
    await as(robin.cookie, 'POST', '/api/discover/taste/action', { action: 'pin', topic: 'farm' });
    expect(count('planner_signals', robin.member.id)).toBe(1);
    expect(count('discover_idea_taps', robin.member.id)).toBe(1);
    expect(count('planner_taste_topics', robin.member.id)).toBe(1);

    const off = await t.api<ChildLearning[]>('PUT', `/api/discover/planner/children/${robin.member.id}`, { learning: false });
    expect(off.body).toEqual([{ memberId: robin.member.id, name: 'Robin', learning: false }]);
    for (const table of ['planner_signals', 'discover_idea_taps', 'planner_taste_topics']) expect(count(table, robin.member.id), table).toBe(0);
    expect(await taste(robin.cookie)).toMatchObject({ learning: false, needsParent: true, inferred: [] });
    expect((await as(robin.cookie, 'POST', '/api/discover/taste/action', { action: 'learning-on' })).status).toBe(403);
    // Jo's own profile is untouched.
    expect(count('planner_signals', jo.member.id)).toBe(1);
  });

  it('turning it off for someone made a child keeps what was learned while they were a grown-up', async () => {
    const lee = await t.addMember({ name: 'Lee', role: 'adult' });
    const tables = ['planner_signals', 'discover_idea_taps', 'planner_taste_topics', 'planner_place_marks', 'planner_proactive'];
    const learned = (day: string, key: string) => {
      const db = t.app.db;
      db.prepare('INSERT INTO planner_signals (member_id, topic, kind, day) VALUES (?, ?, ?, ?)').run(lee.member.id, key, 'save', day);
      db.prepare('INSERT INTO discover_idea_taps VALUES (?, ?, ?)').run(lee.member.id, key, day);
      db.prepare('INSERT INTO planner_place_marks (member_id, place_id, mark, created_at) VALUES (?, ?, ?, ?)').run(lee.member.id, key, 'been', `${day}T10:00:00.000Z`);
      db.prepare('INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(key, lee.member.id, 'weekend', key, 'A day out', 'Test', '{}', `${day}T10:00:00.000Z`);
    };
    learned('2020-05-01', 'before');
    t.app.db.prepare('INSERT INTO planner_taste_topics (member_id, topic, pinned) VALUES (?, ?, 1)').run(lee.member.id, 'museum');
    const url = `/api/discover/planner/children/${lee.member.id}`;
    const role = async (next: 'adult' | 'child') => expect((await t.api('PATCH', `/api/members/${lee.member.id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);

    await role('child');
    expect((await t.api('PUT', url, { learning: false })).status).toBe(200);
    for (const table of tables) expect(count(table, lee.member.id), table).toBe(1);

    // What is recorded once they are a child still goes.
    learned('2099-01-01', 'since');
    expect((await t.api('PUT', url, { learning: false })).status).toBe(200);
    for (const table of tables) expect(count(table, lee.member.id), table).toBe(1);
  });

  const tables = ['planner_signals', 'discover_idea_taps', 'planner_taste_topics', 'planner_place_marks', 'planner_proactive'];
  const learnedAbout = (member: string, day: string, key: string) => {
    const db = t.app.db;
    db.prepare('INSERT INTO planner_signals (member_id, topic, kind, day) VALUES (?, ?, ?, ?)').run(member, key, 'save', day);
    db.prepare('INSERT INTO discover_idea_taps VALUES (?, ?, ?)').run(member, key, day);
    db.prepare('INSERT INTO planner_taste_topics (member_id, topic, pinned) VALUES (?, ?, 1)').run(member, key);
    db.prepare('INSERT INTO planner_place_marks (member_id, place_id, mark, created_at) VALUES (?, ?, ?, ?)').run(member, key, 'been', `${day}T10:00:00.000Z`);
    db.prepare('INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(`${member}-${key}`, member, 'weekend', key, 'A day out', 'Test', '{}', `${day}T10:00:00.000Z`);
  };
  const roleOf = async (member: string, role: 'adult' | 'child') => expect((await t.api('PATCH', `/api/members/${member}`, { role, parentPin: TEST_PIN })).status).toBe(200);
  const learningOff = async (member: string) => expect((await t.api('PUT', `/api/discover/planner/children/${member}`, { learning: false })).status).toBe(200);

  it('turning it off removes what was learned about a child whose role was changed by mistake and put back', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    learnedAbout(mia.member.id, '2020-05-01', 'before');
    await roleOf(mia.member.id, 'adult');
    await roleOf(mia.member.id, 'child');
    await learningOff(mia.member.id);
    for (const table of tables) expect(count(table, mia.member.id), table).toBe(0);
  });

  it('turning it off for someone who was a child first keeps only what was recorded while they were a grown-up', async () => {
    const ash = await t.addMember({ name: 'Ash', role: 'child', pin: '1357' });
    learnedAbout(ash.member.id, '2020-05-01', 'as-a-child');
    await roleOf(ash.member.id, 'adult');
    t.app.db.prepare("UPDATE members SET grown_up_since = '2021-01-01T00:00:00.000Z' WHERE id = ?").run(ash.member.id);
    learnedAbout(ash.member.id, '2022-05-01', 'as-a-grown-up');
    await roleOf(ash.member.id, 'child');
    learnedAbout(ash.member.id, '2099-01-01', 'since');
    await learningOff(ash.member.id);
    // Topics carry no date, so none of theirs stay.
    for (const table of tables) expect(count(table, ash.member.id), table).toBe(table === 'planner_taste_topics' ? 0 : 1);
    expect(t.app.db.prepare('SELECT day FROM planner_signals WHERE member_id = ?').all(ash.member.id)).toEqual([{ day: '2022-05-01' }]);
  });
});

describe('upgrading to 0.9.1', () => {
  it('removes what was learned about children, keeps what they told Ember, and leaves grown-ups alone', async () => {
    const db = t.app.db;
    const day = '2026-12-01';
    // A household as 0.9.1 left it: the step has not run, and learning was on for everyone.
    db.exec("DROP TABLE discover_child_learning; DELETE FROM _migrations WHERE id = 'discover-012-child-learning';");
    for (const m of [robin.member.id, jo.member.id]) {
      db.prepare('DELETE FROM planner_signals WHERE member_id = ?').run(m);
      db.prepare('INSERT INTO planner_signals (member_id, topic, kind, day) VALUES (?, ?, ?, ?)').run(m, 'museum', 'save', day);
      db.prepare('INSERT OR REPLACE INTO discover_idea_taps VALUES (?, ?, ?)').run(m, 'cinema', day);
      db.prepare('INSERT OR REPLACE INTO planner_taste_topics (member_id, topic, pinned) VALUES (?, ?, 1)').run(m, 'museum');
      db.prepare('INSERT OR REPLACE INTO planner_place_marks (member_id, place_id, mark, created_at) VALUES (?, ?, ?, ?)').run(m, 'place-been', 'been', `${day}T10:00:00.000Z`);
      db.prepare('INSERT OR REPLACE INTO planner_place_marks (member_id, place_id, mark, created_at) VALUES (?, ?, ?, ?)').run(m, 'place-never', 'never', `${day}T10:00:00.000Z`);
      db.prepare('INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(`s-${m}`, m, 'weekend', 'wk:test', 'Saturday looks free', 'Test', '{}', `${day}T10:00:00.000Z`);
    }
    // A second child who has never opened the planner (no planner_taste row).
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    db.prepare('INSERT INTO planner_signals (member_id, topic, kind, day) VALUES (?, ?, ?, ?)').run(kit.member.id, 'farm', 'save', day);
    expect(db.prepare('SELECT 1 FROM planner_taste WHERE member_id = ?').get(kit.member.id)).toBeUndefined();

    runMigrations(db, discoverMigrations);

    for (const child of [robin.member.id, kit.member.id]) {
      for (const table of ['planner_signals', 'discover_idea_taps', 'planner_taste_topics', 'planner_proactive']) expect(count(table, child), `${table} ${child}`).toBe(0);
      // Older history cannot rebuild the profile if an admin turns learning on later.
      const row = db.prepare('SELECT reset_at, explicit FROM planner_taste WHERE member_id = ?').get(child) as { reset_at: string | null; explicit: string };
      expect(row.reset_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    // "Never suggest again" is a choice, not a guess: kept. What Robin told Ember is kept.
    expect((db.prepare('SELECT place_id, mark FROM planner_place_marks WHERE member_id = ?').all(robin.member.id) as { place_id: string; mark: string }[])).toEqual([{ place_id: 'place-never', mark: 'never' }]);
    expect((await taste(robin.cookie)).explicit.interests).toEqual(['dinosaurs']);
    expect(await taste(robin.cookie)).toMatchObject({ learning: false, needsParent: true, inferred: [] });
    // Nobody is switched on by the upgrade.
    expect((db.prepare('SELECT COUNT(*) AS n FROM discover_child_learning').get() as { n: number }).n).toBe(0);

    // The grown-up's profile is untouched.
    expect(count('planner_signals', jo.member.id)).toBe(1);
    expect(count('discover_idea_taps', jo.member.id)).toBe(1);
    expect(count('planner_taste_topics', jo.member.id)).toBe(1);
    expect(count('planner_place_marks', jo.member.id)).toBe(2);
    expect(count('planner_proactive', jo.member.id)).toBe(1);
    expect((await taste(jo.cookie)).learning).toBe(true);

    // Running it again changes nothing.
    expect(() => runMigrations(db, discoverMigrations)).not.toThrow();
    expect(count('planner_signals', jo.member.id)).toBe(1);
  });
});
