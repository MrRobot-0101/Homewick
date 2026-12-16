/**
 * What an admin reads and agrees to before Ember is switched on, and before Ember may see allergies and diets.
 * One copy, used by the guided setup, Settings → Ember AI and the server (which records the version agreed to).
 *
 * Keep it true to the code: server/src/modules/assistant/prompt.ts (what goes with every message), the tools in
 * server/src/modules/assistant/tools*.ts (what a tool result holds) and briefing.ts (AI-written briefings).
 *
 * BUMP THE VERSION whenever the meaning changes: something more is sent, it goes somewhere else, or a promise is
 * dropped. Admins who agreed to an older version are then shown the new text as a notice. Fixing a typo or
 * rewording without changing the meaning does not need a new version.
 */
export const EMBER_DISCLAIMER_VERSION = '2026-12';
export const EMBER_DIETARY_CONSENT_VERSION = '2026-12';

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
          'If you let the AI write briefings: the day’s events, chores, bins and weather.',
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
          'Allergies and diets, unless an admin switches on “Let Ember see allergies and diets”.',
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
          'Chats are kept on your Homewick server for the time shown in Settings → Ember AI → Conversation retention.',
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
  confirm: string;
}

/** Allergies and diets are health information: sharing them with Ember needs its own, explicit yes. */
export function emberDietaryConsent(): EmberDietaryConsentText {
  return {
    version: EMBER_DIETARY_CONSENT_VERSION,
    title: 'Let Ember see allergies and diets?',
    points: [
      'Allergies and diets are health information.',
      'With this on, Ember’s meal tools send each eater’s allergies, diets and dislikes, and the meal warnings about them, to the AI provider when someone asks Ember about meals.',
      'Make sure everyone this describes is happy with that. A parent decides for a child.',
      'With this off, Ember is not told about them, and reminds people to check ingredients.',
      'Homewick’s own meal planner checks allergies on your server either way.',
      'You can switch it off again at any time.',
    ],
    confirm: 'I agree to share allergies and diets with Ember’s AI provider',
  };
}
