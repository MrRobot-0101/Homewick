import {
  Bell,
  CalendarDays,
  Compass,
  Flame,
  GraduationCap,
  House,
  IdCard,
  Info,
  KeyRound,
  LifeBuoy,
  DatabaseBackup,
  HardDrive,
  Download,
  Sparkles,
  History,
  ArchiveRestore,
  LayoutGrid,
  Link2,
  SlidersHorizontal,
  MapPin,
  MonitorSmartphone,
  Palette,
  PlugZap,
  Tags,
  Trash2,
  Tv,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type SectionAccess = 'everyone' | 'adult' | 'admin';

export interface SectionDef {
  /** Route: /settings/<slug>. */
  slug: string;
  title: string;
  /** One line, shown in the menu and under the page title. */
  description: string;
  icon: LucideIcon;
  /** Who may open it. Everyone else sees it locked, with an explanation. */
  access: SectionAccess;
  /** Open to children but only to look at (they can change nothing there): left out of children's menu to keep it short. */
  childrenSkip?: boolean;
}

export interface SectionGroup {
  title: string;
  sections: SectionDef[];
}

export const SECTION_GROUPS: SectionGroup[] = [
  {
    title: 'You',
    sections: [
      { slug: 'profile', title: 'Me', description: 'Your name, avatar and PIN', icon: UserRound, access: 'everyone' },
      { slug: 'appearance', title: 'Appearance', description: 'Colours, and light or dark', icon: Palette, access: 'everyone' },
      { slug: 'layout', title: 'Shortcuts and Today', description: 'Your favourite areas and what your Today page shows', icon: SlidersHorizontal, access: 'everyone' },
      { slug: 'notifications', title: 'Notifications', description: 'What Homewick tells you about', icon: Bell, access: 'everyone' },
      { slug: 'location', title: 'Location', description: 'Location sharing and saved places', icon: MapPin, access: 'everyone' },
      { slug: 'ember', title: 'Ember', description: 'Briefings and nudges from Ember', icon: Flame, access: 'everyone' },
    ],
  },
  {
    title: 'Family and home',
    sections: [
      { slug: 'setup', title: 'Finish setting up', description: 'A short guide through the rest of setting up', icon: Sparkles, access: 'admin' },
      { slug: 'family', childrenSkip: true, title: 'Family', description: 'People, and inviting their phones', icon: Users, access: 'everyone' },
      { slug: 'areas', childrenSkip: true, title: 'Areas of Homewick', description: 'Switch on the parts your family uses', icon: LayoutGrid, access: 'everyone' },
      { slug: 'household', childrenSkip: true, title: 'Household', description: 'Name, home location, time and units', icon: House, access: 'everyone' },
      { slug: 'categories', title: 'Event categories', description: 'Colours and icons for the calendar', icon: Tags, access: 'adult' },
      { slug: 'calendars', title: 'Calendars', description: 'Google sync, import and shared calendars', icon: CalendarDays, access: 'everyone' },
      { slug: 'bins', childrenSkip: true, title: 'Bin days', description: 'Which bins go out, and when', icon: Trash2, access: 'everyone' },
      { slug: 'school-holidays', childrenSkip: true, title: 'School holidays', description: 'Term dates and inset days', icon: GraduationCap, access: 'everyone' },
      { slug: 'discover', childrenSkip: true, title: 'Things to do', description: 'Interests and how far to look', icon: Compass, access: 'everyone' },
      { slug: 'memberships', childrenSkip: true, title: 'Memberships', description: 'Cards and passes for member offers', icon: IdCard, access: 'everyone' },
    ],
  },
  {
    title: 'Devices and services',
    sections: [
      { slug: 'display', title: 'Wall display', description: 'Pair a screen, choose what it shows', icon: Tv, access: 'admin' },
      { slug: 'devices', title: 'Trusted devices', description: 'Approve new devices, remove lost ones, and see who is signed in where', icon: MonitorSmartphone, access: 'admin' },
      { slug: 'feed-links', title: 'Private calendar links', description: 'See, replace or switch off the secret links calendar apps use', icon: Link2, access: 'admin' },
      { slug: 'ember-admin', title: 'Ember AI', description: 'AI providers, costs, safeguarding and who can use Ember', icon: Flame, access: 'admin' },
      { slug: 'integrations', title: 'Integrations', description: 'Event listings, AI and deal feeds', icon: PlugZap, access: 'admin' },
    ],
  },
  {
    title: 'Homewick',
    sections: [
      { slug: 'activity', title: 'Activity', description: 'Who changed what, and when', icon: History, access: 'adult' },
      { slug: 'recently-deleted', title: 'Recently deleted', description: 'Put back things deleted in the last few weeks', icon: ArchiveRestore, access: 'everyone' },
      { slug: 'storage', title: 'Storage', description: 'Space used by files and photos, and an optional limit', icon: HardDrive, access: 'admin' },
      { slug: 'backups', title: 'Backups', description: 'Nightly backups, and checking they can be restored', icon: DatabaseBackup, access: 'admin' },
      { slug: 'licence', title: 'Licence', description: 'Free, the Plus trial and Homewick Plus', icon: KeyRound, access: 'admin' },
      { slug: 'export', title: 'Export', description: 'Download everything your household has entered', icon: Download, access: 'admin' },
      { slug: 'help', title: 'Help and support', description: 'Guides for every part of Homewick, and a way to reach us', icon: LifeBuoy, access: 'everyone' },
      { slug: 'about', title: 'About Homewick', description: 'Version, phone install and backups (formerly Hearth)', icon: Info, access: 'everyone' },
    ],
  },
];

export const SECTIONS: SectionDef[] = SECTION_GROUPS.flatMap((g) => g.sections);

export function findSection(slug: string): SectionDef | undefined {
  return SECTIONS.find((s) => s.slug === slug);
}

/** Is the section in a child's Settings menu? Only what they can open and change. */
export function inChildMenu(section: SectionDef, who: { isAdmin: boolean; isAdult: boolean }): boolean {
  return canOpen(section, who) && !section.childrenSkip;
}

/** May someone with these rights open the section? */
export function canOpen(section: SectionDef, who: { isAdmin: boolean; isAdult: boolean }): boolean {
  if (section.access === 'admin') return who.isAdmin;
  if (section.access === 'adult') return who.isAdult;
  return true;
}
