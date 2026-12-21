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
npm ci              # install (Node.js 22 or newer)
npm run dev         # server on :4000, web app on Vite's dev server
npm test            # server tests
npm run typecheck   # TypeScript checks
npm run build       # build the web app
```

Use `npm run seed` with a scratch `DATA_DIR` for made-up demo data. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is organised.

Homewick is source-available under the [Elastic License 2.0](LICENSE), not open source.

## Releases and image tags

A release is a `v` tag that matches the `VERSION` file, pushed from `main`. [`scripts/release-tags.mjs`](scripts/release-tags.mjs)
decides what the tag publishes, and `.github/workflows/release.yml` only does what it says:

- **Stable** (`1.2` or `1.2.3`): publishes that version (and its `-council` variant). `latest` and `latest-council`
  move only if the version is not older than the newest stable tag, so releasing an old fix never moves them back.
  A stable tag that is not on `main` publishes nothing.
- **Pre-release** (`1.2.3-alpha.1`, `-beta.1` or `-rc.1`, number from 1): publishes only that exact version, is marked
  as a pre-release on GitHub and is never the latest release. There is no floating `beta` tag on purpose.
- Only the public repository publishes. Any other copy skips the workflow.

Put `VERSION`, the package versions and a matching `## <version>` section in `CHANGELOG.md` in the same change
(for example `## 1.0.0-beta.1`). `npm test` checks them, and the script's own tests run with it.

### Reserved names

Linked Households is developed in a separate repository, and the stable releases must not carry its database
changes. `scripts/check-reserved-schema.mjs` (run by CI) fails if the stable code defines tables, indexes, views or
triggers named `linked_*`, `link_*`, `lh_*` or `relay_*`, or migration ids starting `linked-`, `links-`, `link-`,
`lh-` or `relay-`. Those names are reserved for that work. The check only guards against accidental merges and is
not a security control; it is deleted when the feature is released.
