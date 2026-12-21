/**
 * A release is cut by bumping the VERSION file (see .github/workflows/release.yml). Everything that names the
 * version must agree with it: the packages (the server reports and records its version from them, and decides
 * from it whether to back up before updating a household's data). compose.yaml follows "latest", which the
 * release workflow moves with each release, and HOMEWICK_TAG pins one release.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8');
const VERSION = read('VERSION').trim();
/** The package version: 0.6 → 0.6.0, and a patch release 0.6.1 or a pre-release 1.0.0-rc.1 stays as it is. */
const PACKAGE_VERSION = /^\d+\.\d+$/.test(VERSION) ? `${VERSION}.0` : VERSION;

describe('release version', () => {
  it('VERSION is N.M or a patch release N.M.P, or a pre-release N.M.P-alpha.1, -beta.1 or -rc.1 (see scripts/release-tags.mjs)', () => {
    expect(VERSION).toMatch(/^\d+\.\d+(\.\d+)?$|^\d+\.\d+\.\d+-(alpha|beta|rc)\.[1-9]\d*$/);
  });

  it('every package is at the same version (shown in Settings → About and in backups)', () => {
    for (const f of ['package.json', 'server/package.json', 'web/package.json', 'packages/shared/package.json', 'android-app/package.json']) {
      expect(JSON.parse(read(f)).version, f).toBe(PACKAGE_VERSION);
    }
  });

  it('compose.yaml follows latest, and HOMEWICK_TAG pins a release', () => {
    const image = read('compose.yaml').match(/^\s*image:\s*(\S+)\s*$/m)?.[1];
    expect(image).toBe('${HOMEWICK_IMAGE:-ghcr.io/mrrobot-0101/homewick-server}:${HOMEWICK_TAG:-latest}${HOMEWICK_VARIANT:-}');
  });

  it('the release workflow publishes only the tags scripts/release-tags.mjs decides, and only from the public repository', () => {
    const workflow = read('.github/workflows/release.yml');
    expect(workflow).toContain('node scripts/release-tags.mjs');
    // The image tags come from the script's list, with the variant ("" and "-council") added to each.
    expect(workflow).toContain('tags: ${{ steps.name.outputs.list }}');
    expect(workflow).toContain('"${image}:${name}${VARIANT}"');
    // "latest" is never written into the workflow itself: only the script can produce it.
    expect(workflow).not.toMatch(/:latest/);
    expect(workflow).toMatch(/variant: ''\s+council_bins: '0'/);
    expect(workflow).toMatch(/variant: '-council'\s+council_bins: '1'/);
    // A pre-release is marked as one and is never the latest GitHub release.
    expect(workflow).toContain('--prerelease --latest=false');
    // Every job hangs off "version", which only runs in the public repository.
    expect(workflow).toMatch(/name: Which version\n(\s+#[^\n]*\n)+\s+if: github\.repository == 'MrRobot-0101\/Homewick'\n\s+runs-on/);
    for (const job of ['verify', 'image', 'publish']) expect(workflow).toMatch(new RegExp(`\\n  ${job}:[\\s\\S]*?needs: [^\\n]*version`));
  });

  it('the server reports the same version (what it records and compares before updating the database)', async () => {
    const { appVersion } = await import('../core/backup.js');
    expect(appVersion()).toBe(PACKAGE_VERSION);
  });
});
