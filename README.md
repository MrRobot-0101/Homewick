<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/homewick-logo-dark.svg">
    <img src="docs/images/homewick-logo.svg" alt="Homewick" width="320">
  </picture>
</p>

<h3 align="center">Homewick by RalphTech</h3>
<p align="center"><em>Your home. Your life. Your way.</em></p>
<p align="center"><a href="https://homewick.app">homewick.app</a></p>

Homewick is a private, self-hosted household app. It keeps the family calendar, lists, chores, meals, bills,
pets, trips and the house itself in one place, on a small computer in your own home. Everyone sees it on their
phone, and on a screen on the kitchen wall.

- **See tomorrow's school kit tonight.**
- **Add milk once and everyone sees it.**
- **Find a Saturday outing that fits the family budget.**

Self-hosted Free requires no account or subscription. Plus is an optional £39.99 one-off licence for UK customers. There is no telemetry in the self-hosted app. Your household data stays on your own server. Prefer not to run a server? Homewick Cloud, hosted for you from £6.99 a month, is not open to new households yet.

> [!WARNING]
> **Early release.** Homewick is in active development. It runs a real household every day, but things are
> likely to break between releases. Keep backups, read the [changelog](CHANGELOG.md) before updating, and
> pin a release (`HOMEWICK_TAG=0.9.14`) if you would rather update when you choose.

<p align="center">
  <img src="docs/images/today-desktop.webp" alt="The Today page on a laptop" width="68%">
  <img src="docs/images/today-phone.webp" alt="The Today page on a phone" width="24%">
</p>

The screenshots show a made-up demo household.

## Features

This overview includes Free and Plus features. New installations start on Free; see the [edition comparison](https://homewick.app/#pricing) before purchasing.

### Everyday organisation

- **Calendar:** month, week and agenda views, repeating events (type "School run every weekday at 8:30am until
  12 February" and Quick Add reads it), categories, reminders and birthdays. Subscribe
  to school or club calendars, import `.ics` files and publish a private calendar link for your phone's
  calendar app.
- **Lists:** a shared shopping list sorted into aisles, to-dos with owners and due dates, and any other lists
  you like. Changes appear on every device straight away.
- **Chores:** rotating or first-come jobs, with points and a leaderboard. Children tick off their own.
- **Bin days:** which bins go out and when, with a reminder the evening before. Optionally fetched from your
  council every night.
- **Search** across everything, **Recently deleted** for 30 days, and an **Activity** history.
- **Offline saving:** ticking and adding list items, chores and pet feeds work with no signal and are sent
  when the connection is back.

### Family life

- **Occasions:** birthdays, anniversaries and Christmas, with present ideas kept secret from the person they
  are for, wishlists and budgets.
- **Meals:** a weekly meal plan, recipes (import one from a web page), what is in the cupboards, and each
  person's allergies and dislikes checked against every meal. The allergy check is an aid, not a guarantee.
- **Trips:** bookings, a day-by-day plan, packing lists, a budget, ideas to vote on and passport checks.
- **Pets:** feeding and walk rotas, medicines, vet visits, vaccinations and costs.
- **Medicines:** doses due today with a one-tap "Taken", reminders, "when needed" limits from the label, stock
  running low and a log of who gave what. Private to each grown-up and the carers they choose; never on the wall
  display or sent to Ember. Homewick keeps track; it doesn't give medical advice.
- **Photos:** family albums, favourites on the wall display and "on this day".
- **Discover:** ideas for things to do from the weather, your free days and your interests, one card per film or
  show with every showing under it, and offers and memberships you add yourself. Local event listings, deal feeds and price feeds are part of Plus.
- **Plan my day:** say what you want ("Saturday, four of us, £60, home by five") and get up to three plans with
  times, travel, opening hours and an itemised cost, from local places, your calendar and the weather. Family
  challenges keep private outings private. Plan my day is part of Free.

### Home and money

- **Our home:** what is in the house, with receipts and guarantees, upkeep jobs, the mortgage, bills and meter
  readings, tradespeople, quotes, moving house, and an emergency page anyone can open.
- **Vehicles:** tax, MOT, insurance and service dates, mileage and, for an electric car, the cheapest time to
  charge.
- **Money:** a monthly budget and a twelve-month forecast built from every area, regular payments, shared
  expenses and savings goals. Homewick does not connect to your bank.
- **Renewals:** insurance, broadband, passports and the rest, with reminders in time to shop around.

### Smart home and wall displays

- **Wall display:** a calm, always-on board for a tablet or monitor: clock, weather, today's plans, bins,
  chores, lists and a photo slideshow, plus Ember's briefing. Each display can have its own layout, switched by
  time of day or on school days, weekends and holidays, and a tap on the top-left corner shows when it last updated.
- **Smart home:** a friendly front for your own Home Assistant: rooms, lights, heating, who is home and a
  few chosen scenes.

<p align="center">
  <img src="docs/images/wall-display.webp" alt="The wall display" width="60%">
</p>

### Ember

Ember is the household helper, and it is optional: it is off until an admin switches it on and agrees to a
short privacy note. It writes a short briefing for the day, and answers everyday questions from
Homewick itself at no cost. Add an AI provider in **Settings → Ember AI** and it can also chat: "what's on
this weekend?", "add milk to the shopping list". It works with OpenAI, Anthropic, Google Gemini, DeepSeek,
Groq, OpenRouter, any OpenAI-compatible service, or a model on your own network (Ollama, LM Studio). Admins set
spending limits, choose who can use it (children only once approved, with extra safeguards) and see usage and
costs. It asks before it changes anything. It sees a grown-up's allergies and diets only if they agreed themselves,
and never a child's. See [docs/EMBER.md](docs/EMBER.md) and the
[AI disclaimer](#ai-disclaimer).

### Privacy and customisation

- Each person chooses their own Today cards and shortcuts.
- Admins can switch off any area the family does not need. Its data is kept.
- Children, adults, admins and wall displays each see only what they should. Displays never show money,
  presents or anything marked for grown-ups.
- Children are not shown offers or deals. Nothing is learned about a child's interests, and a child's location is
  not shared, unless an admin turns that on for them. The child can always turn it off.
- PINs for grown-ups, nightly verified backups and a full export.

<p align="center">
  <img src="docs/images/calendar-desktop.webp" alt="The calendar" width="48%">
  <img src="docs/images/our-home-desktop.webp" alt="Our home" width="48%">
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
file next to `compose.yaml`; [.env.example](.env.example) lists them.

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
[Removing old versions](docs/INSTALL.md#removing-old-versions). To stay on one release, put `HOMEWICK_TAG=0.9.14` in `.env`. Before it changes the database, Homewick makes and verifies a backup, and if that fails it does not
start. Going back to a previous version is described in [docs/INSTALL.md](docs/INSTALL.md#updating). What
changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Backup and restore

Homewick backs itself up every night, checks every copy and tests a restore once a week (Settings → Backups).
Keep a copy somewhere other than the server too. Restoring, and moving to a new machine, are in
[docs/BACKUP.md](docs/BACKUP.md).

## Integrations

All integrations are optional and off until you set them up. They have been tested against simulated
services; they have not yet been verified against every real service.

| Integration | Needs | Notes |
| --- | --- | --- |
| Weather (MET Norway) | Nothing | Your home coordinates, rounded, are sent. Shown as "Weather data from MET Norway" |
| Bank holidays (gov.uk) | Nothing | Public list, nothing about you is sent |
| Subscribed calendars | Calendar addresses | Any `.ics` calendar |
| Google Calendar two-way sync | **Google client ID and secret**, `https://` | Each adult connects their own account |
| Events near you | **Ticketmaster API key** | Free key |
| Deal feeds | Feed addresses you add | RSS or Atom |
| Bin days from your council | The optional council helper | About 350 UK councils, via [uk-bin-collection](https://github.com/robbrad/UKBinCollectionData) |
| Ember chat | **An AI provider**: a cloud API key, or a model on your own network | Cloud providers charge for what you use; local models are free |
| Home Assistant | **Your Home Assistant address and token** | Stays inside your home |
| Car details | **DVLA API key** | UK registrations |
| Energy prices | Your tariff | Octopus Energy's public prices |

Details, and exactly what each one sends, are in [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

## Privacy

When you host Homewick yourself, your calendar, lists, photos and locations are stored on your own server. There
is no telemetry and no analytics. A Plus licence is checked on your own server, which never contacts Homewick about
it. If you start a trial or buy Plus, your browser opens Homewick's licence site, and that site is given your
installation's ID.

Your server contacts Homewick for one thing, and only if an admin says yes: looking for a new version. See the
list below.

Some things do leave your server:

- **Built in, with nothing to set up.** The weather forecast (your home's position goes to the forecast service),
  looking up a place by name, bank holidays, and notifications to phones, which travel through your browser
  maker's push service (Google, Mozilla, Apple or Microsoft). An admin can switch each data provider off in
  **Settings → Integrations → Data providers**.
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
not your own. Ember there uses Homewick Cloud's AI gateway, so what you ask Ember passes through it. Event
listings and offers are fetched by Homewick Cloud for every household. Where the regional catalogue of places is
switched on, it is asked only for public places in a coarse area (about 40 by 20 km), never for anything about
your household.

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

Homewick has two editions. **Free** has the everyday essentials, needs no account and stays free. **Plus** adds
the advanced features and is unlocked by adding a licence file in **Settings → Licence**. [Buy Plus for £39.99](https://licence.homewick.app/activate?intent=plus) or try the optional 30-day trial. Eligible existing households retain their features and can request a permanent Plus licence from support@homewick.app. The split is in
[docs/licensing](docs/licensing/README.md).

- You may use, copy, modify and run it, for your household or your organisation.
- You may not offer Homewick to others as a hosted or managed service.
- You may not remove or work around licence notices or the licence-key checks.

The Homewick and RalphTech names and logos are not covered by the licence; see [TRADEMARKS.md](TRADEMARKS.md).
The open-source packages Homewick is built on keep their own licences, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). For commercial licensing, open an issue.
