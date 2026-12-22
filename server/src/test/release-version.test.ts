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

  describe('the release workflow', () => {
    const workflow = read('.github/workflows/release.yml');
    const job = (name: string) => workflow.match(new RegExp(`\\n  ${name}:\\n[\\s\\S]*?(?=\\n  [a-z-]+:\\n|$)`))?.[0] ?? '';

    it('publishes only what scripts/release-tags.mjs decides, and only from the public repository', () => {
      expect(job('version')).toContain('node scripts/release-tags.mjs');
      // "latest" is never written into the workflow itself: only scripts/release-image.mjs moves it.
      expect(workflow).not.toMatch(/:latest/);
      expect(workflow).toMatch(/variant: ''\s+council_bins: '0'/);
      expect(workflow).toMatch(/variant: '-council'\s+council_bins: '1'/);
      // A pre-release is marked as one and is never the latest GitHub release.
      expect(workflow).toContain('--prerelease --latest=false');
      // Every job hangs off "version", which only runs in the public repository.
      expect(workflow).toMatch(/name: Which version\n(\s+#[^\n]*\n)+\s+if: github\.repository == 'MrRobot-0101\/Homewick'\n\s+runs-on/);
      for (const name of ['verify', 'image', 'try-image', 'publish']) expect(job(name), name).toMatch(/\n {4}needs: [^\n]*version/);
    });

    it('releases one version at a time', () => {
      expect(workflow).toMatch(/\nconcurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/);
    });

    it('starts the uploaded image on both kinds of machine before anything gets a name', () => {
      // The build uploads by digest only: no tags.
      expect(job('image')).toContain('push-by-digest=true');
      expect(job('image')).not.toMatch(/\n\s+tags:/);
      expect(job('image')).toContain('release-image.mjs plan');
      const tryImage = job('try-image');
      expect(tryImage).toMatch(/needs: \[version, image\]/);
      expect(tryImage).toContain('platform: [linux/amd64, linux/arm64]');
      expect(tryImage).toContain("variant: ['', '-council']");
      expect(tryImage).toContain('node scripts/release-smoke.mjs --image "${IMAGE}@${DIGEST}"');
      expect(job('publish')).toMatch(/needs: \[version, image, try-image\]/);
      expect(job('publish')).toContain('release-image.mjs publish');
    });

    it('runs the web tests and the browser tests first', () => {
      for (const step of ['node scripts/check-reserved-schema.mjs', 'npm test -w web', 'npm test', 'npm run test:e2e']) expect(job('verify')).toContain(`- run: ${step}\n`);
      expect(job('image')).toMatch(/needs: \[version, verify\]/);
    });

    it('writes to the registry only from jobs in the protected "release" environment', () => {
      const names = [...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/\n {2}([a-z-]+):\n/g)].map((m) => m[1]!);
      expect(names).toEqual(['version', 'verify', 'image', 'try-image', 'publish']);
      for (const name of names) expect(/packages: write/.test(job(name)), name).toBe(/\n {4}environment: release\n/.test(job(name)));
      expect(job('image')).toContain('packages: write');
      expect(job('publish')).toContain('packages: write');
    });

    it('signs a build record, and keeps it out of the image itself', () => {
      expect(job('image')).toContain('actions/attest-build-provenance@');
      expect(job('image')).toContain('provenance: false');
      expect(job('image')).toContain('sbom: false');
    });
  });

  it('the server reports the same version (what it records and compares before updating the database)', async () => {
    const { appVersion } = await import('../core/backup.js');
    expect(appVersion()).toBe(PACKAGE_VERSION);
  });
});
