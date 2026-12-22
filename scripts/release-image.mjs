#!/usr/bin/env node
/**
 * Names the server images of a release in the container registry. Used by .github/workflows/release.yml; the rules
 * live here so they can be tested (scripts/release-image.test.mjs).
 *
 * The workflow uploads each image without a name (by digest only), starts and checks it, and only then runs "publish".
 * An image that fails its checks therefore never gets a version tag, and never becomes "latest".
 *
 *   node scripts/release-image.mjs plan --image ghcr.io/OWNER/homewick-server --tag 0.9.9-council --revision SHA
 *     Before building. Prints "action=build" if the tag is free, or "action=reuse" and "digest=sha256:..." if an
 *     earlier run already published it from this same commit. A tag that holds any other commit is refused.
 *
 *   node scripts/release-image.mjs publish --image ghcr.io/OWNER/homewick-server --version 0.9.9 --revision SHA \
 *        --digest sha256:... --digest-council sha256:...
 *     After the checks. Tags both images with the version, then moves "latest" and "latest-council" together if this
 *     is still the newest stable release. Prints "latest=true" or "latest=false". Safe to run again.
 *
 * REGISTRY_USERNAME and REGISTRY_PASSWORD sign in to the registry. "plan" also works without them.
 * On any problem: one "::error::" line on stderr, nothing on stdout and exit code 1.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { compareVersions, isNewestStable, parseVersion } from './release-tags.mjs';

/** The images of a release: the ordinary one, and the one with the council bin-days helper. */
export const VARIANTS = ['', '-council'];

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const INDEX_TYPES = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'];
const MANIFEST_TYPES = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const REVISION = 'org.opencontainers.image.revision';
const VERSION = 'org.opencontainers.image.version';

/** How long to wait, in milliseconds, for the registry to show a tag it has accepted: a minute in all. */
const TAG_PAUSES = [1000, 2000, 4000, 8000, 15_000, 30_000];

/**
 * The few registry calls a release needs. Moving a tag stores the very same bytes under another name, so the digest
 * people download is the digest that was checked.
 */
export function createRegistry({ image, username, password, fetchImpl = fetch, pauses = TAG_PAUSES }) {
  const slash = image.indexOf('/');
  const host = image.slice(0, slash);
  const repo = image.slice(slash + 1);
  if (slash < 1 || !repo || repo !== repo.toLowerCase() || /[:@]/.test(repo)) throw new Error(`"${image}" is not an image name such as ghcr.io/owner/name`);
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
  const origin = `${local ? 'http' : 'https'}://${host}`;
  const tokens = new Map();

  async function signIn(challenge, actions) {
    const realm = /realm="([^"]+)"/.exec(challenge ?? '')?.[1];
    // The password only ever goes to the registry itself.
    if (!realm || new URL(realm).origin !== origin) throw new Error(`${host} asked for a sign-in this script does not support`);
    const url = new URL(realm);
    const service = /service="([^"]+)"/.exec(challenge)?.[1];
    if (service) url.searchParams.set('service', service);
    url.searchParams.set('scope', `repository:${repo}:${actions}`);
    const headers = password ? { authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` } : {};
    const res = await fetchImpl(url, { headers });
    if (!res.ok) throw new Error(`Could not sign in to ${host} (${res.status})`);
    const { token } = await res.json();
    tokens.set(actions, token);
  }

  async function call(path, { method = 'GET', headers = {}, body } = {}) {
    const actions = method === 'GET' ? 'pull' : 'pull,push';
    const send = () => {
      const token = tokens.get(actions);
      return fetchImpl(`${origin}/v2/${repo}/${path}`, { method, body, headers: { ...headers, ...(token && { authorization: `Bearer ${token}` }) } });
    };
    let res = await send();
    if (res.status === 401) {
      await signIn(res.headers.get('www-authenticate'), actions);
      res = await send();
    }
    return res;
  }

  /** A manifest's exact bytes, type and digest, or null when there is no such tag or digest. Any other answer is an error. */
  async function manifest(ref) {
    const res = await call(`manifests/${ref}`, { headers: { accept: [...INDEX_TYPES, ...MANIFEST_TYPES].join(', ') } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Could not look up ${image} ${ref} (${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    if (ref.startsWith('sha256:') && ref !== digest) throw new Error(`${host} answered with something other than ${ref}`);
    const json = JSON.parse(bytes.toString('utf8'));
    return { bytes, digest, json, type: json.mediaType ?? res.headers.get('content-type') };
  }

  async function labels(m) {
    const res = await call(`blobs/${m.json.config.digest}`);
    if (!res.ok) throw new Error(`Could not read the labels of ${image} (${res.status})`);
    return (await res.json()).config?.Labels ?? {};
  }

  return {
    /** What a tag or digest holds: { digest, revision, version }, or null. A label is null unless every platform agrees on it. */
    async inspect(ref) {
      const top = await manifest(ref);
      if (!top) return null;
      const all = [];
      if (INDEX_TYPES.includes(top.type)) {
        for (const child of top.json.manifests) {
          const m = await manifest(child.digest);
          if (!m) throw new Error(`${image} ${ref} is incomplete: ${child.digest} is missing`);
          all.push(await labels(m));
        }
      } else all.push(await labels(top));
      const agreed = (name) => (all.length && all.every((l) => l[name] && l[name] === all[0][name]) ? all[0][name] : null);
      return { digest: top.digest, revision: agreed(REVISION), version: agreed(VERSION) };
    },
    /** Point a tag at an image already in the registry. */
    async tag(digest, name) {
      const m = await manifest(digest);
      if (!m) throw new Error(`${image}@${digest} is not in the registry`);
      const res = await call(`manifests/${name}`, { method: 'PUT', headers: { 'content-type': m.type }, body: m.bytes });
      if (!res.ok) throw new Error(`Could not tag ${image}:${name} (${res.status})`);
      // ghcr.io may go on answering what the tag held before, or that there is none, for a moment.
      for (const pause of [...pauses, null]) {
        if ((await manifest(name))?.digest === digest) return;
        if (pause === null) throw new Error(`${image}:${name} does not point at ${digest} after tagging it, however long we waited`);
        await new Promise((done) => setTimeout(done, pause));
      }
    },
  };
}

/** What to do about a version tag: build it, reuse what this same commit already published, or refuse. */
export function planTag({ tag, revision, existing }) {
  if (!revision) throw new Error('The commit being released was not given');
  if (!existing) return { action: 'build' };
  if (existing.revision !== revision) {
    throw new Error(`Image ${tag} is already published from ${existing.revision ?? 'an unknown commit'}, not ${revision}. A published version is never replaced: release a new version number`);
  }
  return { action: 'reuse', digest: existing.digest };
}

/**
 * Whether "latest" may move to this version. `holding` is what "latest" and "latest-council" point at now (versions,
 * or null when unknown): even if the tags were wrong, a newer stable release is never replaced by an older one.
 */
export function mayMoveLatest({ version, existingTags, holding }) {
  if (parseVersion(version)?.pre !== null) return false;
  if (!isNewestStable(version, existingTags)) return false;
  return holding.every((v) => !parseVersion(v) || parseVersion(v).pre || compareVersions(version, v) >= 0);
}

/**
 * @param {{ registry: { inspect: Function, tag: Function }, listTags: () => string[], version: string, revision: string,
 *           digests: Record<string, string>, log?: (line: string) => void }} input  digests: by variant ('' and '-council')
 * @returns {Promise<{ latest: boolean }>}
 */
export async function publish({ registry, listTags, version, revision, digests, log = () => {} }) {
  if (!parseVersion(version)) throw new Error(`"${version}" is not a release version`);
  for (const variant of VARIANTS) if (!DIGEST.test(digests[variant] ?? '')) throw new Error(`No digest was given for ${version}${variant}`);

  // Look at everything first, so nothing is named if any part of the release is wrong.
  const missing = [];
  for (const variant of VARIANTS) {
    const tag = `${version}${variant}`;
    const digest = digests[variant];
    const image = await registry.inspect(digest);
    if (!image) throw new Error(`The image for ${tag} (${digest}) is not in the registry`);
    if (image.revision !== revision || image.version !== version) {
      throw new Error(`The image for ${tag} says it is ${image.version} from ${image.revision}, not ${version} from ${revision}`);
    }
    const plan = planTag({ tag, revision, existing: await registry.inspect(tag) });
    if (plan.action === 'build') missing.push(variant);
    else if (plan.digest !== digest) throw new Error(`Image ${tag} is already published with a different build (${plan.digest}). A published version is never replaced`);
  }
  for (const variant of missing) {
    await registry.tag(digests[variant], `${version}${variant}`);
    log(`${version}${variant} is ${digests[variant]}`);
  }

  // Everything that decides about "latest" is read here, right before it moves: another version may have been tagged
  // or published since this release started.
  const holding = [];
  for (const variant of VARIANTS) holding.push((await registry.inspect(`latest${variant}`))?.version ?? null);
  const latest = mayMoveLatest({ version, existingTags: listTags(), holding });
  if (latest) for (const variant of VARIANTS) await registry.tag(digests[variant], `latest${variant}`);
  log(latest ? `latest and latest-council are now ${version}` : `latest and latest-council were left alone`);
  return { latest };
}

/** The version tags on the server now, not the ones this checkout happened to fetch. */
export function remoteTags(cwd = process.cwd()) {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'], { cwd, encoding: 'utf8' });
  return out.split('\n').map((line) => line.split('refs/tags/')[1]?.trim()).filter(Boolean);
}

async function main([command, ...rest]) {
  const names = { plan: ['image', 'tag', 'revision'], publish: ['image', 'version', 'revision', 'digest', 'digest-council'] }[command];
  if (!names) throw new Error('Say what to do: plan or publish');
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(names.map((n) => [n, { type: 'string' }])) });
  for (const n of names) if (!values[n]) throw new Error(`Missing --${n}`);
  const registry = createRegistry({ image: values.image, username: process.env.REGISTRY_USERNAME, password: process.env.REGISTRY_PASSWORD });

  if (command === 'plan') {
    const plan = planTag({ tag: values.tag, revision: values.revision, existing: await registry.inspect(values.tag) });
    return `action=${plan.action}\n${plan.digest ? `digest=${plan.digest}\n` : ''}`;
  }
  const { latest } = await publish({
    registry,
    listTags: remoteTags,
    version: values.version,
    revision: values.revision,
    digests: { '': values.digest, '-council': values['digest-council'] },
    log: (line) => process.stderr.write(`${line}\n`),
  });
  return `latest=${latest}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(await main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`::error::${err.message.split('\n')[0]}\n`);
    process.exit(1);
  }
}
