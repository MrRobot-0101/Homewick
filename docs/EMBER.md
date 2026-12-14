# Ember AI

Ember is Homewick's household helper. It answers routine questions straight from Homewick, and can
use an AI provider you choose for everything else. This guide is for the household admin; everything
here is in **Settings → Ember AI**.

- [Quick setup](#quick-setup)
- [AI providers](#ai-providers)
- [Models and routing](#models-and-routing)
- [Costs and limits](#costs-and-limits)
- [Who can use Ember](#who-can-use-ember)
- [Safeguarding](#safeguarding)
- [Blocked words and phrases](#blocked-words-and-phrases)
- [Tool permissions](#tool-permissions)
- [Privacy, memory and retention](#privacy-memory-and-retention)
- [Usage, activity and diagnostics](#usage-activity-and-diagnostics)
- [Homewick Cloud: managed Ember](#homewick-cloud-managed-ember)
- [Upgrading from 0.5](#upgrading-from-05)
- [Known limitations](#known-limitations)

## Quick setup

1. **Settings → Ember AI → AI providers → Add a provider.** Pick one, paste its API key (or the
   address of a model on your network), and add the models you want with their prices.
2. **Models and routing:** choose an *everyday model* (small and inexpensive) and, if you like, an
   *advanced model* for planning and longer requests.
3. **Costs and limits:** set a monthly and daily spending limit.
4. **Household access:** grown-ups can use Ember by default. Children can't until you approve each one.

Without a provider, Ember still answers simple questions on its own, for free: what's on today,
tomorrow or this week, what's on the shopping and to-do lists, bin days and the weather. Morning and
evening briefings work too.

## AI providers

| Provider | Where it runs | Needs | Notes |
|---|---|---|---|
| OpenAI | Cloud | API key | Also offers moderation (see Safeguarding) |
| Anthropic | Cloud | API key | The 0.5 key in Settings → Integrations keeps working |
| Google Gemini | Cloud | API key | |
| DeepSeek | Cloud | API key | |
| Groq | Cloud | API key | |
| OpenRouter | Cloud | API key | Reports its own cost (in US dollars) |
| Ollama | Your network | Address | Free to run; nothing leaves your home |
| LM Studio | Your network | Address | Free to run; nothing leaves your home |
| Other OpenAI-compatible service | Your network or cloud | Address, maybe a key | Cloud addresses must be `https://` |

- **Keys** stay on your Homewick server. After saving, they are shown only as `••••` (with the last
  four characters of longer keys), and never appear in logs, exports or the activity history.
- **Local models:** use the computer's address on your home network, such as
  `http://192.168.1.20:11434/v1`. Inside Docker, `localhost` means the Homewick container itself, not
  the computer running Ollama. Addresses outside your network are refused for local providers, and
  cloud providers can't point at your network (this protects against SSRF).
- **Model names** are never built in. Type them as the provider writes them, or use *List the
  provider's models* once the provider is saved.
- **Advanced settings** per provider: timeout, requests a minute, and retries (0–2, only for "busy"
  or "try again" errors, and never once a reply has started).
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
  up, never whole datasets; and AI-written briefings are reused while the facts behind them haven't
  changed.

## Who can use Ember

- **Household switch:** Ember on or off for everyone. Off hides Ember everywhere and stops every
  briefing and nudge, including on the wall display.
- **Grown-ups** can use Ember by default (this can be switched off for everyone or per person).
- **Children can't use Ember until an admin approves them** under Household access. The approval is
  recorded (who and when). This also applies after upgrading: children who used Ember in 0.5 need
  approving again.
- Per person (under *Limits for…*): AI messages a day, *Only local AI*, and which areas Ember can help
  with.
- With children, Ember never handles money, anyone's location, browsing for events, deleting, or
  settings, and it never streams a reply: each reply is checked in full before it's shown.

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
- **Restricted categories:** add categories for children, or for everyone (for example gambling).
- **Provider moderation (optional):** also check messages with a moderation service, such as OpenAI's.
  *Children only chat with AI when moderation works* makes it a requirement: if the service can't be
  reached, children get built-in answers only.

## Blocked words and phrases

- Your own additions, for children or for everyone.
- Matching ignores capitals, accents, look-alike letters, spacing and number swaps, and only matches
  whole words, so "ass" won't block "class". Regular expressions aren't accepted.
- They add to the core rules; they can't loosen them.
- **Try a message** shows what Ember would do with a message, as a child or a grown-up. Nothing typed
  there is saved.

## Tool permissions

Ember works through tools, always as the person asking and with their own permissions.

- **Significant changes need the person to tap Confirm:**
  - deleting or moving events;
  - planning meals;
  - spending entries;
  - smart-home changes;
  - renewals marked as done;
  - remembering something.

  Ember can't confirm for anyone. A card expires after 15 minutes and works only once.
- **Money** and **Smart home** are off until you switch them on. Smart home covers lights, scenes and
  heating; locks, alarms and garage doors are never available.
- There are no tools for databases, shell commands, code, arbitrary web requests, or medical records.
- *Every tool* lets you switch individual tools off. Each tool also has an hourly limit.

## Planning things to do

Try asking “What could the four of us do this Saturday within 15 km for £40 altogether?” or “What can we do at home with no extra spending?” Ember can use the same ranked ideas you see in Discover and, where permitted, search local listings and offers. Shop suggestions open a map search. Check opening hours and stock with the shop.

Ticket totals use the lowest listed price for each person. Group estimates round up to whole vouchers. Check whether multiple vouchers are allowed. A pound budget excludes paid listings with a different currency or an unknown party cost. Provider discounts may be unverified. A clear calendar or a valid offer window cannot confirm seats or stock.

### Personalised ideas

Under **Discover → Days out → Ideas → Personalised ideas**, each signed-in member can turn off learning and clear their taps. Personalisation is on by default for member accounts outside the public demo. Shared displays use general suggestions.

- Homewick matches built-in activity keywords against local calendar titles involving you or the whole household, from the past 45 days through the next six weeks. It counts each series once and skips birthdays and subscribed feeds. Busy times still guide scheduling when learning is off.
- Opening an idea, following its link, starting a calendar draft or opening a supported event or offer can count towards an activity topic. The household database records a member ID, a built-in topic and a local date once per topic per day. Ranking uses the last 30 days. Scheduled housekeeping removes older taps. Backups may retain older records.
- Ranking runs on the Homewick server. The suggestion tool can share the resulting ideas with your configured AI provider. It does not include tap history or the calendar titles used to rank them. Calendar questions use separate tools.

## Privacy, memory and retention

- **What a provider receives:**
  - the question;
  - a short summary of the household (names, roles, the date, the next two weeks);
  - what its tools looked up for this question.

  Nothing else, and Homewick sends no telemetry. The chat page says which company messages go to.
- **Memory:** a grown-up can ask Ember to remember something.
  - It's kept only after they tap Confirm, and they can see, edit and delete it in **Settings → Ember**.
  - Notes are either personal (seen only by that person, never by admins) or for the household's
    grown-ups.
  - Ember refuses to remember health details, passwords and PINs (including door and alarm codes), card
    and bank details, ID numbers, addresses, and beliefs or identity.
  - Children have no memory.
  - Memory can be switched off for the household or per person; people can still delete theirs.
- **Conversation retention:** 30 days, 90 days (the default for new households), 6 months, a year, or
  until deleted. Old conversations are deleted daily, even while Ember is off. Usage figures are kept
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

- **AI providers** becomes **Homewick Cloud**: "Ember is provided by Homewick Cloud", the model in use,
  and, when Homewick Cloud reports them, the allowance left and when it resets. Until Homewick Cloud
  reports figures, it says "Your household's AI allowance is managed by Homewick Cloud".
- **The provider, its key and address, the model, fallbacks and spending limits can't be changed.**
  Homewick Cloud chooses the model; the server asks the gateway for it and uses no other. The settings
  API refuses such changes with `409 managed_by_cloud`, and the Homewick Cloud provider can't be edited,
  switched off or removed. Providers saved before (for example while self-hosting) stay in the database,
  unused.
- **Everything else is still the household's:** who can use Ember, safeguarding, blocked words, tools,
  privacy, memory, retention and briefings. The message and token limits still apply, but **only as an
  extra, stricter cap**: Homewick Cloud's allowance is enforced by the gateway, not by these settings.
  Costs show as zero, because the household isn't charged per request.
- **Connection diagnostics** and the test button ask the gateway for its model list; they send no chat
  message.

What people see when a limit is reached:

- **The household's allowance is used up:** "This month's Ember allowance has been used. It resets on
  1 January." (the date when Homewick Cloud gives one). The chat also shows this above the message box
  until the allowance resets or Ember answers again. Built-in answers keep working.
- **Homewick Cloud as a whole is busy:** "Ember is busy across Homewick Cloud right now. Try again later."
- **The credential is turned down or suspended:** "Ember can't use Homewick Cloud's AI for this household
  right now. An admin can check the household's Homewick Cloud account."
- Passing server errors are retried as before.

Requests to the gateway carry only text and Homewick's own tools: no prompt caching, no beta features and
no images or files (Ember doesn't send any). Conversations go to Homewick Cloud's AI gateway, and from there
to its AI service; the chat's notice says "Messages are sent to Homewick Cloud to answer."

**For the people running Homewick Cloud.** Managed mode is switched on by the server's environment only:
`HOMEWICK_AI_GATEWAY_URL` and `HOMEWICK_AI_GATEWAY_TOKEN`, both set (see `.env.example`). The address must
be `https://`, except a private address inside the host (a single-word Docker host name such as
`tenant-bridge-gateway`, `localhost`, or a loopback or private IP), which may be `http://`. If only one is
set, or either is unusable, the server refuses to start. The token is never stored in the database, returned
by the API, logged, exported or backed up, and it is only ever sent to the gateway's own address (redirects
are refused). A demo server ignores both. The exact contract with the gateway is in
[docs/cloud/ember-gateway-contract.md](cloud/ember-gateway-contract.md).

Managed mode is tested against a fake gateway that follows that contract (`ember-cloud.test.ts`). That is not
a test of the real gateway: check a new Cloud deployment with *Run checks* and a short chat.

## Upgrading from 0.5

- An Anthropic key saved in 0.5 (or in `ANTHROPIC_API_KEY`) becomes an **Anthropic** provider, with the
  model 0.5 used (`ANTHROPIC_MODEL`, or 0.5's default) as both the everyday and advanced model. The key
  itself stays in Settings → Integrations, so going back to 0.5 still works. **Add the model's prices**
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
