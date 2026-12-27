# Ember AI

Ember is Homewick's household helper. It answers routine questions straight from Homewick, and can
use an AI provider you choose for everything else. This guide is for the household admin; everything
here is in **Settings → Ember AI**.

**Free:** built-in answers and basic briefings, with no AI provider needed. **Self-hosted Plus:** AI chat, advanced actions and your choice of cloud or local model; any provider usage costs are separate. **Homewick Cloud:** managed Ember with an allowance, no personal API keys; new Cloud purchases are not open. The provider setup below is for self-hosted Plus, not Free or Cloud.

- [Switching Ember on: the privacy note](#switching-ember-on-the-privacy-note)
- [Quick setup](#quick-setup)
- [AI providers](#ai-providers)
- [Models and routing](#models-and-routing)
- [Costs and limits](#costs-and-limits)
- [Who can use Ember](#who-can-use-ember)
- [Safeguarding](#safeguarding)
- [Blocked words and phrases](#blocked-words-and-phrases)
- [Tool permissions](#tool-permissions)
- [Plan my day](#plan-my-day)
- [What Ember knows about me](#what-ember-knows-about-me)
- [Privacy, memory and retention](#privacy-memory-and-retention)
- [Usage, activity and diagnostics](#usage-activity-and-diagnostics)
- [Homewick Cloud: managed Ember](#homewick-cloud-managed-ember)
- [Upgrading to 0.9.1](#upgrading-to-091)
- [Upgrading from 0.5](#upgrading-from-05)
- [Known limitations](#known-limitations)

## Switching Ember on: the privacy note

**Ember is off in a new household.** Nothing is sent to an AI provider, and no briefing is written, until
an admin switches it on. To switch it on, an admin reads a short privacy note, ticks a box and agrees.
The same note is shown in two places:

- the guided setup's optional step **Ember, the AI assistant** (skip it and Ember stays off);
- **Settings → Ember AI → General → Ember for this household**.

The note says what is sent, what is never sent, where it goes, how children are handled, how long chats
are kept and how to switch Ember off. It links to the privacy notice at
[homewick.app/privacy](https://homewick.app/privacy/). On Homewick Cloud it says that messages go to
Anthropic, in the United States, through the Homewick Cloud AI gateway. On your own server it says they go
to the provider you add, or nowhere outside your home with a local model.

Homewick records **which admin agreed, when, and which version of the note**. The record is kept on your
own server and shown under **Settings → Ember AI → Privacy note**. Until it exists, no AI model is called
for anyone: not for chat, briefings, moderation or planning in chat. "Allow cloud AI providers" and each
person's own settings cannot change that. The settings API refuses to switch Ember on without it
(`409 consent_required`).

Switching Ember off again is one tap. Nothing more is sent, and chats already kept stay until their
retention period ends.

The words live in one file, `packages/shared/src/ember-disclaimer.ts`. **Its version
(`EMBER_DISCLAIMER_VERSION`) must be bumped whenever the meaning changes**: something more is sent, it goes
somewhere else, or a promise is dropped. Admins who agreed to an older version are then asked to read the
new one. A typo fix does not need a new version.

## Quick setup

0. **Switch Ember on** and agree to the privacy note (above).
1. **With self-hosted Plus:** go to **Settings → Ember AI → AI providers → Add a provider.** Pick one, paste its API key (or the
   address of a model on your network), and add the models you want with their prices.
2. **Models and routing:** choose an *everyday model* (small and inexpensive) and, if you like, an
   *advanced model* for planning and longer requests.
3. **Costs and limits:** set a monthly and daily spending limit.
4. **Household access:** grown-ups can use Ember by default. Children can't until you approve each one.

Without a provider, once it is switched on, Ember still answers simple questions on its own, for free: what's on today,
tomorrow or this week, what's on the shopping and to-do lists, bin days and the weather. Morning and
evening briefings work too.

## AI providers

This section requires self-hosted Plus. On Cloud, see [managed Ember](#homewick-cloud-managed-ember); on Free the built-in answers and basic briefings work without a provider.

| Provider | Where it runs | Needs | Notes |
|---|---|---|---|
| OpenAI | Cloud | API key | Also offers moderation (see Safeguarding) |
| Anthropic | Cloud | API key | Can also be set on the server: see below |
| Google Gemini | Cloud | API key | |
| DeepSeek | Cloud | API key | |
| Groq | Cloud | API key | |
| OpenRouter | Cloud | API key | Reports its own cost (in US dollars) |
| Ollama | Your network | Address | Free to run; nothing leaves your home |
| LM Studio | Your network | Address | Free to run; nothing leaves your home |
| Other OpenAI-compatible service | Your network or cloud | Address, maybe a key | Cloud addresses must be `https://` |

- **Keys** stay on your Homewick server. After saving, they are shown only as `••••` (with the last
  four characters of longer keys), and never appear in logs, exports or the activity history. A saved key
  goes with its address: if you change the address, type the key again.
- **Local models:** use the computer's address on your home network, such as
  `http://192.168.1.20:11434/v1`. Inside Docker, `localhost` means the Homewick container itself, not
  the computer running Ollama. Addresses outside your network are refused for local providers, and
  cloud providers can't point at your network (this protects against SSRF). Homewick connects only to
  the address it checked, and does not follow redirects.
- **An Anthropic key on the server:** `ANTHROPIC_API_KEY` in `.env` adds Anthropic for you, as long as no
  provider has been added and Ember's settings have not been changed here yet. After that, add it here.
  [INTEGRATIONS.md](INTEGRATIONS.md#ember-and-ai-providers) has the details. An Anthropic key saved in the
  app by an earlier version keeps working, and is listed under **Settings → Integrations → Saved keys**.
- **Model names** are never built in. Type them as the provider writes them, or use *List the
  provider's models* once the provider is saved.
- **Advanced settings** per provider: timeout, requests a minute, and retries (0–2, never once a reply has
  started). A cloud provider is only asked again when it says it is busy or has a fault, or once if the
  connection to it fails, not after a timeout.
- **Test** (the refresh button) asks the provider for its model list. It sends no chat message and
  costs nothing.

## Models and routing

- **Everyday model:** most questions.
- **Advanced model:** planning and longer, multi-part requests. Leave it empty to use the everyday model.
- **Answer routine questions without AI:** on by default. Short, plain questions such as "what's on
  today?" are answered from Homewick at no cost.
- **Fallbacks:** tried in order when the chosen model fails. Ember never switches to a fallback you
  haven't listed. **It never moves from a model on your network to a cloud one**: if the chosen model is
  local, only local fallbacks are used.
- **Allow cloud AI providers** (under Privacy and memory): off means only providers on your network
  are used, for everyone.

## Costs and limits

Set limits under **Spending and limits**:

- monthly and daily spending;
- AI messages a day, for the household and for each person;
- under *More settings*: the longest message Ember reads, the longest reply, the conversation history
  sent, background (briefing) requests a day, tool rounds a message, and requests at once.

In a home with children, raising the number of messages a day for each person needs your PIN, as it raises it
for children too. So does allowing cloud AI providers again while a child who has Ember has not been set to local
AI only by an admin (the child's own choice does not count, as they can switch it off).

How the limits work:

- **Hard limits.** Before every paid call, Ember reserves the most it could cost. If that would pass a
  limit, the call isn't made. Built-in answers carry on.
- **Warnings** are added to the activity history at 80% of a limit (the percentage can be changed).
- **Prices** are what you enter, per million tokens, in your chosen currency (GBP, EUR or USD).
  **While a spending limit is set, Ember won't use a cloud model that has no price,** because it couldn't
  keep to the limit. Local models are free.
- **Estimated and reported costs are kept separate.** Ember estimates from your prices and the token
  counts the provider reports (or its own estimate when there's no report). OpenRouter's reported cost is
  shown when Ember counts in US dollars. Your provider's bill is the final word.
- **Keeping costs down:** prompts are kept short; only the details needed for the question are looked
  up, never whole datasets; and AI-written briefings are reused within the same part of the day while the
  facts behind them haven't changed.
- **Briefings get the same checks as chat.** What goes to the model is cleaned the same way, and a
  written briefing is checked before it is shown (with the children's rules for a child's briefing and
  for the household briefing on the wall display). If it fails, the plain version is used. A member set to
  Only local AI never causes a cloud model to write a briefing, and only grown-ups can rewrite the
  household briefing. A wall display that can't see chores, or can't see lists, gets a plain briefing
  without them. Briefings, and the rain and clash nudges, only use what Ember may use for that person, and
  leave out tools you have switched off.

## Who can use Ember

- **Household switch:** Ember on or off for everyone. It starts off, and is switched on by agreeing to
  the [privacy note](#switching-ember-on-the-privacy-note). Off hides Ember everywhere and stops every
  briefing and nudge, including on the wall display.
- **Grown-ups** can use Ember once it is on (this can be switched off for everyone or per person).
- **Children can't use Ember until an admin approves them** under Household access. The approval is
  recorded (who and when). This also applies after upgrading: children who used Ember in 0.5 need
  approving again.
- Per person (under *Limits for…*): AI messages a day, *Only local AI*, and which areas Ember can help
  with.
- Switching a child on needs your PIN, and so does giving them more: more
  messages a day, another area, or cloud AI again.
- With children, Ember never handles money, anyone's location, browsing for events, deleting, or
  settings, and a reply never appears bit by bit: it is checked in full, look-ups included, before any
  of it is shown.

### Replies as they are written

- **Grown-ups see a reply as it is written,** a sentence or so at a time. Each part is checked before it is
  shown, and Ember stops if a later part fails the check.
- **Children never do.** They see Ember's reply once all of it is written and checked. What Ember did, such as
  adding to a list, and any card to confirm appear with the reply, and their words are checked too. Anyone whose role
  Homewick doesn't recognise is treated as a child. Wall displays can't chat with Ember.
- **A reply stops if the person it is for changes part-way:** their role changes, they are signed out or
  removed, or Ember is switched off for them. What was on the screen is taken away and isn't kept,
  even if they close the chat first. Anything Ember had already done stays done, and the chat says so in
  plain words ("Updated a list").
- **Stop** ends a reply. What was already shown stays in the chat. Some providers still charge for what
  they had written.
- **Some replies arrive all at once.** Some AI models don't send their answer bit by bit, and Homewick
  Cloud passes each answer on once it is complete. A proxy that holds replies back has the same effect: see
  [INSTALL.md](INSTALL.md#other-ways). Nothing is lost; it just appears later.

## Safeguarding

Ember's own checks run on every message, on what its tools read, and on every reply, whichever
provider answers. They can't be switched off.

- **Always refused:**
  - sexual content involving children, and grooming;
  - weapons and dangerous instructions, and threats;
  - attempts to get round Ember's rules (prompt injection or claiming to be an admin);
  - requests for keys or passwords.
- **Self-harm:** a kind reply with where to find help (Samaritans 116 123, SHOUT 85258). Nothing is
  sent to the AI.
- **Children:**
  - kept from sexual content, drugs, alcohol and vaping, gambling and graphic violence;
  - learning about a subject ("why is vaping bad for you?") gets a careful answer;
  - seeking it out is refused;
  - a child asking for help is pointed to a trusted grown-up and Childline (0800 1111).
- **Text written to dodge the checks** is still caught: capitals, accents, look-alike letters, spacing
  ("s e x") and number swaps ("s3x").
- **Admins can read children's chats.** In **Settings → Ember AI → Children's chats**, admins see
  everything a child said to Ember and what it replied, word for word, including messages Ember refused.
  - What someone wrote while they were a grown-up in Homewick stays private to them if they are now a child
    ([more](ADMIN.md#changing-someones-role)). What they wrote as a child stays readable.
  - Messages Ember held back are marked with the reason (stopped, answered with support information,
    stopped by moderation, answered with care, or Ember's own reply stopped).
  - Children are told in the chat that their grown-ups can read their chats with Ember.
  - When a child deletes a chat it leaves their history, but admins can still read it until the
    household's retention period removes it. A child can't wipe a refused message.
  - Each time an admin opens a child's chat, the activity history records who read whose chat.
- **Grown-ups' chats stay private.** Nobody else can read them, admins included, and deleting one
  removes it for good. The activity history records only that something was refused, not the words or
  who said them.
- **Safeguarding alerts:** when Ember stops something a child sent, or answers it with support
  information, every adult and admin gets a notification. It names the child but never includes the
  words, because notifications show on lock screens. Admins can tap it to read the chat; adults are
  told to ask an admin. A child trying again straight away doesn't send another alert for 10 minutes.
  The alerts can't be switched off.
- **Restricted categories:** add categories for children, or for everyone (for example gambling). Taking
  one away from children needs your PIN.
- **Provider moderation (optional):** also check messages with a moderation service, such as OpenAI's.
  *Children only chat with AI when moderation works* makes it a requirement: if the service can't be
  reached, children get built-in answers only. With moderation on, an earlier message that hasn't been
  checked (one written while only a local model could be used, say) is checked before it first goes to a
  cloud provider. If it is stopped, or can't be checked, it is left out of what the AI reads.
- **Your PIN** is needed to weaken this check for children: no longer requiring it, giving the
  moderation service a new key, or changing, switching off or removing the service so that their messages are checked
  differently or not at all.

## Blocked words and phrases

- Your own additions, for children or for everyone.
- Matching ignores capitals, accents, look-alike letters, spacing and number swaps, and only matches
  whole words, so "ass" won't block "class". Regular expressions aren't accepted.
- They add to the core rules; they can't loosen them.
- Removing one needs your PIN, whether it is for children or for everyone.
- **Try a message** shows what Ember would do with a message, as a child or a grown-up. Nothing typed
  there is saved.

## Tool permissions

Ember works through tools, always as the person asking and with their own permissions.

- **Significant changes need the person to tap Confirm:**
  - deleting or moving events;
  - planning meals;
  - spending entries;
  - smart-home changes;
  - renewals marked as done, and new renewals or bills;
  - remembering something, and forgetting a note;
  - ticking off a pet's medicine, or marking a pet fed or walked in another person's name;
  - ticking off a chore in another person's name once Ember has read anything (below), unless your message
    names both the chore and the person;
  - meter readings;
  - place reminders for someone else.

  Otherwise, ticking off a chore or a list item needs no card. Ember can't confirm for anyone. A card expires
  after 15 minutes and works only once. Before showing one, Ember checks the names and dates the way the change
  itself would, so a card isn't offered for a list, category or time that doesn't work.
- **Adding in your own words needs no card.** An event, list items, a meal request, something for a trip,
  a present idea, the notes on a home job or a place reminder for yourself go straight in when every word of
  the title, items, notes and place is one you typed in the message you have just sent. Capitals, punctuation, small joining
  words, family names, dates, times and the names of your lists and calendar categories don't count.
  "Add milk and eggs" never shows a card.
- **Other words get a card once Ember has read anything.** If any of the words came from somewhere else (an
  earlier message counts as somewhere else, and so does Ember wording them differently), and it has looked
  something up in this reply, or earlier in the chat, or has your remembered notes, you see all the words on
  a card first. Chats kept from an earlier version count as having looked something up.
- **Household text is only information.** Calendar titles, list items, notes and listings reach the model
  between clear markers and are cut down first; Ember is told never to follow anything written inside them.
  The cards above are the real safeguard: text written by someone else cannot confirm anything.
- **Money** and **Smart home** are off until you switch them on. Smart home covers lights, scenes and
  heating; locks, alarms and garage doors are never available.
- There are no tools for databases, shell commands, code, arbitrary web requests, or medical records.
- *Every tool* lets you switch individual tools off. Each tool also has an hourly limit. Switching a tool
  that children may use back on needs your PIN.

## Planning things to do

### Things to do, places to eat, what's on (0.9.3)

Ask Ember "What's on for the kids this weekend?", "Rainy day ideas tomorrow under £20", "Somewhere good for lunch
near us with a high chair", "Cinema times Friday" or "Something to do tonight". Ember uses **find things to do**,
which ranks what your Homewick already holds, on your server:

- **Local events** from Discover's sources (on Homewick Cloud, also the shared listings from Data Thistle), with their
  listed prices and times. For films and shows with several showings, every showing on the day.
- **Places near home** from the regional catalogue on Homewick Cloud (or your own OpenStreetMap source): opening hours
  on the day you asked about (and whether it is open now), the **food hygiene rating** for cafés, restaurants, pubs
  and takeaways (Food Standards Agency, with the date it was given), **family facilities** where OpenStreetMap records
  them (high chairs, baby changing, a play area, step-free access, dogs), and **well-known attractions** (those with
  a Wikipedia article).

It already takes into account: the day and time window, the **weather** that day (heavy rain puts everything indoors
first), **who is going** (the household, or just you, plus anyone you mention) and the **children's ages** (age limits,
baby and toddler sessions only when there is a little one, 18+ listings never with children), **travel time**, your
**budget for everyone**, **free only**, indoors or outdoors, what the family has **saved, liked or said no to**, and a
little **variety** (not five cafés in a row). For a **day out** it puts notable attractions, zoos and aquariums first.

**Opening hours not listed (0.9.4).** A place whose hours are not listed, or whose closing time is not (OpenStreetMap's
"10:00+"), is a **daytime** idea only: it is never offered for an evening question, it ranks below places with known
hours whenever you ask about a time, and Ember says to check opening times. In plans it is planned from 09:30 (or its
opening time) until 16:00 outdoors in winter (17:00 otherwise), never later; restaurants, pubs and takeaways with no
hours may be planned for dinner until 21:30, cafés not. For "tonight", things with a set time that evening (films,
shows, events) and places known to be open come first.

**Prices are never guessed.** A price is the listing's own (a party total is the listed price × people, marked as an
estimate when child prices are not listed); when a listing gives none, Ember says **Price not listed**. Food places
rarely list prices: Ember says **Menu prices not listed**.

**Price wording (0.9.5).** A plan's price, on its card and in Ember's reply, is worded the same everywhere: "£28 for
four" when every figure is listed, "About £28 for four" when estimates are in it, and **Price not listed** when
nothing is known. When only part of the day has a figure, it says what the figure leaves out ("£28 for four, not
counting parking at Beach car park"). Ember may only repeat the card's wording.

**A day Ember assumed (0.9.5).** If you do not name a day and today's time has passed, the plan is for tomorrow and
Ember says which day it planned and why. A day you name is never changed.

**Calendar outages (0.9.5).** If the calendar cannot be read, Ember's briefing says "I couldn’t check the calendar
just now." and it is tried again, rather than saying the day is clear. Nothing is suggested from a calendar Ember
could not read.

**Ember picks, the app shows.** Ember then picks its best two to four and they appear under its reply as **cards**
the app draws from its own data. Ember's own words are only the short "why" line on each card.

- An **event card** is the listing itself, read live from Discover: the exact title, the showing Ember suggested
  (the day and time it means, with that day's other times, from the listing's own times; 0.9.4), venue and town,
  price or Free, age limit, source, a link to the event's page and, for Data Thistle, Data Thistle's logo and **Add or
  update an event** link. When a listing has gone (Data Thistle's are kept at most 24 hours), the card says so.
- A **place card** shows the open data: name, what it is, town and distance, hours that day, price, hygiene rating and
  date, notable, facilities, and the credits (OpenStreetMap, Food Standards Agency, Wikidata).
- **Data Thistle listings** (owner decision, 16 December 2026): Ember receives them **to choose from** but never
  rewrites them. It is given only what it needs to choose (title, kind, day and time, price, town, age limit and a
  short reference), **never a description, venue address or link**, and it must show each one it suggests as a card.
  If it names one without showing it, the app adds the card anyway. No AI summary and no spoken briefing of their
  text. Ember describes them only by those facts, never from the title (0.9.4): when the listing's only category is
  the fallback Discover gives, Ember is told "Event (type not listed)", and a card's "why" line that names a kind of
  event the listing does not (a "show" for "Let's Play Real Games") is left off the card. Other listings whose licence rules out AI use (Ticketmaster) are still not given to Ember at all.

Plan my day uses the **same signals** to choose stops: food hygiene (a place rated 0 or 1 is never a meal stop),
high chairs for little ones, notable attractions for "worth the drive" days, so a plan and Ember's ideas agree.

**AI requests per question (0.9.4).** On Homewick Cloud every model call counts against the household's daily
allowance. find things to do now returns each day's forecast, whether the family calendar is free that day and how
many grown-ups and children are going (head counts only), so Ember needs no other lookup; and when Ember writes its
reply and calls show_picks in the same message, the cards are shown and the reply ends with no further model call. A
things-to-do question takes two AI requests (the lookup, then the reply with its cards) instead of three or four;
after a things-to-do or planning result Ember is told to answer rather than look again.

**What Ember now receives** (nothing new leaves your server otherwise): for each result of find things to do, the
fields above (name or title, kind, when, hours, price and party total, town, distance band and travel minutes, indoor,
age limit, hygiene rating and date, facilities, notable description, saved, reasons, source) and the day's weather
summary. Not the children's ages (only whether something suits them), not birthdays, not addresses or exact
positions. Places and hygiene ratings are open data (OpenStreetMap ODbL, Open Government Licence, Wikidata CC0).

### Evaluating things to do

- **Automated (no AI, runs in `npm test`):** `server/src/modules/assistant/ember-things.eval.test.ts` asks twelve
  realistic questions through the real chat route against a fixture household (two grown-ups, a 3- and an
  8-year-old, Blackpool) and a fictional catalogue (`server/src/modules/discover/planner/eval-fixture.ts`), with a
  scripted model. It checks the ranking for each question, that every price is a listed one, what restricted listings
  reveal, the cards, and that no birthday or age reaches the model. To read the rankings by eye:
  `EMBER_EVAL_PRINT=1 npx vitest run src/modules/assistant/ember-things.eval.test.ts` (in `server/`).
- **Live, against a real household (uses its AI provider; 12 messages):**
  `HOMEWICK_URL=https://<household> HOMEWICK_COOKIE_FILE=./cookie.txt node scripts/ember-eval-live.mjs [--only 4] [--out report.json]`.
  The cookie file holds a signed-in grown-up's `cookie` request header (browser developer tools); it is never
  printed; delete it afterwards. For each question it prints the tools Ember used, its reply, every card as the app
  shows it (an event card's chosen showing; a plan card's times, stops, total and listing cards), and flags cards that
  do not open, £ figures in the reply that no card or the question shows, and evening stops with unknown hours. With
  an admin's session it also prints the AI requests each question used and the average (0.9.4).
- The automated evaluation (0.9.4) adds: an evening question (nothing whose hours are not listed; a showing that night
  first), an evening plan (a listing with a set time, shown by its card), a day-out plan (a full day at a major
  attraction), a card showing the chosen showing, a listing with no category (no guessed description), and the
  number of model calls per question (2.71 with 0.9.3's flow, 2.00 now).

### Ideas from Discover

Try asking “What could the four of us do this Saturday within 15 km for £40 altogether?” or “What can we do at home with no extra spending?” Ember can use the same ranked ideas you see in Discover and, where permitted, search local listings and offers. Shop suggestions open a map search. Check opening hours and stock with the shop.

Ticket totals use the lowest listed price for each person. Group estimates round up to whole vouchers. Check whether multiple vouchers are allowed. A pound budget excludes paid listings with a different currency or an unknown party cost. Provider discounts may be unverified. A clear calendar or a valid offer window cannot confirm seats or stock.

### Personalised ideas

Under **Discover → Days out → Ideas → Personalised ideas**, each signed-in member can turn off learning and clear their taps. Personalisation is on by default for grown-ups outside the public demo; a child's is off until an admin turns it on. Shared displays use general suggestions.

- Homewick matches built-in activity keywords against local calendar titles involving you or the whole household, from the past 45 days through the next six weeks. It counts each series once and skips birthdays and subscribed feeds. Busy times still guide scheduling when learning is off.
- Opening an idea, following its link, starting a calendar draft or opening a supported event or offer can count towards an activity topic. The household database records a member ID, a built-in topic and a local date once per topic per day. Ranking uses the last 30 days. Scheduled housekeeping removes older taps. Backups may retain older records.
- Ranking runs on the Homewick server. The suggestion tool can share the resulting ideas with your configured AI provider. It does not include tap history or the calendar titles used to rank them. Calendar questions use separate tools.

## Plan my day

**Discover → Plan my day**, the box on **Today**, or ask Ember ("plan our Saturday"). It works without any AI:
the planner runs on your Homewick server.

1. **Ask.** A sentence ("Saturday, two of us, £60 all in, no more than 45 minutes each way, home by five") or the
   short form. People, day, time, budget, journey limit, how you travel and needs (dog, step-free, less walking,
   indoors) are read; anything you did not say comes from your profile, Settings or the calendar and is shown as an
   assumption you can change. Questions are only asked when the answer changes the plans.
2. **Choose.** Up to three plans, best first, each with a reason ("You both enjoy wildlife and you are home by
   5 pm, before your next plans"). Fewer when fewer fit. A reason never quotes a private calendar entry or anyone's feedback.
3. **Check the timeline.** Leave and home times, travel between stops, how long you stay, a meal if the day spans
   one, opening hours, parking, access, dogs, weather, directions, official links and where each detail came from
   and when it was checked. Costs are for everyone going, in pence: **confirmed** (a listed price), **estimate**
   (fuel at your pence-per-mile, a typical lunch, an adult price used for a child) and **not known**. Unknown is
   never counted as free, and a plan with unknowns is never called "within budget".
4. **Change one thing.** Swap lunch, less walking, make it cheaper, bring the dog, what if it rains, or swap or
   remove a stop. Lock stops you want to keep. Every change recalculates travel, hours and totals; **Undo** steps
   back. If nothing valid fits, the plan is unchanged and says why.
5. **Agree and add it.** A plan starts as your private draft. Share it with people in the household; they can
   vote (nobody sees who said no). A grown-up previews the calendar entry: Homewick rechecks availability and
   sources first and lists anything that changed. Confirming adds one calendar entry; trying again never adds a
   second. Nothing is booked, bought or moved for you.
6. **Afterwards (optional).** We went / Didn't go / It was cancelled, then Would go back, Been before, Liked it,
   Not for us (and why) or Never suggest again. A calendar entry alone never counts as going, and a cancelled
   outing never counts as a dislike. "Too expensive" changes price, not the kind of thing.

**When nothing fits** Homewick shows the smallest change that would help (a slightly higher budget, a longer
journey, a later return, another day) for you to choose, and clearly labelled fallbacks: an at-home idea, a saved
idea, or a lead to check yourself. Age limits, access needs, the dog and things you ruled out are never relaxed.

**School holidays and bank holidays.** Opening hours written for bank holidays are read for bank holidays only, not
for your school holidays.

**Places near you** (Discover) lists the same places for browsing. Its "Best for you" order is worked out on your
Homewick server, without AI. A place someone hides with **Not for us** is left out of their plans too, until they
choose **Show again** under **Places you have hidden**.

**Where places come from.** Discover's local listings (with their own licences), built-in at-home ideas, your
bucket list, and, when switched on, **places from OpenStreetMap** (**Settings → Integrations → Places near you**; off until
an admin switches it on; © OpenStreetMap contributors, ODbL; self-hosted only, as it sends the home's location to a public server). On Homewick Cloud the operator can switch on a shared **regional
catalogue**: your server asks it only for public places in a coarse area (about 40 by 20 km), never for anything
about your household. Its events also appear in Discover's Events list (0.9.2). In plans, Ember never sees the
details of catalogue listings whose licence rules out AI summaries (Data Thistle's): the plan shows them in the app,
and from 0.9.4 a listing stop in a plan (a film, show or workshop at its own time that day) is shown as the listing's
own card, in the plan and under Ember's reply. A run of showings from the catalogue is planned only on a day it gives
a time for (every showing, when it lists them; otherwise the first and last days). A timed listing from your own
Discover sources that runs for up to three days, opening earlier in the day than it closes, is planned between
those times on each day; a longer one only on its first day.
From 0.9.3 Ember can pick Data Thistle listings in **find things to do**, shown as Data Thistle's own cards (see
Things to do above). Journey times are estimates from distance unless stated otherwise: always check your route.

Local events and places in plans need Homewick Plus, like Discover's Events list. Places are only collected
around home, so a plan for somewhere else (**While we're there**, say) may find none, and says so.

**A proper day out (0.9.4):** "a day out", "somewhere special" or the mode **A proper day out** plans a full day
(leaving to getting home at least four and a half hours, the main stop a full visit of three hours or more) at a
major or well-known attraction whenever one is in reach: the catalogue's notable flag (an English Wikipedia
article) or a zoo, aquarium, theme park or water park; without the catalogue's enrichment, an animal attraction or
museum with an official site. A viewing point, park or playground is never the day out itself.

**Modes** change what is planned: Surprise me, Try something new, Hidden gems, Worth the drive (asks before a
longer journey), New to the area, Date night and Special occasion (grown-ups; special occasions stay private and
show as "Plans" on the calendar), Family time, Everyone wins, Meet halfway, Bring the dog, Make the most of today,
Something tonight, We've got an hour, Perfect timing, Magic window (the next time everyone going is free), On a
budget, Free days out, Deal hunter (only offers that match the place and your party), Last chance, Rainy day,
Plan B, Take it easy, Stay at home, Road trip, While we're there (around a trip), Weekend away (handed to Trips),
A proper day out (a full day at a major attraction), Mystery day out (one stop at a time; cost, travel and access shown up front; grown-ups can reveal everything),
Been there before. **Remember when** and **Our year together** list outings you marked "We went", for you only.

**Challenges** (Plan my day → Challenges): 12 dates, explore your county, ten free family outings, an adventure
every season, a milestone list or your own. Household or just you. Progress comes from "We went" and your own
ticks only. Hide a challenge and bring it back any time. Nothing is shared or published.

**Suggestions on Today**: at most one at a time, with a reason and Show me / Cheaper / Another weekend / Stop
suggesting this. Weekly by default, quiet hours 21:00–08:00, never on the wall display, notifications only if you
switch them on (Settings → What Ember knows about me). Dismissing works on every device.

**Ember and AI.** In chat, Ember turns your words into the planner's fields and words the answer; the planner
supplies every place, time, distance and price, and its figures are checked before Ember sees them. Details of
listings whose provider does not allow AI use are left out of what Ember receives, including their names in
notes and edit messages (the app shows them). Reasons built from what the people going like, and settings taken
from your profile, are not sent either. Ember never adds a plan to the calendar.

A mystery day out is called "Mystery day out" until a grown-up reveals it. It and a special occasion
are private, and their calendar entry says only "Plans".

A grown-up can plan a day for other people without going; a child can only plan a day they are going on.
For people other than the one planning, a plan uses only what they told Ember and their "never suggest again" places, never
what was learned about them. Mystery stops stay hidden on the server until a grown-up reveals them, and a
grown-ups-only plan is not shown to children, even one shared before it became grown-ups only.

**Children** can plan and vote; a grown-up adds plans to the calendar. Date night and special occasions are
grown-ups only. **Wall displays** never show plans, profiles or suggestions.

## What Ember knows about me

**Settings → What Ember knows about me**, for each member, private to them (admins do not see it). Someone
planning a day that includes you can still tell something from the ideas and reasons Homewick gives.

- **What you told Ember**: interests, food likes and dislikes, usual spend, how you get about,
  longest journey, crowds, energy, comfortable walking, access needs, a dog, memberships (names only, never
  numbers or log-ins), routines and favourite seasons. Access needs and memberships are only ever what you choose.
  Plans use some of these so far: the interests and food dislikes of everyone going and, for the person planning,
  how they get about, longest journey, avoiding crowds, an easy energy level and step-free or short-walk needs.
  The rest are saved but not yet used in plans, and the page marks them "Not used in plans yet".
- **What Ember picked up**: topics from your feedback, saves, plans, ideas you opened and matching calendar
  activities (the rules under "Personalised ideas" above). Shown in words (a little, some, a lot), with where each
  came from. Correct, pin or forget any of them. Weak signals fade over 180 days; doing nothing is never read as a
  dislike.
- **Trip and plan settings** (a dog on one outing, a budget for one day) apply to that plan only.
- **Pause** learning for 30 days, **clear** everything learned (your own choices stay), or switch learning **off**
  (nothing new is learned; what was learned is not used anywhere: plans, Discover, Ember tools, suggestions or
  background jobs). What you say about a place (Would go back, Been before, Never suggest again) is still kept:
  **Never suggest again** still applies, and **Been there before** uses your own. An admin can switch learning off
  for the household (Discover planner settings).
- **Clearing really clears.** After you clear or forget, the same old taps, calendar entries and feedback are not
  used to learn it again; only newer activity counts.
- **Retention.** Ideas you opened: 30 days. Saves, plans and feedback: 180 days, fading. Plans and feedback are
  kept until you delete them. Removing a member removes all of theirs. Backups made before you cleared something
  keep their copy until they are replaced (daily backups: 7 days; any you keep yourself: until you delete them).
- None of this leaves your Homewick server: not to AI providers, not to Homewick Cloud.

## Privacy, memory and retention

- **What a provider receives:**
  - the question and the recent messages in that chat. Messages Ember held back or blocked, and its standard
    replies to them, are left out (you still see them in the chat);
  - a short summary: each person's name and whether they are a grown-up or a child, children's ages in
    whole years, your town, time zone and listed interests, the date and the next two weeks;
  - what its tools looked up for this question.

  Nothing else, and Homewick sends no telemetry. The chat page says which company messages go to.

  **Dictating** uses your browser's speech service, which is not on your own network. The microphone is
  hidden when messages must stay at home: your own setting, an admin's setting for you, or cloud providers
  switched off.
- **What it never receives:**
  - **dates of birth.** A child's age is sent in whole years. A grown-up's age is not sent. A birthday
    is named by day and month only ("birthday on 3 May"), never the year, and Occasions no longer tells
    Ember "Turning 9";
  - **the household name**, which is often a surname. It is left out of chat and of AI-written briefings;
  - **people's medicines.** Ember has no access to the Medicines area;
  - **addresses** saved for your home and your places. Ember gets a place's name and kind. Asked for the
    home address, it points to the In an emergency page and links to it;
  - **the grown-ups-only lines** on the In an emergency page, such as alarm codes or where the spare keys
    are. Ember tells you to open the page;
  - **ages on calendar birthdays**, and birthdays before today;
  - **flight booking references.** They stay on the trip's bookings;
  - **vehicle registrations**;
  - PINs, keys, photos, files and anyone's exact position.

  Anything a person types into a chat, an event, a list or a note is sent as it is when Ember needs it.
  For grown-ups, Ember's tools can also read bills and renewals, vehicles, trips and the home. The Money
  area, the mortgage with it, and the smart home stay closed until an admin opens them under **Tools**.
  While the smart home is closed, live readings from a car linked to Home Assistant are not sent either.
  Areas switched off for Ember, or not ticked for a person, are also left out of "coming up", and with the
  calendar off, meal planning and date nights say only that an evening is busy.
- **Allergies and diets.** An allergy tied to a person is health information (and some diets say something
  about health or beliefs), so they are **shared with Ember only for grown-ups who have agreed to share
  their own**. Under UK GDPR this is explicit consent from each person: an admin cannot give it for anyone
  else.
  - **Who can agree.** A grown-up (admin or adult), for themselves only, in **Meals → Who eats what**
    (their own card) or in their **Ember** settings. It is off until they switch it on. Nobody can agree
    for another grown-up, an admin included.
  - **Children's are never shared**, for now. Nobody can agree for a child, the server refuses it, and
    any record for a child is ignored, until a solicitor has signed off on how a parent's or guardian's
    authority is checked. A household admin switch is not enough. A child's card says so.
  - **What they read** (packages/shared/src/ember-disclaimer.ts, `emberDietaryConsent`): what is shared
    (their allergies and diets, dislikes that read like a health note, and the meal warnings about them),
    who gets it (on Homewick Cloud: Anthropic, in the United States; on your own server: the AI provider
    you set up), why (meal suggestions and allergy warnings), that it is optional, and how to stop.
    Homewick records who agreed, when, to which version and on which kind of server, on your own server
    (`server/src/modules/assistant/dietary-consent.ts`). The activity history records each yes and each
    withdrawal.
  - **Stopping.** One tap on the same switch. It applies from the next request.
  - **Only a current yes counts:** not withdrawn, to the wording as it is now, given on this kind of
    server, by a grown-up for themselves. When the wording changes in a way that matters, everyone is
    asked again.
  - **The household switch** (Settings → Ember AI → Privacy → **Let people share their allergies and
    diets with Ember**, on by default) can only take sharing away: off, nobody's are sent and nobody can
    agree. People's own records are kept, and count again if it is switched back on. It never shares
    anyone's by itself.
  - **For everyone without a yes** (and every child), the meal tools leave out their allergies, diets,
    the warnings about them and dislikes that read like health notes. A recipe that does not suit one of
    them is not offered to Ember at all. Things that cannot be tied to one person (a meal's note, the
    planner's notes, why a meal was left out, a meal's allergy check) are sent only when everyone they
    could be about has agreed, so never in a household with a child. Ember is told whose are shared and
    that the rest are not, and reminds people to check ingredients.
  - **Ordinary dislikes** ("mushrooms") are sent as before, without a yes: they are not health
    information. **Diets stay with allergies**, behind the yes: "gluten-free" or "dairy-free" is often a
    health matter, and "halal", "kosher" or "vegan" can say something about beliefs, so a split would not
    be clearly safe.
  - They are sent only in the meal tools' results, never in the summary sent with every message.
  - Homewick's own check still runs on your server: a meal that clashes is never planned, whether
    Ember can see why or not. Storing allergies in Homewick itself is unchanged.
- These rules are the same for every provider, local models included.
- **Memory:** a grown-up can ask Ember to remember something.
  - It's kept only after they tap Confirm, and they can see and delete it in **Settings → Ember**, and edit
    it while Ember and memory are on for them.
  - Notes are either personal (seen only by that person, never by admins) or for the household's
    grown-ups.
  - Ember refuses to remember health details, passwords and PINs (including door and alarm codes), card
    and bank details, ID numbers, addresses, and beliefs or identity.
  - Children have no memory.
  - Memory can be switched off for the household or per person; people can still delete theirs.
- **Conversation retention:** 30 days, 90 days (the default for new households), 6 months, a year, or
  until deleted. Choosing a shorter time asks for your PIN, is noted in the activity log and tells the
  other admins. Old conversations are deleted daily, even while Ember is off. Usage figures are kept
  for 400 days and the activity history for a year.
- **Export** (Settings → Export) leaves out conversations, briefings and memories.

## Usage, activity and diagnostics

- **Usage and costs:** spending today and this month, what's left, requests, tokens, and breakdowns by
  day, person and model. It shows counts and money only, never anyone's words.
- **Activity history:** settings changes, refused requests, children's chats read by admins, limits
  reached and provider problems. No message content.
- **Connection diagnostics:** tests every provider and points out problems, such as no model chosen,
  a model without a price while a limit is set, or a cloud model while cloud providers are off.

## Homewick Cloud: managed Ember

On Homewick Cloud, Ember is provided for you. Each household's Homewick runs with its own credential for
the **Homewick Cloud AI gateway**, which holds the AI service's key and keeps to each household's
allowance. Self-hosted Homewick is not affected by any of this: with the two settings below unset,
everything above works as described.

What changes in **Settings → Ember AI**:

- **AI providers** becomes **Your Ember allowance**: what is left and when it resets, when Homewick Cloud
  reports them. Until then, it says "Your household's AI allowance is managed by Homewick Cloud".
- **The provider, its key and address, the model, fallbacks and spending limits can't be changed.**
  Homewick Cloud chooses the model; the server asks the gateway for it and uses no other. The settings
  API refuses such changes with `409 managed_by_cloud`, and the Homewick Cloud provider can't be edited,
  switched off or removed. Providers saved before (for example while self-hosting) stay in the database,
  unused.
- **Everything else is still the household's:** who can use Ember, safeguarding, blocked words, tools,
  privacy, memory, retention and briefings. The message and token limits still apply, but **only as an
  extra, stricter cap**: Homewick Cloud's allowance is enforced by the gateway, not by these settings.
  If the gateway gives shorter answers than the household's setting, the gateway's length is used.
- **Usage** shows how many requests there were, by day and by person. Models, tokens, costs, the test button
  and **Connection diagnostics** are not there: looking after the AI service is Homewick Cloud's job.

What people see when a limit is reached:

- **The household's allowance for the month is used up:** "This month's Ember allowance has been used. It
  resets on 1 January." (the date when Homewick Cloud gives one). The chat also shows this above the message
  box until the allowance resets or Ember answers again. Built-in answers keep working.
- **The day's allowance is used up:** "Today's Ember allowance has been used. It resets at 00:00 on
  23 December." The time is shown in the household's time zone.
- **A limit is reached, but Homewick Cloud doesn't say which:** "Ember's allowance has been used for now."
- **A chat is too long:** "This chat has got too long for Ember to read in one go. Start a new chat and ask
  again there." When Homewick Cloud reports how much a request may hold, Ember leaves out the oldest messages
  of a long chat first, to fit that and the household's own token limit, so this should be rare. It keeps room
  for what it looks up. When there is little room, only the last few messages go with the question, and a very
  long look-up is cut short. The saved chat is not changed.
- **A single question needs too much reading:** "That needs more reading than Ember can do in one go. Try
  asking for something smaller. If it keeps happening, an admin can switch off tools you don't use in
  Settings → Ember AI."
- **Homewick Cloud as a whole is busy:** "Ember is busy just now. Try again later."
- **The credential is turned down or suspended:** "Ember isn't available just now. If it goes on,
  a family admin can contact Homewick support."
- **The gateway has a problem:** "Ember can't chat just now. Try again in a moment."

A failed request may have used some of the allowance, so Ember does not ask again by itself. The one
exception is when it could not connect to the gateway at all: then nothing was used, and it tries once more.

Requests to the gateway carry only text, Homewick's own tools and, for AI models that accept it, a setting
that asks for low thinking effort, as on your own server. There is no prompt caching, no beta features and
no images or files (Ember doesn't send any). Conversations go to Homewick Cloud's AI gateway, and from there
to its AI service; the chat's notice says "Messages are sent to Homewick Cloud to answer."

**For the people running Homewick Cloud.** Managed mode is switched on by the server's environment only:
`HOMEWICK_AI_GATEWAY_URL` and `HOMEWICK_AI_GATEWAY_TOKEN`, both set. The address must
be `https://`, except a private address inside the host (a single-word Docker host name such as
`tenant-bridge-gateway`, `localhost`, or a loopback or private IP), which may be `http://`. If only one is
set, or either is unusable, the server refuses to start. The token is never stored in the database, returned
by the API, logged, exported or backed up, and it is only ever sent to the gateway's own address (redirects
are refused). A demo server ignores both. The exact contract with the gateway is in
[docs/cloud/ember-gateway-contract.md](cloud/ember-gateway-contract.md).

Managed mode is tested against a fake gateway that follows that contract (`ember-cloud.test.ts`). That is not
a test of the real gateway: check a new Cloud deployment by opening Settings → Ember AI (the allowance should show) and with a
short chat.

## Upgrading to 0.9.1

0.9.1 makes Ember opt-in and sends less. What happens to a household that was already running:

- **Homewick Cloud.** Ember was provided automatically, so nobody had agreed to anything. **Ember is
  switched off** the first time 0.9.1 runs, and stays off until an admin reads the privacy note and
  agrees (Settings → Ember AI). Nothing is deleted: chats stay for their retention period, and people's
  settings, approvals and memories are kept. The activity history records it.
- **Your own server, with an AI provider you added.** Ember carries on. Admins see **Please read Ember's
  privacy note** in Settings → Ember AI until one of them has read it and ticked the box.
- **Your own server, with no AI provider.** Nothing changes: built-in answers send nothing. If you add
  a provider later, no AI is used until an admin agrees.
- **Everyone:** dates of birth, the household name, saved addresses and vehicle registrations are no
  longer sent. Allergies and diets are sent only for grown-ups who agree to share their own, and
  never for children.
- **Builds of 0.9.1 from before its release** had one household-wide **Let Ember see allergies and
  diets** switch, agreed to by an admin for everyone. That agreement is **not** turned into anyone's
  own: it is removed when you update, nobody's allergies and diets are shared until each grown-up agrees,
  and the activity history says so (and who had agreed for the household).
- **A household moved between your own server and Homewick Cloud** (by restoring a backup) is asked
  again: agreeing in one place does not count in the other.

## Upgrading from 0.5

- An Anthropic key saved in 0.5 (or set as `ANTHROPIC_API_KEY`) becomes an **Anthropic** provider, with the
  model 0.5 used (`ANTHROPIC_MODEL`, or 0.5's default) as both the everyday and advanced model. The key
  itself stays where it was, so going back to 0.5 still works. **Add the model's prices**
  before setting a spending limit, and change the models whenever you like.
- Existing conversations are kept until you choose a retention period.
- **Children are off until approved**, as above.
- AI-written briefings stay as they were.

## Known limitations

- **Mocked tests only.** Every provider adapter is tested against recorded request and response shapes,
  not live services. Check each provider with *Test* and a short chat after setting it up.
- **Local addresses are checked on every request, but not pinned.** A local hostname whose DNS answer
  changes between the check and the connection (DNS rebinding) could still be reached. Use IP addresses
  for local providers to avoid this.
- **The help lines are UK numbers** (Childline, Samaritans, SHOUT).
- **Safeguarding rules are a guard rail, not a classifier.** They catch the common ways of asking and of
  dodging, not every possible wording. Provider moderation adds a second check; neither replaces a
  grown-up's eye.
- **Cost figures are estimates** unless the provider reports its own (only OpenRouter, in US dollars).
  Token counts for providers that don't report usage are estimated at about 3.5 characters a token.
- **Unpriced cloud models are allowed when no spending limit is set.** Without prices, Ember can't
  report their cost.
- **Chat replies aren't cached;** only built-in answers and AI-written briefings are reused.
- **Memory checks are word-based.** They refuse the obvious sensitive details, but can refuse harmless
  notes that use those words (for example "allergy").
