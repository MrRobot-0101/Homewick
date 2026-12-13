import { widgetSizes, widgetsFor, WIDGETS, type MemberPrefs, type ModuleKey, type WidgetDef, type WidgetSize, type WidgetViewer } from '@homewick/shared';

/**
 * A card on the Today page: a widget (`@homewick/shared` widgets.ts) as Today shows it. Each member can hide
 * cards, change their order and size them (Settings → Shortcuts and Today).
 */
export interface TodayCardDef {
  /** The card id stored in member prefs. Never rename one. */
  id: string;
  label: string;
  description: string;
  /** Which column it has always sat in on a wide screen (its default size). On a phone, main cards come first. */
  column: 'main' | 'side';
  /** The area it belongs to: the card goes when that area is switched off. */
  module?: ModuleKey;
  /** Only for adults. */
  adultOnly?: boolean;
  /** Off until a person switches it on (Settings → Shortcuts and Today). Keeps Today short as areas are added. */
  optIn?: boolean;
  defaultSize: WidgetSize;
  sizes: WidgetSize[];
  widget: WidgetDef;
}

/** Where a size puts a card on a wide screen: the narrow column, the wide column, or across both. */
export type TodayPlace = 'side' | 'main' | 'full';
export const placeOf = (size: WidgetSize): TodayPlace => (size === 'small' ? 'side' : size === 'medium' ? 'main' : 'full');

const toCard = (w: WidgetDef): TodayCardDef => {
  const t = w.today!;
  return {
    id: t.card,
    label: t.label,
    description: t.description,
    column: t.defaultSize === 'small' ? 'side' : 'main',
    module: w.module ?? undefined,
    adultOnly: w.adultOnly || undefined,
    optIn: t.optIn,
    defaultSize: t.defaultSize,
    sizes: widgetSizes(w, 'today'),
    widget: w,
  };
};

/** Default order. Ids are stored in each member's preferences, so never rename one. */
export const TODAY_CARDS: TodayCardDef[] = WIDGETS.filter((w) => w.today).map(toCard);

/** The cards this person may have: switched-off areas and (for children) adults-only cards left out. */
export function availableCards(viewer: WidgetViewer): TodayCardDef[] {
  const ok = new Set(widgetsFor('today', viewer).map((w) => w.id));
  return TODAY_CARDS.filter((c) => ok.has(c.widget.id));
}

type LayoutPrefs = Pick<MemberPrefs, 'todayHidden' | 'todayShown' | 'todayOrder'> & Partial<Pick<MemberPrefs, 'todaySizes'>>;

/** Is this card on for this person? Opt-in cards are off until switched on; the rest are on until hidden. */
export function cardShown(def: TodayCardDef, prefs: LayoutPrefs): boolean {
  return def.optIn ? prefs.todayShown.includes(def.id) : !prefs.todayHidden.includes(def.id);
}

/** The size this person chose for a card, or its default. */
export function cardSize(def: TodayCardDef, prefs: LayoutPrefs): WidgetSize {
  const chosen = prefs.todaySizes?.[def.id];
  return chosen && def.sizes.includes(chosen) ? chosen : def.defaultSize;
}

/** The cards a person can have, in their order, with the ones that are off removed (or kept, for the settings page). */
export function arrangeCards(defs: TodayCardDef[], prefs: LayoutPrefs, keepHidden = false): TodayCardDef[] {
  const rank = new Map(prefs.todayOrder.map((id, i) => [id, i]));
  return defs
    .map((def, i) => ({ def, key: rank.has(def.id) ? rank.get(def.id)! : prefs.todayOrder.length + i }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.def)
    .filter((def) => keepHidden || cardShown(def, prefs));
}

/** Everything back as it came: every card at its usual size and place, opt-in cards off. */
export const RESET_TODAY: Pick<MemberPrefs, 'todayHidden' | 'todayShown' | 'todayOrder' | 'todaySizes'> = { todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {} };

/** Has this person changed anything about their Today cards? */
export const todayCustomised = (prefs: LayoutPrefs): boolean =>
  prefs.todayHidden.length > 0 || prefs.todayShown.length > 0 || prefs.todayOrder.length > 0 || Object.keys(prefs.todaySizes ?? {}).length > 0;
