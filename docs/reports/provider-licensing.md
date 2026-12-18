# Data provider licensing

This page is a stub. The licensing review of each outside data provider is not in this repository.

What this repository does hold:

- Each provider's licence, where it may run, and what may be cached or sent to an AI model, in
  `server/src/core/providers/registry.ts`.
- The same in plain words, in [INTEGRATIONS.md](../INTEGRATIONS.md#data-providers-and-their-licences).

Two adapters say in their own source files that they have not been checked against a real feed: the Skiddle
affiliate feeds (`server/src/modules/discover/sources/events/skiddle-feed.ts`) and Awin
(`server/src/modules/discover/sources/offers/awin.ts`).
