# Changelog

## 0.7.1

Released 2026-12-09. Household security, and Homewick Free and Plus (this includes 0.7.0, which was not published
separately). Homewick makes and verifies a backup first, then updates the database. **Read "Before you update"
first**: after this update every phone, computer and wall display must be approved once by a family admin.

### Before you update

- **An admin should be signed in somewhere**, ideally on the computer or phone they use most. After the update
  they confirm their PIN there, and that device approves everyone else's. If no admin is signed in anywhere, use
  the recovery command in [docs/SECURITY.md](docs/SECURITY.md#recovery).
- **Behind a reverse proxy (Caddy, Pangolin, Tailscale), set `HEARTH_TRUST_PROXY`.** Homewick now believes
  forwarded headers only from the same machine, unless you list the proxy's address. Without it everything still
  works, but everyone behind the proxy shares one limit on wrong PINs. The values for Docker, Caddy and Pangolin
  are in [Reverse proxies](docs/SECURITY.md#reverse-proxies), and **Settings → Integrations → Remote access**
  shows the address to list.
- **Set `PUBLIC_URL`** to the household's `https://` address, if you haven't already.

### Security

- **A security fix that matters.** Writing part of an address with %-escapes got past the sign-in check, so some
  household information could be read without signing in. Such addresses are now refused. Please update.
- **PINs are at least 6 digits** and can't be easy to guess, a date or a family birthday. Everyone with a shorter
  or easy PIN is asked once to choose a new one. Until they do they can read the household but not change anything.
- **Trusted devices.** A new phone, computer or wall display asks to join. A family admin approves it with their
  PIN, by typing the code it shows or from **Settings → Trusted devices**, where each device can be renamed or
  removed. Removing a device signs it out at once. A copied cookie doesn't work on another browser.
- **After the update:** an admin's device that was already signed in is kept once they confirm their PIN on it.
  Everyone else's device signs out and waits for an admin to approve it. A device that isn't approved within 30
  days must ask again.
- **Only admins approve devices and add children.** Removing a family member needs the admin's PIN.
- **Wall displays** pair with a code, like any other device, and stay read-only unless set otherwise.
- **Private calendar links are for admins only.** **Settings → Private calendar links** lets an admin copy,
  replace or switch off the family calendar link and the Discover links. Calendar apps already subscribed keep
  working until a link is replaced.
- **Recovery:** if no admin can get in, a one-time link from the server's command line (valid 30 minutes)
  restores access.

### Homewick Free and Plus

- **Households that already use Homewick keep every feature.** Nothing changes for them yet, and
  **Settings → Licence** says so.
- New installations start on **Homewick Free**. **Plus** features show what they do and that they need Plus.
  Safety features (emergency information, medication and critical reminders, safeguarding) are always free.
- A Plus licence is a small file added in **Settings → Licence**. It is checked on your server, offline; Homewick
  never contacts the licensing service. Plus licences are not on sale yet.

Real phones haven't been tested with this release yet. If something doesn't work on yours, please say so.

## 0.6.3

Released 2026-12-08. Safeguarding for children's chats with Ember. Updating makes and verifies a backup first.

- **Admins can read children's chats.** **Settings → Ember AI → Children's chats** shows everything a
  child said to Ember and what it replied, word for word, including messages Ember refused, each marked
  with the reason. Grown-ups' chats stay private, admins included.
- **Children are told.** Under the chat box a child sees that their grown-ups can read their chats with
  Ember, and Ember says so if asked.
- **Deleting doesn't wipe it.** A chat a child deletes leaves their history, but admins can still read it
  until the household's retention period removes it. Grown-ups' deletes are still for good.
- **Safeguarding alerts.** When Ember stops something a child sent, or answers it with support
  information, every adult and admin gets a notification naming the child, never the words. Admins can
  tap it to read the chat. A child trying again doesn't set off another alert for 10 minutes.
- **Activity history** records each time an admin reads a child's chat.

## 0.6.2

Released 2026-12-08. A fix-up for 0.6 and 0.6.1; the data is unchanged.

- **Ember's Confirm cards show again.** When Ember offered to change something (move an event, log
  spending, switch on the heating), the card with **Confirm** never appeared, so nothing could be confirmed.
  The cards now show, and anything still waiting (for 15 minutes after Ember asked) shows when you open Ember.
- **"Sharing location" no longer covers the page.** It's now a pin with a green dot in the top bar on
  phones, and a small label under the household name on wider screens. Tap it for the sharing settings.

## 0.6.1

Released 2026-12-08. A small update to 0.6; the data is unchanged. Updating makes and verifies a backup first.

- **Meals week:** "Check ingredients before serving" is now a small shield on each meal. Tap it to read
  the note, so it no longer spills out of the day columns. Allergy warnings still show in full, and the
  label caveat stays on the recipe and People pages rather than on every meal.
- **Release notes** are shown on each GitHub release, and the demo's "What's new" link opens this changelog.
- **Integrations:** the "Stand-in tested only" notes are gone from Settings → Integrations, Discover
  sources and Vehicles, and from the docs.
- **Docs** use the Homewick name throughout. Technical names (the `hearth` service, volume and settings)
  are unchanged, so existing installations need no changes.

## 0.6

Released 2026-12-08. Homewick is in active development, and things are likely to break between releases: keep
backups. Updating makes and verifies a backup first, as in 0.5.

- **Ember works with any AI provider.** Choose OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, OpenRouter,
  any OpenAI-compatible service, or a model on your own network (Ollama, LM Studio), in the new
  **Settings → Ember AI**. Ember never moves from a local model to a cloud one by itself; fallbacks are only
  the ones an admin sets. Addresses are checked so a provider can't be pointed at other machines on your
  network by mistake.
- **Costs under control.** Routine questions are answered by Homewick itself at no cost. An everyday and an
  advanced model, daily and monthly spending limits for the household and each person, and a usage page
  with requests, tokens and estimated costs by person and model.
- **Children and safeguarding.** Children can't use Ember until an admin approves each one. Ember's own checks
  run on every message, whichever provider answers, and can't be switched off; admins can restrict more topics,
  add blocked words and phrases, and try a message against them. What children say is never shown to admins.
- **Ember asks before acting.** Changes are shown as a card to confirm or cancel. Admins choose which tools
  Ember may use.
- **Memory and privacy.** Ember can remember notes for a person or the household, and refuses sensitive details
  such as card numbers, codes and health information. Each person can see and delete their notes. Chats and
  notes are kept out of exports, and old usage records are cleared automatically.
- **Your Ember.** Each person can give Ember a name for themselves and choose how it replies.
- **Android app:** now uses Homewick names throughout, with the app ID `app.homewick`. It is still in
  development and not published.

Upgrading: `docker compose pull && docker compose up -d`, as before.

- An Anthropic key from 0.5 keeps working: it becomes an Anthropic provider using the same model. Add that
  model's prices in **Settings → Ember AI** before setting a spending limit.
- Ember is off for every child until an admin approves them under Household access.
- See [docs/EMBER.md](docs/EMBER.md) for setting up providers, limits and safeguarding.

## 0.5

Released 2026-12-08. The first public release. Homewick is in active development, and things are likely to
break between releases: keep backups.

- **Updating is pulling the new image:** `docker compose pull && docker compose up -d`. Before it updates the
  database, Homewick makes and verifies a backup, listed in Settings → Backups as "Before updating to 0.5". If
  that backup fails, it does not start and leaves the data untouched. It also refuses to start on data that a
  newer version has updated.
- **Changes made with no signal are kept and sent later.** Ticking and adding list items, editing an item,
  ticking chores and marking a pet as fed work offline on phones and on the wall display. They are sent in
  order when the connection is back, each with its own request id so it is never applied twice. If someone
  else changed the same thing meanwhile, **Review** shows both versions. Money, PINs, signing in, settings,
  uploads and deleting always need a connection.
- **Your own Today, and wall layouts.** Each person chooses their Today cards, their order and their width.
  Admins can save wall-display layouts (Morning, Evening, Guests), switch them by time of day and give one
  display its own layout.
- **Moving house and quote comparisons** in Our home: a dated plan from offer to moving day, a change-of-address
  list built from your suppliers, and quotes side by side with totals over the contract.

## 0.4

Released 2026-12-08.

- Docker images for each release, for amd64 and arm64, with and without the council bin-days helper.
- Calendar week view: every event can be tapped, with larger touch targets and a "+N" button for busy times.
- Finish setting up: every step happens inside the guide.
- The household's name is always shown in full.
- Wall display: no empty gap beside the photo frame in landscape, and panels that do not fit wait for the next
  hour instead of being cut off.
- Version numbers come from the `VERSION` file.
- Security updates: zod 4, sharp 0.35, node-ical 0.27, @fastify/static 11 and react-router 7.18.

## 0.3

Released 2026-12-07.

- Homewick name and branding.
- Verified nightly backups, with a weekly test restore.
- A PIN for every grown-up on new devices.
- Wall-display and accessibility improvements.

## 0.2

Released 2026-12-07.

- New areas: Occasions, Pets, Trips, Our home, Money, Vehicles, Meals and Smart home (Home Assistant).
- Search across everything, Recently deleted (30 days), an Activity history, export, devices and storage
  settings, and integrations health.
- Each wall display can be set up on its own.
- Bin days from the council.

## 0.1

Released 2026-12-06. The first release: the family calendar, lists, chores, photos, bin days, notifications
and the wall display.
