#!/usr/bin/env node
/**
 * Decides what a release tag publishes. Used by .github/workflows/release.yml; all the rules live here so they
 * can be tested (scripts/release-tags.test.mjs) and the workflow stays thin.
 *
 * Usage:
 *   node scripts/release-tags.mjs --tag v0.9.9 --version-file VERSION --repository OWNER/NAME \
 *        --tags-file existing-tags.txt --on-main true
 *
 * On success it prints key=value lines (written to $GITHUB_OUTPUT by the workflow):
 *   version=0.9.9
 *   prerelease=false
 *   latest=true            whether the "latest" image tags (and the GitHub "latest release" mark) move
 *   tags=0.9.9,latest      the image tags this means, each with a "-council" variant (shown in the run's log)
 * On any problem it prints one "::error::" line to stderr, prints nothing to stdout and exits 1, so the
 * workflow publishes nothing (it fails closed).
 *
 * Rules
 *   Versions    Stable: MAJOR.MINOR or MAJOR.MINOR.PATCH (the same shapes CHANGELOG.md headings allow).
 *               Pre-release: MAJOR.MINOR.PATCH-alpha.N, -beta.N or -rc.N, with N >= 1. No leading zeros, no
 *               build metadata (+abc), no other identifiers, no fourth number.
 *   The tag     Must be "v" plus the VERSION file, exactly.
 *   Repository  Must be the canonical repository. Any other (a private mirror, a fork) never publishes.
 *   Pre-release Publishes exactly its own version tag (and the -council variant). Never "latest", never any
 *               floating tag. There is deliberately no floating "beta" channel: nothing should follow
 *               pre-releases automatically, so people name the exact version they want.
 *   Stable      The commit must be on the default branch (otherwise nothing is published). It always publishes
 *               its own version tag. "latest" moves only when the version is >= the highest stable version
 *               already tagged, so releasing an older patch never moves "latest" backwards. This is only the first
 *               look: scripts/release-image.mjs asks again, with a fresh list of tags, just before it moves "latest".
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CANONICAL_REPOSITORY = 'MrRobot-0101/Homewick';

const NUM = '(0|[1-9]\\d*)';
const STABLE = new RegExp(`^${NUM}\\.${NUM}(?:\\.${NUM})?$`);
const PRERELEASE = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}-(alpha|beta|rc)\\.([1-9]\\d*)$`);
const PRE_RANK = { alpha: 0, beta: 1, rc: 2 };

/** A version string as { core: [major, minor, patch], pre: null | { rank, n } }, or null if it is not one we publish. */
export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  let m = STABLE.exec(text);
  if (m) return { core: [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)], pre: null };
  m = PRERELEASE.exec(text);
  if (m) return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: { rank: PRE_RANK[m[4]], n: Number(m[5]) } };
  return null;
}

/** Negative, 0 or positive as a is lower than, equal to or higher than b (semver precedence; both must parse). */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`cannot compare "${a}" and "${b}"`);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1; // 1.0.0 is higher than 1.0.0-rc.1
  if (!y.pre) return -1;
  return x.pre.rank - y.pre.rank || x.pre.n - y.pre.n;
}

/** The highest stable version among tags such as "v0.9.8"; other tags (pre-releases, "demo-…") are ignored. */
export function highestStable(existingTags) {
  let best = null;
  for (const tag of existingTags) {
    if (!tag.startsWith('v')) continue;
    const v = tag.slice(1);
    const parsed = parseVersion(v);
    if (!parsed || parsed.pre) continue;
    if (best === null || compareVersions(v, best) > 0) best = v;
  }
  return best;
}

/**
 * Whether a stable version may hold "latest": no higher stable version is tagged. Asked when the release starts, and
 * again with a fresh list just before "latest" moves (scripts/release-image.mjs).
 */
export function isNewestStable(version, existingTags) {
  // The list always holds the tag being released. If it does not, the tags were not fetched properly and
  // "highest released" cannot be trusted, so do not guess.
  if (!existingTags.includes(`v${version}`)) throw new Error(`The list of existing tags does not include v${version}; fetch the full tag list`);
  const highest = highestStable(existingTags);
  return highest === null || compareVersions(version, highest) >= 0;
}

/** The stable versions tagged below this one, newest first: what people may be updating from. */
export function olderStables(version, existingTags) {
  return existingTags
    .filter((t) => t.startsWith('v'))
    .map((t) => t.slice(1))
    .filter((v) => parseVersion(v) && !parseVersion(v).pre && compareVersions(v, version) < 0)
    .sort((a, b) => compareVersions(b, a));
}

/**
 * @param {{ tag: string, versionFile: string, repository: string, existingTags: string[], onMain: boolean }} input
 * @returns {{ version: string, prerelease: boolean, latest: boolean, tags: string[] }}
 * @throws {Error} with a plain message when nothing may be published
 */
export function decide({ tag, versionFile, repository, existingTags, onMain }) {
  if (typeof tag !== 'string' || !tag) throw new Error('No tag was given');
  if (typeof versionFile !== 'string') throw new Error('The VERSION file was not read');
  if (typeof repository !== 'string' || !repository) throw new Error('No repository was given');
  if (!Array.isArray(existingTags)) throw new Error('The list of existing tags was not given');
  if (typeof onMain !== 'boolean') throw new Error('Whether the tag is on the default branch was not given');

  if (repository !== CANONICAL_REPOSITORY) throw new Error(`Releases are only published from ${CANONICAL_REPOSITORY}, not ${repository}`);

  const version = versionFile.trim();
  const parsed = parseVersion(version);
  if (!parsed) throw new Error(`VERSION "${version}" is not a release version (use 1.2 or 1.2.3, or 1.2.3-alpha.1, -beta.1, -rc.1)`);
  if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match VERSION (${version})`);

  if (parsed.pre) return { version, prerelease: true, latest: false, tags: [version] };

  if (!onMain) throw new Error(`Tag ${tag} is not on the default branch, so nothing is published`);
  const latest = isNewestStable(version, existingTags);
  return { version, prerelease: false, latest, tags: latest ? [version, 'latest'] : [version] };
}

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

function required(argv, name) {
  const v = arg(argv, name);
  if (!v) throw new Error(`Missing --${name}`);
  return v;
}

function main(argv) {
  const onMain = arg(argv, 'on-main');
  const out = decide({
    tag: arg(argv, 'tag'),
    versionFile: readFileSync(required(argv, 'version-file'), 'utf8'),
    repository: arg(argv, 'repository'),
    existingTags: readFileSync(required(argv, 'tags-file'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean),
    onMain: onMain === 'true' ? true : onMain === 'false' ? false : undefined,
  });
  return `version=${out.version}\nprerelease=${out.prerelease}\nlatest=${out.latest}\ntags=${out.tags.join(',')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`::error::${err.message}\n`);
    process.exit(1);
  }
}
