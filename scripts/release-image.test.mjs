import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRegistry, mayMoveLatest, planTag, publish } from './release-image.mjs';

const OLD = '1'.repeat(40);
const NEW = '2'.repeat(40);
const sha = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** A small container registry that asks for a sign-in, as ghcr.io does. */
class FakeRegistry {
  manifests = new Map(); // digest -> { type, bytes }
  blobs = new Map();
  tags = new Map();
  behind = 0; // how many times a tag is answered as it was before it was moved
  stale = new Map();
  puts = [];
  signIns = [];

  addManifest(type, json) {
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: type, ...json }));
    this.manifests.set(sha(bytes), { type, bytes });
    return sha(bytes);
  }

  /** An image for amd64 and arm64, uploaded without a name. `salt` makes another build of the same thing. */
  addImage({ version, revision, armRevision = revision, salt = '' }) {
    const manifests = [['amd64', revision], ['arm64', armRevision]].map(([architecture, rev]) => {
      const config = Buffer.from(JSON.stringify({ architecture, salt, config: { Labels: { 'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': rev } } }));
      this.blobs.set(sha(config), config);
      const digest = this.addManifest('application/vnd.oci.image.manifest.v1+json', { config: { digest: sha(config) }, layers: [] });
      return { digest, platform: { os: 'linux', architecture } };
    });
    return this.addManifest('application/vnd.oci.image.index.v1+json', { manifests });
  }

  async listen() {
    this.server = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const url = new URL(req.url, 'http://x');
      const send = (status, body = '', headers = {}) => res.writeHead(status, headers).end(body);
      if (this.broken) return send(503);
      if (url.pathname === '/token') {
        const scope = url.searchParams.get('scope');
        const known = req.headers.authorization === `Basic ${Buffer.from('robin:secret').toString('base64')}`;
        this.signIns.push(scope);
        if (scope.endsWith(':pull,push') && !known) return send(403);
        return send(200, JSON.stringify({ token: scope }));
      }
      const need = req.method === 'PUT' ? ':pull,push' : ':pull';
      if (!req.headers.authorization?.startsWith('Bearer repository:acme/server') || !req.headers.authorization.includes(need)) {
        return send(401, '', { 'www-authenticate': `Bearer realm="${this.realm ?? this.origin}/token",service="fake",scope="x"` });
      }
      const [, kind, ref] = /^\/v2\/acme\/server\/(manifests|blobs)\/(.+)$/.exec(url.pathname) ?? [];
      if (kind === 'blobs') return this.blobs.has(ref) ? send(200, this.blobs.get(ref)) : send(404);
      if (req.method === 'PUT') {
        const bytes = Buffer.concat(chunks);
        this.manifests.set(sha(bytes), { type: req.headers['content-type'], bytes });
        if (this.behind) this.stale.set(ref, { digest: this.tags.get(ref), reads: this.behind });
        this.tags.set(ref, sha(bytes));
        this.puts.push(ref);
        return send(201);
      }
      // Just after a tag was moved, ghcr.io can still answer what it pointed at before, or that there is no such tag.
      const old = this.stale.get(ref);
      const found = this.manifests.get(old && old.reads-- > 0 ? old.digest : (this.tags.get(ref) ?? ref));
      return found ? send(200, found.bytes, { 'content-type': found.type }) : send(404, '{"errors":[{"code":"MANIFEST_UNKNOWN"}]}');
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.origin = `http://127.0.0.1:${this.server.address().port}`;
    this.image = `127.0.0.1:${this.server.address().port}/acme/server`;
  }
}

let fake;
before(async () => {
  fake = new FakeRegistry();
  await fake.listen();
});
after(() => fake.server.close());
beforeEach(() => {
  for (const m of [fake.manifests, fake.blobs, fake.tags, fake.stale]) m.clear();
  fake.behind = 0;
  fake.puts.length = 0;
  fake.signIns.length = 0;
  fake.broken = false;
  fake.realm = undefined;
});
const signedIn = () => createRegistry({ image: fake.image, username: 'robin', password: 'secret', pauses: [1, 1, 1, 1] });

/** Both images of a version, uploaded without a name; `named` also gives them their version tags. */
function upload(version, revision, { named = false, latest = false, salt = '' } = {}) {
  const digests = { '': fake.addImage({ version, revision, salt }), '-council': fake.addImage({ version, revision, salt: `council${salt}` }) };
  for (const v of ['', '-council']) {
    if (named) fake.tags.set(`${version}${v}`, digests[v]);
    if (latest) fake.tags.set(`latest${v}`, digests[v]);
  }
  return digests;
}
const release = (version, revision, digests, tags) => publish({ registry: signedIn(), listTags: () => tags, version, revision, digests });

describe('before building: is the version tag free?', () => {
  it('builds when there is no such tag', () => {
    assert.deepEqual(planTag({ tag: '0.9.9', revision: NEW, existing: null }), { action: 'build' });
  });
  it('reuses what an earlier run of the same commit published', () => {
    assert.deepEqual(planTag({ tag: '0.9.9', revision: NEW, existing: { digest: 'sha256:a', revision: NEW } }), { action: 'reuse', digest: 'sha256:a' });
  });
  it('refuses a tag published from a different or unknown commit', () => {
    assert.throws(() => planTag({ tag: '0.9.9', revision: NEW, existing: { digest: 'sha256:a', revision: OLD } }), /already published from 1{40}, not 2{40}/);
    assert.throws(() => planTag({ tag: '0.9.9', revision: NEW, existing: { digest: 'sha256:a', revision: null } }), /an unknown commit/);
    assert.throws(() => planTag({ tag: '0.9.9', revision: '', existing: null }), /commit being released was not given/);
  });
});

describe('may latest move?', () => {
  const may = (version, existingTags, holding = []) => mayMoveLatest({ version, existingTags, holding });
  it('only for the newest stable tag', () => {
    assert.equal(may('0.9.9', ['v0.9.8', 'v0.9.9']), true);
    assert.equal(may('0.9.8', ['v0.9.8', 'v0.9.9']), false);
    assert.equal(may('1.0.0-rc.1', ['v0.9.9', 'v1.0.0-rc.1']), false);
  });
  it('never replaces a newer stable release, whatever the tags say', () => {
    assert.equal(may('0.9.8', ['v0.9.8'], ['0.9.9', '0.9.9']), false);
    assert.equal(may('0.9.8', ['v0.9.8'], ['0.9.7', '0.9.9']), false);
    assert.equal(may('0.9.9', ['v0.9.9'], ['0.9.9', '0.9.8']), true);
  });
  it('goes by the tags when latest is missing or does not say what it is', () => {
    assert.equal(may('0.9.9', ['v0.9.9'], [null, 'dev']), true);
  });
  it('is an error when the list of tags is not complete', () => {
    assert.throws(() => may('0.9.9', []), /does not include v0\.9\.9/);
  });
});

describe('publish', () => {
  it('names both images, then moves latest and latest-council to the same digests', async () => {
    upload('0.9.8', OLD, { named: true, latest: true });
    const digests = upload('0.9.9', NEW);
    assert.deepEqual(await release('0.9.9', NEW, digests, ['v0.9.8', 'v0.9.9']), { latest: true });
    assert.deepEqual(fake.puts, ['0.9.9', '0.9.9-council', 'latest', 'latest-council']);
    for (const v of ['', '-council']) {
      assert.equal(fake.tags.get(`0.9.9${v}`), digests[v]);
      assert.equal(fake.tags.get(`latest${v}`), digests[v]);
    }
  });

  it('leaves latest alone when a newer version was tagged after this release started', async () => {
    const before = upload('0.9.7', OLD, { named: true, latest: true });
    const digests = upload('0.9.8', NEW);
    assert.deepEqual(await release('0.9.8', NEW, digests, ['v0.9.7', 'v0.9.8', 'v0.9.9']), { latest: false });
    assert.equal(fake.tags.get('0.9.8'), digests['']);
    assert.equal(fake.tags.get('latest'), before['']);
  });

  it('asks for the tags last, after the version tags are in place', async () => {
    const digests = upload('0.9.9', NEW);
    let putsWhenAsked;
    await publish({ registry: signedIn(), version: '0.9.9', revision: NEW, digests, listTags: () => ((putsWhenAsked = [...fake.puts]), ['v0.9.9']) });
    assert.deepEqual(putsWhenAsked, ['0.9.9', '0.9.9-council']);
  });

  it('a pre-release gets its own tags only', async () => {
    const digests = upload('1.0.0-rc.1', NEW);
    assert.deepEqual(await release('1.0.0-rc.1', NEW, digests, ['v1.0.0-rc.1']), { latest: false });
    assert.deepEqual(fake.puts, ['1.0.0-rc.1', '1.0.0-rc.1-council']);
  });

  it('waits for a registry that is slow to show a tag it has just accepted', async () => {
    upload('0.9.9', OLD, { named: true, latest: true });
    const digests = upload('0.9.10', NEW);
    fake.behind = 3;
    assert.deepEqual(await publish({ registry: signedIn(), listTags: () => ['v0.9.9', 'v0.9.10'], version: '0.9.10', revision: NEW, digests }), { latest: true });
    assert.deepEqual(fake.puts, ['0.9.10', '0.9.10-council', 'latest', 'latest-council']);
    for (const v of ['', '-council']) assert.equal(fake.tags.get(`latest${v}`), digests[v]);
  });

  it('stops, and leaves latest alone, when a tag never shows the image it was given', async () => {
    const before = upload('0.9.9', OLD, { named: true, latest: true });
    const digests = upload('0.9.10', NEW);
    fake.behind = 100;
    await assert.rejects(publish({ registry: signedIn(), listTags: () => ['v0.9.9', 'v0.9.10'], version: '0.9.10', revision: NEW, digests }), /0\.9\.10 does not point at/);
    assert.deepEqual(fake.puts, ['0.9.10']);
    assert.equal(fake.tags.get('latest'), before['']);
  });

  it('can be run again, and finishes a run that stopped half way', async () => {
    const digests = upload('0.9.9', NEW);
    fake.tags.set('0.9.9', digests['']);
    fake.tags.set('latest', digests['']);
    assert.deepEqual(await release('0.9.9', NEW, digests, ['v0.9.9']), { latest: true });
    assert.equal(fake.puts.includes('0.9.9'), false);
    assert.equal(fake.tags.get('0.9.9-council'), digests['-council']);
    assert.equal(fake.tags.get('latest-council'), digests['-council']);
  });

  it('never replaces a published version, and then names nothing at all', async () => {
    upload('0.9.9', OLD, { named: true });
    fake.tags.delete('0.9.9'); // only the council image is taken
    await assert.rejects(release('0.9.9', NEW, upload('0.9.9', NEW), ['v0.9.9']), /0\.9\.9-council is already published from 1{40}/);
    assert.deepEqual(fake.puts, []);
  });

  it('refuses a second build of a version already published from the same commit', async () => {
    upload('0.9.9', NEW, { named: true });
    await assert.rejects(release('0.9.9', NEW, upload('0.9.9', NEW, { salt: 'again' }), ['v0.9.9']), /different build/);
    assert.deepEqual(fake.puts, []);
  });

  it('refuses images that are missing, or are not this version and commit', async () => {
    const good = upload('0.9.9', NEW);
    const refuses = async (digests, pattern) => {
      await assert.rejects(release('0.9.9', NEW, digests, ['v0.9.9']), pattern);
      assert.deepEqual(fake.puts, []);
    };
    await refuses({ ...good, '-council': '' }, /No digest was given for 0\.9\.9-council/);
    await refuses({ ...good, '': '0.9.9' }, /No digest/);
    await refuses({ ...good, '': `sha256:${'0'.repeat(64)}` }, /not in the registry/);
    await refuses(upload('0.9.8', NEW), /says it is 0\.9\.8/);
    await refuses(upload('0.9.9', OLD), /from 1{40}, not/);
    await refuses({ ...good, '': fake.addImage({ version: '0.9.9', revision: NEW, armRevision: OLD }) }, /from null/);
  });
});

describe('the registry', () => {
  it('reads without a password, but cannot tag', async () => {
    const { '': digest } = upload('0.9.9', NEW, { named: true });
    const registry = createRegistry({ image: fake.image });
    assert.deepEqual(await registry.inspect('0.9.9'), { digest, revision: NEW, version: '0.9.9' });
    assert.equal(await registry.inspect('0.9.10'), null);
    await assert.rejects(registry.tag(digest, 'latest'), /Could not sign in/);
  });
  it('an error is never taken for "no such tag"', async () => {
    fake.broken = true;
    await assert.rejects(signedIn().inspect('0.9.9'), /Could not look up .* \(503\)/);
  });
  it('sends the password only to the registry itself', async () => {
    fake.realm = 'http://127.0.0.2:9';
    await assert.rejects(signedIn().inspect('0.9.9'), /does not support/);
    assert.deepEqual(fake.signIns, []);
  });
  it('rejects a name that is not an image', () => {
    for (const image of ['homewick-server', 'ghcr.io/Owner/x', 'ghcr.io/owner/x:latest', '/x', 'ghcr.io/']) assert.throws(() => createRegistry({ image }), /not an image name/);
  });
});

describe('command line', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'release-image.mjs');
  // Not spawnSync: the registry the script talks to runs in this process.
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, REGISTRY_USERNAME: 'robin', REGISTRY_PASSWORD: 'secret' } });
      const out = { stdout: '', stderr: '' };
      child.stdout.on('data', (d) => (out.stdout += d));
      child.stderr.on('data', (d) => (out.stderr += d));
      child.on('close', (status) => resolve({ status, ...out }));
    });

  it('plan prints what to do', async () => {
    const { '': digest } = upload('0.9.9', NEW, { named: true });
    const plan = (tag, revision) => cli('plan', '--image', fake.image, '--tag', tag, '--revision', revision);
    assert.deepEqual(await plan('0.9.10', NEW), { status: 0, stdout: 'action=build\n', stderr: '' });
    assert.deepEqual(await plan('0.9.9', NEW), { status: 0, stdout: `action=reuse\ndigest=${digest}\n`, stderr: '' });
    const refused = await plan('0.9.9', OLD);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /^::error::Image 0\.9\.9 is already published/);
  });
  it('fails, printing nothing to stdout, when something is missing', async () => {
    for (const args of [[], ['nonsense'], ['plan', '--image', fake.image], ['publish', '--image', fake.image, '--version', '0.9.9', '--revision', NEW, '--digest', '']]) {
      const r = await cli(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^::error::/);
    }
  });
});
