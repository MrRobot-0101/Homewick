import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The guides tell people which page to open and which button to press. These checks keep those names the same as
// the ones in the app: rename a page or a button, and the guide that still uses the old name fails here.
const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const plain = (s: string) => s.replace(/’/g, "'").replace(/\s+/g, ' ');
const guides = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
/** A guide's text on one line, without its code blocks. */
const guide = (rel: string) => plain(read(rel).replace(/^[ \t]*```[\s\S]*?^[ \t]*```/gm, ''));

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(rel);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : [];
  });
}
// Comments are left out, so an old name in one does not count. health.ts names the services on the Integrations page.
const app = [...sources('web/src'), 'packages/shared/src/widgets.ts', 'server/src/core/health.ts']
  .map((rel) => plain(read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')))
  .join('\n');
/** Is this a whole label in the app: a quoted string, or the text of an element? */
const inApp = (label: string) => {
  const text = plain(label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`["'\`>}] ?${text}(?: \\([^)"'\`]*\\))? ?["'\`<{]`).test(app);
};

const pages = [...read('web/src/features/settings/sections.ts').matchAll(/\bslug: '[^']+'.*?\btitle: '([^']+)'/g)].map((m) => m[1]!);
/** Settings that belong to the phone, tablet or kiosk browser, not to Homewick. */
const NOT_HOMEWICK = ['Accessibility', 'Accounts and backup', 'Apps', 'About tablet'];
const startsWith = (text: string, name: string) => text.startsWith(name) && !/^[\p{L}\p{N}]/u.test(text.slice(name.length));

/** Every "Settings → Page → Label" in a guide. Labels are only taken where the guide marks where they end. */
function settingsPaths(text: string) {
  // Looking ahead rather than taking the text, so that a second path close behind the first is read too.
  return [...text.matchAll(/(?<!Web Content )(\*\*)?Settings(?=((?:\*\*)? → .{1,200}))/g)].map(([, bold, ahead]) => {
    const tail = ahead!.split('Settings')[0]!;
    const steps = tail.split(' → ').slice(1);
    const labels: string[] = [];
    let inBold = Boolean(bold) && !tail.startsWith('**');
    for (const [i, step] of steps.entries()) {
      const [, mark, name, end] = step.match(/^(\*{0,2})([^*]*)(\*{0,2})/)!;
      const last = i === steps.length - 1;
      if (i > 0 && (inBold || mark || (!last && !end))) labels.push(name!.trim().replace(/[.,:]$/, ''));
      // The path stops where its bold does.
      if (end && step.slice(mark!.length + name!.length + end.length)) break;
      if (end) inBold = false;
    }
    return { page: steps[0]!.replace(/^\*+/, ''), labels };
  });
}

describe('the names the guides use', () => {
  it('reads the pages of Settings and the paths in a guide', () => {
    expect(pages).toEqual(expect.arrayContaining(['Me', 'Family', 'Wall display', 'Trusted devices', 'About Homewick']));
    expect(settingsPaths('Open **Settings → Wall display → Pair a wall display** → and so on, or Settings → Me → PIN → **Change PIN**.')).toEqual([
      { page: 'Wall display', labels: ['Pair a wall display'] },
      { page: 'Me', labels: ['PIN', 'Change PIN'] },
    ]);
    expect(inApp('Pair a wall display')).toBe(true);
    expect(inApp('Pair a display')).toBe(false);
  });

  it('send people to pages of Settings, and to things on them, that exist', () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const rel of guides) {
      for (const { page, labels } of settingsPaths(guide(rel))) {
        if (NOT_HOMEWICK.some((n) => startsWith(page, n))) continue;
        checked += 1;
        if (!pages.some((p) => startsWith(page, p))) wrong.push(`${rel}: Settings → ${page.slice(0, 40)}`);
        for (const label of labels) if (!inApp(label)) wrong.push(`${rel}: Settings → ${page} → ${label}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(80);
  });

  // The buttons and headings in the steps newcomers follow. Each must be in the guide, and in the app.
  const STEPS: Record<string, string[]> = {
    'docs/ADMIN.md': [
      'Waiting for you', 'Approve', 'Turn down', 'Add a device', 'Signed-in devices', 'Set up as a wall display', 'Pair a wall display', 'Displays',
      'Layout', 'Household default', 'Its own panels', 'Same look as the other displays', 'Anyone can tick things off', 'Allow things that need a PIN',
      'Where is this screen?', 'Hallway', 'Kitchen or living room', 'Private room', 'Choose the areas myself', 'Look and timing', 'Dinner panel shows tomorrow from', 'Layouts', 'Times of day', 'Pinned lists',
      'Status', 'How long to keep deleted things', 'How long to keep the activity log',
    ],
    'docs/PHONES.md': ['Invite a phone', 'Create an invite', 'Someone new', 'Create invite', 'Join the family', 'Waiting for approval', 'Waiting for you', 'Approve', 'Add person', 'Add calendar', 'Import a calendar file (.ics)'],
    'docs/WALL-DISPLAY.md': [
      'This device needs approval', 'Set up as a wall display', 'Pair a wall display', 'Preview display', 'Layouts', 'Household default', 'New layout',
      'Times of day', 'Layout', 'Pinned lists', 'Look and timing', 'Light or dark', 'Night dimming', 'Slideshow speed', 'Who did it?', 'Anyone can tick things off',
      'Hallway', 'Kitchen or living room', 'Private room', 'Children can mark meals as fed', 'Children can mark walks as done', 'Pair new screen', 'Pair a replacement', 'Show only the clock at night', 'Gentle photo movement',
    ],
    'docs/HELP.md': ['Show a code for a family admin', 'Ask with my name and PIN', 'Change PIN'],
    'docs/INSTALL.md': ['Show a code for a family admin', 'Ask with my name and PIN', 'Send a PIN reset link'],
  };
  it.each(Object.entries(STEPS))('%s names buttons that are in the app', (rel, labels) => {
    // Bold, on its own or as part of a path ("**Invite a phone → Create an invite**").
    const bold = new Set([...guide(rel).matchAll(/\*\*(.+?)\*\*/g)].flatMap((m) => m[1]!.split(' → ')).map((s) => s.trim().replace(/[.:,]$/, '')));
    expect(labels.filter((l) => !bold.has(l)), 'not in the guide').toEqual([]);
    expect(labels.filter((l) => !inApp(l)), 'not in the app').toEqual([]);
  });

  it('lists every wall display panel by its name in the app', () => {
    const panels = [...read('packages/shared/src/widgets.ts').matchAll(/display: \{ panel: '[^']+', label: (?:'([^']+)'|"([^"]+)")/g)].map((m) => plain(m[1] ?? m[2]!));
    expect(panels.length).toBeGreaterThan(10);
    const text = guide('docs/WALL-DISPLAY.md');
    expect(panels.filter((p) => !text.includes(`| ${p} |`))).toEqual([]);
  });

  // Whoever approves a device is a family admin, who may not be a parent; a grown-up who is asked for a PIN may not be one either.
  it('says who approves devices and needs a longer PIN without calling them parents', () => {
    for (const rel of ['docs/ADMIN.md', 'docs/PHONES.md', 'docs/WALL-DISPLAY.md', 'docs/HELP.md', 'docs/INSTALL.md']) {
      expect(guide(rel), rel).not.toMatch(/\bparents?\b/i);
    }
    expect(app).not.toMatch(/Parent features/);
  });
});
