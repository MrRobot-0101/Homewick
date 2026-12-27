/**
 * What the search box in Settings can find: every section, the settings in it, and the everyday words people use for
 * them. Plain data with no imports that run, so the browser tests can read it too.
 *
 * - A section's own title and description (sections.ts) are searched without being repeated here.
 * - Who may open a section, and which area it belongs to, also come from sections.ts. A setting says here only what is
 *   narrower than its section.
 * - The switches in "Areas of Homewick" and "Notifications" are added from their own lists (see search.ts).
 *
 * Adding a section, or a setting people may look for? Add it here: search.test.ts fails for a section that is missing,
 * and for a heading that is no longer on any page.
 */
import type { FeatureId } from '@homewick/shared';
import type { SectionAccess } from './sections';

export interface SettingEntry {
  /** What the result is called: the setting's own heading or label, unless `at` gives that. */
  title: string;
  /** The heading or label to jump to, when it differs from `title`. Several: whichever is on the page. Null: the page itself. */
  at?: string | readonly string[] | null;
  /** Other words for it. No need to repeat words from the title. */
  words: string;
  /** Who may use it, when that is fewer people than may open the section. */
  who?: SectionAccess;
  /** Only on Homewick you run yourself, or only on Homewick Cloud. */
  hosting?: 'self' | 'cloud';
  /** For a setting its page shows as part of Plus: left out while the household does not have it. */
  feature?: FeatureId;
  /** Only while the server offers this here (useOffers): what is not on offer is never found. */
  offer?: string;
  /** Only while Ember is on for the person looking. */
  needsEmber?: boolean;
  /** A page inside the section, for example "install" for /settings/about/install. */
  page?: string;
}

export interface SectionEntry {
  /** Other words for the section as a whole. */
  words: string;
  settings: SettingEntry[];
}

export const SEARCH_INDEX: Record<string, SectionEntry> = {
  /* ───────── You ───────── */
  profile: {
    words: 'profile account myself personal details',
    settings: [
      { title: 'About you', words: 'name nickname avatar picture photo emoji colour color birthday age date of birth' },
      { title: 'PIN', words: 'passcode password code number lock security forgotten change' },
      { title: 'Your devices', words: 'signed in phones tablets computers lost phone stolen sessions sign out everywhere' },
      { title: 'Sign out', words: 'log out logout logoff switch person user leave' },
    ],
  },
  appearance: {
    words: 'look theme style',
    settings: [
      { title: 'Light or dark', words: 'dark mode night mode light mode theme black white bright brightness automatic' },
      { title: 'Colours', words: 'color palette theme green blue accent' },
      { title: 'Save my choice for', words: 'this device my account whole household everyone look' },
    ],
  },
  layout: {
    words: 'customise customize arrange favourites favorites',
    settings: [
      { title: 'Your shortcuts', words: 'favourites favorites bottom bar tabs menu navigation star pin buttons' },
      { title: 'Your Today page', words: 'home page dashboard cards widgets order size hide show rearrange move' },
    ],
  },
  notifications: {
    words: 'alerts reminders messages notices',
    settings: [
      { title: 'Notifications on this device', words: 'push alerts allow block phone sound ping buzz silent mute' },
      { title: 'What to tell me about', words: 'alerts reminders choose categories mute' },
    ],
  },
  'ember-knows': {
    words: 'personalise likes tastes about me ai privacy',
    settings: [
      { title: 'Learn from what I do', at: ['Learn from what I do', 'Learning'], words: 'tracking history personalised privacy stop' },
      { title: 'What Ember has picked up', words: 'learned likes dislikes forget correct' },
      { title: 'What you have told Ember', words: 'interests hobbies food diet likes dislikes spend budget travel walking access needs wheelchair pushchair seasons dog routines' },
      { title: 'Suggestions from Ember', words: 'ideas how often quiet hours weekly' },
    ],
  },
  location: {
    words: 'gps map tracking whereabouts find',
    settings: [
      { title: 'Share my location', words: 'gps tracking where am i sharing pause stop family map who can see' },
      { title: 'Show “At home” or “Out” on the wall display', words: 'whereabouts screen presence' },
      { title: 'How I usually get about', words: 'travel mode car drive walk cycle bike bus train public transport' },
      { title: 'Saved places', words: 'address school work gym home map pin add' },
      { title: 'Place reminders', words: 'arrive leave when i get to geofence nudge', feature: 'location.reminders' },
      { title: 'Children’s location sharing', at: "Children's location sharing", words: 'kids child track phone parent', who: 'admin' },
      { title: 'How long positions are kept', at: "Keep each person's latest position for at most", words: 'location history retention delete privacy hours', who: 'admin' },
    ],
  },
  ember: {
    words: 'assistant ai chat bot helper',
    settings: [
      { title: 'Morning briefing', words: 'daily summary start of day time ember', needsEmber: true },
      { title: 'Evening briefing', words: 'tomorrow summary night time ember', needsEmber: true },
      { title: 'Weekly preview', words: 'week ahead sunday summary ember', needsEmber: true },
      { title: 'Helpful nudges', words: 'tips warnings clashes rain suggestions proactive ember', needsEmber: true },
      { title: 'What you call Ember', words: 'rename name assistant', who: 'adult', needsEmber: true },
      { title: 'Replies', words: 'answers short normal detailed length long ember', needsEmber: true },
      { title: 'Straight to the point', words: 'concise brief friendly tone style ember', needsEmber: true },
      { title: 'Only use AI on our own network', words: 'local only private privacy offline ember', who: 'adult', needsEmber: true },
      { title: 'Let Ember remember things for me', words: 'memory notes forget privacy', who: 'adult', needsEmber: true },
      { title: 'What Ember remembers', words: 'memory notes forget delete', who: 'adult', needsEmber: true },
    ],
  },

  /* ───────── Family and home ───────── */
  setup: { words: 'checklist wizard guide getting started first steps set up onboarding', settings: [] },
  family: {
    words: 'members people users children kids parents relatives',
    settings: [
      { title: 'People', words: 'add person member child kid adult grown-up user role admin edit remove reset pin birthday', who: 'admin' },
      { title: 'Add a grown-up', at: 'People', words: 'new adult husband wife partner parent grandparent nan phone link qr code join approve', who: 'admin' },
      { title: 'Children need a PIN too', words: 'kids passcode sign in signing in login security', who: 'admin' },
      { title: 'Invite a phone', words: 'invitation link qr code new phone join someone new add device', who: 'admin' },
    ],
  },
  areas: { words: 'modules features parts apps hide show turn off menu sections', settings: [] },
  household: {
    words: 'home house family',
    settings: [
      { title: 'Household name', words: 'rename family name title', who: 'admin' },
      { title: 'Where home is', words: 'postcode address town city weather location forecast', who: 'admin' },
      { title: 'Timezone', words: 'time zone clock region country hour', who: 'admin' },
      { title: 'Units', words: 'temperature celsius fahrenheit miles kilometres metric imperial weather degrees', who: 'admin' },
      { title: 'Time format', words: '12 hour 24 hour clock am pm', who: 'admin' },
      { title: 'Week starts on', words: 'first day monday sunday calendar', who: 'admin' },
      { title: 'Bank holidays', words: 'public holidays england wales scotland northern ireland region', who: 'admin' },
    ],
  },
  categories: { words: 'event types labels tags color emoji calendar', settings: [] },
  guests: { words: 'visitors friends grandparents nan babysitter relatives events', settings: [] },
  calendars: {
    words: 'outlook apple icloud ical ics sync events',
    settings: [
      { title: 'Google Calendar', words: 'gmail sync connect link two-way account', who: 'adult', feature: 'calendar.googleSync', offer: 'google-calendar' },
      { title: 'Show Homewick in another calendar app', words: 'export share apple icloud outlook iphone webcal private link feed', who: 'admin' },
      { title: 'Subscribe to a calendar link', words: 'add ical ics webcal school football fixtures outlook apple feed url', who: 'adult', offer: 'calendar-links' },
      { title: 'Import a calendar file (.ics)', words: 'upload ical outlook copy events' },
    ],
  },
  bins: {
    words: 'rubbish recycling waste trash garbage refuse wheelie dustbin garden food waste collection',
    settings: [
      { title: 'Bin days from your council', at: ['Bin days from your council', 'Get bin days from your council'], words: 'rubbish recycling waste collection address automatic', who: 'adult', feature: 'bins.councilIntegration' },
      { title: 'Your bins', words: 'add rubbish recycling waste colour lid collection day repeat garden food', who: 'adult' },
      { title: 'One-off changes (like bank holidays)', words: 'christmas different day moved missed late rubbish recycling collection', who: 'adult' },
    ],
  },
  'school-holidays': {
    words: 'term dates half term inset days school breaks summer easter christmas',
    settings: [{ title: 'Bank holidays', words: 'public holidays list' }],
  },
  discover: {
    words: 'discover days out activities events nearby',
    settings: [
      { title: 'Interests', words: 'hobbies likes activities theatre football museums', who: 'admin' },
      { title: 'How far to look', words: 'distance miles radius search nearby range', who: 'admin' },
    ],
  },
  memberships: {
    words: 'national trust loyalty cards clubs discounts perks annual pass',
    settings: [
      { title: 'Offers further afield', words: 'distance travel deals savings', who: 'adult' },
      { title: 'On the family calendar', words: 'member events offer end dates ballots tickets', who: 'adult' },
    ],
  },

  /* ───────── Devices and services ───────── */
  display: {
    words: 'screen tv television kitchen tablet dashboard kiosk monitor raspberry pi',
    settings: [
      { title: 'Displays', words: 'pair add screen wall kitchen hallway rename remove private room what a screen can see tick off pin areas' },
      { title: 'Light or dark', words: 'dark mode screen theme automatic' },
      { title: 'Use the household’s colours', words: 'color palette theme screen' },
      { title: 'Night dimming', words: 'dark dim brightness screen evening bedtime hours sleep' },
      { title: 'Show only the clock at night', words: 'dark black screen sleep burn-in photos off' },
      { title: 'Slideshow speed', words: 'photos pictures seconds frame screensaver' },
      { title: 'Gentle photo movement', words: 'pictures animation pan zoom slideshow ken burns slow' },
      { title: 'Dinner panel shows tomorrow from', words: 'meals tea time evening screen' },
      { title: 'Seasonal appearance', words: 'christmas winter snow new year hogmanay easter spring summer autumn halloween bonfire night fireworks festive decorations theme background holidays valentine st david patrick george andrew seasons' },
      { title: 'Layouts', words: 'panels arrange screen widgets order size what it shows weather' },
      { title: 'Times of day', words: 'schedule scheduled layout morning evening change automatically screen', feature: 'displays.scheduledLayouts' },
      { title: 'School days, weekends and holidays', words: 'schedule scheduled layout half term inset bank holiday saturday sunday change automatically screen', feature: 'displays.scheduledLayouts' },
      { title: 'Pinned lists', words: 'shopping to-do todo screen show' },
    ],
  },
  devices: {
    words: 'phones tablets computers browsers allow approve new device waiting',
    settings: [
      { title: 'Signed-in devices', words: 'phones tablets sessions sign out who is signed in lost phone' },
      { title: 'Recent device activity', words: 'history log security new sign in' },
    ],
  },
  'feed-links': {
    words: 'ics webcal subscribe secret url feed export',
    settings: [{ title: 'Discover calendar links', words: 'events offers subscribe replace switch off' }],
  },
  'ember-admin': {
    words: 'assistant artificial intelligence chat bot claude openai chatgpt',
    settings: [
      { title: 'Ember for this household', words: 'switch on off enable disable ai assistant' },
      { title: 'Grown-ups can use Ember', words: 'adults access ai' },
      { title: 'Let the AI write briefings', words: 'summary morning evening ai' },
      { title: 'AI providers', words: 'api key openai chatgpt anthropic claude gemini ollama local model connect', hosting: 'self', feature: 'ember.aiProviders' },
      { title: 'Cloud allowance for Ember', at: 'Your Ember allowance', words: 'ai usage messages left limit', hosting: 'cloud' },
      { title: 'Everyday model', words: 'ai choose llm', hosting: 'self' },
      { title: 'Advanced model', words: 'ai choose llm', hosting: 'self' },
      { title: 'Answer routine questions without AI', words: 'built-in free simple answers' },
      { title: 'Household access', words: 'who can use ember children kids approve allow person' },
      { title: 'Safeguarding', words: 'child safety children kids protect filter restrict topics moderation parental controls' },
      { title: 'Children’s chats', words: 'kids conversations read see messages history parental' },
      { title: 'Blocked words and phrases', words: 'swearing filter ban language' },
      { title: 'Tool permissions', words: 'what ember can do actions money smart home allow' },
      { title: 'Privacy and memory', words: 'data allergies diets cloud remember' },
      { title: 'Conversation retention', words: 'keep chats history delete how long' },
      { title: 'Usage and costs', words: 'spend money bill price tokens ai', hosting: 'self' },
      { title: 'Usage', words: 'how much ember ai messages who', hosting: 'cloud' },
      { title: 'Spending and limits', words: 'budget cap money messages a day maximum ai cost' },
      { title: 'Activity history', words: 'log ember what happened' },
      { title: 'Connection diagnostics', words: 'test broken not working problem error ember ai', hosting: 'self' },
    ],
  },
  integrations: {
    words: 'connect services accounts link third party privacy',
    settings: [
      { title: 'Home Assistant', at: 'Connected services', words: 'smart home lights heating sensors connect', offer: 'home-assistant' },
      { title: 'Community calendars', at: 'Optional sources', words: 'school club council events things to do', offer: 'community-calendars' },
      { title: 'Deal feeds', at: 'Optional sources', words: 'offers rss vouchers discounts bargains', offer: 'deal-feeds' },
      { title: 'Places near you', at: 'Optional sources', words: 'parks beaches museums cafes openstreetmap', offer: 'nearby-places' },
      { title: 'Ticketmaster', at: 'Optional sources', words: 'events tickets concerts shows', offer: 'ticketmaster' },
      { title: 'Event and offer pictures', at: 'Show pictures from outside websites', words: 'images photos privacy tracking deal', offer: 'pictures' },
      { title: 'Weather forecast', words: 'location privacy online', offer: 'weather' },
      { title: 'Maps', words: 'privacy online openstreetmap', offer: 'maps' },
      { title: 'Address search', at: 'Address and postcode search', words: 'privacy online places', offer: 'place-search' },
      { title: 'Bank holidays', words: 'gov.uk online', offer: 'bank-holidays' },
      { title: 'Saved keys', words: 'api key remove', offer: 'saved-keys' },
    ],
  },

  /* ───────── Homewick ───────── */
  activity: {
    words: 'history log audit changes who did what',
    settings: [{ title: 'Keep the activity log for', words: 'retention history how long delete', who: 'admin' }],
  },
  'recently-deleted': {
    words: 'trash bin undo restore undelete recover lost mistake removed',
    settings: [{ title: 'Keep deleted things for', words: 'retention trash how long empty', who: 'admin' }],
  },
  storage: {
    words: 'disk full memory photos files documents',
    settings: [
      { title: 'Space used', words: 'disk full gigabytes free size' },
      { title: 'Household limit', words: 'quota maximum gigabytes cap size' },
    ],
  },
  backups: {
    words: 'restore copy safe recovery',
    settings: [
      { title: 'Back up now', at: 'Status', words: 'last backup check test make' },
      { title: 'Back up every night', at: 'Nightly backups', words: 'automatic schedule time keep copies weekly', hosting: 'self' },
      { title: 'Daily backups', words: 'automatic nightly schedule kept days', hosting: 'cloud' },
      { title: 'Protect backups with a passphrase', words: 'password encrypt encryption recovery key secure', hosting: 'self' },
      { title: 'Backups kept', words: 'restore go back older copy undo' },
    ],
  },
  licence: {
    words: 'license subscription plan upgrade buy trial premium pay price billing',
    settings: [
      { title: 'This household', words: 'edition plan which version free plus trial subscription' },
      { title: 'Add a licence', words: 'license key file enter activate paste code', hosting: 'self' },
      { title: 'Free and Plus', words: 'compare difference features included', hosting: 'self' },
    ],
  },
  export: {
    words: 'data takeout copy leave move gdpr archive',
    settings: [{ title: 'Photos and documents', words: 'pictures files originals attachments include' }],
  },
  help: {
    words: 'faq problem question contact email instructions manual',
    settings: [
      { title: 'Help guides', words: 'instructions manual documentation how to' },
      { title: 'Contact support', words: 'email problem ask question report bug' },
    ],
  },
  about: {
    words: 'version info',
    settings: [
      { title: 'This hub', words: 'server address url web address signed in as' },
      { title: 'Tell admins about new versions', words: 'update updates upgrade latest release check security fix', who: 'admin', hosting: 'self' },
      { title: 'Put Homewick on your phone', at: null, words: 'install app home screen iphone ipad android add icon download', page: 'install' },
    ],
  },
};

/** Other words for the switches in "Areas of Homewick", by area. */
export const AREA_WORDS: Record<string, string> = {
  lists: 'shopping to-do todo groceries',
  chores: 'jobs housework tasks pocket money',
  meals: 'food dinner recipes cooking',
  occasions: 'birthdays gifts presents christmas',
  trips: 'holidays travel packing',
  pets: 'dog cat animals vet',
  medicines: 'medication tablets pills health',
  photos: 'pictures albums images',
  discover: 'days out events things to do',
  house: 'home appliances repairs maintenance contacts',
  smarthome: 'lights heating home assistant energy',
  vehicles: 'car mot tax insurance',
  money: 'budget bills savings spending finances',
  renewals: 'insurance contracts broadband energy',
};

/** Other words for the switches in "What to tell me about", by their key. */
export const NOTIFICATION_WORDS: Record<string, string> = {
  notificationActions: 'quick actions done taken fed renewed lock screen buttons',
  eventReminders: 'calendar appointments',
  binReminders: 'bins rubbish recycling put out evening',
  choreReminders: 'jobs housework',
  dailyDigest: 'digest morning today time',
  listChanges: 'shopping to-do todo added',
  leaveNowReminders: 'travel traffic late departure',
  placeReminders: 'arrive leave location',
  assistantBriefings: 'morning evening summary ai',
  renewalReminders: 'insurance contracts bills',
  houseReminders: 'maintenance repairs boiler smoke alarm',
  moneyReminders: 'bills budget payments',
  vehicleReminders: 'car mot tax insurance service',
  smartHomeAlerts: 'home assistant door leak energy',
  occasionReminders: 'birthdays gifts anniversaries',
  tripReminders: 'holidays travel packing',
  petReminders: 'dog cat vet feeding walks',
  medicineReminders: 'medication tablets pills doses',
  mealReminders: 'dinner defrost use by food',
};
