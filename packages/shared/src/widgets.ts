/**
 * Widgets: the one contract for the small summaries every area offers to Today and the wall display.
 *
 * A widget is defined once, here, and says which surfaces it can appear on. Today stores the widget's
 * `today.card` id in each member's preferences and the wall display stores its `display.panel` name in
 * its layouts; both ids are kept from before widgets existed, so never rename one.
 *
 * The rules every surface follows (enforced on the server, mirrored in the web app):
 *   - a widget whose `module` is switched off disappears (its data route answers 404 anyway);
 *   - an `adultOnly` widget never appears for children or on a wall display (its route refuses them);
 *   - a wall display only shows widgets of areas it may use (`DisplayDeviceConfig.areas`).
 *
 * Saved wall layouts:
 *   GET    /api/display/layouts        (members)  → DisplayLayout[]
 *   POST   /api/display/layouts        (admin)    DisplayLayoutInput → DisplayLayout
 *   PATCH  /api/display/layouts/:id    (admin)    Partial<DisplayLayoutInput> → DisplayLayout
 *   DELETE /api/display/layouts/:id    (admin)    → { ok: true }  (displays using it go back to the household default)
 * The household default layout is not a row: it is `settings.display.panels` (+ `panelSizes`), as before.
 */
import type { DisplayPanel, ID, IsoDate, IsoDateTime, ModuleKey, SchoolHoliday } from './index.js';

/** How much room a widget takes. Today: small = the narrow column, medium = the wide column, large = the full width. */
export type WidgetSize = 'small' | 'medium' | 'large';
export const WIDGET_SIZES: readonly WidgetSize[] = ['small', 'medium', 'large'];
export const isWidgetSize = (v: unknown): v is WidgetSize => typeof v === 'string' && (WIDGET_SIZES as readonly string[]).includes(v);

export type WidgetSurface = 'today' | 'display';

export interface WidgetDef {
  /** Stable widget id. */
  id: string;
  /** The switchable area that owns it; null for the parts that are always on (calendar, weather, bins…). */
  module: ModuleKey | null;
  /** Only for grown-ups: never shown to children, never on a wall display. */
  adultOnly: boolean;
  /** Sizes it can be shown at (each surface may narrow these). */
  sizes: WidgetSize[];
  /** The summary route its data comes from (GET). The route itself enforces who may see what. */
  dataRoute: string;
  /** On the Today page. */
  today?: {
    /** Id stored in `MemberPrefs` (todayHidden, todayShown, todayOrder, todaySizes). */
    card: string;
    label: string;
    description: string;
    /** Size when the person has not chosen one: the column it has always sat in. */
    defaultSize: WidgetSize;
    sizes?: WidgetSize[];
    /** Off until a person switches it on. */
    optIn?: boolean;
    /** When Today reads a different route from the wall display. */
    dataRoute?: string;
  };
  /** On the wall display. Never set for an adults-only widget. */
  display?: {
    panel: DisplayPanel;
    label: string;
    description: string;
    /** Fixed-height strips (clock, weather, bins…) come in one size. */
    sizes?: WidgetSize[];
    dataRoute?: string;
  };
}

const ALL: WidgetSize[] = ['small', 'medium', 'large'];
const STRIP: WidgetSize[] = ['medium'];

/** Every widget, in Today's default order. */
export const WIDGETS: readonly WidgetDef[] = [
  {
    id: 'briefing',
    module: null,
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/assistant/briefing',
    today: { card: 'briefing', label: 'Ember’s briefing', description: 'A short summary of the day from Ember', defaultSize: 'medium' },
  },
  {
    id: 'clock',
    module: null,
    adultOnly: false,
    sizes: STRIP,
    dataRoute: '/api/holidays',
    display: { panel: 'clock', label: 'Clock and date', description: 'The time, big enough to read across the room' },
  },
  {
    id: 'weather',
    module: null,
    adultOnly: false,
    sizes: STRIP,
    dataRoute: '/api/weather',
    display: { panel: 'weather', label: 'Weather', description: 'Now, later today and the days ahead' },
  },
  {
    id: 'agenda',
    module: null,
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/events',
    today: { card: 'agenda', label: 'Today’s plans', description: 'What is on the calendar today and tomorrow', defaultSize: 'medium' },
    display: { panel: 'today', label: "Today's plans", description: "Everyone's events for today" },
  },
  {
    id: 'dinner',
    module: 'meals',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/meals/today',
    today: { card: 'dinner', label: 'Dinner tonight', description: 'Tonight’s meal, who is cooking, what to take out of the freezer and food to use up', defaultSize: 'medium' },
    display: { panel: 'dinner', label: 'Dinner tonight', description: 'Tonight’s meal, who is cooking, what to take out of the freezer and food to use up soon', sizes: STRIP },
  },
  {
    id: 'chores',
    module: 'chores',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/chores/schedule',
    today: { card: 'chores', label: 'My chores', description: 'Your jobs for today', defaultSize: 'medium' },
    display: { panel: 'chores', label: 'Chores', description: "Today's jobs, to tick off on a touch screen" },
  },
  {
    id: 'pets',
    module: 'pets',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/pets/today',
    today: { card: 'pets', label: 'Pets', description: 'Today’s feeding, walks and medicine, to tick off as they are done', defaultSize: 'medium' },
    display: { panel: 'pets', label: 'Pets', description: 'Who has been fed and walked today, to tick off on a touch screen' },
  },
  {
    id: 'coming-up',
    module: null,
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/agenda',
    today: { card: 'coming-up', label: 'Coming up', description: 'Birthdays, appointments, renewals and deadlines from every part of Homewick', defaultSize: 'medium' },
    display: { panel: 'upcoming', label: 'Coming up', description: 'The next few days: the calendar, plus birthdays, vet visits and other dates from around Homewick' },
  },
  {
    id: 'bins',
    module: null,
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/bins/upcoming',
    today: { card: 'bins', label: 'Bins', description: 'Which bins go out next', defaultSize: 'small' },
    display: { panel: 'bins', label: 'Bin day', description: 'Which bins go out next', sizes: STRIP },
  },
  {
    id: 'trip',
    module: 'trips',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/trips/next',
    today: { card: 'trip', label: 'Next trip', description: 'A countdown to the next holiday, and the day’s plan while you are away', defaultSize: 'small' },
  },
  {
    id: 'smarthome',
    module: 'smarthome',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/smarthome/summary',
    today: { card: 'smarthome', label: 'At home', description: 'Who is home, the heating, anything left open and when the washing has finished', defaultSize: 'small' },
    display: { panel: 'home', label: 'At home', description: 'Who is in, the heating, anything left open and when the washing has finished', sizes: STRIP },
  },
  {
    id: 'renewals',
    module: 'renewals',
    adultOnly: true,
    sizes: ALL,
    dataRoute: '/api/renewals',
    today: { card: 'renewals', label: 'Renewals', description: 'Insurance and contracts due soon', defaultSize: 'small' },
  },
  {
    id: 'money',
    module: 'money',
    adultOnly: true,
    sizes: ALL,
    dataRoute: '/api/money/summary',
    today: { card: 'money', label: 'Money', description: 'What is left to spend this month and the next few payments', defaultSize: 'small', optIn: true },
  },
  {
    id: 'car',
    module: 'vehicles',
    adultOnly: true,
    sizes: ALL,
    dataRoute: '/api/vehicles/summary',
    today: { card: 'car', label: 'Car', description: 'Battery, the cheapest time to charge tonight and the next MOT, tax or insurance date', defaultSize: 'small', optIn: true },
  },
  {
    id: 'house',
    module: 'house',
    adultOnly: true,
    sizes: ALL,
    dataRoute: '/api/house/summary',
    today: { card: 'house', label: 'Around the house', description: 'Overdue maintenance, a mortgage fix ending and meter readings due', defaultSize: 'small', optIn: true },
  },
  {
    id: 'lists',
    module: 'lists',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/lists',
    today: { card: 'shopping', label: 'Shopping list', description: 'Add to the shopping list quickly', defaultSize: 'small' },
    display: { panel: 'lists', label: 'Lists', description: 'The lists you pin below, such as the shopping list' },
  },
  {
    id: 'locations',
    module: null,
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/location/family',
    today: { card: 'locations', label: 'Where everyone is', description: 'Family members who share their location', defaultSize: 'small' },
  },
  {
    id: 'photos',
    module: 'photos',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/photos/slideshow',
    today: { card: 'photo', label: 'Photo memory', description: 'A photo from this time in past years', defaultSize: 'small', dataRoute: '/api/photos/memories' },
    display: { panel: 'photos', label: 'Photo slideshow', description: 'Favourite family photos, one after another' },
  },
  {
    id: 'ideas',
    module: 'discover',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/discover/suggestions',
    today: { card: 'ideas', label: 'Ideas', description: 'Something to do this week', defaultSize: 'small' },
    display: { panel: 'suggestions', label: 'Ideas', description: 'Things to do, picked for the weather and your free days' },
  },
  {
    // Health information: Today only, for the doses this person may see. Never a wall-display panel.
    id: 'medicines',
    module: 'medicines',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/medicines/today',
    today: { card: 'medicines', label: 'Medicines due', description: 'Doses due today for you and the people you look after, to log with one tap', defaultSize: 'medium', optIn: true },
  },
  {
    id: 'nearby',
    module: 'discover',
    adultOnly: false,
    sizes: ALL,
    dataRoute: '/api/discover/events',
    display: { panel: 'nearby', label: "What's on nearby", description: 'Shows and events near home' },
  },
];

/** The sizes a widget offers on one surface. */
export function widgetSizes(def: WidgetDef, surface: WidgetSurface): WidgetSize[] {
  const own = surface === 'today' ? def.today?.sizes : def.display?.sizes;
  return (own ?? def.sizes).filter((s) => def.sizes.includes(s));
}

/** The route a widget reads on one surface. */
export function widgetRoute(def: WidgetDef, surface: WidgetSurface): string {
  return (surface === 'today' ? def.today?.dataRoute : def.display?.dataRoute) ?? def.dataRoute;
}

/** Who is looking, for deciding which widgets they may have. */
export interface WidgetViewer {
  role: 'admin' | 'adult' | 'child' | 'display';
  /** Areas switched off for the household (or, on a display, areas it may not use). */
  disabledModules: readonly ModuleKey[];
}

/** May this viewer have this widget on this surface? (Switched-off areas and adults-only widgets are left out.) */
export function widgetAllowed(def: WidgetDef, surface: WidgetSurface, viewer: WidgetViewer): boolean {
  if (surface === 'today' ? !def.today : !def.display) return false;
  if (def.module && viewer.disabledModules.includes(def.module)) return false;
  if (def.adultOnly && !(viewer.role === 'admin' || viewer.role === 'adult')) return false;
  // A wall display is never anyone in particular: nothing adults-only, whoever set it up.
  if (def.adultOnly && surface === 'display') return false;
  return true;
}

/** The widgets this viewer may have on a surface, in default order. */
export const widgetsFor = (surface: WidgetSurface, viewer: WidgetViewer): WidgetDef[] => WIDGETS.filter((w) => widgetAllowed(w, surface, viewer));

/** The Today widget behind a card id. */
export const widgetForCard = (card: string): WidgetDef | undefined => WIDGETS.find((w) => w.today?.card === card);

/** The wall-display widget behind a panel name. */
export const widgetForPanel = (panel: string): WidgetDef | undefined => WIDGETS.find((w) => w.display?.panel === panel);

/* ───────────────────────────── Wall display layouts ───────────────────────────── */

/** Every panel a wall display can show (from the widgets). Anything else stored or sent as a panel name is dropped. */
export const DISPLAY_PANELS: readonly DisplayPanel[] = WIDGETS.flatMap((w) => (w.display && !w.adultOnly ? [w.display.panel] : []));

/** The size a panel is shown at when nobody has chosen one (the size it always had). */
export const DEFAULT_PANEL_SIZE: WidgetSize = 'medium';

/** Chosen sizes, by panel. Panels not listed are medium. */
export type PanelSizes = Partial<Record<DisplayPanel, WidgetSize>>;

/** A saved wall layout ("Morning", "Evening", "Guests"). */
export interface DisplayLayout {
  id: ID;
  name: string;
  /** Panels top to bottom (portrait) or in reading order (landscape). */
  panels: DisplayPanel[];
  /** Sizes that differ from medium. */
  panelSizes: PanelSizes;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface DisplayLayoutInput {
  name: string;
  panels: DisplayPanel[];
  panelSizes?: PanelSizes;
}

/** Id that means "the household default layout" (Settings → Wall display) wherever a layout id is expected. */
export const HOUSEHOLD_LAYOUT_ID = 'household';

/**
 * Switch layout by time of day ("HH:mm", household time). From `from` up to (not including) `to`; a period may
 * run past midnight (22:00–06:00). The first matching entry wins; outside every entry the base layout shows.
 */
export interface DisplayScheduleEntry {
  from: string;
  to: string;
  /** A saved layout's id, or `HOUSEHOLD_LAYOUT_ID`. */
  layoutId: ID;
}

/**
 * The kinds of day a wall display can have its own layout for:
 * - `weekend`: every Saturday and Sunday.
 * - `holiday`: a weekday that is a bank holiday or in a school holiday the household entered.
 * - `school`: any other weekday, as far as the household's dates reach (see `dayKind`).
 */
export const DAY_KINDS = ['school', 'weekend', 'holiday'] as const;
export type DayKind = (typeof DAY_KINDS)[number];

/** A saved layout's id for each kind of day that has its own. A kind left out shows the household default. */
export type DayLayouts = Partial<Record<DayKind, ID>>;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** School holidays that are real date ranges (dates are stored as they were typed). */
const realHolidays = (list: readonly SchoolHoliday[] | undefined): SchoolHoliday[] =>
  (Array.isArray(list) ? list : []).filter((h) => h && ISO_DAY.test(h.start) && ISO_DAY.test(h.end) && h.start <= h.end);

/** Do the school holidays entered reach as far as `date`? After the last one on the list, nobody can say whether a weekday is a school day. */
export const schoolDatesReach = (date: IsoDate, schoolHolidays: readonly SchoolHoliday[] | undefined): boolean => realHolidays(schoolHolidays).some((h) => h.end >= date);

/**
 * What kind of day `date` is, or null when that is not known (the display then keeps its ordinary layout).
 * `bankHoliday`: whether it is one; null when the bank holiday dates for that day are not there.
 */
export function dayKind(date: IsoDate, schoolHolidays: readonly SchoolHoliday[] | undefined, bankHoliday: boolean | null): DayKind | null {
  if (!ISO_DAY.test(date)) return null;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return 'weekend';
  if (bankHoliday || realHolidays(schoolHolidays).some((h) => h.start <= date && date <= h.end)) return 'holiday';
  return bankHoliday === null || !schoolDatesReach(date, schoolHolidays) ? null : 'school';
}

/** What a wall display shows, resolved: panels already filtered for the areas it may use. */
export interface DisplayLayoutView {
  layoutId: ID;
  name: string;
  panels: DisplayPanel[];
  panelSizes: PanelSizes;
}

/** A display's whole plan: its base layout and any time-of-day changes. The display picks by its own clock. */
export interface DisplayLayoutPlan {
  base: DisplayLayoutView;
  schedule: (DisplayLayoutView & { from: string; to: string })[];
  /**
   * Layouts that take the base layout's place on certain dates (household dates, yesterday and the two weeks from
   * today, so a display that loses the server still changes at midnight). Missing: the same layout every day.
   */
  days?: (DisplayLayoutView & { dates: IsoDate[] })[];
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isHHmm = (v: unknown): v is string => typeof v === 'string' && HHMM.test(v);

/** Is "HH:mm" `now` inside [from, to)? Periods that cross midnight wrap. Equal ends mean never. */
export function inPeriod(now: string, from: string, to: string): boolean {
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/**
 * "HH:mm" at `ms` in the household's time zone: schedule times are household times, whatever zone the screen is
 * set to. An unknown or missing zone falls back to the screen's own clock.
 */
export function clockIn(ms: number, timeZone?: string): string {
  const d = new Date(ms);
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
      return `${get('hour')}:${get('minute')}`;
    } catch {
      // fall through
    }
  }
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The layout to show at "HH:mm" `now` on `date` (both household time): a time of day first, then the kind of day, then the base. */
export function activeLayout(plan: DisplayLayoutPlan, now: string, date?: IsoDate): DisplayLayoutView {
  return plan.schedule.find((s) => inPeriod(now, s.from, s.to)) ?? (date ? plan.days?.find((d) => d.dates.includes(date)) : undefined) ?? plan.base;
}

/** Every layout a plan can show. */
export const planLayouts = (plan: DisplayLayoutPlan): DisplayLayoutView[] => [plan.base, ...plan.schedule, ...(plan.days ?? [])];

/** Every panel a plan shows at some time of day, on any day. */
export const planPanels = (plan: DisplayLayoutPlan): DisplayPanel[] => [...new Set(planLayouts(plan).flatMap((v) => v.panels))];

/** Where a wall display is, as the admin answered when pairing it. It decides what the screen may read beyond its own panels. */
export type DisplayPlace = 'hallway' | 'kitchen' | 'private';
export const DISPLAY_PLACES: readonly DisplayPlace[] = ['hallway', 'kitchen', 'private'];
/** The answer already chosen when a new display is paired, and used when nobody was asked. */
export const DEFAULT_DISPLAY_PLACE: DisplayPlace = 'kitchen';

/** Areas a display may read in each place, whatever its panels. (Calendar, weather and bins are not switchable areas: every display has them.) */
const PLACE_AREAS: Record<Exclude<DisplayPlace, 'private'>, readonly ModuleKey[]> = {
  hallway: ['lists'],
  kitchen: ['lists', 'chores', 'meals', 'occasions', 'pets', 'photos'],
};

/**
 * The areas a display may read: the place's own, plus the area of every panel it shows, so no panel is ever left
 * out because of where the screen is. Null = every area (a private room).
 */
export function areasForPlace(place: DisplayPlace, panels: readonly DisplayPanel[]): ModuleKey[] | null {
  if (place === 'private') return null;
  return [...new Set([...PLACE_AREAS[place], ...panels.flatMap((p) => widgetForPanel(p)?.module ?? [])])];
}

/** Known panel sizes only, and only where the panel can be that size. Medium is left out (it is the default). */
export function cleanPanelSizes(value: unknown): PanelSizes {
  const out: PanelSizes = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [panel, size] of Object.entries(value as Record<string, unknown>)) {
    const def = widgetForPanel(panel);
    if (!def?.display || def.adultOnly || !isWidgetSize(size) || size === DEFAULT_PANEL_SIZE) continue;
    if (!widgetSizes(def, 'display').includes(size)) continue;
    out[panel as DisplayPanel] = size;
  }
  return out;
}

/** Known card sizes only, where the card offers that size. A card's default size is left out. */
export function cleanCardSizes(value: unknown): Record<string, WidgetSize> {
  const out: Record<string, WidgetSize> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [card, size] of Object.entries(value as Record<string, unknown>)) {
    const def = widgetForCard(card);
    if (!def?.today || !isWidgetSize(size) || size === def.today.defaultSize) continue;
    if (!widgetSizes(def, 'today').includes(size)) continue;
    out[card] = size;
  }
  return out;
}
