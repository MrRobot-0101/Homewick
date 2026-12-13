import type { MembershipPreset } from '@homewick/shared';

/**
 * Ready-made memberships. Picking one only fills in the name, type and provider, and lets offers that need
 * it be matched by keywords. The family can add any other membership as free text: no code change needed.
 * `patterns` are the words that mark an offer as needing this membership (deterministic, no AI).
 */
export interface PresetDef extends MembershipPreset {
  patterns: RegExp[];
}

export const MEMBERSHIP_PRESETS: PresetDef[] = [
  {
    key: 'defence-discount-service',
    name: 'Defence Discount Service',
    type: 'discount-card',
    provider: 'Defence Discount Service',
    website: 'https://www.defencediscountservice.co.uk',
    about: 'The MOD-endorsed discount card for the armed forces and veterans',
    patterns: [/\bdefence discount service\b/i, /\bdds members?\b/i],
  },
  {
    key: 'max-card',
    name: 'Max Card',
    type: 'discount-card',
    provider: 'Max Card',
    website: 'https://www.mymaxcard.co.uk',
    about: 'Free or reduced entry for foster and additional-needs families',
    patterns: [/\bmax ?card\b/i],
  },
  {
    key: 'tastecard',
    name: 'tastecard',
    type: 'discount-card',
    provider: 'tastecard',
    website: 'https://www.tastecard.co.uk',
    about: 'Two-for-one meals and money off at restaurants',
    patterns: [/\btaste ?card\b/i],
  },
  {
    key: 'tesco-clubcard',
    name: 'Tesco Clubcard',
    type: 'loyalty',
    provider: 'Tesco',
    website: 'https://www.tesco.com/clubcard',
    about: 'Clubcard vouchers exchanged for days out with Reward Partners',
    patterns: [/\bclubcard\b/i],
  },
  {
    key: 'merlin-annual-pass',
    name: 'Merlin Annual Pass',
    type: 'attraction-pass',
    provider: 'Merlin Entertainments',
    website: 'https://www.merlinannualpass.co.uk',
    about: 'Entry to Merlin attractions such as SEA LIFE, LEGOLAND and Alton Towers',
    patterns: [/\bmerlin annual pass\b/i, /\bannual pass ?holders?\b/i],
  },
  {
    key: 'national-trust',
    name: 'National Trust',
    type: 'attraction-pass',
    provider: 'National Trust',
    website: 'https://www.nationaltrust.org.uk',
    about: 'Free entry to National Trust places',
    patterns: [/\bnational trust members?\b/i],
  },
  {
    key: 'english-heritage',
    name: 'English Heritage',
    type: 'attraction-pass',
    provider: 'English Heritage',
    website: 'https://www.english-heritage.org.uk',
    about: 'Free entry to English Heritage sites',
    patterns: [/\benglish heritage members?\b/i],
  },
  {
    key: 'o2-priority',
    name: 'O2 Priority',
    type: 'loyalty',
    provider: 'O2',
    website: 'https://priority.o2.co.uk',
    about: 'Priority tickets and offers for O2 customers',
    patterns: [/\bo2 priority\b/i],
  },
];

export const presetByKey = (key: string | null | undefined): PresetDef | undefined =>
  key ? MEMBERSHIP_PRESETS.find((p) => p.key === key) : undefined;

/** The first preset an offer's words point to, or null. */
export function membershipFromText(text: string): string | null {
  for (const p of MEMBERSHIP_PRESETS) if (p.patterns.some((re) => re.test(text))) return p.key;
  return null;
}

/** Strip the matching patterns to plain presets for the API. */
export const publicPresets = (): MembershipPreset[] => MEMBERSHIP_PRESETS.map(({ patterns: _p, ...rest }) => rest);
