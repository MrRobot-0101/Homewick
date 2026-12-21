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
  UserPlus,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ModuleKey } from '@homewick/shared';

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
  /** The area this section is about: the section is left out of the menu, and shows "not available", while the household has that area switched off. */
  module?: ModuleKey;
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
      { slug: 'layout', title: 'Shortcuts and Today', description: 'Favourites and your Today page', icon: SlidersHorizontal, access: 'everyone' },
      { slug: 'notifications', title: 'Notifications', description: 'What you get told about', icon: Bell, access: 'everyone' },
      { slug: 'ember-knows', title: 'What Ember knows about me', description: 'Your interests, what was learned, and suggestions', icon: Sparkles, access: 'everyone' },
      { slug: 'location', title: 'Location', description: 'Location sharing and saved places', icon: MapPin, access: 'everyone' },
      { slug: 'ember', title: 'Ember', description: 'Briefings and nudges from Ember', icon: Flame, access: 'everyone' },
    ],
  },
  {
    title: 'Family and home',
    sections: [
      { slug: 'setup', title: 'Finish setting up', description: 'The remaining setup steps', icon: Sparkles, access: 'admin' },
      { slug: 'family', childrenSkip: true, title: 'Family', description: 'People, and inviting their phones', icon: Users, access: 'everyone' },
      { slug: 'areas', childrenSkip: true, title: 'Areas of Homewick', description: 'Switch on the parts your family uses', icon: LayoutGrid, access: 'everyone' },
      { slug: 'household', childrenSkip: true, title: 'Household', description: 'Name, home location, time and units', icon: House, access: 'everyone' },
      { slug: 'categories', title: 'Event categories', description: 'Colours and icons for the calendar', icon: Tags, access: 'adult' },
      { slug: 'guests', title: 'Guests', description: 'People who come along but aren’t in the household', icon: UserPlus, access: 'adult' },
      { slug: 'calendars', title: 'Calendars', description: 'Google sync, import and shared calendars', icon: CalendarDays, access: 'everyone' },
      { slug: 'bins', childrenSkip: true, title: 'Bin days', description: 'Which bins go out, and when', icon: Trash2, access: 'everyone' },
      { slug: 'school-holidays', childrenSkip: true, title: 'School holidays', description: 'Term dates and inset days', icon: GraduationCap, access: 'everyone' },
      { slug: 'discover', childrenSkip: true, module: 'discover', title: 'Things to do', description: 'Interests and how far to look', icon: Compass, access: 'everyone' },
      { slug: 'memberships', childrenSkip: true, module: 'discover', title: 'Memberships', description: 'Cards and passes for member offers', icon: IdCard, access: 'everyone' },
    ],
  },
  {
    title: 'Devices and services',
    sections: [
      { slug: 'display', title: 'Wall display', description: 'Pair a screen, choose what it shows', icon: Tv, access: 'admin' },
      { slug: 'devices', title: 'Trusted devices', description: 'Approve, remove and review devices', icon: MonitorSmartphone, access: 'admin' },
      { slug: 'feed-links', title: 'Private calendar links', description: 'Secret links for calendar apps', icon: Link2, access: 'admin' },
      { slug: 'ember-admin', title: 'Ember AI', description: 'Providers, costs, safeguarding and access', icon: Flame, access: 'admin' },
      { slug: 'integrations', title: 'Integrations', description: 'Event listings, AI and deal feeds', icon: PlugZap, access: 'admin' },
    ],
  },
  {
    title: 'Homewick',
    sections: [
      { slug: 'activity', title: 'Activity', description: 'Who changed what, and when', icon: History, access: 'adult' },
      { slug: 'recently-deleted', title: 'Recently deleted', description: 'Put back deleted things', icon: ArchiveRestore, access: 'everyone' },
      { slug: 'storage', title: 'Storage', description: 'Space used by files and photos', icon: HardDrive, access: 'admin' },
      { slug: 'backups', title: 'Backups', description: 'Nightly backups and restores', icon: DatabaseBackup, access: 'admin' },
      { slug: 'licence', title: 'Licence', description: 'Free, the Plus trial and Homewick Plus', icon: KeyRound, access: 'admin' },
      { slug: 'export', title: 'Export', description: 'Download your household’s data', icon: Download, access: 'admin' },
      { slug: 'help', title: 'Help and support', description: 'Guides and contact', icon: LifeBuoy, access: 'everyone' },
      { slug: 'about', title: 'About Homewick', description: 'Version, phone install and backups', icon: Info, access: 'everyone' },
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

/** Is the section on offer, given which areas are switched on? */
export function sectionOn(section: SectionDef, enabled: (module: ModuleKey) => boolean): boolean {
  return !section.module || enabled(section.module);
}
