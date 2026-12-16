# Ember and the Homewick Cloud AI gateway

This page is a stub. The full contract between Homewick and the Homewick Cloud AI gateway is not in this
repository.

What this repository does hold:

- Homewick's side of it, in `server/src/modules/assistant/providers/cloud.ts`.
- Tests of that side against a stand-in gateway, in `server/src/modules/assistant/ember-cloud.test.ts`. They do
  not test the real gateway.
- What it means for a household, in [EMBER.md](../EMBER.md) and
  [INTEGRATIONS.md](../INTEGRATIONS.md).

In short: on Homewick Cloud, Ember's requests to an AI model go through Homewick Cloud's gateway, not straight
to an AI provider. The gateway's address and this household's credential are set in the server's environment
(`HOMEWICK_AI_GATEWAY_URL`, `HOMEWICK_AI_GATEWAY_TOKEN`). The credential is never stored in the database,
returned by the API, logged, exported or backed up. A self-hosted server does not use the gateway.
