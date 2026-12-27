<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/homewick-logo-dark.svg">
    <img src="docs/images/homewick-logo.svg" alt="Homewick" width="320">
  </picture>
</p>

<h1 align="center">Your home. Your life. Your way.</h1>
<p align="center">A shared digital home for the whole family, from the phones in your pockets to the screen on your kitchen wall.</p>
<p align="center">
  <a href="https://homewick.app/">Website</a> ·
  <a href="https://preview.homewick.app/">Try the demo</a> ·
  <a href="https://homewick.app/pricing/">Compare editions</a> ·
  <a href="#install-with-docker">Install</a> ·
  <a href="https://github.com/MrRobot-0101/Homewick/releases/latest">Latest release: 0.9.20</a>
</p>

## See Homewick in action

<p align="center">
  <a href="https://homewick.app/#homewick-tour">
    <img src="https://homewick.app/assets/video/Homewick-52s-Desktop-Poster.webp" alt="Watch Homewick's 52-second product film" width="800">
  </a>
</p>
<p align="center"><a href="https://homewick.app/#homewick-tour">Watch the 52-second tour</a> · <a href="https://preview.homewick.app/">Explore the interactive demo</a></p>

Homewick brings calendars, chores, shopping, meals and the rest of family life together. Add a swimming lesson on your phone and see it on the kitchen display. Check the shopping list while you're out. Ask Ember what's coming up today.

Run Homewick on your own server with Docker, without a subscription. The self-hosted app has no telemetry; your household records are stored on your own hardware. Optional integrations may send information to the services you choose, as explained below.

> [!NOTE]
> Homewick is in active development (pre-1.0). Before updating, keep a backup and read the [changelog](CHANGELOG.md). Pin a release (`HOMEWICK_TAG=0.9.20`) if you prefer to update manually.

<p align="center">
  <img src="docs/images/today-desktop.webp" alt="The Today page on a laptop" width="68%">
  <img src="docs/images/today-phone.webp" alt="The Today page on a phone" width="24%">
</p>

Screenshots use a fictional demonstration household.

## Choose your edition

| | Self-hosted Free | Self-hosted Plus | Homewick Cloud |
| --- | --- | --- | --- |
| Price per household | **Free forever** | **£39.99 once** | **£6.99/month or £69.99/year** |
| Availability | Available | Available; optional 30-day trial | **Not open to new households** |
| Hosting | Your server | Your server | Managed UK hosting |
| Family members | Unlimited | Unlimited | Unlimited |
| Wall displays | One | Unlimited | Unlimited |
| Advanced features | Not included | Included | Most included |
| Ember | Built-in answers and briefings | Your own AI provider or local model | Managed AI allowance; no personal AI keys |
| Backups | On your server | On your server | Managed encrypted off-site backups |

Free requires no account or subscription. Plus is a one-off licence for UK customers, not a hosting subscription. Cloud is a separate managed service with most Plus features: Google Calendar is planned there, and Home Assistant and your own deal feeds need your own server. See the [complete edition comparison](https://homewick.app/pricing/) and [licensing feature matrix](docs/licensing/feature-matrix.json).

## Features

### Included in self-hosted Free

- **Everyday:** shared and personal calendars, recurring events, ICS imports and subscriptions, Quick Add, shared shopping and to-do lists, chores and rewards.
- **Meals and pets:** manual meal plans, recipe library, shopping from meal plans, allergy checks, basic pet profiles, feeding and walking, existing pet medication information.
- **Household:** photo albums and memories, weather, manual bin schedules, basic renewal reminders, saved places and optional family location sharing, manual offers and memberships.
- **Discover and Plan my day:** basic suggestions and plans using places, calendars and the weather. Places near you, automated events, deal and price feeds are Plus features.
- **Medicines:** personal dose tracking, stock and reminders, with privacy controls. Not medical advice.
- **Display and Ember:** one paired wall display, themes, seasonal appearance, custom dashboard layouts, rule-based daily briefings and built-in answers without an AI provider.
- **Privacy and control:** family roles, parental safeguards, supported offline actions, essential notifications, backups, restoration and data export.

### Unlocked with self-hosted Plus

- **Advanced family planning:** occasions, gifts, date nights, trips and holidays; website recipe import, pantry and freezer stock, advanced pet care and costs.
- **Home and money:** home inventory, bills, meter readings, projects, moving, quote comparisons, vehicles, EV charging prices, budgets and twelve-month forecasts.
- **Integrations:** Google Calendar two-way sync, Home Assistant, supported automatic council collections, tariff checks and optional local-event and deal feeds, subject to the relevant setup and provider permissions.
- **Wall displays:** unlimited paired screens and scheduled layouts for different times and types of day.
- **Ember AI:** conversation and advanced actions using your chosen external AI provider or local model. Provider charges may apply; the Plus licence does not pay for API usage.

### Wall display

<p align="center"><img src="docs/images/wall-display.webp" alt="Homewick family wall display" width="72%"></p>

Use an existing tablet or a monitor with a small computer, in portrait or landscape. See the clock, weather, calendar, bins, lists, chores, photos and Ember's briefing. Touch screens support the actions available to paired displays, including viewing event details. Free includes one paired display; Plus adds multiple displays and scheduled layouts. See the [wall display guide](docs/WALL-DISPLAY.md).

### Ember

Ember is optional. Free includes built-in answers and daily briefings. Plus lets you connect your own supported AI provider (OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, OpenRouter or an OpenAI-compatible service) or a local model such as Ollama or LM Studio. Advanced changes require confirmation; admins manage access, safeguards and spending limits. Cloud uses managed AI with an allowance when available, not your own API keys.

Ember does not need to be enabled for Homewick's core functionality. Read [the Ember guide](docs/EMBER.md) and [AI disclaimer](#ai-disclaimer).

<p align="center">
  <img src="docs/images/calendar-desktop.webp" alt="The calendar" width="48%">
  <img src="docs/images/our-home-desktop.webp" alt="The Plus Our home area" width="48%">
</p>

## Supported devices

- **Server:** any 64-bit Linux machine that runs Docker: a Raspberry Pi 4 or 5, a NAS, a mini PC or an old
  laptop. Images are published for amd64 and arm64.
- **Phones and tablets:** Android (Chrome) and iPhone or iPad (Safari) install Homewick from the browser as an
  app, with push notifications. This needs an `https://` address.
- **Computers:** any current browser.
- **Wall display:** a tablet or a monitor with a small computer, in portrait or landscape.

## Install with Docker

You need Docker with Compose 2.24 or newer.

```sh
mkdir homewick && cd homewick
curl -fsSLO https://raw.githubusercontent.com/MrRobot-0101/homewick/main/compose.yaml
docker compose up -d
```

**Set up an `https://` address first if you can**, before you choose PINs. Over plain `http://`, others on your
network could read PINs and sign-ins, and phones cannot install the app or receive notifications. Tailscale, Caddy
and other ways to get one are in [docs/INSTALL.md](docs/INSTALL.md#https-needed-for-phones).

Then open that address in a browser, or `http://<the-server's-address>:4000` on the same network, and set up your
household. The first person becomes the admin. The page asks for a setup code, which Homewick prints in its log:
`docker compose logs homewick | grep "Setup code"`.

Your data is kept in the Docker volumes `homewick-data` and `homewick-backups`. Settings go in an optional `.env`
file next to `compose.yaml`; [.env.example](.env.example) lists them, including the
[optional integrations](docs/INSTALL.md#optional-integrations) that need a key from another company. An integration
you have not set up is not shown in the app.

The [install guide](docs/INSTALL.md) also covers NAS boxes, running without Docker, and running from source with
Node.js 24 (22 works too).

## Install on a phone

Homewick installs from the phone's browser; there is no app store app. On Android, open your Homewick address
in Chrome, then menu → **Add to Home screen** → **Install**. On iPhone or iPad, use Safari → **Share** →
**Add to Home Screen**. See [docs/PHONES.md](docs/PHONES.md).

## Updating

```sh
docker compose pull && docker compose up -d
```

Homewick can tell admins when there is a new version or a security fix. It asks once, on Today, and stays off unless
you say yes (see [Privacy](#privacy)).

`latest` always points at the newest stable release; test versions (pre-releases such as `1.0.0-beta.1`) are
never installed unless you name them. Docker keeps the old versions; to free the space, see
[Removing old versions](docs/INSTALL.md#removing-old-versions). To stay on one release, put `HOMEWICK_TAG=0.9.20` in `.env`. Before it changes the database, Homewick makes and verifies a backup, and if that fails it does not
start. Going back to a previous version is described in [docs/INSTALL.md](docs/INSTALL.md#updating). What
changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Backup and restore

Homewick backs itself up every night, checks every copy and tests a restore once a week (Settings → Backups).
Keep a copy somewhere other than the server too. Restoring, and moving to a new machine, are in
[docs/BACKUP.md](docs/BACKUP.md).

## Integrations

Free includes the everyday services below. The advanced integrations in the second table require Plus on a self-hosted installation. Availability also depends on third-party terms, a supported region, your own credentials or optional server components. A free third-party API key does **not** unlock a Homewick Plus feature.

### Free

| Integration | Requirements and limitations |
| --- | --- |
| Weather (MET Norway by default) | Household location; weather provider can be disabled |
| Bank holidays (GOV.UK) | Built-in public holiday data |
| ICS calendar imports and subscriptions | Calendar file or private subscription URL |
| Place lookup and basic Discover / Plan my day | Supported place data and optional location access; some providers have regional or non-commercial restrictions |
| Manual bins and renewal reminders | Enter dates yourself; automatic council lookup and advanced tariff checks are Plus |
| Ember built-in answers and briefings | No external AI provider required |

### Plus (self-hosted)

| Integration | Requirements and limitations |
| --- | --- |
| Google Calendar two-way sync | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server (free from Google), HTTPS, each adult connects their own account |
| Automatic council bin dates | A supported UK council and the optional council helper on your server |
| Home Assistant | Address and token for your own Home Assistant |
| Recipe import | A supported recipe website |
| Ember AI chat and advanced actions | Your own cloud API key or compatible local model; provider charges may apply |
| Local events | Community calendars you add; Ticketmaster with your own free key, `TICKETMASTER_API_KEY` on the server, for personal non-commercial self-hosting only |
| Places near you | OpenStreetMap; an admin switches it on |
| Deal feeds, affiliate offers | User-supplied feeds or authorised operator feeds; availability and agreement conditions apply |
| Vehicle information and EV charging prices | A free DVLA key for look-ups, `DVLA_API_KEY` on the server; supported tariffs for charging prices |

How to set each one up is in [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

On Homewick Cloud there are no keys to get. Weather, maps, phone notifications and bin dates from supported councils work there, with local events and places in supported areas. Google Calendar is planned. Home Assistant and deal feeds are self-hosted only. Cloud is not open for new households.

See [the integrations guide](docs/INTEGRATIONS.md) for exact setup requirements, what is sent to providers and current availability.

## Privacy

When you host Homewick yourself, your calendar, lists, photos and locations are stored on your own server. There
is no telemetry and no analytics. A Plus licence is checked on your own server, which never contacts Homewick about
it. If you start a trial or buy Plus, your browser opens Homewick's licence site, and that site is given your
installation's ID.

Your server contacts Homewick for one thing, and only if an admin says yes: looking for a new version. See the
list below.

Some things do leave your server:

- **Built in, with nothing to set up.** The weather forecast (your home's position goes to the forecast service),
  looking up a place by name, maps, bank holidays, and notifications to phones, which travel through your browser
  maker's push service (Google, Mozilla, Apple or Microsoft). An admin can switch off the forecast, maps, address and
  postcode search and bank holidays in **Settings → Integrations → Privacy and preferences**.
- **Looking for new versions, if you switch it on.** At most once a day, your server reads one small public file
  from homewick.app. It sends nothing about your household, not even the version you run. The website sees your
  internet address, as any website does. It is off until an admin says yes, and can be switched off in
  **Settings → About Homewick**.
- **Google Calendar sync, if you connect it.** The events you choose to sync are copied to Google: title, notes,
  location, times and repeats. Events are read from the Google calendars you tick.
- **Ember with an AI provider, if you add one.** What you ask, and the household information needed to answer,
  goes to that provider. See the [AI disclaimer](#ai-disclaimer).
- **Other integrations you switch on.** Event listings, deal feeds, energy prices, council bin days, the DVLA,
  subscribed calendars and recipe import each ask an outside service for something.
- **Event and deal pictures, if you use Ticketmaster or deal feeds.** Your phone loads them straight from the
  website that hosts them, which can see your internet address. An admin can hide them in **Settings → Integrations**.

[docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) lists each one and exactly what it sends.

**Homewick Cloud is different.** It is hosting: your household's data is stored on Homewick Cloud's servers,
not your own. Ember there uses Homewick Cloud's AI gateway, so what you ask Ember passes through it. Local
events and places come from Homewick Cloud's own lists, which are asked only about a coarse area (about 40 by
20 km), never for anything about your household.

Use an `https://` address, give adults a PIN, keep invite and display links to yourselves, and prefer a
private network such as Tailscale to opening Homewick to the whole internet.

## AI disclaimer

Homewick is developed and maintained by RalphTech with the assistance of AI development tools.

Ember, Homewick's optional AI assistant, may provide inaccurate, incomplete or outdated information. Its
responses should not be relied upon for medical, legal, financial or emergency decisions.

Ember is off until a household admin reads its privacy note and agrees. When an external AI provider is
used, the message, the recent chat, family members' names and roles, children's ages in years, your town and
the details needed to answer are processed by that provider, under its privacy policy and terms of service.
On Homewick Cloud that provider is Anthropic, in the United States. Dates of birth, the household name and
medicines are never sent. Allergies and diets are sent only for grown-ups who have agreed to share their own,
never on an admin's say-so for someone else, and never for children. Anyone who agreed can stop it at any time
in Meals → Who eats what.
[docs/EMBER.md](docs/EMBER.md#privacy-memory-and-retention) has the full list.

Whilst Homewick aims to provide appropriate safeguards, no AI system can guarantee completely accurate or
appropriate responses. Parents and guardians are responsible for supervising children's use of AI features.

Ember's AI features only run when an admin has agreed and an AI provider is added, and they switch off as
soon as Ember or the provider is switched off or removed. Homewick's core functionality does not require an AI provider.

## Other notices

- **Not affiliated.** Homewick is not affiliated with or endorsed by any AI provider, Google, Home Assistant,
  Ticketmaster, Skiddle, Awin, Octopus Energy, MET Norway, Open-Meteo, the DVLA, any council, or any other service it
  can connect to. Their names are trademarks of their owners.
- **Not for emergencies.** The emergency page in Our home and Homewick's reminders do not replace calling the
  emergency services. Reminders and notifications can arrive late or not at all.
- **Allergy checks are an aid.** Meals checks recipes against the allergies and diets you enter, but it can
  miss things. Always read the label.
- **Location sharing is opt-in.** Location is off for everyone until each person switches it on themselves.
  Parents and guardians decide whether children share theirs.
- **No warranty.** As the [licence](LICENSE) says, Homewick comes as is, without any warranty, as far as the
  law allows.

## Guides

| Guide | What it covers |
| --- | --- |
| [INSTALL](docs/INSTALL.md) | Installing, HTTPS, updating |
| [PHONES](docs/PHONES.md) | Adding the family, phones and notifications |
| [WALL-DISPLAY](docs/WALL-DISPLAY.md) | Setting up a wall display |
| [INTEGRATIONS](docs/INTEGRATIONS.md) | Every optional integration |
| [BACKUP](docs/BACKUP.md) | Backing up, restoring and moving |
| [ADMIN](docs/ADMIN.md) | Running the household as an admin |
| [EMBER](docs/EMBER.md) | Ember AI: providers, costs, access and safeguarding |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | How the code is organised |

## Links

- Website: [homewick.app](https://homewick.app)
- Releases: [GitHub releases](https://github.com/MrRobot-0101/homewick/releases)
- Bugs and ideas: [issues](https://github.com/MrRobot-0101/homewick/issues)
- Security: [SECURITY.md](SECURITY.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)

## Licence

Homewick is free to self-host and source-available under the [Elastic License 2.0](LICENSE). It is not open
source.

Homewick has two self-hosted editions. **Free** has the everyday essentials, needs no account and stays free. **Plus** adds
the advanced features and is unlocked by adding a licence file in **Settings → Licence**. [Buy Plus for £39.99](https://licence.homewick.app/activate?intent=plus) or try the optional 30-day trial. Eligible existing households retain their features and can request a permanent Plus licence from support@homewick.app. The split is in
[docs/licensing](docs/licensing/README.md).

- You may use, copy, modify and run it, for your household or your organisation.
- You may not offer Homewick to others as a hosted or managed service.
- You may not remove or work around licence notices or the licence-key checks.

The Homewick and RalphTech names and logos are not covered by the licence; see [TRADEMARKS.md](TRADEMARKS.md).
The open-source packages Homewick is built on keep their own licences, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). For commercial licensing, open an issue.
