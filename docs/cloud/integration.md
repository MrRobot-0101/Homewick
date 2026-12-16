# Running Homewick on Homewick Cloud

This page is a stub. The guide for the people who run Homewick Cloud is not in this repository.

What this repository does hold is the settings a Cloud host gives the server, in `server/src/core/config.ts` and `server/src/modules/attachments/quota.ts`:

- `HOMEWICK_CLOUD=1` with `HOMEWICK_INSTALLATION_ID` marks a Cloud household.
- `HOMEWICK_CLOUD_LICENCE_FILE` is where the host keeps the household's signed licence.
- `HOMEWICK_CLOUD_STATUS_FILE` is a file on the host where Homewick writes its licence state.
- `HOMEWICK_CLOUD_RESTORE=1` lets an admin restore a local backup (`server/src/core/restore.ts`).
- `HOMEWICK_STORAGE_QUOTA_BYTES` sets a storage limit an admin cannot raise.

On Homewick Cloud the household's data is stored on Homewick Cloud's servers, not on a computer in your home.
What leaves a Cloud household for other services is in [INTEGRATIONS.md](../INTEGRATIONS.md).
