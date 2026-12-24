# Homewick licensing

How Homewick decides what a household can use, and how that is enforced. This is the app side only: the
licensing service at `licence.homewick.app` (accounts, payments, trials, signing) is a separate project and is
not changed here.

| Document | What it covers |
|---|---|
| [feature-matrix.json](feature-matrix.json) | The Free / Plus split, generated from code; the app, website, docs and tests all use it |
| [enforcement-coverage.md](enforcement-coverage.md) | Every place a Plus capability is checked |
| [migration.md](migration.md) | Updating existing installations, downgrade behaviour and rolling back |

## Editions

| Edition | How a household gets it | Notes |
|---|---|---|
| Free | Default | Forever, no account, offline, unlimited members, one wall display |
| Plus trial | A signed trial licence from the portal, for this installation | 30 days, no card, ends on its own, one per customer and installation (the portal decides) |
| Plus | A signed Plus licence from the portal (£39.99 once) | Permanent, offline, recoverable from the portal, movable to a new server |
| Cloud | Managed household provisioning; public purchases closed | Hosted by RalphTech for UK households. A managed household receives its subscription state from the Cloud engine; it is not unlocked with a self-hosted Plus licence. |
| Transition | Existing households when they update (see migration.md) | Every feature, until the transition end date is approved and set |
| Demo | `HOMEWICK_DEMO=1` on an empty demo data folder | Every feature with sample data. Cannot hold a licence, cannot run on real data |

## How it works

* **Licence**: a compact JWS signed with Ed25519 by the licensing service (`alg: EdDSA`, `typ: homewick-license+jwt`).
  An admin adds it in **Settings → Licence**, as a `.homewick-license` file or pasted text. The original text is
  stored in the database (`licence_tokens`), so it is in every backup.
* **Verification** (`server/src/core/licensing/verify.ts`): the signature against a built-in public key named by `kid`,
  the exact header and claims, the issuer, audience, product, edition, format version, issue time, and for trials the
  30-day length, expiry and installation ID. A licence can never supply its own key.
* **Trust** (`keys.ts`): normal installations trust `prod-*` keys only, built into the code. Staging (`stage-*`) keys
  live in `server/private/licensing/` (private development and CI only; not in the Docker image or the public source)
  and are used only with `HOMEWICK_LICENCE_TRUST=staging` **and** `NODE_ENV` other than `production`; a production
  build asked for staging logs why and keeps production trust. The production key is `prod-homewick-1` (from 0.7.1);
  before 0.7.1 there was none, so 0.7.0 accepts no licence.
* **Entitlements** (`service.ts`): one service, `app.entitlements`, answers `edition()`, `has(feature)`,
  `access(feature)` (`full`, `readOnly`, `none`), `limits()` and `trial()`. Feature IDs are typed
  (`packages/shared/src/licence.ts`); unknown IDs are always refused. It re-checks at start-up, after every change and
  every 30 seconds, and publishes a `licence` update so every open device refreshes at once.
* **Enforcement** is on the server: an API gate before every route, checks inside background jobs, integrations,
  Ember and wall displays. The web app only shows the state; editing it unlocks nothing. Licensing is separate from
  roles and permissions: Plus never lets a child or adult do anything their role does not allow.
* **Self-hosted licensing uses no network calls from the server.** Homewick's self-hosted licence verification never contacts the licensing service. Managed Cloud households receive their state from the Cloud infrastructure. Buying, starting a trial and recovering happen on
  the portal in the browser; the result comes back as a file or text.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `HOMEWICK_LICENCE_TRUST` | `production` | `staging` trusts the private staging keys instead; ignored when `NODE_ENV=production` or without `server/private/licensing/staging-keys.json` |

Tests use a separate per-process test key that reaches the app only through a code-level config override
(`licenceTestKeys`), never through the environment.

## Adding or rotating a signing key

Production: the licensing service creates the key; add its public key (`kid` and JWK `x`) to `PRODUCTION_KEYS` in
`keys.ts` and release. Staging: add it to `server/private/licensing/staging-keys.json`. Keep old keys,
so licences they signed keep working. Remove a key only if it was compromised, and say so in the release notes.

## Regenerating the matrix, the route audit and the website comparison

* `npm run licence:matrix -w server` rewrites `feature-matrix.json` from `packages/shared/src/licence.ts`.
* `npm run licence:routes -w server` rewrites `route-audit.json`: every API route and background job, Free or which Plus
  capability. Review the difference before committing; a new route in a Plus area should normally say "Plus".
* `npm run licence:website -w server` rewrites `website/pricing-section.html` from the matrix.

A test fails while any of them differs from the code.
