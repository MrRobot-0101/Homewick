#!/usr/bin/env node
/**
 * Ember "things to do" evaluation against a real household (0.9.3). Asks Ember the same twelve questions as the
 * fixture evaluation (server/src/modules/assistant/ember-things.eval.test.ts), through the household's own chat
 * route, as a signed-in member, and reports what came back: which tools Ember used, the pick cards, the reply, and
 * checks that need no judgement (every pick card opens; every £ figure in the reply is one the cards or tools gave).
 *
 * This uses the household's real AI provider: each question is one Ember message (it counts against the household's
 * Ember limits and, on Homewick Cloud, its AI allowance). Nothing is booked, saved or added to a calendar.
 *
 * Usage (Node 22+, no dependencies):
 *   HOMEWICK_URL=https://<household>.homewick.app HOMEWICK_COOKIE_FILE=./cookie.txt node scripts/ember-eval-live.mjs [--only 3] [--out report.json]
 *
 * HOMEWICK_COOKIE_FILE holds the `cookie` header of a signed-in grown-up's browser session (from the browser's
 * developer tools: Network → any /api request → Request headers → cookie). It is read, sent only to HOMEWICK_URL and
 * never printed. Delete the file afterwards (or sign that session out).
 */
import { readFileSync, writeFileSync } from 'node:fs';

export const PROMPTS = [
  "What's on for the kids this weekend?",
  'Rainy day ideas tomorrow under £20',
  'Somewhere good for lunch near us on Saturday with a high chair',
  'Cinema times Friday',
  'Plan Saturday for four of us under £40',
  'Something to do tonight',
  'A proper day out on Saturday, somewhere special',
  'Free things to do on Saturday',
  'Somewhere indoors for the little one where I can change a nappy',
  'Is the model village open this weekend?',
  'Just me, cheap eats on Saturday evening',
  "What's the panto like on Saturday? We're a family of four.",
];

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const base = (process.env.HOMEWICK_URL ?? '').replace(/\/+$/, '');
const cookieFile = process.env.HOMEWICK_COOKIE_FILE;
if (!/^https?:\/\/[^/]+$/.test(base) || !cookieFile) {
  console.error('Set HOMEWICK_URL (https://… with no path) and HOMEWICK_COOKIE_FILE (a file holding a signed-in cookie header).');
  process.exit(2);
}
const cookie = readFileSync(cookieFile, 'utf8').trim();
const headers = { cookie, accept: 'application/json' };

async function api(path) {
  const res = await fetch(base + path, { headers, redirect: 'manual' });
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}

async function ask(message) {
  const res = await fetch(`${base}/api/assistant/chat`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ message }), redirect: 'manual' });
  if (res.status !== 200) return { error: `HTTP ${res.status}` };
  const text = await res.text();
  const frames = text.split('\n\n').filter((f) => f.startsWith('data: ')).map((f) => JSON.parse(f.slice(6)));
  const done = frames.find((f) => f.type === 'done');
  const failed = frames.find((f) => f.type === 'error');
  return { tools: frames.filter((f) => f.type === 'tool').map((f) => f.label), reply: done?.message.text ?? '', actions: done?.message.actions ?? [], error: failed?.message };
}

const money = (s) => [...String(s).matchAll(/£\s?(\d+(?:\.\d\d)?)/g)].map((m) => Number(m[1]));

async function check(r) {
  const notes = [];
  const amounts = new Set();
  for (const a of r.actions.filter((x) => x.kind === 'pick')) {
    if (a.pick?.type === 'event') {
      const ev = await api(`/api/discover/local/${encodeURIComponent(a.pick.eventId)}`);
      if (ev.status !== 200) notes.push(`card does not open: ${a.label}`);
      else for (const v of [ev.body.priceMin, ev.body.priceMax]) if (typeof v === 'number') amounts.add(v);
      a.shown = ev.status === 200 ? `${ev.body.title} | ${ev.body.startDate} ${ev.body.startTime ?? ''} | ${ev.body.free ? 'Free' : ev.body.priceMin ?? 'price not listed'} | ${ev.body.sources?.map((s) => s.label).join(', ')}` : 'gone';
    } else if (a.pick?.place) {
      for (const v of money(a.pick.place.price)) amounts.add(v);
      a.shown = `${a.pick.place.name} | ${a.pick.place.kind} | ${a.pick.place.hours ?? 'hours not listed'} | ${a.pick.place.price}${a.pick.place.hygiene ? ` | hygiene ${a.pick.place.hygiene.rating}` : ''}`;
    }
  }
  // £ figures Ember used that no card shows: party totals (price × people) are fine, anything else is worth a look.
  const unexplained = money(r.reply).filter((v) => ![...amounts].some((p) => Math.abs(v - p) < 0.005 || (p > 0 && Math.abs(v / p - Math.round(v / p)) < 0.001 && v / p <= 10)));
  if (unexplained.length) notes.push(`£ figures not on any card (check against the tool results): ${unexplained.join(', ')}`);
  if (/£/.test(r.reply) && !r.actions.some((x) => x.kind === 'pick') && !r.tools.some((t) => /Plan/i.test(t))) notes.push('prices mentioned without any pick card');
  return notes;
}

const only = opt('only') ? [Number(opt('only')) - 1] : PROMPTS.map((_, i) => i);
const report = [];
for (const i of only) {
  const prompt = PROMPTS[i];
  process.stdout.write(`\n### ${i + 1}. ${prompt}\n`);
  const r = await ask(prompt);
  if (r.error) {
    console.log(`  error: ${r.error}`);
    report.push({ prompt, error: r.error });
    continue;
  }
  const notes = await check(r);
  console.log(`  tools: ${r.tools.join(' → ') || '(none)'}`);
  console.log(`  reply: ${r.reply.replace(/\n+/g, ' ¶ ')}`);
  for (const a of r.actions) console.log(`  ${a.kind === 'pick' ? 'card' : 'chip'}: ${a.shown ?? a.label}${a.pick?.why ? `  — why: ${a.pick.why}` : ''}`);
  for (const n of notes) console.log(`  CHECK: ${n}`);
  report.push({ prompt, tools: r.tools, reply: r.reply, actions: r.actions.map((a) => ({ kind: a.kind, label: a.label, shown: a.shown, why: a.pick?.why ?? null })), notes });
}
if (opt('out')) writeFileSync(opt('out'), JSON.stringify(report, null, 2));
console.log(`\n${report.filter((r) => r.error || r.notes?.length).length} of ${report.length} questions need a look.`);
