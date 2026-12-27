/**
 * The areas of Homewick: one list that drives the sidebar, the phone's tab bar, the "More" sheet,
 * route guards and Settings → Areas of Homewick. An area switched off by the household, or one that
 * is for adults when a child is signed in, simply is not there.
 */
import { useCallback, useMemo, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Car, Compass, Gift, Home, Images, Lightbulb, ListChecks, PawPrint, PiggyBank, Pill, Plane, ReceiptText, Settings, Sparkles, SprayCan, UtensilsCrossed, Wrench, type LucideIcon } from 'lucide-react';
import type { MemberPrefs, ModuleKey } from '@homewick/shared';
import { api } from '../lib/api';
import { useAssistantStatus } from '../features/assistant/data';
import { useAuth } from '../lib/auth';
import { useSettings } from '../lib/hooks';
import { LoadingBlock } from '../ui';
import { NotAvailable } from './NotAvailable';

export type AreaGroup = 'everyday' | 'family' | 'home' | 'money' | 'hearth';

export interface Area {
  /** Route and identity. */
  to: string;
  label: string;
  /** One line for Settings and the menu. */
  description: string;
  /** What a child sees instead, where the area shows children less than it shows adults. */
  childDescription?: string;
  /** What a child's menu calls it, where that is clearer than the grown-ups' name for it. */
  childLabel?: string;
  icon: LucideIcon;
  group: AreaGroup;
  /** Set for areas the household can switch off; absent for the fixed ones (Today, Calendar, Ember, Settings). */
  module?: ModuleKey;
  /** Hidden from children (the server refuses them too). */
  adultOnly?: boolean;
  /** Never on a wall display, whatever it is set to show (the server refuses it too). */
  neverOnDisplay?: boolean;
  end?: boolean;
}

export const AREA_GROUPS: { id: AreaGroup; title: string }[] = [
  { id: 'everyday', title: 'Every day' },
  { id: 'family', title: 'Family life' },
  { id: 'home', title: 'Home and car' },
  { id: 'money', title: 'Money' },
  { id: 'hearth', title: 'Homewick' },
];

export const AREAS: Area[] = [
  { to: '/', label: 'Today', description: 'Your day at a glance', icon: Home, group: 'everyday', end: true },
  { to: '/calendar', label: 'Calendar', description: 'The family calendar', icon: CalendarDays, group: 'everyday' },
  { to: '/lists', label: 'Lists', description: 'Shopping and to-do lists', icon: ListChecks, group: 'everyday', module: 'lists' },
  { to: '/chores', label: 'Chores', description: 'Who does what around the house', icon: SprayCan, group: 'everyday', module: 'chores' },
  { to: '/meals', label: 'Meals', description: 'Meal plans, recipes and the freezer', icon: UtensilsCrossed, group: 'everyday', module: 'meals' },
  { to: '/occasions', label: 'Occasions', description: 'Birthdays, presents and date nights', icon: Gift, group: 'family', module: 'occasions' },
  { to: '/trips', label: 'Trips', description: 'Holidays, bookings and packing lists', icon: Plane, group: 'family', module: 'trips' },
  { to: '/pets', label: 'Pets', description: 'Feeding, walks, vets and medication', icon: PawPrint, group: 'family', module: 'pets' },
  { to: '/medicines', label: 'Medicines', description: 'Who takes what, and when', icon: Pill, group: 'family', module: 'medicines', neverOnDisplay: true },
  { to: '/photos', label: 'Photos', description: 'Family albums', icon: Images, group: 'family', module: 'photos' },
  { to: '/discover', label: 'Discover', description: 'Things to do nearby', icon: Compass, group: 'family', module: 'discover' },
  // Not adults-only: children get one page here (who to ring in an emergency); the feature sends them
  // there and the server refuses everything else.
  { to: '/house', label: 'Our home', description: 'Appliances, upkeep and contacts', childDescription: 'Emergency contacts', childLabel: 'Emergency help', icon: Wrench, group: 'home', module: 'house' },
  { to: '/smarthome', label: 'Smart home', description: 'Heating, lights and energy', icon: Lightbulb, group: 'home', module: 'smarthome' },
  { to: '/vehicles', label: 'Vehicles', description: 'MOT, tax, finance and charging', icon: Car, group: 'home', module: 'vehicles', adultOnly: true },
  { to: '/money', label: 'Money', description: 'Budget, bills and savings', icon: PiggyBank, group: 'money', module: 'money', adultOnly: true },
  { to: '/renewals', label: 'Renewals', description: 'Insurance, contracts and energy deals', icon: ReceiptText, group: 'money', module: 'renewals', adultOnly: true },
  { to: '/assistant', label: 'Ember', description: 'Ask Ember', icon: Sparkles, group: 'hearth' },
  { to: '/settings', label: 'Settings', description: 'Settings', icon: Settings, group: 'hearth' },
];

/** The areas a household can switch off, in menu order. */
export const SWITCHABLE_AREAS: (Area & { module: ModuleKey })[] = AREAS.filter((a): a is Area & { module: ModuleKey } => Boolean(a.module));

/** The ones a wall display may ever show. The server refuses it the rest, whatever it is set to show. */
export const DISPLAY_AREAS = SWITCHABLE_AREAS.filter((a) => !a.adultOnly && !a.neverOnDisplay);

export const DEFAULT_PREFS: MemberPrefs = { favourites: ['lists', 'chores'], todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {}, appearance: { palette: null, scheme: null } };

/** This member's layout choices (favourites, Today cards). Defaults until loaded. */
export function useMemberPrefs(): MemberPrefs {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['settings', 'prefs', me?.id ?? null], queryFn: () => api.get<MemberPrefs>('/api/me/prefs'), staleTime: 5 * 60_000, enabled: Boolean(me) });
  return q.data ?? DEFAULT_PREFS;
}

/** Counts prefs changes on this device, so only the answer to the latest one replaces what is on screen. */
let prefsSeq = 0;

/**
 * Change this member's layout choices. The change shows straight away (a card dragged into place stays there);
 * changes are sent one at a time, in order, so quick key presses or drags never arrive out of order, and only
 * the server's answer to the latest change replaces the screen's copy.
 */
export function useUpdateMemberPrefs() {
  const qc = useQueryClient();
  const { me } = useAuth();
  const key = useMemo(() => ['settings', 'prefs', me?.id ?? null], [me?.id]);
  const m = useMutation({
    scope: { id: 'member-prefs' },
    mutationFn: (v: { patch: Partial<MemberPrefs>; seq: number }) => api.put<MemberPrefs>('/api/me/prefs', v.patch),
    onSuccess: (data, v) => {
      if (v.seq === prefsSeq) qc.setQueryData(key, data);
    },
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  const { mutate: send } = m;
  const mutate = useCallback(
    (patch: Partial<MemberPrefs>, options?: { onSuccess?: () => void; onError?: (err: Error) => void }) => {
      qc.setQueryData<MemberPrefs>(key, (old) => ({ ...DEFAULT_PREFS, ...old, ...patch }));
      send({ patch, seq: ++prefsSeq }, { onSuccess: () => options?.onSuccess?.(), onError: (err) => options?.onError?.(err) });
    },
    [qc, key, send],
  );
  return { mutate, isPending: m.isPending };
}

/** Smart home is Home Assistant: where that is not offered, there is no such area. */
export const useSmartHomeOffered = (): boolean => useSettings()?.integrationStatus?.homeAssistant !== false;

/** The areas this household does not have: switched off, or not possible here. */
export function useDisabledModules(): ModuleKey[] {
  const disabled = useSettings()?.disabledModules;
  const smartHome = useSmartHomeOffered();
  return useMemo(() => (smartHome ? (disabled ?? []) : [...(disabled ?? []).filter((m) => m !== 'smarthome'), 'smarthome']), [disabled, smartHome]);
}

/** Is this area switched on for the household? True while settings are still loading. */
export function useModuleEnabled(): (module: ModuleKey) => boolean {
  const disabled = useDisabledModules();
  return useMemo(() => {
    const off = new Set(disabled);
    return (module: ModuleKey) => !off.has(module);
  }, [disabled]);
}

/** The switchable area a path in the app belongs to ("/photos/abc" is photos), or null for everywhere else. */
export function moduleOfPath(path: string): ModuleKey | null {
  const first = path.split(/[?#]/)[0]!.split('/')[1] ?? '';
  return SWITCHABLE_AREAS.find((a) => a.to === `/${first}`)?.module ?? null;
}

export interface VisibleAreas {
  /** Everything this person can open, in menu order. */
  all: Area[];
  /** The same, grouped for the sidebar and the More sheet (empty groups dropped). */
  groups: { id: AreaGroup; title: string; areas: Area[] }[];
  /** The phone's tab bar: Today, Calendar and the first two favourites. */
  tabs: Area[];
  /** Everything not in the tab bar, grouped, for the More sheet. */
  moreGroups: { id: AreaGroup; title: string; areas: Area[] }[];
  /** This person's favourites that are available. */
  favourites: Area[];
}

/** The area as this person's menu shows it: a child sees the child's name for it where there is one. */
export function forPerson(area: Area, isAdult: boolean, isDisplay: boolean): Area {
  return area.childLabel && !isAdult && !isDisplay ? { ...area, label: area.childLabel } : area;
}

export function useAreas(): VisibleAreas {
  const { isAdult, me, isDisplay } = useAuth();
  const enabled = useModuleEnabled();
  const prefs = useMemberPrefs();
  // Ember leaves the menu while it is off for this person (household switch, or a child not yet approved).
  const emberOff = useAssistantStatus(Boolean(me) && !isDisplay).data?.available === false;
  return useMemo(() => {
    // A child (not a grown-up, not the wall display) opens only the emergency page in Our home, so the menu says so.
    const all = AREAS.map((a) => forPerson(a, isAdult, isDisplay)).filter((a) => (!a.module || enabled(a.module)) && (!a.adultOnly || isAdult) && !(a.neverOnDisplay && isDisplay) && !(emberOff && a.to === '/assistant'));
    const byModule = new Map(all.filter((a) => a.module).map((a) => [a.module as ModuleKey, a]));
    const favourites = prefs.favourites.map((k) => byModule.get(k)).filter((a): a is Area => Boolean(a));
    const fixed = all.filter((a) => a.to === '/' || a.to === '/calendar');
    const tabs = [...fixed, ...favourites.slice(0, 2)];
    const group = (list: Area[]) => AREA_GROUPS.map((g) => ({ ...g, areas: list.filter((a) => a.group === g.id) })).filter((g) => g.areas.length);
    return { all, groups: group(all), tabs, moreGroups: group(all.filter((a) => !tabs.includes(a))), favourites };
  }, [enabled, isAdult, isDisplay, prefs.favourites, emberOff]);
}

/**
 * Wraps a route: when the area is switched off, or is for adults and they are not one, a direct link shows
 * a friendly "This isn't available to you" page (with a way home) and nothing of the area is loaded.
 */
export function AreaGate({ module, children }: { module: ModuleKey; children: ReactNode }) {
  const { isAdult, isDisplay } = useAuth();
  const settings = useSettings();
  const disabled = useDisabledModules();
  const area = SWITCHABLE_AREAS.find((a) => a.module === module);
  if (!settings) return <LoadingBlock />;
  if (disabled.includes(module)) return <NotAvailable reason={settings.disabledModules.includes(module) ? 'off' : 'not-here'} what={area?.label} />;
  if (area?.adultOnly && !isAdult) return <NotAvailable reason="restricted" what={area.label} />;
  if (area?.neverOnDisplay && isDisplay) return <NotAvailable reason="restricted" what={area.label} />;
  return <>{children}</>;
}
