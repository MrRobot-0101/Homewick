/**
 * Homewick rebrand: names, and how sign-ins and calendars carry over from the old "hearth" ones.
 *
 * From 0.8.7 the cookies, ICS PRODID and UIDs, and calendar file name use Homewick names. A sign-in from
 * before keeps working (its old cookies are moved to the new names), exports from before are still
 * recognised on re-import, and the health endpoint still answers "hearth" for Android apps from before
 * 0.8.7. Also pinned: the PWA manifest's id and start_url, and the Android app id and resource names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT } from '@homewick/shared';
import { COOKIE, LEGACY_COOKIE } from '../core/auth.js';
import { DEVICE_COOKIE, LEGACY_DEVICE_COOKIE } from '../core/trust.js';
import { buildIcs } from '../modules/calendar/ics.js';
import { buildFeed } from '../modules/discover/feeds/ics.js';
import { createTestApp, type TestApp } from './helpers.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), 'utf8');
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '').split('\r\n');

describe('brand wording', () => {
  it('names the product Homewick by RalphTech, with no former name shown', () => {
    expect(PRODUCT).toMatchObject({
      name: 'Homewick',
      vendor: 'RalphTech',
      fullName: 'Homewick by RalphTech',
      tagline: 'Your home. Your life. Your way.',
      domain: 'homewick.app',
      url: 'https://homewick.app',
    });
    expect(PRODUCT).not.toHaveProperty('formerName');
  });
});

describe('calendar feeds use Homewick names', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('uses the Homewick PRODID and @homewick UIDs, and names the calendar after the household', async () => {
    const made = await t.api<{ id: string }>('POST', '/api/events', {
      title: 'Swimming',
      allDay: false,
      start: '2026-03-03T09:00:00.000Z',
      end: '2026-03-03T10:00:00.000Z',
      memberIds: [t.admin.id],
    });
    expect(made.status).toBe(200);
    const info = await t.api<{ icsUrl: string }>('GET', '/api/calendar/export');
    const res = await t.app.inject({ method: 'GET', url: new URL(info.body.icsUrl).pathname });
    expect(res.statusCode).toBe(200);
    const lines = unfold(res.body);
    expect(lines).toContain('PRODID:-//Homewick//Family Hub//EN');
    expect(lines).toContain(`UID:${made.body.id}@homewick`);
    expect(lines).toContain('X-WR-CALNAME:Test Family');
    expect(res.headers['content-disposition']).toBe('inline; filename="homewick.ics"');
    expect(res.body).not.toMatch(/hearth/i);
  });

  it('falls back to the product name, not Hearth, when the household has no name', () => {
    const lines = unfold(buildIcs({ name: '', timezone: 'Europe/London', events: [], categories: [], members: [], birthdayCategoryId: null }));
    expect(lines).toContain('X-WR-CALNAME:Homewick');
    expect(lines.filter((l) => l.startsWith('NAME:')).every((l) => l === 'NAME:Homewick')).toBe(true);
    expect(lines).toContain('PRODID:-//Homewick//Family Hub//EN');
  });

  it('uses the Homewick PRODID for Discover feeds', () => {
    const lines = unfold(buildFeed({ name: 'Homewick: Member days', description: 'Found by Homewick Discover', timezone: 'Europe/London', items: [] }));
    expect(lines).toContain('PRODID:-//Homewick//Discover//EN');
    expect(lines).toContain('X-WR-CALNAME:Homewick: Member days');
  });
});

describe('sign-ins carry over to the new cookie names', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('signs in with the homewick_session and homewick_device cookies', async () => {
    expect([COOKIE, DEVICE_COOKIE]).toEqual(['homewick_session', 'homewick_device']);
    expect(t.cookie).toMatch(/(^|; )homewick_session=.+/);
    expect(t.cookie).toMatch(/(^|; )homewick_device=.+/);
    const me = await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: t.cookie } });
    expect((me.json() as { session: unknown }).session).not.toBeNull();
  });

  it('keeps a sign-in from before 0.8.7: the old cookies still work and are copied to the new names', async () => {
    expect([LEGACY_COOKIE, LEGACY_DEVICE_COOKIE]).toEqual(['hearth_session', 'hearth_device']);
    // The same credentials, as a browser signed in before 0.8.7 holds them.
    const old = t.cookie.replace(/(^|; )homewick_session=/, '$1hearth_session=').replace(/(^|; )homewick_device=/, '$1hearth_device=');
    expect(old).not.toMatch(/homewick_/);
    const res = await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: old } });
    expect(res.statusCode).toBe(200);
    const set = res.cookies;
    expect(set.find((c) => c.name === 'homewick_session')?.value).toBe(/hearth_session=([^;]+)/.exec(old)![1]);
    expect(set.find((c) => c.name === 'homewick_device')?.value).toBe(/hearth_device=([^;]+)/.exec(old)![1]);
    // The old ones are left to expire by themselves, so going back to an earlier release keeps people signed in.
    for (const name of ['hearth_session', 'hearth_device']) expect(set.find((c) => c.name === name), name).toBeUndefined();
    // Signing out clears both names.
    const out = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: old } });
    expect(out.cookies.filter((c) => c.value === '').map((c) => c.name).sort()).toEqual(expect.arrayContaining(['hearth_session', 'homewick_session']));
  });

  it('still answers the health check as "hearth": Android apps from before 0.8.7 only connect to that', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json()).toMatchObject({ ok: true, name: 'hearth' });
  });
});

describe('installed web app', () => {
  const config = read('web/vite.config.ts');
  const manifest = config.slice(config.indexOf('manifest: {'), config.indexOf('share_target'));

  it('keeps the manifest id and start_url, so installed apps update instead of installing twice', () => {
    // No explicit id: the id is the start_url, '/', exactly as before the rename.
    expect(manifest).not.toMatch(/^\s*id:/m);
    expect(manifest).toMatch(/^\s*start_url: '\/',$/m);
    expect(manifest).toMatch(/^\s*scope: '\/',$/m);
    expect(config).toMatch(/useCredentials: true,/);
  });

  it('is called Homewick, in Woodland colours, with the same icon paths', () => {
    expect(manifest).toMatch(/^\s*name: 'Homewick',$/m);
    expect(manifest).toMatch(/^\s*short_name: 'Homewick',$/m);
    expect(manifest).toMatch(/theme_color: '#123D30'/);
    expect(manifest).toMatch(/background_color: '#F5F1E8'/);
    expect(manifest).not.toMatch(/Hearth/);
    for (const icon of ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/badge-96.png', 'icons/apple-touch-icon-180.png', 'favicon.svg', 'favicon.ico']) {
      expect(fs.existsSync(path.join(repo, 'web/public', icon)), icon).toBe(true);
    }
    const html = read('web/index.html');
    expect(html).toContain('<title>Homewick</title>');
    expect(html).not.toMatch(/Hearth/);
  });

  it('ships brand artwork with no scripts, styles, event handlers or outside references', () => {
    const svgs = ['web/public/icon.svg', 'web/public/favicon.svg', 'web/public/icons/icon-maskable.svg', 'android-app/www/icon.svg']
      .concat(fs.readdirSync(path.join(repo, 'web/public/brand')).map((f) => `web/public/brand/${f}`));
    for (const file of svgs) {
      const svg = read(file);
      const tags = new Set([...svg.matchAll(/<([a-zA-Z][\w:-]*)/g)].map((m) => m[1]));
      expect([...tags].filter((tag) => !['svg', 'title', 'g', 'path', 'rect', 'circle'].includes(tag)), file).toEqual([]);
      expect(svg, file).not.toMatch(/\son\w+=|href|url\(|<script|<style|javascript:|data:/i);
    }
    // The in-app Logo draws from path data only.
    const art = read('web/src/ui/logoArt.ts');
    const paths = [...art.matchAll(/(?:d|house|ground): '([^']*)'/g)].map((m) => m[1]);
    expect(paths.length).toBe(2 + 8 + 11); // mark outline and ground, "homewick", "by RalphTech"
    for (const d of paths) expect(d).toMatch(/^[MLHVCSQTAZmlhvcsqtaz0-9.,\s-]+$/);
  });
});

describe('Android app', () => {
  const res = 'android-app/android/app/src/main/res';

  it('has no Hearth names left in the app, only the server API name it checks for', () => {
    const skip = new Set(['node_modules', 'build', '.gradle', 'package-lock.json']);
    const found: string[] = [];
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(path.join(repo, rel), { withFileTypes: true })) {
        if (skip.has(e.name)) continue;
        const r = `${rel}/${e.name}`;
        if (/hearth/i.test(e.name)) found.push(r);
        if (e.isDirectory()) walk(r);
        else if (/\.(java|xml|ts|mjs|js|json|html|css|gradle)$/.test(e.name)) {
          read(r).split('\n').forEach((line, i) => {
            if (/hearth/i.test(line.replace(/data\.name === 'hearth'|"hearth" on servers that have not switched yet/g, ''))) found.push(`${r}:${i + 1}`);
          });
        }
      }
    };
    walk('android-app');
    expect(found).toEqual([]);
  });

  it('uses the Homewick app id everywhere', () => {
    expect(read('android-app/capacitor.config.ts')).toMatch(/appId: 'app\.homewick',/);
    expect(read('android-app/android/app/build.gradle')).toMatch(/applicationId "app\.homewick"/);
    expect(read('android-app/android/app/build.gradle')).toMatch(/namespace = "app\.homewick"/);
    const strings = read(`${res}/values/strings.xml`);
    expect(strings).toContain('<string name="app_name">Homewick</string>');
    expect(strings).toContain('<string name="package_name">app.homewick</string>');
    expect(strings).toContain('<string name="custom_url_scheme">app.homewick</string>');
  });

  it('has every launcher, notification and splash image its resources refer to', () => {
    const densities = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
    const exists = (rel: string) => fs.existsSync(path.join(repo, res, rel));
    for (const d of densities) {
      for (const f of ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground', 'ic_launcher_monochrome']) expect(exists(`mipmap-${d}/${f}.png`), `${d} ${f}`).toBe(true);
      expect(exists(`drawable-${d}/ic_stat_homewick.png`), `${d} ic_stat_homewick`).toBe(true);
      expect(exists(`drawable-port-${d}/splash.png`) && exists(`drawable-land-${d}/splash.png`), `${d} splash`).toBe(true);
    }
    // The web app asks Android for this small icon by name.
    expect(read('web/src/native/reminders.ts')).toContain("const SMALL_ICON = 'ic_stat_homewick';");

    const colours = fs.readdirSync(path.join(repo, res)).filter((d) => d.startsWith('values')).map((d) => fs.readdirSync(path.join(repo, res, d)).map((f) => read(`${res}/${d}/${f}`)).join('\n')).join('\n');
    for (const file of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      const xml = read(`${res}/mipmap-anydpi-v26/${file}`);
      expect(xml).toMatch(/^<\?xml version="1\.0" encoding="utf-8"\?>\n<adaptive-icon [^>]+>[\s\S]*<\/adaptive-icon>\n$/);
      for (const [, kind, name] of xml.matchAll(/@(mipmap|color|drawable)\/(\w+)/g)) {
        if (kind === 'color') expect(colours, name).toContain(`<color name="${name}">`);
        else expect(densities.every((d) => exists(`${kind}-${d}/${name}.png`)), name).toBe(true);
      }
    }
  });
});
