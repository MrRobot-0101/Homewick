#!/usr/bin/env node
/**
 * Starts a built server image and checks that a household could use it. Used by .github/workflows/release.yml before
 * an image gets a version tag. Needs Docker, and works on any machine that has it:
 *
 *   docker build -t homewick-check --build-arg HOMEWICK_VERSION=$(cat VERSION) .
 *   node scripts/release-smoke.mjs --image homewick-check --version $(cat VERSION) --upgrade-from ghcr.io/mrrobot-0101/homewick-server:0.9.9
 *
 *   --revision SHA         also check the commit the image says it was built from
 *   --platform linux/arm64 which build to start (default: this machine's own)
 *   --council              also check that the council bin-days helper is installed
 *   --upgrade-from IMAGE   also update a household made with this older image
 *   --upgrade-from-newest-of ghcr.io/OWNER/homewick-server
 *                          the same, using the newest older stable release found there ("-council" with --council)
 *
 * First run: the container starts as compose.yaml starts it, Docker calls it healthy, the web app is served, a new
 * household can be set up, a photo is converted and stored, a verified backup records the right version, and that
 * backup can be restored, with the command in docs/BACKUP.md and from Settings, where the container restarts by itself.
 * Update: a household made with the older image is still signed in and has its data, and a backup was made first.
 *
 * Everything it creates (containers, volumes and networks named homewick-smoke-...) is removed again. Exit code 1 on failure.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRegistry, remoteTags } from './release-image.mjs';
import { olderStables, parseVersion } from './release-tags.mjs';

const START_TIMEOUT_MS = 180_000;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mNwaDhAEmIY1TCqYfhqAACldYAQpric7gAAAABJRU5ErkJggg==';
const PIN = '482915';
const SETUP_CODE = 'smoke-setup-code-0000';
const HOUSEHOLD = 'Smoke test household';
const ITEM = 'Oat milk';
/** The limits compose.yaml puts on the container. The tests check that the two stay the same. */
export const LIMITS = ['--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER', '--cap-add', 'FSETID'];

/** The version the server reports, from its package version: 0.9 is 0.9.0, everything else stays as it is. */
export function packageVersion(version) {
  return /^\d+\.\d+$/.test(version) ? `${version}.0` : version;
}

/** Why an image's labels are not those of this release, or null when they are. */
export function labelProblem(labels, { version, revision }) {
  const has = { version: labels?.['org.opencontainers.image.version'], revision: labels?.['org.opencontainers.image.revision'] };
  if (has.version !== version) return `The image says it is version ${has.version || 'unknown'}, not ${version}`;
  if (revision && has.revision !== revision) return `The image says it was built from ${has.revision || 'an unknown commit'}, not ${revision}`;
  return null;
}

/**
 * The newest older stable release that really has an image: a tag whose release failed has none, and nobody can be
 * updating from it. Null when this is the first release. Older tags with no image at all is an error, not a pass.
 */
export async function findPrevious({ version, existingTags, variant, exists }) {
  const older = olderStables(version, existingTags);
  for (const v of older) if (await exists(`${v}${variant}`)) return `${v}${variant}`;
  if (older.length) throw new Error(`No image was found for any release older than ${version}, so the update could not be tested`);
  return null;
}

function docker(args, { quiet = false } = {}) {
  const r = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !quiet) throw new Error(`docker ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  return `${r.stdout}`.trim();
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, check, timeoutMs = START_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await wait(1000);
  }
}

/** One household: its own network and two volumes, as compose.yaml gives it, and the browser (cookies) that set it up. */
class Household {
  constructor(platform) {
    this.id = `homewick-smoke-${randomBytes(4).toString('hex')}`;
    this.platform = platform;
    this.cookies = new Map();
    this.storage = ['--volume', `${this.id}-data:/data`, '--volume', `${this.id}-backups:/backups`];
  }

  /** Start an image on this household's data and wait until Docker and the health address both say it is up. */
  async start(image) {
    docker(['rm', '--force', this.id], { quiet: true });
    if (!this.network) this.network = docker(['network', 'create', this.id]);
    docker([
      'run', '--detach', '--init', '--name', this.id, '--network', this.id, ...this.platform, ...LIMITS, ...this.storage,
      '--publish', '127.0.0.1::4000', '--restart', 'unless-stopped', '--env', 'HOMEWICK_RESTORE_IN_APP=1',
      '--env', 'BACKUP_DIR=/backups', '--env', `HOMEWICK_SETUP_TOKEN=${SETUP_CODE}`,
      // The image's own check, only more often than every 30 seconds.
      '--health-interval', '2s', '--health-start-period', '120s',
      image,
    ]);
    await this.ready(image);
  }

  async ready(image) {
    await until(`${image} to start`, async () => {
      const [state, health] = docker(['inspect', '--format', '{{.State.Status}} {{.State.Health.Status}}', this.id]).split(' ');
      if (state !== 'running') throw new Error(`${image} stopped while starting`);
      if (health === 'unhealthy') throw new Error(`Docker says ${image} is unhealthy`);
      return health === 'healthy';
    });
    this.url = `http://127.0.0.1:${docker(['port', this.id, '4000/tcp']).split('\n')[0].split(':').pop()}`;
    const health = await this.api('GET', '/api/health');
    if (health.ok !== true) throw new Error(`${image} is running but /api/health did not say ok`);
  }

  /**
   * The labels of the image that is running. Read from the container, not with "docker image inspect --platform":
   * Docker before 28.1, which GitHub's machines may have, does not know that option.
   */
  labels() {
    return JSON.parse(docker(['inspect', '--format', '{{json .Config.Labels}}', this.id]));
  }

  async request(method, path, body) {
    const headers = { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    const form = body instanceof FormData;
    if (body && !form) headers['content-type'] = 'application/json';
    const res = await fetch(`${this.url}${path}`, { method, headers, body: form ? body : body && JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (name) this.cookies.set(name, value);
    }
    if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res;
  }

  async api(method, path, body) {
    return (await this.request(method, path, body)).json();
  }

  /** First-run setup, then one of each kind of thing: a row in the database and a converted photo on disk. */
  async setUp() {
    const html = await (await this.request('GET', '/')).text();
    if (!/<script[^>]+src=/.test(html)) throw new Error('The web app is not served');
    await this.api('POST', '/api/auth/setup', { householdName: HOUSEHOLD, member: { name: 'Robin', pin: PIN }, setupToken: SETUP_CODE });
    const list = await this.api('POST', '/api/lists', { name: 'Smoke test list' });
    await this.api('POST', `/api/lists/${list.id}/items`, { text: ITEM });
    const album = await this.api('POST', '/api/albums', { title: 'Smoke test album' });
    const form = new FormData();
    form.append('photos', new Blob([Buffer.from(PNG, 'base64')], { type: 'image/png' }), 'smoke.png');
    const [photo] = await this.api('POST', `/api/albums/${album.id}/photos`, form);
    this.made = { list: list.id, album: album.id, photo: photo.id };
    await this.checkData();
  }

  /** After a restore: everyone is signed out, on devices that are still trusted, so the PIN is enough to get back in. */
  async signInAgain() {
    const { members, session } = await this.api('GET', '/api/auth/status');
    if (session) throw new Error('The restore did not sign everyone out');
    if (!members.length) throw new Error('The device is no longer trusted after the restore');
    await this.api('POST', '/api/auth/login', { memberId: members[0].id, pin: PIN });
  }

  /** Signed in, with everything setUp() made. */
  async checkData() {
    const status = await this.api('GET', '/api/auth/status');
    if (status.householdName !== HOUSEHOLD || status.session?.role !== 'admin') throw new Error('The household is not there, or its device is no longer signed in');
    const list = await this.api('GET', `/api/lists/${this.made.list}`);
    if (!list.items.some((i) => i.text === ITEM)) throw new Error('The shopping item is missing');
    const album = await this.api('GET', `/api/albums/${this.made.album}`);
    const photo = album.photos.find((p) => p.id === this.made.photo);
    if (!photo) throw new Error('The photo is missing');
    const res = await this.request('GET', photo.thumbUrl);
    if (!res.headers.get('content-type')?.startsWith('image/')) throw new Error('The photo cannot be shown');
  }

  /** Make a backup, and check the version the running server writes in it. Returns the backup's name. */
  async checkVersion(version) {
    const before = await this.api('GET', '/api/admin/backups');
    await this.api('POST', '/api/admin/backups/run');
    const run = await until('a backup', async () => {
      const now = await this.api('GET', '/api/admin/backups');
      // Read just as the backup ends, the page can still list it as "running" with nothing running any more. Ask again.
      const done = !now.running && now.lastAttempt && now.lastAttempt.state !== 'running';
      return done && now.lastAttempt.id !== before.lastAttempt?.id && now.lastAttempt;
    });
    if (run.state !== 'verified') throw new Error(`The backup was not verified: ${run.message}`);
    const { appVersion } = JSON.parse(docker(['exec', this.id, 'cat', `/backups/${run.name}/manifest.json`]));
    if (appVersion !== packageVersion(version)) throw new Error(`The running server says it is ${appVersion}, not ${packageVersion(version)}`);
    return run.name;
  }

  /** Put a backup back as docs/BACKUP.md says: a command run as root, under the same limits. Then start again. */
  async restore(image, name) {
    docker(['stop', this.id]);
    docker([
      'run', '--rm', '--user', 'root', '--network', 'none', ...this.platform, ...LIMITS, ...this.storage, image,
      'sh', '-c', `node --import tsx src/cli.ts restore /backups/${name} && chown -R node:node /data`,
    ]);
    await this.start(image);
    await this.signInAgain();
  }

  /** Put a backup back from Settings: Homewick stops, Docker starts it again as compose.yaml says, and it restores as it starts. */
  async restoreFromSettings(image, name) {
    const { id } = await this.api('POST', '/api/lists', { name: 'Made since the backup' });
    await this.api('POST', '/api/admin/backups/restore', { name, parentPin: PIN });
    await until('Docker to start Homewick again', async () => docker(['inspect', '--format', '{{.RestartCount}}', this.id]) !== '0');
    await this.ready(image);
    await this.signInAgain();
    const { homeRestore } = await this.api('GET', '/api/admin/backups');
    if (homeRestore.lastRestore?.state !== 'restored') throw new Error(`The restore from Settings did not work: ${homeRestore.lastRestore?.message}`);
    if ((await this.api('GET', '/api/lists')).some((l) => l.id === id)) throw new Error('A list made after the backup is still there');
  }

  async checkUpdateBackup() {
    const { kept } = await this.api('GET', '/api/admin/backups');
    if (!kept.some((b) => b.kind === 'pre-upgrade' && b.state === 'verified')) throw new Error('No backup was made before the update');
  }

  logs() {
    const r = spawnSync('docker', ['logs', '--tail', '60', this.id], { encoding: 'utf8' });
    return `${r.stdout ?? ''}${r.stderr ?? ''}`;
  }

  remove() {
    docker(['rm', '--force', this.id], { quiet: true });
    docker(['volume', 'rm', '--force', `${this.id}-data`, `${this.id}-backups`], { quiet: true });
    docker(['network', 'rm', this.id], { quiet: true });
  }
}

async function withHousehold(platform, fn) {
  const home = new Household(platform);
  try {
    await fn(home);
  } catch (err) {
    process.stderr.write(`${home.logs()}\n`);
    throw err;
  } finally {
    home.remove();
  }
}

async function main(argv) {
  const text = { type: 'string' };
  const { values: o } = parseArgs({
    args: argv,
    options: { image: text, version: text, revision: text, platform: text, council: { type: 'boolean' }, 'upgrade-from': text, 'upgrade-from-newest-of': text },
  });
  if (!o.image) throw new Error('Missing --image');
  if (!parseVersion(o.version)) throw new Error(`"${o.version ?? ''}" is not a release version (--version)`);
  const platform = o.platform ? ['--platform', o.platform] : [];
  const say = (line) => process.stdout.write(`${line}\n`);

  let previous = o['upgrade-from'] ?? null;
  const releases = o['upgrade-from-newest-of'];
  if (releases) {
    const registry = createRegistry({ image: releases, username: process.env.REGISTRY_USERNAME, password: process.env.REGISTRY_PASSWORD });
    const tag = await findPrevious({
      version: o.version,
      existingTags: remoteTags(),
      variant: o.council ? '-council' : '',
      exists: async (t) => Boolean(await registry.inspect(t)),
    });
    previous = tag && `${releases}:${tag}`;
    if (!previous) say('There is no older release to update from.');
  }

  // An image from a registry is fetched for the platform asked for; one built on this machine is used as it is.
  const fetchImage = (image) => image.includes('/') && docker(['pull', '--quiet', ...platform, image]);
  fetchImage(o.image);

  await withHousehold(platform, async (home) => {
    await home.start(o.image);
    const problem = labelProblem(home.labels(), o);
    if (problem) throw new Error(problem);
    await home.setUp();
    const backup = await home.checkVersion(o.version);
    if (o.council) docker(['exec', home.id, '/opt/council-bins/bin/python', '-B', '/app/server/council-helper/check.py']);
    await home.restore(o.image, backup);
    await home.checkData();
    await home.restoreFromSettings(o.image, backup);
    await home.checkData();
  });
  say(`First run: ${o.image} starts, sets up a household, reports ${packageVersion(o.version)} and restores its backup, by hand and from Settings.`);

  if (previous) {
    fetchImage(previous);
    await withHousehold(platform, async (home) => {
      await home.start(previous);
      await home.setUp();
      docker(['stop', home.id]);
      await home.start(o.image);
      await home.checkData();
      await home.checkUpdateBackup();
      await home.checkVersion(o.version);
    });
    say(`Update: a household made with ${previous} keeps its data and its sign-in, and was backed up first.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`::error::${err.message.split('\n')[0]}\n`);
    process.exit(1);
  }
}
