/**
 * Meal planning and food — API contract.
 * Owned by the meals module: its request/response types live in this file only.
 *
 * Who may do what
 * - Everyone signed in (and wall displays, read-only) can see the plan, recipes and inventory.
 * - Adults change the plan, the recipe library, prices and the meal settings.
 * - Children can ask for a meal ("I'd like…"), mark their own favourites, edit their own food
 *   preferences and keep the inventory up to date (add, use, move).
 * - Children change their own dislikes and favourites; their allergies and diets are changed by an adult.
 * - Wall displays never see dietary preferences, allergy or diet warnings, whose favourite a recipe
 *   is, who asked for a meal, the weekly budget, or any price or cost (meal, recipe, shopping, price list).
 *
 * Allergy checking is a reading of words — recipe titles, ingredient names and preparation notes —
 * against a list of foods that usually contain each allergen. It cannot see inside a jar or packet,
 * so the app never says a meal is safe: it warns, says "not checked" when there was nothing to read,
 * and always asks people to check the label.
 *
 * Routes (all under /api/meals)
 *   GET    /settings                         → MealSettings            PUT /settings (adult, Partial<MealSettings>) → MealSettings
 *   GET    /preferences                      → MemberFoodPrefs[]       PUT /preferences/:memberId (self or adult, FoodPrefsInput) → MemberFoodPrefs
 *   GET    /recipes[?q=&tag=&favourite=1]    → RecipeSummary[]         POST /recipes (adult, RecipeInput) → Recipe
 *   GET    /recipes/:id                      → Recipe                  PATCH /recipes/:id (adult, Partial<RecipeInput>) → Recipe
 *   DELETE /recipes/:id (adult)              → { ok, removedMeals }   (its meals from today on come off the plan; earlier ones stay as history)
 *   POST   /recipes/:id/favourite            { favourite } → Recipe   (the caller's own favourite)
 *   POST   /recipes/:id/cooked               { date? } → Recipe       (records that it was cooked)
 *   POST   /recipes/:id/labels-checked (adult) { checked } → Recipe   (an adult checked the packet labels; cleared when the ingredients change)
 *   POST   /recipes/flags                    RecipeFlagsInput → RecipeFlags   (the editor's preview; the saved recipe gives the same answer)
 *   POST   /recipes/import                   (adult) { url } → RecipeImportResult   (nothing is saved — the person checks it first)
 *   POST   /recipes/parse-ingredients        { lines: string[] } → RecipeIngredient[]
 *   GET    /starter-recipes                  → StarterRecipe[]         POST /starter-recipes/add (adult) { keys?: string[] } → Recipe[]
 *   GET    /suitability                      → Record<recipe id, DietWarning[]>   (recipes that do not suit someone; {} for displays)
 *   GET    /suggestions                      → MealSuggestions         (favourites not had in a while, recipes that use up food)
 *   GET    /plan?from&to                     → PlannedMeal[]           PUT /plan (adult, PlannedMealInput) → PlannedMeal  (one meal per day and slot)
 *   PATCH  /plan/:id (adult)                 → PlannedMeal             DELETE /plan/:id (adult)
 *   POST   /plan/move (adult)                MoveMealInput → PlannedMeal[]   (swaps when the target is taken)
 *   POST   /plan/copy-week (adult)           CopyWeekInput → { copied: number }
 *   POST   /plan/clear (adult)               { from, to } → { removed: number }
 *   POST   /plan/apply (adult)               ApplyPlanInput → ApplyPlanResult
 *   POST   /plan/propose (adult)             ProposePlanInput → PlanProposal   (the built-in "Plan my week"; nothing is saved)
 *   GET    /week?weekStart=                  → MealWeek                (the plan plus cost against the budget)
 *   GET    /planning-context?weekStart=      (adult) → PlanningContext
 *   GET    /requests                         → MealRequest[]           POST /requests (MealRequestInput) → MealRequest
 *   DELETE /requests/:id (own or adult)      POST /requests/:id/plan (adult) { date, slot } → PlannedMeal
 *   POST   /requests/:id/decline (adult)     { message? } → { ok }   (the asker is told, kindly; the plan is not touched)
 *   POST   /notices/:id/dismiss (adult)      → { ok }                 (notices are in MealWeek.notices)
 *   GET    /inventory[?place=]               → InventoryItem[]         POST /inventory (InventoryInput) → InventoryItem
 *   PATCH  /inventory/:id                    → InventoryItem           DELETE /inventory/:id
 *   POST   /inventory/:id/use                { amount? } → { item: InventoryItem | null }   (no amount = all of it)
 *   POST   /inventory/:id/move               { place, spot? } → InventoryItem
 *   GET    /inventory/suggest-date?name=&place=  → StorageSuggestion | null
 *   GET    /use-it-up                        → UseItUp
 *   GET    /shopping?from&to                 → ShoppingPlan
 *   GET    /shopping?shop=this|next          → ShoppingPlan for a shop on the shopping day (`shop` says which); 400 with no shopping day set
 *   POST   /shopping/add                     ShoppingAddInput → ShoppingAddResult   (not wall displays; skips what is already on the list and not ticked off)
 *   GET    /prices                           → PriceEntry[]            PUT /prices (adult, PriceInput) → PriceEntry   DELETE /prices/:key (adult)
 *   GET    /today                            → MealsToday
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';

/* ───────────────────────────── Food rules ───────────────────────────── */

export type MealSlot = 'breakfast' | 'lunch' | 'dinner';

/** The 14 allergens UK food labels must declare. */
export type Allergen =
  | 'celery'
  | 'gluten'
  | 'crustaceans'
  | 'egg'
  | 'fish'
  | 'lupin'
  | 'milk'
  | 'molluscs'
  | 'mustard'
  | 'peanuts'
  | 'sesame'
  | 'soya'
  | 'sulphites'
  | 'nuts';

/** What a recipe contains that matters for an allergy or a diet. */
export type FoodFlag = Allergen | 'meat' | 'pork' | 'alcohol' | 'honey';

export type Diet = 'vegetarian' | 'vegan' | 'pescatarian' | 'halal' | 'kosher' | 'gluten-free' | 'dairy-free';

/** One person's food rules and likes. Everyone has one (empty until filled in). */
export interface MemberFoodPrefs {
  memberId: ID;
  /** Empty = eats anything. */
  diets: Diet[];
  /** Flagged loudly everywhere; the built-in planner leaves out recipes that contain them or that it could not check. */
  allergies: Allergen[];
  /** Other things they must not eat, as plain words matched against ingredients ("kiwi", "strawberries"). Also a hard rule. */
  otherAllergies: string[];
  /** Things they would rather not have ("mushrooms"). The planner avoids them when it can. */
  dislikes: string[];
  /** Recipes this person has marked as a favourite. */
  favouriteRecipeIds: ID[];
  notes: string;
  updatedAt: IsoDateTime | null;
}
export type FoodPrefsInput = Partial<Pick<MemberFoodPrefs, 'diets' | 'allergies' | 'otherAllergies' | 'dislikes' | 'favouriteRecipeIds' | 'notes'>>;

/**
 * How much is known about what is in a recipe or meal, for allergies. Never "safe":
 * - `verified`: an adult checked the packet labels (and the ingredients have not changed since);
 * - `listed`: Homewick read the ingredient list, but nobody has checked the labels;
 * - `unknown`: there was nothing to read (no ingredients, or only the meal's name).
 * A known allergen match is a separate, louder thing: a DietWarning of kind `allergy`.
 */
export type AllergyInfo = 'verified' | 'listed' | 'unknown';

/** Why a meal does not suit someone who is eating it. */
export interface DietWarning {
  memberId: ID;
  memberName: string;
  /**
   * `allergy` is the loud one; `unchecked` = Homewick could not read what is in the meal (no
   * ingredients, or a free-text meal) and someone eating has an allergy; `diet` breaks a diet;
   * `dislike` is only a nudge.
   */
  kind: 'allergy' | 'unchecked' | 'diet' | 'dislike';
  /** Ready to show: "Contains nuts — Sam is allergic". */
  message: string;
}

/* ───────────────────────────── Settings ───────────────────────────── */

export interface MealSettings {
  /** Which meals the family plans. Dinner is always planned. */
  slots: MealSlot[];
  /** Pounds a week for food; null = no budget set. Always null for children and wall displays. */
  weeklyBudget: number | null;
  /** How many a meal is for when nothing else is said; null = everyone in the family. */
  defaultServings: number | null;
  /** Morning nudge to take tonight's food out of the freezer. */
  defrostNudge: boolean;
  /** "HH:mm" local. */
  defrostTime: string;
  /** Afternoon "tonight is…" reminder to whoever is cooking. */
  tonightReminder: boolean;
  /** "HH:mm" local. */
  tonightReminderTime: string;
  /** The list that shopping goes to by default; null = the first shopping list. */
  shoppingListId: ID | null;
  /**
   * The day of the week the family does the big shop, 0 = Sunday … 6 = Saturday; null = no set day.
   * With a day set, the Shopping page covers the meals from one shopping day up to the day before the next.
   */
  shoppingDay: number | null;
}

/* ───────────────────────────── Recipes ───────────────────────────── */

export type ShopSection = 'produce' | 'meat' | 'dairy' | 'bakery' | 'tins' | 'cupboard' | 'frozen' | 'drinks' | 'household' | 'other';

export interface RecipeIngredient {
  /** Null = "some" (salt, a drizzle of oil). */
  quantity: number | null;
  /** "g", "kg", "ml", "l", "tsp", "tbsp", "tin", "clove"… Empty = a count ("2 onions"). */
  unit: string;
  name: string;
  /** Preparation or extra detail: "finely chopped". */
  note: string;
  section: ShopSection;
  optional: boolean;
}

export interface RecipeCost {
  /** Pounds for the whole recipe at its own servings; null when nothing is known. */
  total: number | null;
  perServing: number | null;
  /** `manual` = the family typed a figure; `prices` = added up from ingredient prices. */
  source: 'manual' | 'prices' | 'none';
  /** True when any built-in rough price was used. */
  rough: boolean;
  /** Ingredients with no price (left out of the total). */
  missing: string[];
}

export interface RecipeSummary {
  id: ID;
  title: string;
  description: string;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  /** Prep + cook, when either is known. */
  totalMinutes: number | null;
  tags: string[];
  /** 1–5, or null. */
  rating: number | null;
  /** A family favourite. */
  favourite: boolean;
  /** Members who marked it as their own favourite. Always empty for wall displays. */
  favouriteOf: ID[];
  timesCooked: number;
  lastCooked: IsoDate | null;
  /** Detected from the title, ingredient names and notes, plus the family's additions, minus what they said it does not contain. */
  contains: FoodFlag[];
  /**
   * False when there was nothing real to read (no ingredients, or only vague ones like "sauce"):
   * it is "not checked" for allergies, and the planner keeps it away from anyone with an allergy.
   */
  checked: boolean;
  /** Shop-made foods it uses ("pesto", "stock cube"): what is in them depends on the brand — check the label. */
  checkLabel: string[];
  cost: RecipeCost;
  ingredientCount: number;
  /** What is known about its ingredients, for allergies (see AllergyInfo). */
  allergyInfo?: AllergyInfo;
  /** When an adult last checked the packet labels, and who. Null = not checked (or the ingredients changed since). */
  labelsChecked?: { on: IsoDate; by: ID | null } | null;
}

export interface Recipe extends RecipeSummary {
  ingredients: RecipeIngredient[];
  steps: string[];
  sourceUrl: string;
  /** The family's own figure for the whole recipe, when they entered one. */
  estimatedCost: number | null;
  /** What Homewick read from the title, ingredients and notes, before the family's corrections. */
  detected: FoodFlag[];
  /** Added by hand ("it does contain mustard"). Kept on every later save. */
  containsAdded: FoodFlag[];
  /** Taken off by hand ("it does not contain egg — we use egg-free mayonnaise"). Kept on every later save. */
  containsRemoved: FoodFlag[];
  /** True when there are no hand corrections. */
  containsAuto: boolean;
  /** Set when it came from the starter set. */
  starterKey: string | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface RecipeInput {
  title: string;
  description?: string;
  servings?: number;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  ingredients?: (Partial<RecipeIngredient> & { name: string })[];
  steps?: string[];
  tags?: string[];
  sourceUrl?: string;
  rating?: number | null;
  favourite?: boolean;
  estimatedCost?: number | null;
  /** Hand corrections on top of what Homewick reads; the result is detected ∪ added − removed, worked out again on every save. */
  containsAdded?: FoodFlag[];
  containsRemoved?: FoodFlag[];
  /**
   * Older form: the whole set as the person wants it. Stored as corrections against what is detected
   * now (so ingredients added later are still checked); null = no corrections.
   */
  contains?: FoodFlag[] | null;
}

/** POST /recipes/flags — what a recipe being edited contains. */
export interface RecipeFlagsInput {
  title?: string;
  /** Ingredient names, or names with their preparation notes. */
  ingredients: (string | { name: string; note?: string })[];
  containsAdded?: FoodFlag[];
  containsRemoved?: FoodFlag[];
}
export interface RecipeFlags {
  /** What it will be saved as: detected ∪ added − removed. */
  contains: FoodFlag[];
  detected: FoodFlag[];
  checked: boolean;
  checkLabel: string[];
}

/** POST /recipes/import: a recipe read from a web page, for the person to check and save. */
export interface RecipeImportResult {
  recipe: RecipeInput;
  /** Things the person should look at: "Could not read a quantity for 3 ingredients". */
  notes: string[];
}

export interface StarterRecipe {
  key: string;
  title: string;
  description: string;
  tags: string[];
  totalMinutes: number;
  servings: number;
  /** Already in the family's library. */
  added: boolean;
}

/* ───────────────────────────── The plan ───────────────────────────── */

export interface PlannedMeal {
  id: ID;
  date: IsoDate;
  slot: MealSlot;
  /** Null for free text ("Takeaway", "Leftovers", "Out at Gran's"). */
  recipeId: ID | null;
  /** The recipe's title, or the free text. */
  title: string;
  recipe: RecipeSummary | null;
  /** For a leftovers night: the recipe it is leftovers of, so it is checked like that recipe. */
  leftoverOf: ID | null;
  /** Shop-made foods in it (check the label); empty for free text, where nothing is known. */
  checkLabel: string[];
  /** How many it is for. */
  servings: number;
  /** Who is eating; empty = everyone. */
  eaterIds: ID[];
  cookId: ID | null;
  note: string;
  /** A figure typed in for this meal (a takeaway); null = use the recipe's cost. */
  cost: number | null;
  /** Estimated pounds for this meal at its servings; null when unknown, and always null for wall displays (as is `cost`). */
  estimatedCost: number | null;
  /** Allergy, diet and dislike clashes for the people eating. Always empty for wall displays. */
  warnings: DietWarning[];
  /** What is known about what is in it, for allergies. */
  allergyInfo?: AllergyInfo;
  /**
   * "Check ingredients before serving" when someone eating it (everyone, when nobody is named) has an allergy and it is
   * not a label-checked meal free of known matches; otherwise null. Shown on the wall display too: it never says whose.
   */
  safetyNote?: string | null;
  /**
   * The only person it was for has left the family: nobody is named, but that does not mean "everyone".
   * Allergy checks then cover the whole family. Cleared when an adult picks who is eating.
   */
  unassigned?: boolean;
  createdBy: ID | null;
  updatedAt: IsoDateTime;
}

/** PUT /plan — sets the meal for one day and slot (replacing what was there). Give `recipeId` or `title`. */
export interface PlannedMealInput {
  date: IsoDate;
  slot?: MealSlot;
  recipeId?: ID | null;
  title?: string;
  servings?: number | null;
  eaterIds?: ID[];
  cookId?: ID | null;
  note?: string;
  cost?: number | null;
  leftoverOf?: ID | null;
}

export interface MoveMealInput {
  id: ID;
  date: IsoDate;
  slot?: MealSlot;
}

export interface CopyWeekInput {
  fromWeekStart: IsoDate;
  toWeekStart: IsoDate;
  /** Overwrite meals already planned in the target week. Default false (fill the gaps only). */
  replace?: boolean;
}

/** One meal in a proposed week — what Ember (or the built-in planner) hands to POST /plan/apply. */
export interface ProposedMealInput {
  date: IsoDate;
  slot?: MealSlot;
  recipeId?: ID | null;
  title?: string;
  servings?: number | null;
  eaterIds?: ID[];
  cookId?: ID | null;
  note?: string;
  leftoverOf?: ID | null;
}

export interface ApplyPlanInput {
  meals: ProposedMealInput[];
  /** True = overwrite a meal already planned in the same day and slot. False (default) = fill gaps only. */
  replace?: boolean;
  /**
   * True = leave out (and report in `skipped`) any meal that breaks an allergy OR a diet for someone
   * eating it, and any meal Homewick could not check (no ingredients, or free text) when someone eating
   * has an allergy. Without it everything is written and every clash is reported in `warnings`.
   */
  skipAllergyConflicts?: boolean;
}

export interface ApplyPlanResult {
  applied: PlannedMeal[];
  skipped: { date: IsoDate; slot: MealSlot; title: string; reason: string }[];
  /** Every allergy, "not checked" or diet clash among the meals that were written. */
  warnings: (DietWarning & { date: IsoDate; slot: MealSlot; title: string })[];
}

export interface ProposedMeal {
  date: IsoDate;
  slot: MealSlot;
  recipeId: ID | null;
  title: string;
  servings: number;
  cookId: ID | null;
  /** Set on a leftovers night: the recipe cooked double earlier in the week. */
  leftoverOf: ID | null;
  /** One line on why: "uses the chicken that runs out Thursday". */
  reason: string;
  totalMinutes: number | null;
  estimatedCost: number | null;
  /** Dislike nudges only: the planner leaves out recipes with an allergy or diet clash, and unchecked ones when someone has an allergy. */
  warnings: DietWarning[];
  /** Shop-made foods in it: check the label. */
  checkLabel: string[];
}

export interface ProposePlanInput {
  weekStart: IsoDate;
  /** Which meals to plan; default = dinner only. */
  slots?: MealSlot[];
  /** Who is eating; default everyone. */
  eaterIds?: ID[];
  /** True = also re-plan days that already have a meal. Default false. */
  replace?: boolean;
  /** Same seed, same answer. Change it to shuffle. */
  seed?: number;
  /** Re-roll: only (re)propose these days, keeping `keep` as it is. */
  only?: { date: IsoDate; slot?: MealSlot }[];
  /** The rest of the proposal on screen, so a re-roll avoids repeating it. */
  keep?: ProposedMealInput[];
  /** Recipes not to offer (the ones just rolled away). */
  excludeRecipeIds?: ID[];
}

export interface PlanProposal {
  weekStart: IsoDate;
  seed: number;
  meals: ProposedMeal[];
  /**
   * Meals that stay as they are (already in the plan, or kept during a re-roll), checked against the
   * people eating like everything else: an allergy or diet clash here is shown, never hidden.
   */
  kept: { date: IsoDate; slot: MealSlot; recipeId: ID | null; title: string; warnings: DietWarning[]; checkLabel: string[] }[];
  /** Estimated pounds for the proposed meals plus meals already in the plan that week. */
  estimatedCost: number | null;
  weeklyBudget: number | null;
  /** Plain remarks: "No recipes suit everyone on Tuesday", "About £6 over the budget". */
  notes: string[];
}

/** A wall display gets 0 / null here: prices and costs are never shown on a display. */
export interface WeekCost {
  /** Pounds for the meals whose cost is known. */
  estimated: number;
  /** Planned meals with a known cost / all planned meals. */
  knownMeals: number;
  plannedMeals: number;
  /** True when rough built-in prices were used. */
  rough: boolean;
  weeklyBudget: number | null;
  /** Budget minus estimate; null without a budget. */
  remaining: number | null;
  /**
   * The weekly food figure the Money area counts (the budget, else the average of recent planned weeks),
   * so both pages agree. Null when there is none yet, and for wall displays.
   */
  moneyWeekly?: { amount: number; estimated: boolean } | null;
}

/** Something adults should know about the plan, e.g. "2 planned meals were only for Alex; they're now unassigned". */
export interface MealNotice {
  id: ID;
  message: string;
  createdAt: IsoDateTime;
}

export interface MealWeek {
  weekStart: IsoDate;
  weekEnd: IsoDate;
  today: IsoDate;
  slots: MealSlot[];
  meals: PlannedMeal[];
  cost: WeekCost;
  requests: MealRequest[];
  /** For adults only (empty for everyone else). */
  notices?: MealNotice[];
}

/** "I'd like…" — anyone can ask; an adult drops it into the plan. */
export interface MealRequest {
  id: ID;
  /** Who asked; always null for wall displays. */
  memberId: ID | null;
  recipeId: ID | null;
  title: string;
  note: string;
  createdAt: IsoDateTime;
  /** Allergy and diet clashes with anyone in the family ("Contains peanuts — Finn is allergic"). Never sent to wall displays. */
  warnings?: DietWarning[];
}
export interface MealRequestInput {
  recipeId?: ID | null;
  title?: string;
  note?: string;
}

/* ───────────────────────────── Inventory ───────────────────────────── */

export type StorePlace = 'freezer' | 'fridge' | 'cupboard';
export type DateKind = 'use-by' | 'best-before';
/** `expired` = past a use-by; `past-best` = past a best-before (usually still fine); `today`; `soon` (within 3 days, or a week for best-before). */
export type ExpiryState = 'expired' | 'past-best' | 'today' | 'soon' | 'ok' | 'none';

export interface InventoryItem {
  id: ID;
  name: string;
  place: StorePlace;
  /** Shelf or drawer: "Top drawer". */
  spot: string;
  quantity: number | null;
  unit: string;
  addedOn: IsoDate;
  dateKind: DateKind | null;
  expiresOn: IsoDate | null;
  /** True when Homewick suggested the date (typical freezer life) rather than someone reading it off the packet. */
  dateSuggested: boolean;
  openedOn: IsoDate | null;
  notes: string;
  /** Days until `expiresOn` (negative = past); null without a date. */
  daysLeft: number | null;
  state: ExpiryState;
  updatedAt: IsoDateTime;
}

export interface InventoryInput {
  name: string;
  place?: StorePlace;
  spot?: string;
  quantity?: number | null;
  unit?: string;
  addedOn?: IsoDate;
  dateKind?: DateKind | null;
  expiresOn?: IsoDate | null;
  openedOn?: IsoDate | null;
  notes?: string;
  /** With no `expiresOn`: fill in a typical date for this kind of food in this place, marked as a suggestion. */
  suggestDate?: boolean;
  /** With `expiresOn`: the date is Homewick's suggestion, not read off the packet (used when putting something back after "used up"). */
  dateSuggested?: boolean;
}

export interface StorageSuggestion {
  /** "Raw poultry", "Bread"… */
  label: string;
  days: number;
  date: IsoDate;
  dateKind: DateKind;
  /** "Best within 9 months in the freezer". */
  text: string;
}

export interface UseItUp {
  /** What needs eating, soonest first. */
  items: InventoryItem[];
  /** Recipes that use at least one of them, best first. */
  recipes: { recipe: RecipeSummary; uses: string[]; warnings: DietWarning[] }[];
}

export interface MealSuggestions {
  /** Favourites not had for three weeks or more (or never). */
  notLately: { recipe: RecipeSummary; daysSince: number | null }[];
  useItUp: UseItUp['recipes'];
}

/* ───────────────────────────── Shopping & prices ───────────────────────────── */

export interface ShoppingLine {
  /** Stable within one response. */
  key: string;
  name: string;
  /** What the recipes need in total (after scaling). Null = "some". */
  quantity: number | null;
  unit: string;
  /** "600 g", "2 tins", "" when there is no amount. */
  quantityText: string;
  section: ShopSection;
  /** Titles of the meals that need it. */
  usedIn: string[];
  /** True when every use of it is optional. */
  optional: boolean;
  /** What is already in the house, if anything matches. */
  have: {
    itemId: ID;
    name: string;
    place: StorePlace;
    quantityText: string;
    /**
     * `all` = enough; `some` = not enough (see `buyText`); `unknown` = amounts cannot be compared, so
     * the line stays ticked ("you may have this"). Stock counts once across all lines.
     */
    covers: 'all' | 'some' | 'unknown';
  } | null;
  /** What still needs buying, e.g. "300 g" (equal to quantityText when nothing is in the house). */
  buyQuantity: number | null;
  buyText: string;
  /** Whether to tick it by default (false when you have it, or it is optional — or optional and clashes with someone's allergy or diet). */
  suggested: boolean;
  /**
   * When this ingredient itself clashes with an allergy or diet of someone eating a meal that uses it:
   * "Contains milk — Sam is allergic". Null otherwise, and always null for wall displays.
   */
  dietNote?: string | null;
  /** Pounds for the amount to buy; null when no price is known. */
  estimatedPrice: number | null;
  priceRough: boolean;
  /** Measured in spoons (spices, oil, stock): `buyText` is empty and the page says "check you have some". */
  checkOnly?: boolean;
  /** Meals planned before these days that use some of the same food in the house first. */
  usedEarlier?: string[];
}

export interface ShoppingPlan {
  from: IsoDate;
  to: IsoDate;
  mealCount: number;
  /** Meals with no recipe (nothing to buy for them). */
  freeTextMeals: string[];
  /**
   * Meals planned from today up to `from` that use food in the house first, so it is not counted for these
   * days ("Fajitas" tonight uses the wraps). Empty when `from` is today.
   */
  earlierMeals?: string[];
  sections: { section: ShopSection; label: string; /** The matching aisle on Homewick shopping lists. */ listSection: string; lines: ShoppingLine[] }[];
  /** Pounds for the suggested lines with a known price. */
  estimatedTotal: number;
  /** Suggested lines with no price. */
  unpriced: number;
  rough: boolean;
  /** When asked for a shop on the shopping day (`?shop=`): which shop this is. Null for a free date range. */
  shop: ShopTrip | null;
}

/** One shop on the family's shopping day: it buys for the meals from `day` up to the day before the next shop (`to`). */
export interface ShopTrip {
  /** `this` = the next shop (today when today is the shopping day); `next` = the one a week after. */
  which: 'this' | 'next';
  /** The shopping day itself (the same as the plan's `from`). */
  day: IsoDate;
  /** Whether that shop is today. */
  isToday: boolean;
}

/** What to put on a list from the Shopping page. Nothing already on the list (and not ticked off) is added twice. */
export interface ShoppingAddInput {
  /** Which list; default the meal settings' `shoppingListId`, else the family's first shopping list. */
  listId?: ID | null;
  items: { text: string; quantity?: string; section?: string; notes?: string }[];
}

export interface ShoppingAddResult {
  listId: ID;
  listName: string;
  /** Things put on the list. */
  added: number;
  /** Things left off because they were already on the list and not ticked off. */
  alreadyOn: number;
  alreadyOnNames: string[];
}

/** A typical price: `price` pounds for `quantity` `unit` ("£4.50 for 1 kg", "£0.50 for 1 tin"). */
export interface PriceEntry {
  key: string;
  name: string;
  price: number;
  quantity: number;
  unit: string;
  /** True for the built-in rough UK figures; false for prices the family entered. */
  rough: boolean;
  updatedAt: IsoDateTime | null;
}
export interface PriceInput {
  name: string;
  price: number;
  quantity?: number;
  unit?: string;
}

/* ───────────────────────────── Planning (Ember and "Plan my week") ───────────────────────────── */

export interface PlanningContext {
  weekStart: IsoDate;
  weekEnd: IsoDate;
  today: IsoDate;
  slots: MealSlot[];
  weeklyBudget: number | null;
  defaultServings: number;
  eaters: {
    id: ID;
    name: string;
    role: 'admin' | 'adult' | 'child';
    diets: Diet[];
    allergies: Allergen[];
    otherAllergies: string[];
    dislikes: string[];
    /** Titles are in `recipes`. */
    favouriteRecipeIds: ID[];
  }[];
  /** What is in the house, things that need using first at the top. */
  inventory: Pick<InventoryItem, 'id' | 'name' | 'place' | 'quantity' | 'unit' | 'dateKind' | 'expiresOn' | 'daysLeft' | 'state' | 'openedOn'>[];
  recipes: {
    id: ID;
    title: string;
    tags: string[];
    totalMinutes: number | null;
    servings: number;
    costPerServing: number | null;
    lastCooked: IsoDate | null;
    timesCooked: number;
    favourite: boolean;
    favouriteOf: ID[];
    rating: number | null;
    contains: FoodFlag[];
    /** Main ingredient names, for matching against the inventory. */
    ingredients: string[];
    /** False when it has no ingredients worth reading: never plan it for anyone with an allergy. */
    checked: boolean;
    /** `verified` = an adult checked the labels; `listed` = ingredients read, labels not checked; `unknown` = nothing to read. Never "safe". */
    allergyInfo?: AllergyInfo;
    /** Members who cannot eat it (allergy or diet), or who have an allergy when it could not be checked. */
    unsuitableFor: ID[];
  }[];
  /** Meals in the three weeks before `weekStart`, newest first. */
  recentMeals: { date: IsoDate; slot: MealSlot; title: string; recipeId: ID | null }[];
  /** Meals already planned in the week itself. */
  planned: { date: IsoDate; slot: MealSlot; title: string; recipeId: ID | null }[];
  /** One entry per day of the week. `busy` evenings want a quick meal. */
  evenings: { date: IsoDate; weekday: string; busy: boolean; events: { title: string; start: string; end: string }[] }[];
  requests: MealRequest[];
}

/** GET /today — for the Today card and the wall display. */
export interface MealsToday {
  date: IsoDate;
  /** Every meal planned today, breakfast first. */
  meals: PlannedMeal[];
  /** Tonight's dinner, if planned. */
  tonight: PlannedMeal | null;
  cook: { id: ID; name: string } | null;
  /** Freezer items tonight's recipe needs. */
  defrost: { itemId: ID; name: string; spot: string }[];
  /** Use within three days (use-by), soonest first. */
  expiringSoon: InventoryItem[];
  tomorrow: PlannedMeal | null;
  openRequests: number;
}
