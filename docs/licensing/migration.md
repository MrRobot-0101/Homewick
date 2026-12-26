# Migration, downgrade and rollout

## What the update does to an existing installation

Migration `core-licensing-001` (additive, no existing table changed):

* creates `licence_tokens` (the signed licences as added, kept even when they stop applying) and `licence_state`
  (installation ID, chosen primary display, clock high-water mark);
* records `existing_household_at` and `first_member_at` (when its first member was added) **only if the household
  already has members**, i.e. it was set up before this update.

A household whose first member was added before `LEGACY_CUTOFF` (the licensing release date) gets the **transition**
edition; one set up later (for example by installing an older version now and then updating) starts on Free. A qualifying household gets: every feature, exactly as before. While
`TRANSITION_ENDS` in `server/src/core/licensing/service.ts` is `null` (as shipped), the transition has no end. Nothing is
downgraded silently, and Settings → Licence says so: "Households that used Homewick before licensing keep every
feature while the move to licences is arranged. Nothing changes yet."

The transition is for self-hosted households only. On Homewick Cloud a household moves to Free when its
subscription ends, even if it used Homewick before licensing.

The transition flag is not a permanent entitlement: it only lasts until an approved end date is set in a release. Plus
or a trial added during the transition simply takes over. New installations start on Free.

**Compatibility**: database (additive migration; downgrading the app leaves two unused tables), sessions (unchanged),
data (untouched), backups (licences travel in the database), offline queue (unchanged; see below), Android and PWA (same
web bundle; the new screens follow the existing design system and all six themes), integrations (unchanged on Plus,
transition and trial).

## Migration report (what was checked)

| Check | Result |
|---|---|
| Existing household updated (members present) | `transition`, all features (unit test "an existing household keeps every feature…") |
| New household | `free` (unit and E2E) |
| Backup taken with a licence, restored elsewhere | Same licence, still Plus (backup-restore test) |
| Installation ID after restore | Comes from the database, so the restored server keeps it (a trial stays valid there) |
| Demo | `demo`, every feature, no licence possible |
| Full suite with licensing on | All passing; the money test that depended on the date now pins its clock |

## Downgrade behaviour (trial ends, licence removed, or transition ends)

* **Nothing is deleted.** Plus records stay visible and exportable; adding and changing them is refused with a short
  explanation. Adding Plus again restores everything immediately, without a restart.
* **Integrations pause** (no syncing, no fetching) but can always be disconnected. Their settings are kept.
* **Automation pauses**: place reminders, leave-now nudges, the defrost nudge, energy tariff checks, scheduled display
  layouts. Saved reminders and schedules are kept.
* **Safety stays**: emergency information, medication reminders, critical reminders and safeguarding are Free.
* **Wall displays**: the admin chooses which display stays on (Settings → Licence; by default the oldest). Others show
  "This display is paused", stay paired, and come back as they were with Plus.
* **Offline changes**: anything queued while offline that is now refused is kept in the outbox as "needs a look" with
  the explanation, never discarded. It can be retried with Plus, or the record exported.
* **Trial notices**: admins are notified 7, 3 and 1 days before a trial ends and when it ends, once each
  (deduplicated by licence and day). Clock rollback: a clock set back more than 48 hours cannot extend a trial.

## Rolling back

Releasing the previous version leaves the two new tables unused and changes no data.
