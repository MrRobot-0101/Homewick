/**
 * The release workflow (.github/workflows/release.yml) takes the release notes from the CHANGELOG.md section
 * headed exactly "## <VERSION>". A heading with anything after the version (0.9.0 had a subtitle) makes the
 * release job fail after the images are already published, so check it before a tag is ever pushed.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

/** A stable version (1.2 or 1.2.3), a pre-release (1.2.3-alpha.1, -beta.1, -rc.1: see scripts/release-tags.mjs) or Unreleased. */
const HEADING = /^## ((\d+\.\d+(\.\d+)?|\d+\.\d+\.\d+-(alpha|beta|rc)\.[1-9]\d*)|Unreleased)$/;

describe('CHANGELOG.md', () => {
  const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const version = readFileSync(path.join(root, 'VERSION'), 'utf8').trim();

  it('has a section headed exactly "## <VERSION>" with notes in it, as the release workflow reads it', () => {
    const lines = changelog.split('\n');
    const start = lines.indexOf(`## ${version}`);
    expect(start, `no line "## ${version}"`).toBeGreaterThan(-1);
    const body = lines.slice(start + 1).join('\n').split(/\n## /)[0]!.trim();
    expect(body.length).toBeGreaterThan(0);
  });

  it('uses only "## <version>" or "## Unreleased" for section headings', () => {
    for (const h of changelog.split('\n').filter((l) => l.startsWith('## '))) expect(h).toMatch(HEADING);
  });

  it('allows a pre-release heading such as "## 1.0.0-beta.1" and nothing looser', () => {
    for (const ok of ['## 0.9', '## 0.9.8', '## 1.0.0-alpha.1', '## 1.0.0-beta.2', '## 0.9.9-rc.10', '## Unreleased']) expect(ok).toMatch(HEADING);
    for (const bad of ['## 1.0.0-rc', '## 1.0.0-dev.1', '## 1.0-rc.1', '## 1.0.0-rc.1 (testing)', '## 1.0.0+abc', '## 1.0.0.1', '## v1.0.0']) expect(bad).not.toMatch(HEADING);
  });
});
