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

## Development and releases

Use the supported Node.js versions above and run the relevant tests before proposing changes. Keep examples and test fixtures free of real household information. GitHub Actions checks TypeScript, tests and builds on pull requests and on the main branch. Published images are built and tested for amd64 and arm64; stable releases and pre-releases are tagged separately. See [the changelog](CHANGELOG.md), [releases](https://github.com/MrRobot-0101/Homewick/releases) and [installation guide](docs/INSTALL.md) for update and rollback information.

Homewick uses AI-assisted development tools. Changes are subject to the project's review and test process.
