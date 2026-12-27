import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SWITCHABLE_AREAS } from '../../shell/areas';
import { PREF_GROUPS } from '../notifications/NotificationSettings';
import { searchable, searchSettings, wordsOf, type Searcher } from './search';
import { AREA_WORDS, NOTIFICATION_WORDS, SEARCH_INDEX } from './searchIndex';
import { canOpen, SECTIONS } from './sections';

const admin: Searcher = { isAdmin: true, isAdult: true, cloud: false, ember: true, enabled: () => true, offered: () => true, entitled: () => true };
const adult: Searcher = { ...admin, isAdmin: false };
const child: Searcher = { ...adult, isAdult: false };

const names = (text: string, p: Searcher = admin) => searchSettings(text, p).map((f) => (f.setting ? `${f.section.title}: ${f.setting}` : f.section.title));
const all = (p: Searcher) => searchable(p).map((c) => c.key);

describe('the list of settings the search box can find', () => {
  it('has every section of Settings, and none that is gone', () => {
    // A section that is missing: add it to SEARCH_INDEX in searchIndex.ts, with the words people would look for it by.
    expect(Object.keys(SEARCH_INDEX).sort()).toEqual(SECTIONS.map((s) => s.slug).sort());
    for (const [slug, entry] of Object.entries(SEARCH_INDEX)) expect(wordsOf(entry.words).length, slug).toBeGreaterThan(0);
  });

  it('finds every section by its own name', () => {
    for (const s of SECTIONS) expect(searchSettings(s.title, admin).map((f) => f.key), s.title).toContain(s.slug);
  });

  it('has other words for every area and every kind of notification', () => {
    expect(Object.keys(AREA_WORDS).sort()).toEqual(SWITCHABLE_AREAS.map((a) => a.module as string).sort());
    expect(Object.keys(NOTIFICATION_WORDS).sort()).toEqual(PREF_GROUPS.flatMap((g) => g.rows.map((r) => r.key as string)).sort());
  });

  it('jumps only to headings and labels that are written on a page', () => {
    const features = fileURLToPath(new URL('..', import.meta.url));
    const pages = readdirSync(features, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
      .map((f) => readFileSync(path.join(features, f), 'utf8'))
      .join('\n');
    for (const [slug, { settings }] of Object.entries(SEARCH_INDEX)) {
      for (const s of settings) {
        const at = s.at === null ? [] : typeof s.at === 'object' ? s.at : [s.at ?? s.title];
        for (const label of at) expect(pages.includes(`"${label}"`) || pages.includes(`'${label}'`) || pages.includes(`>${label}<`) || new RegExp(`\\n\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`).test(pages), `${slug}: “${label}” is not on any page now`).toBe(true);
      }
    }
  });

  it('names each setting once', () => {
    const keys = all(admin);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('finding a setting', () => {
  it('finds it by name, by everyday words and by part of a word', () => {
    expect(names('dark')).toEqual(expect.arrayContaining(['Appearance: Light or dark', 'Wall display: Light or dark', 'Wall display: Night dimming']));
    expect(names('dark')[0]).toBe('Appearance: Light or dark');
    expect(names('bins')[0]).toBe('Bin days');
    expect(names('bins').indexOf('Bin days: Your bins')).toBeLessThan(names('bins').indexOf('Notifications: Bin night'));
    expect(names('screen')).toContain('Wall display');
    expect(names('PIN')[0]).toBe('Me: PIN');
    expect(names('rubbish')).toContain('Bin days');
    expect(names('wifi password')).toEqual([]);
    expect(names('postc')).toEqual(['Household: Where home is']);
    expect(names('add grown-up')[0]).toBe('Family: Add a grown-up');
    expect(names('checklist')).toEqual(['Finish setting up']);
  });

  it('looks past filler words, plurals, capitals, accents and apostrophes', () => {
    expect(names('How do I turn on dark mode?')).toEqual(names('dark mode'));
    expect(names('dark mode')).toContain('Appearance: Light or dark');
    expect(names('childrens chats')[0]).toBe('Ember AI: Children’s chats');
    expect(names("Children's CHATS")).toEqual(names('children’s chat'));
    expect(names('passphrasé')).toEqual(names('passphrase'));
  });

  it('takes one and many for the same word, also while it is being typed', () => {
    for (const text of ['category', 'categories', 'categori', 'event category', 'EVENT CATEGORIES']) expect(names(text), text).toContain('Event categories');
    expect(names('category')[0]).toBe('Event categories');
    expect(names('allergy')).toContain('Ember AI: Privacy and memory');
    expect(names('grocery')).toContain('Areas of Homewick: Lists');
    expect(names('birthday')).toEqual(names('birthdays'));
    expect(names('memories')).toContain('Ember: What Ember remembers');
    expect([...names('todo')].sort()).toEqual(['Areas of Homewick: Lists', 'Notifications: List changes', 'Wall display: Pinned lists']);
    for (const [one, many] of [['memory', 'memories'], ['hobby', 'hobbies'], ['address', 'addresses'], ['box', 'boxes'], ['movie', 'movies'], ['pie', 'pies']]) {
      expect(wordsOf(one!)[0]!.stem, many).toBe(wordsOf(many!)[0]!.stem);
      expect(names(one!), many).toEqual(names(many!));
    }
  });

  it('needs every word to fit, and the section’s name helps to narrow it', () => {
    expect(names('backup passphrase')).toEqual(['Backups: Protect backups with a passphrase']);
    expect(names('wall display dark')[0]).toBe('Wall display: Light or dark');
    // A section's name alone brings up the section, not everything in it.
    expect(names('household')).not.toContain('Household: Units');
  });

  it('finds nothing for nothing, and copes with only filler words or symbols', () => {
    expect(names('')).toEqual([]);
    expect(names('  ')).toEqual([]);
    expect(names('?!')).toEqual([]);
    expect(names('me')).toContain('Me');
  });
});

describe('only what a person may use', () => {
  it('leaves out sections they cannot open', () => {
    for (const [who, p] of Object.entries({ adult, child })) {
      const found = new Set(searchable(p).map((c) => c.section.slug));
      for (const s of SECTIONS) if (!canOpen(s, p)) expect(found.has(s.slug), `${who}: ${s.slug}`).toBe(false);
    }
    expect(names('backup', adult)).toEqual(['About Homewick']);
    expect(names('wall display', child)).toEqual(['Location: Show “At home” or “Out” on the wall display']);
  });

  it('leaves out settings on a page they may open but which are not theirs to change', () => {
    expect(names('timezone', admin)).toEqual(['Household: Timezone']);
    expect(names('timezone', adult)).toEqual([]);
    expect(names('vehicles', adult)).toEqual(['Notifications: Vehicles']);
    expect(names('vehicles', child)).toEqual([]);
    expect(all(child).filter((k) => k.startsWith('calendars:'))).toEqual(['calendars:Import a calendar file (.ics)']);
    // The same menu a child sees: nothing they could only look at.
    expect(names('bins', child)).toEqual(['Notifications: Bin night', 'Recently deleted']);
  });

  it('leaves out areas that are switched off, except where they are switched back on', () => {
    const off = { ...admin, enabled: (m: string) => m !== 'discover' && m !== 'pets' };
    expect(names('memberships', off)).toEqual([]);
    expect(names('pets', off)).toEqual(['Areas of Homewick: Pets']);
  });

  it('leaves out what the household’s plan does not have', () => {
    const free = { ...admin, entitled: () => false };
    expect(names('times of day')[0]).toBe('Wall display: Times of day');
    expect(names('times of day', free)).not.toContain('Wall display: Times of day');
    expect(names('weekend layout')).toContain('Wall display: School days, weekends and holidays');
    expect(names('weekend layout', free)).toEqual([]);
    expect(all(free)).not.toContain('bins:Bin days from your council');
    expect(all(free)).toContain('bins:Your bins');
  });

  it('leaves out a person’s Ember settings while Ember is off for them, but not the page that says so', () => {
    const off = { ...admin, ember: false };
    expect(names('morning briefing')[0]).toBe('Ember: Morning briefing');
    expect(all(off).filter((k) => k.startsWith('ember:'))).toEqual([]);
    expect(all(off)).toEqual(expect.arrayContaining(['ember', 'ember-admin:Ember for this household']));
  });

  it('finds a connection or a source only while the server offers it, and says nothing about the rest', () => {
    const nothing = { ...admin, offered: () => false };
    const words = ['google calendar', 'home assistant', 'community calendars', 'deal feeds', 'ticketmaster', 'places near you', 'saved keys', 'api key'];
    for (const w of words) expect(names(w, nothing).filter((n) => /^(Integrations|Calendars): (?!Show|Import)/.test(n)), w).toEqual([]);
    expect(names('ticketmaster', { ...admin, offered: (o: string) => o === 'ticketmaster' })).toEqual(['Integrations: Ticketmaster']);
    expect(names('gmail', { ...admin, offered: (o: string) => o === 'google-calendar' })).toEqual(['Calendars: Google Calendar']);
    // Nothing in the index is about providers, licences or developer accounts.
    for (const w of ['data providers', 'oauth', 'client secret', 'skiddle', 'awin', 'pangolin']) expect(names(w).filter((n) => /^(Integrations|Calendars)/.test(n)), w).toEqual([]);
  });

  it('keeps apart Homewick Cloud and a server at home, and offers neither until it knows which', () => {
    const cloud = { ...admin, cloud: true };
    const unknown = { ...admin, cloud: undefined };
    expect(all(admin)).toEqual(expect.arrayContaining(['licence:Add a licence', 'backups:Back up every night']));
    for (const key of ['licence:Add a licence', 'backups:Back up every night', 'about:Tell admins about new versions']) {
      expect(all(cloud)).not.toContain(key);
      expect(all(unknown)).not.toContain(key);
    }
    expect(all(cloud)).toContain('backups:Daily backups');
    expect(all(admin)).not.toContain('backups:Daily backups');
    expect(all(unknown)).not.toContain('backups:Daily backups');
  });
});
