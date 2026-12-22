import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findPrevious, labelProblem, packageVersion } from './release-smoke.mjs';

// The checks on a running image need Docker, so they are not tested here: the release workflow runs them.

describe('choosing the release to update from', () => {
  const tags = ['v0.9.7', 'v0.9.8', 'v0.9.9', 'v0.9.10', 'v1.0.0-rc.1', 'v1.1.0', 'demo-0.8.6-a2f8c72'];
  const find = (version, published, variant = '') => findPrevious({ version, existingTags: tags, variant, exists: async (t) => published.includes(t) });
  it('is the newest older stable release', async () => {
    assert.equal(await find('0.9.10', ['0.9.8', '0.9.9', '0.9.10']), '0.9.9');
    assert.equal(await find('1.0.0-rc.1', ['0.9.9', '0.9.10', '1.0.0-rc.1']), '0.9.10');
  });
  it('is the same variant', async () => {
    assert.equal(await find('0.9.9', ['0.9.8', '0.9.8-council'], '-council'), '0.9.8-council');
  });
  it('skips a tag whose release never produced an image', async () => {
    assert.equal(await find('0.9.10', ['0.9.8']), '0.9.8');
  });
  it('is null for the first release, but an error when older releases have no image', async () => {
    assert.equal(await find('0.9.7', []), null);
    await assert.rejects(find('0.9.9', []), /No image was found/);
  });
});

describe('what the image says about itself', () => {
  const labels = { 'org.opencontainers.image.version': '0.9.9', 'org.opencontainers.image.revision': 'abc' };
  it('must be this version, and this commit when one is given', () => {
    assert.equal(labelProblem(labels, { version: '0.9.9' }), null);
    assert.equal(labelProblem(labels, { version: '0.9.9', revision: 'abc' }), null);
    assert.match(labelProblem(labels, { version: '0.9.10' }), /version 0\.9\.9, not 0\.9\.10/);
    assert.match(labelProblem(labels, { version: '0.9.9', revision: 'def' }), /built from abc, not def/);
    assert.match(labelProblem(null, { version: '0.9.9' }), /version unknown/);
  });
  it('a two-part version is a three-part package version', () => {
    assert.equal(packageVersion('1.0'), '1.0.0');
    assert.equal(packageVersion('1.0.1'), '1.0.1');
    assert.equal(packageVersion('1.0.0-rc.1'), '1.0.0-rc.1');
  });
});
