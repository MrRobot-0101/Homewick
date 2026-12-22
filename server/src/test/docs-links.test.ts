import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const guides = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
const anchor = (heading: string) =>
  heading.trim().toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchorsOf = (rel: string) => {
  const text = read(rel).replace(/^```[\s\S]*?^```/gm, '');
  // A heading that repeats gets -1, -2… added.
  const seen = new Map<string, number>();
  return new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => {
    const base = anchor(m[1]!);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  }));
};

describe('the guides', () => {
  it('only link to files and headings that exist', () => {
    const broken: string[] = [];
    for (const rel of guides) {
      const text = read(rel).replace(/^```[\s\S]*?^```/gm, '');
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z][a-z+.-]*:/i.test(target!)) continue;
        const [file, hash] = target!.split('#');
        const dest = file ? path.posix.join(path.posix.dirname(rel), decodeURIComponent(file)) : rel;
        if (!fs.existsSync(path.join(root, dest))) broken.push(`${rel} -> ${target}`);
        else if (hash && dest.endsWith('.md') && !anchorsOf(dest).has(hash)) broken.push(`${rel} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });
});

// Homewick installs from the browser. The Android app was a beta that nobody published, and has been retired:
// the guides must not send anyone looking for it, and its folder must not come back by accident.
describe('the retired Android app', () => {
  it('has no source or guide in the repository', () => {
    for (const rel of ['android-app', 'docs/ANDROID.md']) expect(fs.existsSync(path.join(root, rel)), rel).toBe(false);
  });

  it('is not offered in the guides or the bug report form', () => {
    for (const rel of guides) {
      const text = read(rel).replace(/\s+/g, ' ');
      expect(text, rel).not.toMatch(/ANDROID\.md|download (an|the) (apk|app)|apk on the releases page|homewick-<version>\.apk/i);
    }
    expect(read('docs/PHONES.md')).toMatch(/has been retired/);
    expect(read('.github/ISSUE_TEMPLATE/bug_report.yml')).not.toMatch(/Android app/);
  });
});
