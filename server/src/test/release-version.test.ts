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
/** The package version: 0.6 → 0.6.0, and a patch release 0.6.1 stays 0.6.1. */
const PACKAGE_VERSION = VERSION.split('.').length === 3 ? VERSION : `${VERSION}.0`;

describe('release version', () => {
  it('VERSION is 0.N or a patch release 0.N.P', () => {
    expect(VERSION).toMatch(/^0\.\d+(\.\d+)?$/);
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

  it('the release workflow publishes each version under its own tag and moves latest to it', () => {
    const workflow = read('.github/workflows/release.yml');
    expect(workflow).toContain('${{ steps.name.outputs.image }}:${{ needs.version.outputs.version }}${{ matrix.variant }}');
    expect(workflow).toContain('${{ steps.name.outputs.image }}:latest${{ matrix.variant }}');
    // Variants are "" and "-council": :latest and :latest-council.
    expect(workflow).toMatch(/variant: ''\s+council_bins: '0'/);
    expect(workflow).toMatch(/variant: '-council'\s+council_bins: '1'/);
  });

  it('the server reports the same version (what it records and compares before updating the database)', async () => {
    const { appVersion } = await import('../core/backup.js');
    expect(appVersion()).toBe(PACKAGE_VERSION);
  });
});
