/**
 * What an admin reads and agrees to before Ember is switched on, and what each grown-up reads and agrees to before
 * Ember may see their own allergies and diets.
 * One copy, used by the guided setup, Settings → Ember AI, Meals → Who eats what, Ember's own settings and the
 * server (which records the version agreed to).
 *
 * Keep it true to the code: server/src/modules/assistant/prompt.ts (what goes with every message), the tools in
 * server/src/modules/assistant/tools*.ts (what a tool result holds) and briefing.ts (AI-written briefings).
 *
 * BUMP THE VERSION whenever the meaning changes: something more is sent, it goes somewhere else, or a promise is
 * dropped. Admins who agreed to an older version are then shown the new text as a notice. Fixing a typo or
 * rewording without changing the meaning does not need a new version.
 */
export const EMBER_DISCLAIMER_VERSION = '2026-12.2';
/**
 * Each grown-up's own yes to sharing their allergies and diets. 2026-12.2: per person (the household-wide 2026-12
 * yes an admin gave for everyone does not count, see server/src/modules/assistant/dietary-consent.ts).
 */
export const EMBER_DIETARY_CONSENT_VERSION = '2026-12.2';

export const EMBER_PRIVACY_URL = 'https://homewick.app/privacy/';

/** Where this household's server runs: Homewick Cloud (the managed AI gateway) or the family's own server. */
export type EmberHosting = 'cloud' | 'self-hosted';

export interface EmberDisclaimer {
  version: string;
  title: string;
  intro: string;
  sections: { heading: string; points: string[] }[];
  /** The line before the link to the privacy notice. */
  privacyLine: string;
  privacyUrl: string;
  /** The words next to the tick box. */
  confirm: string;
}

const WHERE: Record<EmberHosting, string[]> = {
  cloud: ['On Homewick Cloud it goes to Anthropic, in the United States, through the Homewick Cloud AI gateway.'],
  'self-hosted': [
    'On your own server it goes to the AI provider an admin adds in Settings → Ember AI.',
    'With a model on your own network, such as Ollama or LM Studio, it does not leave your home.',
    'With no AI provider, Ember answers from Homewick itself and sends nothing.',
  ],
};

export function emberDisclaimer(hosting: EmberHosting): EmberDisclaimer {
  return {
    version: EMBER_DISCLAIMER_VERSION,
    title: 'Before you switch Ember on',
    intro: 'Ember is Homewick’s optional AI assistant. It stays off until an admin has read this and agreed.',
    sections: [
      {
        heading: 'What is sent to the AI',
        points: [
          'What the person types, and the recent messages in that chat.',
          'Each person’s name as it is in Homewick, and whether they are a grown-up or a child. Children’s ages in whole years.',
          'Your town (the home location name), your time zone and the family interests you have listed.',
          'Notes people have asked Ember to remember.',
          'The details needed to answer, from the calendar, lists, chores, meals and the other areas you use. For grown-ups that can include bills and renewals, vehicles, trips and the home.',
          'If you let the AI write briefings: what goes into them, which is events, holidays, birthdays, chores, bins, weather, list items that are due and ideas for things to do. A grown-up’s own briefing also has the bills and renewals coming up.',
        ],
      },
      {
        heading: 'What is never sent',
        points: [
          'People’s medicines. Ember has no access to the Medicines area.',
          'Full dates of birth. Ember gets children’s ages in years and the day and month of a birthday, never the year.',
          'PINs, sign-in details and API keys.',
          'Photos and files.',
          'The household name, the addresses saved for your home and your places, and anyone’s exact position. Ember only gets a place name such as “At school”, and only for people who share their location with the person asking.',
          'Allergies and diets, unless a grown-up agrees to share their own. An admin cannot agree for anyone else, and children’s are never shared.',
          'The Money area and the smart home, unless an admin switches them on for Ember.',
        ],
      },
      {
        heading: 'Take care what you type',
        points: ['Anything typed into a chat, an event, a list or a note is sent as it is when Ember needs it to answer.'],
      },
      { heading: 'Where it goes', points: WHERE[hosting] },
      {
        heading: 'Children',
        points: ['Children cannot use Ember until an admin approves each child, with a PIN.', 'Admins can read children’s chats with Ember.'],
      },
      {
        heading: 'Keeping and stopping',
        points: [
          'Chats are kept with the rest of your household’s Homewick data, for the time shown in Settings → Ember AI → Conversation retention.',
          'You can switch Ember off at any time in Settings → Ember AI. Nothing more is sent after that. Chats already kept stay until that time ends or they are deleted.',
          'Ember can make mistakes. Check anything important.',
        ],
      },
    ],
    privacyLine: 'The AI provider handles what it receives under its own terms. The privacy notice says more:',
    privacyUrl: EMBER_PRIVACY_URL,
    confirm: 'I have read this and agree to switch Ember on for this household',
  };
}

export interface EmberDietaryConsentText {
  version: string;
  title: string;
  points: string[];
  /** The words next to the tick box that agrees. */
  confirm: string;
}

const DIETARY_WHERE: Record<EmberHosting, string> = {
  cloud: 'Who gets them: Anthropic, in the United States, the AI provider Ember uses on Homewick Cloud.',
  'self-hosted': 'Who gets them: the AI provider an admin has set up for Ember in this household. With a model on your own network, they do not leave your home.',
};

/**
 * Allergies tied to a person are health information (and some diets say something about health or beliefs), so
 * sharing them with Ember needs that grown-up's own, explicit yes. Nobody, an admin included, can agree for anyone
 * else, and children's are never shared.
 */
export function emberDietaryConsent(hosting: EmberHosting): EmberDietaryConsentText {
  return {
    version: EMBER_DIETARY_CONSENT_VERSION,
    title: 'Share your allergies and diets with Ember?',
    points: [
      'What is shared: your allergies and diets, dislikes that read like a health note, and Homewick’s meal warnings about them (for example “Contains peanuts”). This is health information.',
      DIETARY_WHERE[hosting],
      'Why: so Ember can suggest meals that suit you and warn about your allergies. They are sent only when someone asks Ember about meals, never with every message.',
      'It is optional, and off until you switch it on. Without it, Ember is not told and reminds people to check ingredients. Homewick’s own allergy check does not use the AI, and works either way.',
      'Only you can agree for yourself. An admin cannot agree for you. Children’s allergies and diets are never shared with Ember.',
      'To stop, switch it off in Meals → Who eats what or in your Ember settings. Nothing more is sent from the next message. An admin can also switch it off for the whole household.',
      'Homewick records that you agreed, when and to which version, with the rest of your household’s Homewick data.',
    ],
    confirm: 'I agree to share my allergies and diets with Ember’s AI provider',
  };
}
