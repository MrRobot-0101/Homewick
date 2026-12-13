/**
 * What a recipe contains (allergens, meat, pork, alcohol, honey), read from its title, ingredient
 * names and preparation notes, and the rules that turn that into warnings for the people eating.
 *
 * Detection errs on the side of flagging: a false "contains milk" is an annoyance, a missed one
 * is not acceptable. It is still only a reading of words — it cannot see inside a jar — so the
 * app never claims a meal is safe, and says "not checked" when there was nothing to read.
 */
import type { Allergen, AllergyInfo, Diet, DietWarning, FoodFlag, ID, MemberFoodPrefs } from '@homewick/shared';
import { containsPhrase, stem, tokens } from './units.js';

export const ALLERGENS: Allergen[] = ['celery', 'gluten', 'crustaceans', 'egg', 'fish', 'lupin', 'milk', 'molluscs', 'mustard', 'peanuts', 'sesame', 'soya', 'sulphites', 'nuts'];
export const FOOD_FLAGS: FoodFlag[] = [...ALLERGENS, 'meat', 'pork', 'alcohol', 'honey'];
export const DIETS: Diet[] = ['vegetarian', 'vegan', 'pescatarian', 'halal', 'kosher', 'gluten-free', 'dairy-free'];

const words = (text: string): string[] =>
  text
    .split(/[,\n]/)
    .map((w) => w.trim())
    .filter(Boolean);

interface Rule {
  /** Any of these (as whole words) means the flag applies… */
  has: string[];
  /** …unless the match was only inside one of these. */
  not: string[];
}

const rule = (has: string, not = ''): Rule => ({ has: words(has), not: words(not) });

/*
 * The word lists. They name foods that USUALLY contain the allergen in a UK kitchen, including
 * shop-made things (pesto, stock cubes, curry paste) where it hides. A family can take a flag
 * off a recipe by hand; nothing here can be right for every brand, which is why the app always
 * says to check the label.
 */
const RULES: Record<FoodFlag, Rule> = {
  milk: rule(
    `milk, butter, cheese, cheddar, mozzarella, parmesan, feta, halloumi, cream, yoghurt, yogurt, creme fraiche, ghee, custard, paneer,
     mascarpone, ricotta, brie, stilton, camembert, buttermilk, whey, casein, lactose, kefir, dairy, gruyere, emmental, red leicester,
     gouda, edam, philadelphia, lurpak, margarine, chocolate, nutella, snickers, pesto, fromage frais, quark, double gloucester,
     cheese sauce, white sauce, bechamel, pizza, garlic bread, naan, croissant, brioche, pancake, yorkshire pudding, quiche, cheesecake,
     milkshake, fudge, toffee, caramel, korma, tikka masala, carbonara, gratin, dauphinoise, rice pudding, trifle, tiramisu, doughnut,
     scone, caesar dressing, caesar salad, welsh rarebit, toad in the hole, macaroni cheese, cauliflower cheese, cheeseburger, latte, cappuccino`,
    `coconut milk, oat milk, almond milk, soya milk, soy milk, rice milk, peanut butter, almond butter, nut butter, cocoa butter,
     butter bean, coconut cream, cream of tartar, cream cracker, cashew butter, coconut yoghurt, coconut yogurt, soya yoghurt, soya yogurt`,
  ),
  egg: rule(
    `egg, mayonnaise, mayo, hellmann, meringue, egg noodle, fresh pasta, yorkshire pudding, quiche, omelette, frittata, pancake, brioche,
     custard, aioli, salad cream, quorn, coleslaw, tartare sauce, cake, sponge, brownie, waffle, french toast, eggy bread, batter, battered,
     carbonara, hollandaise, bearnaise, pavlova, macaroon, doughnut, caesar dressing, caesar salad, burger sauce, pad thai, chow mein,
     toad in the hole, full english, fry up, scotch egg, tiramisu, trifle, cheesecake`,
  ),
  gluten: rule(
    `flour, bread, breadcrumb, pasta, spaghetti, penne, fusilli, macaroni, mac, lasagne, noodle, couscous, bulgur, bulgar, wheat, barley,
     rye, spelt, seitan, tortilla, wrap, pitta, pita, naan, bun, roll, baguette, ciabatta, focaccia, sourdough, panini, bap, loaf, flatbread,
     cracker, crispbread, biscuit, cookie, shortbread, pastry, pasty, soya sauce, soy sauce, teriyaki, hoisin, worcestershire sauce,
     worcester sauce, semolina, crouton, beer, ale, lager, stout, malt, marmite, pizza, dough, gnocchi, sausage, fish finger, fishcake,
     breaded, battered, batter, tempura, schnitzel, kiev, nugget, goujon, scampi, crumpet, muffin, bagel, panko, orzo, tagliatelle,
     linguine, cannelloni, ravioli, tortellini, oat, porridge, muesli, granola, cereal, flapjack, bran, chapati, chapatti, roti, paratha,
     yorkshire pudding, stuffing, gravy, gravy granule, stock cube, dumpling, gyoza, wonton, spring roll, chow mein, cake, sponge, brownie,
     waffle, crepe, doughnut, weetabix, scone, crumble, pie, quiche, tart, toast, toastie, sandwich, burger, burger bun, hot dog, fajita,
     burrito, quesadilla, enchilada, pancake, brioche, croissant, farfalle, rigatoni, vermicelli, udon, ramen, trifle, cheesecake,
     toad in the hole, welsh rarebit, pretzel, wafer, freekeh, farro, matzo, rusk`,
    `rice noodle, cornflour, corn flour, rice flour, gram flour, chickpea flour, buckwheat, corn tortilla, rice cake, cottage pie, shepherd pie,
     fish pie mix, tamari`,
  ),
  nuts: rule(
    `nut, almond, walnut, cashew, pecan, hazelnut, pistachio, macadamia, brazil nut, pine nut, chestnut, marzipan, praline, nutella,
     frangipane, nut butter, almond butter, cashew butter, almond milk, pesto, korma, amaretti, amaretto, macaroon, nougat, bakewell,
     baklava, granola, muesli, trail mix, dukkah, stollen, florentine`,
    `water chestnut`,
  ),
  peanuts: rule(`peanut, peanut butter, satay, groundnut, monkey nut, mixed nut, pad thai, snickers, trail mix, bombay mix, kung pao, gado gado`),
  fish: rule(
    `fish, salmon, tuna, cod, haddock, mackerel, sardine, pilchard, anchovy, trout, pollock, sea bass, seabass, sea bream, bream, halibut,
     plaice, kipper, fish sauce, nam pla, worcestershire sauce, worcester sauce, worcestershire, fish finger, tilapia, hake, sole, herring,
     caviar, roe, basa, whitebait, sprat, eel, snapper, turbot, skate, coley, fish pie mix, fishcake, crab stick, seafood stick, surimi,
     seafood, taramasalata, kedgeree, paella, sushi, caesar dressing, caesar salad, puttanesca, pad thai, thai green curry paste,
     thai red curry paste, thai curry paste, green curry paste, red curry paste, laksa, tom yum, kimchi`,
  ),
  crustaceans: rule(
    `prawn, shrimp, crab, lobster, crayfish, langoustine, scampi, krill, seafood, shellfish, shrimp paste, thai green curry paste,
     thai red curry paste, thai curry paste, green curry paste, red curry paste, paella, laksa, tom yum, pad thai, kimchi, fruits de mer`,
  ),
  molluscs: rule(
    `mussel, clam, oyster, squid, calamari, octopus, scallop, snail, escargot, oyster sauce, cockle, whelk, winkle, cuttlefish, abalone,
     seafood, shellfish, paella, fruits de mer`,
    `oyster mushroom`,
  ),
  soya: rule(
    `soya, soy, tofu, edamame, miso, tempeh, soya sauce, soy sauce, tamari, soya milk, soya mince, teriyaki, hoisin, bean curd, beancurd, tvp,
     kecap manis, black bean sauce, stir fry sauce, chow mein, gyoza, pad thai, chocolate, nutella, snickers`,
  ),
  sesame: rule(`sesame, tahini, tahina, hummus, houmous, humous, falafel, sesame oil, burger bun, seeded, halva, halwa, dukkah, zaatar, gomashio, hoisin, prawn toast, baba ganoush`),
  celery: rule(`celery, celeriac, stock cube, stock pot, stock, bouillon, gravy granule, gravy, marmite, bovril, soup mix, waldorf, bloody mary`),
  mustard: rule(
    `mustard, curry powder, curry paste, curry sauce, piccalilli, mayonnaise, mayo, hellmann, salad cream, coleslaw, tartare sauce, vinaigrette,
     french dressing, dressing, burger sauce, pickle, chutney, welsh rarebit, caesar dressing, caesar salad`,
  ),
  sulphites: rule(
    `wine, cider, beer, lager, vinegar, balsamic, dried apricot, sultana, raisin, currant, dried fruit, dried cranberry, mixed peel, mincemeat,
     sausage, pickle, pickled, gherkin, piccalilli`,
  ),
  lupin: rule(`lupin`),
  meat: rule(
    `chicken, beef, pork, lamb, bacon, ham, sausage, mince, turkey, duck, gammon, chorizo, salami, pepperoni, steak, meatball,
     burger, venison, prosciutto, pancetta, lard, dripping, gelatine, marshmallow, liver, kidney, lardon, goose, rabbit, veal, mutton,
     brisket, hot dog, frankfurter, black pudding, haggis, suet, meat, oxtail, pate, chipolata, kebab, doner, pulled pork, rib, drumstick,
     wing, nugget, kiev, schnitzel, bolognese, lasagne, carbonara, chilli con carne, hotpot, roast dinner, sunday roast, full english,
     fry up, toad in the hole, bovril, cheeseburger`,
    `mince pie, vegetable suet, bean burger, burger bun, mincemeat, kidney bean, tuna steak, salmon steak, cauliflower steak, beef tomato,
     lamb lettuce, crab meat, soya mince, coconut meat`,
  ),
  pork: rule(
    `pork, bacon, ham, gammon, chorizo, salami, pepperoni, prosciutto, pancetta, lard, lardon, sausage, black pudding, hot dog,
     frankfurter, gelatine, marshmallow, chipolata, pulled pork, carbonara, full english, fry up, toad in the hole`,
    `beef sausage, chicken sausage, lamb sausage, turkey sausage, turkey bacon, turkey ham, beef gelatine`,
  ),
  alcohol: rule(
    `wine, beer, ale, lager, cider, brandy, rum, whisky, vodka, sherry, marsala, liqueur, amaretto, stout, prosecco, gin, vermouth, champagne, tiramisu`,
    `wine vinegar, cider vinegar, sherry vinegar, ginger beer, root beer, ginger ale`,
  ),
  honey: rule(`honey`),
};

/**
 * Shop-made, composite foods: what is in them depends on the brand, so the name alone can never
 * settle it. Shown beside warnings as "check the label".
 */
const PROCESSED = words(
  `pizza, sauce, paste, pesto, stock cube, stock pot, stock, bouillon, gravy, chocolate, ready meal, sausage, burger, nugget, fish finger,
   fishcake, kiev, goujon, scampi, pie, pasty, sausage roll, pastry, biscuit, cookie, cake, dressing, mayonnaise, mayo, salad cream, ketchup,
   marinade, seasoning, spice mix, curry powder, cereal, granola, muesli, margarine, spread, coleslaw, houmous, hummus, falafel, quorn,
   breaded, battered, garlic bread, naan, croissant, ice cream, custard, takeaway, ready made, shop bought, chutney, pickle, relish, dip,
   crisps, cracker, soup mix, meal kit, noodle pot, veggie burger, veggie sausage, vegan cheese`,
);

/** "X-free" and "veggie X": the stand-in clears these flags for the food it directly describes — and nothing else. */
const STAND_INS: { phrases: string[]; clears: FoodFlag[] }[] = [
  { phrases: ['vegan', 'plant based'], clears: ['meat', 'pork', 'fish', 'milk', 'egg', 'honey', 'crustaceans', 'molluscs'] },
  { phrases: ['vegetarian', 'veggie', 'meat free', 'meatless', 'quorn'], clears: ['meat', 'pork', 'fish'] },
  { phrases: ['dairy free', 'lactose free', 'milk free'], clears: ['milk'] },
  { phrases: ['gluten free', 'wheat free'], clears: ['gluten'] },
  { phrases: ['egg free'], clears: ['egg'] },
  { phrases: ['nut free'], clears: ['nuts', 'peanuts'] },
  { phrases: ['alcohol free', 'non alcoholic'], clears: ['alcohol', 'sulphites'] },
];

/** Words that may sit between a stand-in and the food it describes ("vegan smoked bacon", "gluten-free white bread"). */
const BETWEEN = new Set(
  `smoked unsmoked dark white milk plain brown wholemeal red green fresh frozen dried mini large small streaky back grated mature soft hard
   lincolnshire cumberland style sliced chopped self raising strong`.split(/\s+/),
);

/** Words ending in "fish" that are not fish. */
const NOT_FISH = new Set(['crayfish', 'shellfish', 'cuttlefish', 'jellyfish', 'starfish']);

/** A clause never runs across one of these, so "butter, beans" is not "butter beans" and "veggie sausages and cod" keeps its cod. */
const JOINERS = new Set(['and', 'with', 'or', 'plus', 'for', 'but']);
const BREAK = '|';

/** Lower-case stemmed words with a "|" wherever punctuation or a joining word ends a clause. */
export function clauseTokens(text: string): string[] {
  const clean = text
    .slice(0, 400)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, '')
    .replace(/free[\s-]+range/g, 'freerange')
    .replace(/([a-z0-9])-(?=[a-z0-9])/g, '$1 ');
  const out: string[] = [];
  for (const m of clean.matchAll(/[a-z0-9]+|[^a-z0-9\s]+/g)) {
    const piece = m[0];
    if (!/^[a-z0-9]/.test(piece)) {
      if (out[out.length - 1] !== BREAK) out.push(BREAK);
      continue;
    }
    // "cookies" stems to "cooky" but "cookie" stays put: fold -ie into -y so both meet (brownie, smoothie, veggie).
    const word = stem(piece).replace(/ie$/, 'y');
    out.push(JOINERS.has(word) ? BREAK : word);
  }
  return out;
}

/* Everything is tokenised once, when the module loads, and indexed by first word. */
interface Phrase {
  toks: string[];
  flag: FoodFlag;
  kind: 'has' | 'not';
}
const plain = (phrase: string): string[] => clauseTokens(phrase).filter((t) => t !== BREAK);
const PHRASES = new Map<string, Phrase[]>();
for (const flag of Object.keys(RULES) as FoodFlag[]) {
  for (const kind of ['has', 'not'] as const) {
    for (const phrase of RULES[flag][kind]) {
      const toks = plain(phrase);
      if (!toks.length) continue;
      PHRASES.set(toks[0], [...(PHRASES.get(toks[0]) ?? []), { toks, flag, kind }]);
    }
  }
}
const STAND_IN_PHRASES = new Map<string, { toks: string[]; clears: FoodFlag[] }[]>();
for (const s of STAND_INS) {
  for (const phrase of s.phrases) {
    const toks = plain(phrase);
    STAND_IN_PHRASES.set(toks[0], [...(STAND_IN_PHRASES.get(toks[0]) ?? []), { toks, clears: s.clears }]);
  }
}
const PROCESSED_PHRASES = new Map<string, { toks: string[]; label: string }[]>();
for (const phrase of PROCESSED) {
  const toks = plain(phrase);
  PROCESSED_PHRASES.set(toks[0], [...(PROCESSED_PHRASES.get(toks[0]) ?? []), { toks, label: phrase }]);
}

const matchesAt = (toks: string[], at: number, phrase: string[]): boolean => {
  if (at + phrase.length > toks.length) return false;
  for (let i = 0; i < phrase.length; i++) if (toks[at + i] !== phrase[i]) return false;
  return true;
};

export interface Scan {
  flags: Set<FoodFlag>;
  /** Shop-made foods named in the text. */
  processed: Set<string>;
}

/**
 * Read one piece of text (a title, an ingredient name, a preparation note).
 * `standIns: false` is for free-text meal titles: "veggie" in "Fish fingers and veggie sausages"
 * says nothing certain about the meal, so nothing is cleared.
 */
function scan(text: string, into: Scan, standIns: boolean): void {
  const toks = clauseTokens(text);
  if (!toks.length) return;
  const hits: { flag: FoodFlag; at: number; len: number }[] = [];
  const blocked = new Map<FoodFlag, Set<number>>();
  const block = (flag: FoodFlag, at: number, len: number) => {
    let set = blocked.get(flag);
    if (!set) blocked.set(flag, (set = new Set()));
    for (let i = at; i < at + len; i++) set.add(i);
  };

  for (let i = 0; i < toks.length; i++) {
    const word = toks[i];
    if (word === BREAK) continue;
    for (const p of PHRASES.get(word) ?? []) {
      if (!matchesAt(toks, i, p.toks)) continue;
      if (p.kind === 'not') block(p.flag, i, p.toks.length);
      else hits.push({ flag: p.flag, at: i, len: p.toks.length });
    }
    // Monkfish, swordfish, catfish, rockfish…
    if (word.length > 4 && word.endsWith('fish') && !NOT_FISH.has(word)) hits.push({ flag: 'fish', at: i, len: 1 });
    for (const p of PROCESSED_PHRASES.get(word) ?? []) if (matchesAt(toks, i, p.toks)) into.processed.add(p.label);
  }

  for (let i = 0; i < toks.length; i++) {
    for (const s of STAND_IN_PHRASES.get(toks[i]) ?? []) {
      if (!matchesAt(toks, i, s.toks)) continue;
      // "nut-free" does not itself say "nut".
      for (const flag of s.clears) block(flag, i, s.toks.length);
      if (!standIns) continue;
      // It clears only the food it directly describes: the very next thing in the same clause.
      let next = i + s.toks.length;
      while (next < toks.length && BETWEEN.has(toks[next])) next++;
      for (const hit of hits) if (hit.at === next && s.clears.includes(hit.flag)) block(hit.flag, hit.at, hit.len);
    }
  }

  for (const hit of hits) {
    const set = blocked.get(hit.flag);
    let free = true;
    if (set) for (let i = hit.at; i < hit.at + hit.len; i++) if (set.has(i)) free = false;
    if (free) into.flags.add(hit.flag);
  }
}

/** Everything a set of texts contains, in a stable order. Stand-ins ("veggie sausage") are honoured unless `standIns` is false. */
export function detectFlags(texts: string[], opts: { standIns?: boolean } = {}): FoodFlag[] {
  const found: Scan = { flags: new Set(), processed: new Set() };
  for (const text of texts) scan(text, found, opts.standIns !== false);
  return FOOD_FLAGS.filter((f) => found.flags.has(f));
}

/** Words that name no particular food: an ingredient list made only of these tells Homewick nothing. */
const VAGUE = new Set(
  `mix mixed sauce stuff leftover bit piece thing ingredient filling topping veg vegetable salad side extra etc whatever usual same above see
   recipe link packet pack jar tin ready meal kit dinner tea lunch base seasoning stir fry some any other the a of to taste choice your
   favourite bag box tub selection assorted various`.split(/\s+/),
);
const isVague = (name: string): boolean => plain(name).every((t) => VAGUE.has(t) || /^\d+$/.test(t));

export interface Inspection {
  /** What the words say it contains. */
  detected: FoodFlag[];
  /** Shop-made foods among the ingredients: the label decides, not the name. */
  processed: string[];
  /** False when there was nothing real to read (no ingredients, or only "sauce" and "veg mix"). */
  checked: boolean;
}

/** Read a recipe: its title, every ingredient name and every preparation note. The editor's preview and the saved recipe both come from here. */
export function inspectRecipe(title: string, ingredients: { name: string; note?: string }[]): Inspection {
  const found: Scan = { flags: new Set(), processed: new Set() };
  const titleOnly: Scan = { flags: new Set(), processed: new Set() };
  scan(title, titleOnly, true);
  for (const f of titleOnly.flags) found.flags.add(f);
  for (const ing of ingredients) {
    scan(ing.name, found, true);
    if (ing.note) scan(ing.note, found, true);
  }
  const named = ingredients.filter((i) => i.name.trim() !== '');
  return {
    detected: FOOD_FLAGS.filter((f) => found.flags.has(f)),
    processed: [...found.processed].sort(),
    checked: named.length > 0 && !named.every((i) => isVague(i.name)),
  };
}

/** Read a free-text meal ("Takeaway", "Fish fingers and veggie sausages"): only the name is known, and stand-ins clear nothing. */
export function inspectTitle(title: string): Inspection {
  const found: Scan = { flags: new Set(), processed: new Set() };
  scan(title, found, false);
  return { detected: FOOD_FLAGS.filter((f) => found.flags.has(f)), processed: [...found.processed].sort(), checked: false };
}

/** Detection, plus what the family added by hand, minus what they said it does not contain. */
export function withCorrections(detected: FoodFlag[], add: FoodFlag[], remove: FoodFlag[]): FoodFlag[] {
  return FOOD_FLAGS.filter((f) => (detected.includes(f) || add.includes(f)) && !remove.includes(f));
}

/* ───────────────────────────── Rules for people ───────────────────────────── */

const VEGETARIAN: FoodFlag[] = ['meat', 'pork', 'fish', 'crustaceans', 'molluscs'];

export const DIET_FORBIDS: Record<Diet, FoodFlag[]> = {
  vegetarian: VEGETARIAN,
  vegan: [...VEGETARIAN, 'egg', 'milk', 'honey'],
  pescatarian: ['meat', 'pork'],
  halal: ['pork', 'alcohol'],
  kosher: ['pork', 'crustaceans', 'molluscs'],
  'gluten-free': ['gluten'],
  'dairy-free': ['milk'],
};

export const FLAG_LABEL: Record<FoodFlag, string> = {
  celery: 'celery',
  gluten: 'gluten',
  crustaceans: 'shellfish (prawns, crab)',
  egg: 'egg',
  fish: 'fish',
  lupin: 'lupin',
  milk: 'milk',
  molluscs: 'shellfish (mussels, squid)',
  mustard: 'mustard',
  peanuts: 'peanuts',
  sesame: 'sesame',
  soya: 'soya',
  sulphites: 'sulphites',
  nuts: 'nuts',
  meat: 'meat',
  pork: 'pork',
  alcohol: 'alcohol',
  honey: 'honey',
};

const DIET_PHRASE: Record<Diet, string> = {
  vegetarian: 'is vegetarian',
  vegan: 'is vegan',
  pescatarian: 'is pescatarian',
  halal: 'eats halal',
  kosher: 'keeps kosher',
  'gluten-free': 'is gluten-free',
  'dairy-free': 'is dairy-free',
};

export interface Dish {
  title: string;
  contains: FoodFlag[];
  /** Ingredient names and notes (empty for a free-text meal), for matching free-text allergies and dislikes. */
  ingredients: string[];
  /**
   * How far Homewick could read it: `recipe` = real ingredients were read; `no-ingredients` = a recipe
   * with nothing to read; `name-only` = a free-text meal, where only the name is known.
   */
  checked: 'recipe' | 'no-ingredients' | 'name-only';
  /** An adult checked the packet labels (and the recipe has not changed since). Never clears a known allergen match. */
  verified?: boolean;
}

/** The words for public screens when a meal needs checking for an allergy. Never says whose. */
export const CHECK_BEFORE_SERVING = 'Check ingredients before serving';

/** What is known about a dish's ingredients: label-checked by an adult, read from a list, or not known. */
export const allergyInfoOf = (dish: Pick<Dish, 'checked' | 'verified'>): AllergyInfo => (dish.verified ? 'verified' : dish.checked === 'recipe' ? 'listed' : 'unknown');

/** A saved recipe as a dish: its corrected flags, every ingredient name and note, and whether there was anything to read. */
export const recipeDish = (r: { title: string; contains: FoodFlag[]; checked: boolean; ingredients: { name: string; note: string }[]; labelsChecked?: unknown }): Dish => ({
  title: r.title,
  contains: r.contains,
  ingredients: r.ingredients.flatMap((i) => (i.note ? [i.name, i.note] : [i.name])),
  checked: r.checked ? 'recipe' : 'no-ingredients',
  verified: !!r.labelsChecked,
});

export interface Eater {
  id: ID;
  name: string;
  prefs: Pick<MemberFoodPrefs, 'diets' | 'allergies' | 'otherAllergies' | 'dislikes'>;
}

/** Allergies err on the side of flagging: the word anywhere, as whole (stemmed) words — "olives" matches olive oil too. */
const mentions = (dish: Dish, word: string): boolean => containsPhrase(dish.title, word) || dish.ingredients.some((i) => containsPhrase(i, word));

/**
 * Foods named after another food that taste nothing like it, with the word they should not count
 * for. Someone not keen on olives is not nagged about olive oil, nor someone who dislikes butter
 * about peanut butter — but someone who dislikes peanuts still hears about peanut butter.
 */
const DIFFERENT_FOODS: [string[], string[]][] = (
  [
    ['olive oil', 'olive'], ['coconut oil', 'coconut'], ['peanut oil', 'peanut'], ['groundnut oil', 'groundnut'],
    ['rapeseed oil', 'rapeseed'], ['sunflower oil', 'sunflower'],
    ['peanut butter', 'butter'], ['almond butter', 'butter'], ['cashew butter', 'butter'], ['nut butter', 'butter'],
    ['cocoa butter', 'butter'], ['butter bean', 'butter'],
    ['coconut milk', 'milk'], ['oat milk', 'milk'], ['almond milk', 'milk'], ['soya milk', 'milk'], ['soy milk', 'milk'], ['rice milk', 'milk'],
    ['coconut cream', 'cream'], ['cream cracker', 'cream'], ['cream of tartar', 'cream'], ['cream cheese', 'cream'],
    ['water chestnut', 'chestnut'], ['sweet potato', 'potato'], ['egg noodle', 'egg'],
    ['chicken stock', 'chicken'], ['beef stock', 'beef'], ['fish stock', 'fish'],
  ] as const
).map(([food, word]) => [tokens(food), tokens(word)]);

const sameWords = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w, k) => w === b[k]);
const wordsAt = (hay: string[], i: number, phrase: string[]): boolean => phrase.every((p, k) => hay[i + k] === p);

/** Dislikes err on the side of not nagging: a match inside a different food ("olive oil" for "olives") does not count. */
export function mentionsDisliked(text: string, word: string): boolean {
  const hay = tokens(text);
  const needle = tokens(word);
  if (!needle.length) return false;
  const foods = DIFFERENT_FOODS.filter(([, w]) => sameWords(w, needle)).map(([food]) => food);
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (!wordsAt(hay, i, needle)) continue;
    const end = i + needle.length;
    // Is this match part of a different food? (the food starts at or before it and ends at or after it)
    const inside = foods.some((food) => {
      for (let s = Math.max(0, end - food.length); s <= i; s++) if (s + food.length >= end && wordsAt(hay, s, food)) return true;
      return false;
    });
    if (!inside) return true;
  }
  return false;
}
const dislikes = (dish: Dish, word: string): boolean => mentionsDisliked(dish.title, word) || dish.ingredients.some((i) => mentionsDisliked(i, word));

const allergic = (e: Eater): boolean => e.prefs.allergies.length > 0 || e.prefs.otherAllergies.length > 0;

/**
 * Every clash between a dish and the people eating it: allergies first, then "could not be
 * checked" (when someone eating has an allergy), then diets, then dislikes.
 */
export function clashes(dish: Dish, eaters: Eater[]): DietWarning[] {
  const allergy: DietWarning[] = [];
  const unchecked: DietWarning[] = [];
  const diet: DietWarning[] = [];
  const dislike: DietWarning[] = [];
  for (const e of eaters) {
    for (const a of e.prefs.allergies) {
      if (dish.contains.includes(a)) allergy.push({ memberId: e.id, memberName: e.name, kind: 'allergy', message: `Contains ${FLAG_LABEL[a]} — ${e.name} is allergic` });
    }
    for (const word of e.prefs.otherAllergies) {
      if (mentions(dish, word)) allergy.push({ memberId: e.id, memberName: e.name, kind: 'allergy', message: `Contains ${word.toLowerCase()} — ${e.name} is allergic` });
    }
    const told = new Set<FoodFlag>();
    for (const d of e.prefs.diets) {
      for (const f of DIET_FORBIDS[d] ?? []) {
        if (!dish.contains.includes(f) || told.has(f)) continue;
        // Pork is meat: one line is enough for a vegetarian.
        if (f === 'pork' && told.has('meat')) continue;
        told.add(f);
        diet.push({ memberId: e.id, memberName: e.name, kind: 'diet', message: `Contains ${FLAG_LABEL[f]} — ${e.name} ${DIET_PHRASE[d]}` });
      }
    }
    for (const word of e.prefs.dislikes) {
      if (dislikes(dish, word)) dislike.push({ memberId: e.id, memberName: e.name, kind: 'dislike', message: `${e.name} isn't keen on ${word.toLowerCase()}` });
    }
  }
  // When Homewick could not read what is in it, say so to anyone with an allergy rather than staying quiet
  // (unless an adult has checked the packet labels themselves).
  if (dish.checked !== 'recipe' && !dish.verified) {
    const people = eaters.filter(allergic);
    if (people.length) {
      // "Finn's allergies", "Finn's or Jas's allergies".
      const names = people.map((p) => `${p.name}’s`);
      const whose = names.length <= 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
      unchecked.push({
        memberId: people[0].id,
        memberName: people[0].name,
        kind: 'unchecked',
        message: dish.checked === 'no-ingredients' ? `No ingredients are listed, so we can’t check it for ${whose} allergies` : `We only know this meal’s name, so we can’t check it for ${whose} allergies`,
      });
    }
  }
  return [...allergy, ...unchecked, ...diet, ...dislike];
}

/** True when the dish breaks an allergy or a diet for anyone eating. */
export const breaksRule = (warnings: DietWarning[]): boolean => warnings.some((w) => w.kind === 'allergy' || w.kind === 'diet');

/**
 * The planner's hard rule: never a meal that breaks an allergy or a diet, and never one Homewick
 * could not check when someone eating has an allergy.
 */
export const unsuitable = (warnings: DietWarning[]): boolean => warnings.some((w) => w.kind !== 'dislike');

/**
 * Does this meal need checking before it is served? Yes when anyone eating has an allergy, unless an adult
 * has checked the labels and Homewick knows of no clash. Says nothing about whose allergy it is.
 */
export function needsAllergyCheck(dish: Pick<Dish, 'verified'>, eaters: Eater[], warnings: DietWarning[]): boolean {
  if (!eaters.some(allergic)) return false;
  if (warnings.some((w) => w.kind === 'allergy' || w.kind === 'unchecked')) return true;
  return !dish.verified;
}
