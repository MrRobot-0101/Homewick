import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The Android app is a beta that nobody publishes: there is no download and no release carries an APK. The guides
// must not send anyone looking for one, and must say the same thing about it.
const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const guides = ['docs/ANDROID.md', 'docs/PHONES.md', 'docs/INSTALL.md', 'docs/HELP.md', 'README.md'];

describe('the guides about the Android app', () => {
  it('say it is not published', () => {
    for (const rel of ['docs/ANDROID.md', 'docs/PHONES.md', 'README.md']) expect(read(rel), rel).toMatch(/not\s+published/);
  });

  it('never point at an APK to download or a releases page that carries one', () => {
    for (const rel of guides) {
      const text = read(rel).replace(/\s+/g, ' ');
      expect(text, rel).not.toMatch(/download (an|the) (apk|app)/i);
      expect(text, rel).not.toMatch(/apk on the releases page/i);
      expect(text, rel).not.toMatch(/added to the repository.s releases/i);
      expect(text, rel).not.toMatch(/homewick-<version>\.apk/);
    }
  });
});
