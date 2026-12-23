# Contributing

Thank you for your interest in Homewick.

## Bugs and ideas

Bug reports and feature requests are very welcome. Use the
[issue templates](https://github.com/MrRobot-0101/homewick/issues/new/choose). Never include real household
data, PINs, tokens or API keys; use made-up examples.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Code

Code contributions are not being accepted yet. A contributor licensing policy is being prepared. Until it is
published, please do not open pull requests with code. Pull requests that only fix a typo in the docs are
fine.

## Working on your own copy

```sh
npm ci              # install (Node.js 24, or 22)
npm run dev         # server on :4000, web app on Vite's dev server
npm test            # server tests, and the tests of scripts/
npm test -w web     # web app tests
npm run typecheck   # TypeScript checks
npm run build       # build the web app
npm run test:e2e    # browser tests, after a build (see e2e/README.md)
```

Use `npm run seed` with a scratch `DATA_DIR` for made-up demo data. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is organised.

Homewick is source-available under the [Elastic License 2.0](LICENSE), not open source.

### Build and test tools

- `overrides` in `package.json` gives `workbox-build` (it lists the files kept for offline use) a newer `glob` than it
  asks for, because the one it asks for has known vulnerabilities. Remove it once `workbox-build` asks for `glob` 14
  or newer.
- The oldest supported browsers are set in `web/vite.config.ts`. After changing Vite or esbuild, check the built app
  in one of them. A wall tablet may never get a browser update.
- After changing packages, run `npm audit` and `npm test`. npm can write a `package-lock.json` with a needed package
  left out, and `npm audit` does not notice; `scripts/lock-file.test.mjs` does.
- npm 10 may stop with `Cannot read properties of null (reading 'edgesOut')` when a tool moves up a major version. To
  get past it:
  1. Put the old `package-lock.json` back.
  2. Take out by hand the entries of the tools you are moving and of the packages that need them, with everything
     nested under them. Left in, the old entries stay in use. For Vite, Vitest and `glob` these are `vite`, `vitest`,
     `vite-node`, `@vitest/*`, `glob`, `minimatch`, `workbox-build` and `vite-plugin-pwa`.
  3. Run `npx npm@11 install --package-lock-only`, then `npm run test:scripts`.
  4. If the lock file test says `X needs Y`, start again from step 1 and take out the entry of X as well. Running npm
     again on the same file does not repair it.
  5. Look through the changes to `package-lock.json`. The server uses `glob` too, so it may move to a newer version.
- Update the versions in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### The checks on GitHub

`.github/workflows/ci.yml` runs once for each change: on a pull request, and on `main` after a merge. A branch without a
pull request is not checked by itself. To check one, choose **Run workflow** on the Actions page. A pull request that
conflicts with its base branch is not checked until the conflict is solved.

- The server tests are split over three machines and the browser tests over two. New test files are shared out by
  themselves.
- Two jobs at the end, "Typecheck, test and build" and "Server tests on Node.js 22", pass only if every part before them
  passed. Keep both names: the rules for `main` require the first, and should require the second too.
- A new commit on a pull request stops the run of the commit before it, which then shows as failed or cancelled. A run
  on `main` is never stopped.
- `scripts/ci-checks.test.mjs` fails if a job counts towards neither of the two, or if any test file would run twice or
  not at all. A test file in a new place needs a command that runs it.

## Releases and image tags

A release is a `v` tag that matches the `VERSION` file, pushed from `main`. [`scripts/release-tags.mjs`](scripts/release-tags.mjs)
decides what the tag publishes, and `.github/workflows/release.yml` does the work:

- **Stable** (`1.2` or `1.2.3`): publishes that version (and its `-council` variant). `latest` and `latest-council`
  move only if the version is not older than the newest stable tag, so releasing an old fix never moves them back.
  This is checked again, with a fresh list of tags, just before they move.
  A stable tag that is not on `main` publishes nothing.
- **Pre-release** (`1.2.3-alpha.1`, `-beta.1` or `-rc.1`, number from 1): publishes only that exact version, is marked
  as a pre-release on GitHub and is never the latest release. There is no floating `beta` tag on purpose.
- Only the public repository publishes. Any other copy skips the workflow.

Put `VERSION`, the package versions and a matching `## <version>` section in `CHANGELOG.md` in the same change
(for example `## 1.0.0-beta.1`). `npm test` checks them, and the script's own tests run with it.

### What happens when you push a tag

Releases run one at a time. Another tag pushed meanwhile waits its turn.

1. All the tests run, including the web tests and the browser tests.
2. Each image is built for amd64 and arm64 and uploaded without a name, only a digest (`sha256:...`). GitHub signs a
   record of the commit and the run that built it.
3. [`scripts/release-smoke.mjs`](scripts/release-smoke.mjs) starts those very images on an amd64 and an arm64 machine.
   It sets up a new household, then updates one made with the previous release, and checks the version each reports.
4. [`scripts/release-image.mjs`](scripts/release-image.mjs) gives the images their version tag, then moves `latest`
   and `latest-council` if they should move. The GitHub release is made last, with the digests in its notes.

If anything fails, stop and look. Until step 4 nobody can download the new version by name, and `latest` has not moved.

- **To try again**, use **Re-run all jobs** on the run. What it already published is used again, not rebuilt.
- **A published version is never replaced.** If its tag already holds an image from another commit, the release stops.
  Fix the problem and release a new version number.
- **Do not publish from a one-off workflow or from your own computer.** It skips every check above.

After a stable release, update the website's public `version.json`. Homes that chose to hear about new versions read it
(`server/src/core/update-check.ts`), and are told nothing until it changes:

- `applicationVersion`: the version just released, for example `0.9.14`. Never a pre-release.
- `security`: `true` if that version fixes a security problem, otherwise `false`. Set it every time: if it is missing,
  homes are told to look at what's new.
- `securityVersion`: the newest version that fixed one. Keep it when a later release fixes none, so homes several
  versions behind are still told.
- `summary`: one or two plain sentences about what changed (up to 300 characters).

You can check an image yourself, before a release or after a change to the `Dockerfile`:

```sh
docker build -t homewick-check --build-arg HOMEWICK_VERSION=$(cat VERSION) .
node scripts/release-smoke.mjs --image homewick-check --version $(cat VERSION)
```

That also starts the image with the limits `compose.yaml` puts on the container, and restores a backup under them. If you
change those limits, change `LIMITS` in the script too (`npm test` checks that they match).

**Keep updates small.** An ordinary release should change only the last layers of the image, the ones with Homewick's
own files: about 6 MB to download. Docker downloads a layer again when its files, or their dates, differ in any way, so
everything below those layers must come out the same each time it is built: no version number, no date of the day, no
logs. The start of the `Dockerfile` explains how, and `scripts/image-layers.test.mjs` checks it. A new Node.js image, or
a change to the server's packages or the council helper's, does change the lower layers, and that update is bigger.

**Base images are named by tag, not by digest.** Every release build takes the newest image behind the tag, with its
latest security fixes. A digest would stay the same until somebody changed it, and nothing here does that yet, so
releases would slowly fall behind. What people run is fixed all the same: a published version is never replaced, and its
digest is in the release notes. Pin them once something opens a pull request for each new base image.

To see which run and commit built a released image (releases after 0.9.9), with the [GitHub CLI](https://cli.github.com/):

```sh
gh attestation verify oci://ghcr.io/mrrobot-0101/homewick-server:<version> --repo MrRobot-0101/Homewick
```

### Repository settings the release relies on

The workflow cannot set these itself. The repository owner does, in GitHub's settings:

- **An environment named `release`**, with the owner as required reviewer and only `v*` tags allowed. The two steps
  that write to the registry wait for it, so a release asks for approval twice: before the images are uploaded
  (step 2), and before they get their names (step 4). Without the environment's rules, both go ahead unasked.
- **Rules for `main`** (a pull request, and passing "Typecheck, test and build" and "Server tests on Node.js 22"
  checks) **and for `v*` tags** (no moving or deleting).
- **Optional, and the strongest:** let this repository's workflows only read the package, so a workflow on some other
  branch cannot publish an image at all. In this order:
  1. Save a token that can write packages as the secret `RELEASE_PACKAGES_TOKEN` in the `release` environment.
     Without it the workflow uses its own token, which can no longer publish after step 3.
  2. In the package's settings, under "Manage access" or "Inherited access", untick **Inherit access from
     repository**. A package linked to a repository normally takes its permissions from there, and while it does, this
     repository's workflows can write to it whatever else is set.
  3. Under "Manage Actions access", add this repository if it is not listed, and give it the **Read** role.
  4. Check that the package is still public, and that the owner still has the Admin role.

### Reserved names

Linked Households is developed in a separate repository, and the stable releases must not carry its database
changes. `scripts/check-reserved-schema.mjs` (run by CI) fails if the stable code defines tables, indexes, views or
triggers named `linked_*`, `link_*`, `lh_*` or `relay_*`, or migration ids starting `linked-`, `links-`, `link-`,
`lh-` or `relay-`. Those names are reserved for that work. The check only guards against accidental merges and is
not a security control; it is deleted when the feature is released.
