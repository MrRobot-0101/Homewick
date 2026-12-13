# What's new in Homewick

## 0.8.7

- Homewick's files and settings now use the Homewick name: the database is `homewick.db`, backups are
  `homewick-backup-…`, exports are `homewick-export-…`, and settings are `HOMEWICK_…` (the `HEARTH_…` names
  still work).
- Updating from an earlier version copies `hearth.db` to `homewick.db` the first time it starts, checks the
  copy, and keeps `hearth.db` unchanged. Older backups can still be restored.
- The `compose.yaml` for new installs uses a `homewick` service and `homewick-data`/`homewick-backups`
  volumes. Existing installs can keep their current `compose.yaml`; to switch, see "Switching to the 0.8.7
  compose.yaml" in docs/INSTALL.md.
- Sign-ins, paired wall displays, trusted devices, device settings and changes waiting offline all carry
  over to the new names: nobody needs to sign in again. Calendar apps subscribed to the family calendar
  link reload its events once, with new event ids.
- Going back to 0.8.6 or earlier means restoring the "Before updating to 0.8.7" backup as `hearth.db`: see
  "Going back to the previous version" in docs/INSTALL.md.

## 0.8.6

- Much shorter wording across the app: setup guides, long hints and "how it works" notes are gone, and warnings are kept but shorter.
- Integration settings (Google Calendar, Home Assistant, Ticketmaster, AI providers, DVLA) link straight to where you get a key.
- The sample demo guides visitors to Kate, Maya and the plan choices.

## 0.8.5

- Tick off shopping items on Today, and set a shopping day so meal plans fill the shopping list in one tap.
- Invite links can no longer be used to make yourself a grown-up; Home Assistant presence is opt-in.
- Children need their PIN to remove it, and can't delete grown-ups' events, lists or photos.
- Calendar quick add understands "every Monday" and all-day dates; "12,50" means £12.50.
- Locks, alarms and "Nobody is home" are for grown-ups only; new location sharing defaults to grown-ups.
- Vet visit notes go on the calendar event (never on the wall display).
- Plus features are marked before you start; bigger buttons, plainer and much shorter wording throughout.
- New Settings → Help and support, with the help guides and a way to contact support.
- The Licence page says Homewick Cloud is available for UK households, with a link to the plan.

## 0.8.4

- New Medicines area: doses due today, "when needed" limits, stock and refills, and reminders.
- A grown-up's medicines are private to them and the carers they choose; never on the wall display or sent to Ember.
- The "Medicines due" card on Today is off until switched on.

## 0.8.3

- Private or deleted albums disappear at once from screens that had them open.
- Adding a trip, Discover event or vet visit to the calendar twice makes one event, and changes stay in step.
- A date-night reschedule the calendar refuses keeps the original date.
- A misspelt time zone is refused; one already saved is read as Europe/London.
- Free households no longer see a "Try again" for Plus council bins.
- Settings fits narrow phones and larger text; the wall display preview scrolls with the keyboard.

## 0.8.2

- Admins can see and switch each outside data provider under Settings → Integrations → Data providers.
- Weather now comes from MET Norway. Open-Meteo still works with a commercial subscription key.
- Ticketmaster stays available with your own key. Wowcher pages are no longer read.
- Northern Ireland postcodes are not looked up (type your town instead).
- Event listings are never sent to an AI model or read aloud.
- Today offers to install Homewick, then to turn on notifications.

## 0.8.1

- Improved wall display reliability and automatic recovery.
- A small red dot indicates when the wall display is offline.
- Simpler Ember replies and clearer confirmation cards.

## 0.7.1

Released 9 December 2026.

- Introducing Homewick Free and Plus, with an optional 30-day Plus trial.
- Improved household security, PIN protection and trusted-device approvals.
- Improved privacy controls for shared calendar links.
- General fixes and reliability improvements.

**Important before updating:** Use a device already signed in as an admin, confirm your PIN, and approve other devices when prompted. Homewick creates and verifies a backup before updating. If you use a reverse proxy, review [proxy settings](docs/SECURITY.md#reverse-proxies). If you cannot sign in, see [recovery](docs/SECURITY.md#recovery).

This release fixes a security issue affecting access to household data. Update promptly.

New installations start on Free. Eligible existing households retain their features and can request a permanent Plus licence through support. [Compare editions and buy Plus](https://homewick.app/).

## 0.6.3

Released 8 December 2026.

- Improved Ember safeguarding, including parental oversight of children's conversations and alerts.

## 0.6.2

Released 8 December 2026.

- Fixed Ember confirmation cards and improved location-sharing indicators.

## 0.6.1

Released 8 December 2026.

- Improved meal-planning layout, branding and documentation.

## 0.6

Released 8 December 2026.

- Expanded AI provider support, spending controls and customisation for Ember.
- Improved family safety and privacy features.

## 0.5

Released 8 December 2026.

- Verified backups before updates.
- Offline saving, personalised dashboards and wall-display layouts.
- Moving-house planning and quote comparisons.

## 0.4

Released 8 December 2026.

- Docker installation options, calendar improvements and a smoother setup experience.

## 0.3

Released 7 December 2026.

- Homewick branding, verified backups and accessibility improvements.

## 0.2

Released 7 December 2026.

- Expanded household organisation, including meals, pets, trips, money and smart-home integrations.

## 0.1

Released 6 December 2026.

- Initial calendar, lists, chores, photos, bin days and wall display.

For help with installation, updates or licence recovery, see [homewick.app](https://homewick.app/) or contact support@homewick.app.
