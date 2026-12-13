/**
 * Built-in reference data: shop sections, a starter set of simple family recipes (original
 * wording), rough UK prices for common staples, and typical storage lives.
 *
 * The prices and storage lives are deliberately rough guides, shown as such. Prices are
 * typical UK supermarket own-brand figures and will drift — the family's own prices always win.
 */
import type { DateKind, RecipeIngredient, RecipeInput, ShopSection, StorePlace } from '@homewick/shared';
import { tokens } from './units.js';

/* ───────────────────────────── Shop sections ───────────────────────────── */

export const SECTIONS: { section: ShopSection; label: string; /** The aisle name Homewick shopping lists use. */ listSection: string }[] = [
  { section: 'produce', label: 'Fruit & veg', listSection: 'Fruit & veg' },
  { section: 'meat', label: 'Meat & fish', listSection: 'Meat & fish' },
  { section: 'dairy', label: 'Dairy & eggs', listSection: 'Dairy & eggs' },
  { section: 'bakery', label: 'Bakery', listSection: 'Bakery' },
  { section: 'tins', label: 'Tins & jars', listSection: 'Cupboard' },
  { section: 'cupboard', label: 'Cupboard', listSection: 'Cupboard' },
  { section: 'frozen', label: 'Frozen', listSection: 'Frozen' },
  { section: 'drinks', label: 'Drinks', listSection: 'Drinks' },
  { section: 'household', label: 'Household', listSection: 'Household' },
  { section: 'other', label: 'Everything else', listSection: '' },
];
export const SECTION_IDS = SECTIONS.map((s) => s.section) as [ShopSection, ...ShopSection[]];

const SECTION_WORDS: Record<Exclude<ShopSection, 'other'>, string> = {
  produce: `apple, banana, orange, lemon, lime, grape, strawberry, raspberry, blueberry, berry, pear, peach, plum, melon, mango, avocado,
    potato, sweet potato, carrot, onion, spring onion, shallot, garlic, ginger, tomato, cherry tomato, cucumber, lettuce, salad, rocket,
    spinach, kale, cabbage, broccoli, cauliflower, courgette, aubergine, pepper, chilli, mushroom, leek, celery, parsnip, swede, beetroot,
    green bean, sugar snap, mangetout, asparagus, butternut squash, squash, pumpkin, sprout, pak choi, herb, basil, coriander, parsley,
    mint, thyme, rosemary, dill, chive, sage, veg, vegetable, fruit, sweetcorn cob, corn on the cob, radish, fennel, greens`,
  meat: `chicken, beef, pork, lamb, bacon, ham, sausage, mince, turkey, duck, gammon, chorizo, salami, steak, meatball, burger, fish, salmon,
    cod, haddock, mackerel, prawn, trout, sea bass, smoked salmon, lardon, pancetta, chipolata`,
  dairy: `milk, butter, cheese, cheddar, mozzarella, parmesan, feta, halloumi, cream, yoghurt, creme fraiche, egg, custard, paneer,
    mascarpone, ricotta, soured cream, double cream, single cream, cream cheese, margarine, spread, oat milk, soya milk, almond milk`,
  bakery: `bread, loaf, roll, bun, bagel, baguette, wrap, tortilla, pitta, naan, crumpet, muffin, croissant, brioche, sourdough, ciabatta`,
  tins: `chopped tomato, tinned tomato, plum tomato, passata, tomato puree, baked bean, kidney bean, chickpea, butter bean, black bean,
    cannellini bean, lentil tin, tuna, sardine, coconut milk, sweetcorn, soup, pesto, curry paste, mayonnaise, ketchup, mustard, jam,
    honey, peanut butter, marmite, olive, pickle, chutney, salsa, tin, jar, mango chutney, tomato ketchup, brown sauce`,
  cupboard: `pasta, spaghetti, penne, fusilli, macaroni, lasagne sheet, rice, noodle, couscous, lentil, flour, sugar, salt, salt and pepper,
    black pepper, white pepper, ground pepper, oil, olive oil, vegetable oil, sunflower oil, sesame oil, vinegar, stock, stock cube, stock pot, gravy, gravy granule,
    spice, cumin, paprika, smoked paprika, turmeric, curry powder, chilli powder, chilli flake, oregano, mixed herb, dried herb,
    bay leaf, cinnamon, nutmeg, garam masala, coriander seed, ground coriander, ground cumin, soya sauce, worcestershire sauce, oat,
    porridge oat, cereal, breadcrumb, baking powder, yeast, cornflour, cocoa, chocolate, raisin, sultana, nut, almond, seed, cracker,
    biscuit, tea, coffee, fajita seasoning, seasoning, dried, red lentil, tomato sauce`,
  frozen: `frozen, ice cream, fish finger, frozen pea, oven chip, ice`,
  drinks: `juice, squash drink, cola, lemonade, water, wine, beer, cider`,
  household: `kitchen roll, foil, cling film, baking paper, washing up liquid, bin bag, napkin, toilet roll, dishwasher tablet`,
};

interface SectionPhrase {
  section: ShopSection;
  phrase: string;
  size: number;
}
const SECTION_PHRASES: SectionPhrase[] = (Object.entries(SECTION_WORDS) as [ShopSection, string][]).flatMap(([section, list]) =>
  list
    .split(',')
    .map((w) => tokens(w).join(' '))
    .filter(Boolean)
    .map((phrase) => ({ section, phrase, size: phrase.split(' ').length + (phrase === 'frozen' || phrase === 'dried' ? 5 : 0) })),
);

/** Best guess at where in the shop an ingredient lives. The longest known phrase wins ("chicken stock cube" is cupboard, not meat). */
export function guessSection(name: string): ShopSection {
  const text = ` ${tokens(name).join(' ')} `;
  let best: SectionPhrase | null = null;
  let bestAt = -1;
  for (const p of SECTION_PHRASES) {
    const at = text.lastIndexOf(` ${p.phrase} `);
    if (at < 0) continue;
    if (!best || p.size > best.size || (p.size === best.size && at > bestAt)) {
      best = p;
      bestAt = at;
    }
  }
  return best?.section ?? 'other';
}

/* ───────────────────────────── Tags ───────────────────────────── */

export const COMMON_TAGS = ['quick', 'batch-cook', 'freezer-friendly', 'kid favourite', 'vegetarian', 'vegan', 'one-pot', 'cheap', 'weekend', 'breakfast', 'lunch', 'packed lunch', 'pudding'];

/* ───────────────────────────── Starter recipes ───────────────────────────── */

type Ing = RecipeIngredient;
const i = (quantity: number | null, unit: string, name: string, section: ShopSection, note = '', optional = false): Ing => ({ quantity, unit, name, note, section, optional });

export interface StarterDef extends Required<Pick<RecipeInput, 'title' | 'description' | 'servings' | 'tags' | 'steps'>> {
  key: string;
  prepMinutes: number;
  cookMinutes: number;
  ingredients: Ing[];
}

export const STARTER_RECIPES: StarterDef[] = [
  {
    key: 'spag-bol',
    title: 'Spaghetti bolognese',
    description: 'The one everybody eats. Make double and freeze half for a night when nobody wants to cook.',
    servings: 4,
    prepMinutes: 10,
    cookMinutes: 35,
    tags: ['batch-cook', 'freezer-friendly', 'kid favourite'],
    ingredients: [
      i(1, 'tbsp', 'olive oil', 'cupboard'),
      i(1, '', 'onion', 'produce', 'finely chopped'),
      i(2, '', 'carrots', 'produce', 'grated'),
      i(2, 'clove', 'garlic', 'produce', 'crushed'),
      i(500, 'g', 'beef mince', 'meat'),
      i(2, 'tin', 'chopped tomatoes', 'tins', '400g each'),
      i(1, 'tbsp', 'tomato purée', 'tins'),
      i(1, '', 'beef stock cube', 'cupboard'),
      i(1, 'tsp', 'dried oregano', 'cupboard'),
      i(350, 'g', 'spaghetti', 'cupboard'),
      i(40, 'g', 'parmesan', 'dairy', 'grated, to serve', true),
    ],
    steps: [
      'Warm the oil in a big pan over a medium heat. Add the onion and carrot and cook for 5 minutes until soft, then stir in the garlic for a minute.',
      'Turn the heat up, add the mince and break it up with a wooden spoon. Cook until it is brown all over.',
      'Tip in the tomatoes and tomato purée, crumble in the stock cube and add the oregano with half a tin of water. Stir, then bubble gently for 25 minutes, stirring now and then.',
      'Meanwhile cook the spaghetti in a large pan of boiling salted water for the time on the packet. Drain.',
      'Taste the sauce and season. Serve on the spaghetti with cheese on top.',
    ],
  },
  {
    key: 'tray-chicken',
    title: 'One-tray chicken and roast veg',
    description: 'Everything goes in one tin and the oven does the work. Very little washing up.',
    servings: 4,
    prepMinutes: 15,
    cookMinutes: 45,
    tags: ['one-pot', 'weekend'],
    ingredients: [
      i(8, '', 'chicken thighs', 'meat', 'skin on, bone in'),
      i(700, 'g', 'new potatoes', 'produce', 'halved'),
      i(2, '', 'red onions', 'produce', 'cut into wedges'),
      i(2, '', 'peppers', 'produce', 'cut into chunks'),
      i(1, '', 'courgette', 'produce', 'thickly sliced'),
      i(4, 'clove', 'garlic', 'produce', 'left whole'),
      i(2, 'tbsp', 'olive oil', 'cupboard'),
      i(1, 'tsp', 'paprika', 'cupboard'),
      i(1, '', 'lemon', 'produce', 'cut into wedges'),
    ],
    steps: [
      'Heat the oven to 200°C (180°C fan), gas 6.',
      'Put the potatoes, onions, peppers, courgette and garlic in a large roasting tin. Add the oil, paprika and a good pinch of salt and pepper and toss with your hands.',
      'Sit the chicken on top, skin side up, and tuck the lemon wedges in around it.',
      'Roast for 45 minutes, turning the veg once, until the chicken skin is crisp and the juices run clear.',
      'Squeeze the roasted lemon over everything and bring the tin to the table.',
    ],
  },
  {
    key: 'veggie-chilli',
    title: 'Veggie bean chilli',
    description: 'Mild, filling and cheap. Good with rice, in wraps or on a jacket potato, and it freezes well.',
    servings: 6,
    prepMinutes: 10,
    cookMinutes: 30,
    tags: ['vegetarian', 'vegan', 'batch-cook', 'freezer-friendly', 'cheap'],
    ingredients: [
      i(1, 'tbsp', 'vegetable oil', 'cupboard'),
      i(2, '', 'onions', 'produce', 'chopped'),
      i(2, '', 'peppers', 'produce', 'chopped'),
      i(2, 'clove', 'garlic', 'produce', 'crushed'),
      i(2, 'tsp', 'ground cumin', 'cupboard'),
      i(2, 'tsp', 'paprika', 'cupboard'),
      i(0.5, 'tsp', 'mild chilli powder', 'cupboard', 'more if you like heat'),
      i(2, 'tin', 'chopped tomatoes', 'tins', '400g each'),
      i(2, 'tin', 'kidney beans', 'tins', 'drained'),
      i(1, 'tin', 'sweetcorn', 'tins', 'drained'),
      i(300, 'g', 'rice', 'cupboard', 'to serve'),
    ],
    steps: [
      'Heat the oil in a large pan. Cook the onions and peppers for 8 minutes until soft.',
      'Stir in the garlic, cumin, paprika and chilli powder and cook for a minute.',
      'Add the tomatoes, beans and sweetcorn with half a tin of water. Simmer for 20 minutes until thick.',
      'Cook the rice following the packet while the chilli bubbles.',
      'Season the chilli and serve on the rice.',
    ],
  },
  {
    key: 'tuna-pasta-bake',
    title: 'Cheesy tuna pasta bake',
    description: 'A cupboard dinner for the day before the big shop.',
    servings: 4,
    prepMinutes: 10,
    cookMinutes: 25,
    tags: ['kid favourite', 'cheap'],
    ingredients: [
      i(350, 'g', 'pasta shapes', 'cupboard'),
      i(2, 'tin', 'tuna', 'tins', 'drained'),
      i(1, 'tin', 'sweetcorn', 'tins', 'drained'),
      i(500, 'g', 'passata', 'tins'),
      i(1, 'tsp', 'dried oregano', 'cupboard'),
      i(120, 'g', 'cheddar', 'dairy', 'grated'),
    ],
    steps: [
      'Heat the oven to 200°C (180°C fan), gas 6. Cook the pasta in boiling salted water for 2 minutes less than the packet says, then drain.',
      'Tip the pasta into a baking dish. Stir in the tuna, sweetcorn, passata, oregano and half the cheese.',
      'Scatter the rest of the cheese over the top.',
      'Bake for 15 minutes until golden and bubbling.',
    ],
  },
  {
    key: 'sausage-mash',
    title: 'Sausages, mash and onion gravy',
    description: 'A proper midweek tea. Peas on the side.',
    servings: 4,
    prepMinutes: 10,
    cookMinutes: 30,
    tags: ['kid favourite'],
    ingredients: [
      i(8, '', 'pork sausages', 'meat'),
      i(1, 'kg', 'potatoes', 'produce', 'peeled and cut into chunks'),
      i(30, 'g', 'butter', 'dairy'),
      i(50, 'ml', 'milk', 'dairy'),
      i(2, '', 'onions', 'produce', 'thinly sliced'),
      i(1, 'tbsp', 'vegetable oil', 'cupboard'),
      i(4, 'tsp', 'gravy granules', 'cupboard'),
      i(300, 'g', 'frozen peas', 'frozen'),
    ],
    steps: [
      'Heat the oven to 200°C (180°C fan), gas 6. Put the sausages on a tray and cook for 25 minutes, turning halfway.',
      'Boil the potatoes in salted water for 15 to 20 minutes until a knife slides in easily. Drain, then mash with the butter and milk.',
      'While they cook, fry the onions gently in the oil for 15 minutes until soft and golden.',
      'Make up the gravy with 300ml boiling water, pour it over the onions and simmer for 2 minutes.',
      'Cook the peas for 3 minutes. Serve the sausages on the mash with the gravy over the top.',
    ],
  },
  {
    key: 'egg-fried-rice',
    title: 'Egg fried rice with peas',
    description: 'Ten minutes if you have leftover rice. Add whatever cooked veg or meat needs using up.',
    servings: 4,
    prepMinutes: 5,
    cookMinutes: 10,
    tags: ['quick', 'vegetarian', 'cheap'],
    ingredients: [
      i(600, 'g', 'cooked rice', 'cupboard', 'cold — about 250g uncooked'),
      i(2, 'tbsp', 'vegetable oil', 'cupboard'),
      i(4, '', 'eggs', 'dairy', 'beaten'),
      i(200, 'g', 'frozen peas', 'frozen'),
      i(4, '', 'spring onions', 'produce', 'sliced'),
      i(2, 'tbsp', 'soy sauce', 'cupboard'),
    ],
    steps: [
      'Heat half the oil in a wok or large frying pan over a high heat. Pour in the eggs, let them set for a few seconds, then scramble and tip onto a plate.',
      'Add the rest of the oil, then the rice and peas. Stir-fry for 4 to 5 minutes until the rice is piping hot.',
      'Stir the egg back in with the spring onions and soy sauce. Serve straight away.',
    ],
  },
  {
    key: 'chicken-fajitas',
    title: 'Chicken fajitas',
    description: 'Put everything in the middle of the table and let everyone build their own.',
    servings: 4,
    prepMinutes: 10,
    cookMinutes: 12,
    tags: ['quick', 'kid favourite'],
    ingredients: [
      i(3, '', 'chicken breasts', 'meat', 'cut into strips'),
      i(2, '', 'peppers', 'produce', 'sliced'),
      i(1, '', 'red onion', 'produce', 'sliced'),
      i(1, 'tbsp', 'vegetable oil', 'cupboard'),
      i(2, 'tsp', 'paprika', 'cupboard'),
      i(1, 'tsp', 'ground cumin', 'cupboard'),
      i(8, '', 'tortilla wraps', 'bakery'),
      i(100, 'g', 'cheddar', 'dairy', 'grated'),
      i(150, 'ml', 'soured cream', 'dairy', '', true),
      i(1, 'jar', 'salsa', 'tins', '', true),
    ],
    steps: [
      'Toss the chicken with the paprika, cumin and a pinch of salt.',
      'Heat the oil in a large frying pan over a high heat. Fry the chicken for 5 minutes until golden.',
      'Add the peppers and onion and cook for another 5 minutes. Check the chicken is cooked through.',
      'Warm the wraps in the microwave for 30 seconds. Serve with the cheese, soured cream and salsa.',
    ],
  },
  {
    key: 'tomato-lentil-soup',
    title: 'Tomato and red lentil soup',
    description: 'Thick, warming and made from the cupboard. Lovely with cheese on toast.',
    servings: 4,
    prepMinutes: 5,
    cookMinutes: 25,
    tags: ['vegetarian', 'vegan', 'batch-cook', 'freezer-friendly', 'cheap', 'lunch'],
    ingredients: [
      i(1, 'tbsp', 'olive oil', 'cupboard'),
      i(1, '', 'onion', 'produce', 'chopped'),
      i(2, '', 'carrots', 'produce', 'chopped'),
      i(150, 'g', 'red lentils', 'cupboard', 'rinsed'),
      i(2, 'tin', 'chopped tomatoes', 'tins', '400g each'),
      i(1, '', 'vegetable stock cube', 'cupboard'),
      i(1, 'tsp', 'ground cumin', 'cupboard'),
    ],
    steps: [
      'Heat the oil in a large pan and cook the onion and carrots for 5 minutes.',
      'Stir in the cumin, then add the lentils, tomatoes and stock cube with 700ml boiling water.',
      'Simmer for 20 minutes until the lentils have collapsed.',
      'Blend until smooth (or leave it chunky) and season to taste.',
    ],
  },
  {
    key: 'baked-salmon',
    title: 'Baked salmon, new potatoes and greens',
    description: 'Feels like a treat and is on the table in under half an hour.',
    servings: 4,
    prepMinutes: 5,
    cookMinutes: 20,
    tags: ['quick'],
    ingredients: [
      i(4, '', 'salmon fillets', 'meat'),
      i(750, 'g', 'new potatoes', 'produce'),
      i(300, 'g', 'green beans', 'produce', 'trimmed'),
      i(1, '', 'lemon', 'produce', 'half sliced, half in wedges'),
      i(1, 'tbsp', 'olive oil', 'cupboard'),
      i(20, 'g', 'butter', 'dairy'),
    ],
    steps: [
      'Heat the oven to 200°C (180°C fan), gas 6. Boil the potatoes in salted water for 15 to 20 minutes until tender.',
      'Put the salmon on a lined tray, drizzle with the oil, season and lay the lemon slices on top. Bake for 12 to 15 minutes.',
      'Add the green beans to the potato pan for the last 4 minutes.',
      'Drain the veg and toss with the butter. Serve with the salmon and lemon wedges.',
    ],
  },
  {
    key: 'jacket-potatoes',
    title: 'Jacket potatoes with beans and cheese',
    description: 'Hardly any work. Start the potatoes in the microwave if you are short of time.',
    servings: 4,
    prepMinutes: 5,
    cookMinutes: 60,
    tags: ['vegetarian', 'cheap'],
    ingredients: [
      i(4, '', 'baking potatoes', 'produce'),
      i(2, 'tin', 'baked beans', 'tins'),
      i(120, 'g', 'cheddar', 'dairy', 'grated'),
      i(30, 'g', 'butter', 'dairy'),
    ],
    steps: [
      'Heat the oven to 200°C (180°C fan), gas 6. Prick the potatoes all over with a fork and rub with a little oil and salt.',
      'Bake straight on the oven shelf for about an hour, until crisp outside and soft in the middle. (Or microwave for 8 minutes first, then bake for 20.)',
      'Warm the beans in a small pan.',
      'Split the potatoes, add butter, then spoon over the beans and pile on the cheese.',
    ],
  },
  {
    key: 'chickpea-curry',
    title: 'Mild chickpea and spinach curry',
    description: 'Creamy, gentle and ready in the time it takes to cook the rice.',
    servings: 4,
    prepMinutes: 5,
    cookMinutes: 20,
    tags: ['quick', 'vegetarian', 'vegan', 'cheap'],
    ingredients: [
      i(1, 'tbsp', 'vegetable oil', 'cupboard'),
      i(1, '', 'onion', 'produce', 'chopped'),
      i(2, 'clove', 'garlic', 'produce', 'crushed'),
      i(2, 'tbsp', 'mild curry powder', 'cupboard'),
      i(2, 'tin', 'chickpeas', 'tins', 'drained'),
      i(1, 'tin', 'coconut milk', 'tins'),
      i(1, 'tin', 'chopped tomatoes', 'tins'),
      i(200, 'g', 'spinach', 'produce'),
      i(300, 'g', 'rice', 'cupboard', 'to serve'),
    ],
    steps: [
      'Put the rice on to cook following the packet.',
      'Heat the oil in a large pan and soften the onion for 5 minutes. Add the garlic and curry powder and stir for a minute.',
      'Add the chickpeas, coconut milk and tomatoes. Simmer for 10 minutes.',
      'Stir in the spinach a handful at a time until it wilts. Season and serve with the rice.',
    ],
  },
  {
    key: 'cottage-pie',
    title: 'Cottage pie',
    description: 'A big dish of comfort. Make two and put one in the freezer before baking.',
    servings: 6,
    prepMinutes: 20,
    cookMinutes: 50,
    tags: ['batch-cook', 'freezer-friendly', 'weekend'],
    ingredients: [
      i(1, 'tbsp', 'vegetable oil', 'cupboard'),
      i(1, '', 'onion', 'produce', 'chopped'),
      i(3, '', 'carrots', 'produce', 'diced'),
      i(750, 'g', 'beef mince', 'meat'),
      i(2, 'tbsp', 'tomato purée', 'tins'),
      i(1, 'tbsp', 'Worcestershire sauce', 'cupboard'),
      i(2, '', 'beef stock cubes', 'cupboard'),
      i(200, 'g', 'frozen peas', 'frozen'),
      i(1.2, 'kg', 'potatoes', 'produce', 'peeled and cut into chunks'),
      i(40, 'g', 'butter', 'dairy'),
      i(75, 'ml', 'milk', 'dairy'),
    ],
    steps: [
      'Heat the oil in a large pan and cook the onion and carrots for 5 minutes. Add the mince and brown it well.',
      'Stir in the tomato purée and Worcestershire sauce, crumble in the stock cubes and add 400ml boiling water. Simmer for 20 minutes, then stir in the peas.',
      'Meanwhile boil the potatoes for 15 to 20 minutes until tender. Drain and mash with the butter and milk.',
      'Heat the oven to 200°C (180°C fan), gas 6. Spoon the mince into a baking dish, cover with the mash and rough up the top with a fork.',
      'Bake for 25 minutes until golden on top and bubbling at the edges.',
    ],
  },
  {
    key: 'porridge',
    title: 'Porridge with banana',
    description: 'A warm start that keeps everyone going until lunch.',
    servings: 4,
    prepMinutes: 2,
    cookMinutes: 6,
    tags: ['breakfast', 'quick', 'vegetarian', 'cheap'],
    ingredients: [
      i(160, 'g', 'porridge oats', 'cupboard'),
      i(800, 'ml', 'milk', 'dairy'),
      i(2, '', 'bananas', 'produce', 'sliced'),
      i(4, 'tsp', 'honey', 'tins', '', true),
    ],
    steps: [
      'Put the oats and milk in a pan over a medium heat.',
      'Bring to a gentle simmer and stir for 4 to 5 minutes until thick and creamy.',
      'Spoon into bowls and top with the banana and a drizzle of honey.',
    ],
  },
];

/* ───────────────────────────── Rough prices ───────────────────────────── */

export interface RoughPrice {
  name: string;
  /** Pounds for `quantity` `unit`. */
  price: number;
  quantity: number;
  unit: string;
  /** Grams in one item (or one tin, jar…), so "2 onions" can be priced from a per-kg figure and "400 g" from a per-tin one. */
  eachG?: number;
  /** Other units as a fraction of the priced quantity: a clove is about a tenth of a bulb of garlic. */
  alt?: Record<string, number>;
}

const kg = (name: string, price: number, eachG?: number): RoughPrice => ({ name, price, quantity: 1, unit: 'kg', eachG });
const each = (name: string, price: number, eachG?: number, alt?: Record<string, number>): RoughPrice => ({ name, price, quantity: 1, unit: '', eachG, alt });
const per = (name: string, price: number, quantity: number, unit: string, eachG?: number): RoughPrice => ({ name, price, quantity, unit, eachG });

/** Rough typical UK supermarket prices (own-brand, 2025–26). A guide only. */
export const ROUGH_PRICES: RoughPrice[] = [
  // Fruit & veg
  kg('onion', 1.0, 150),
  kg('carrot', 0.7, 80),
  kg('potato', 0.9, 200),
  kg('baking potato', 1.0, 250),
  kg('sweet potato', 1.3, 250),
  each('garlic', 0.25, 40, { clove: 0.1, bulb: 1, head: 1 }),
  each('pepper', 0.6, 160),
  each('courgette', 0.5, 200),
  each('lemon', 0.35, 100),
  each('lime', 0.3, 70),
  each('banana', 0.18, 120),
  each('apple', 0.35, 130),
  each('cucumber', 0.8, 350),
  each('broccoli', 0.85, 350, { head: 1 }),
  each('cauliflower', 1.1, 600, { head: 1 }),
  each('avocado', 0.9, 170),
  each('aubergine', 0.9, 300),
  each('leek', 0.55, 180),
  kg('tomato', 2.2, 90),
  kg('mushroom', 3.6, 20),
  kg('spinach', 5.0),
  kg('green bean', 5.0),
  kg('butternut squash', 1.3, 900),
  each('spring onion', 0.08, 15, { bunch: 8 }),
  each('ginger', 0.5, 60),
  each('chilli', 0.2, 15),
  per('salad', 1.0, 1, 'bag', 120),
  // Meat & fish
  kg('beef mince', 6.5),
  kg('mince', 6.5),
  kg('chicken breast', 7.0, 170),
  kg('chicken thigh', 3.8, 130),
  kg('chicken', 4.5),
  kg('sausage', 5.5, 57),
  kg('bacon', 8.0, 30),
  kg('salmon', 16.0, 120),
  kg('cod', 13.0, 130),
  kg('lamb mince', 9.0),
  kg('pork mince', 5.5),
  kg('ham', 9.0),
  kg('prawn', 13.0),
  kg('chorizo', 11.0),
  // Dairy & eggs
  per('milk', 1.2, 1, 'l'),
  kg('butter', 8.0),
  kg('cheddar', 7.0),
  kg('cheese', 7.5),
  kg('mozzarella', 6.5, 125),
  kg('parmesan', 17.0),
  each('egg', 0.25, 60),
  per('double cream', 3.7, 1, 'l'),
  per('soured cream', 3.3, 1, 'l'),
  per('cream', 3.7, 1, 'l'),
  kg('yoghurt', 2.2),
  kg('creme fraiche', 3.3),
  kg('feta', 7.5),
  kg('halloumi', 10.0),
  // Bakery
  per('bread', 1.2, 1, 'loaf', 800),
  each('tortilla wrap', 0.15, 60),
  each('wrap', 0.15, 60),
  each('pitta', 0.12, 60),
  each('naan', 0.5, 130),
  each('roll', 0.25, 60),
  each('burger bun', 0.25, 60),
  // Tins & jars
  per('chopped tomato', 0.5, 1, 'tin', 400),
  per('kidney bean', 0.55, 1, 'tin', 400),
  per('chickpea', 0.6, 1, 'tin', 400),
  per('baked bean', 0.5, 1, 'tin', 400),
  per('butter bean', 0.6, 1, 'tin', 400),
  per('black bean', 0.65, 1, 'tin', 400),
  per('sweetcorn', 0.6, 1, 'tin', 200),
  per('tuna', 0.9, 1, 'tin', 145),
  per('coconut milk', 1.0, 1, 'tin', 400),
  kg('passata', 1.5),
  kg('tomato puree', 4.0),
  per('salsa', 1.2, 1, 'jar', 300),
  per('pesto', 1.4, 1, 'jar', 190),
  kg('honey', 5.0),
  kg('peanut butter', 5.0),
  kg('mayonnaise', 3.5),
  // Cupboard
  kg('pasta', 1.2),
  kg('spaghetti', 1.2),
  kg('pasta shape', 1.2),
  kg('macaroni', 1.2),
  kg('penne', 1.2),
  kg('rice', 1.6),
  kg('noodle', 3.0),
  kg('red lentil', 2.6),
  kg('lentil', 2.6),
  kg('flour', 0.8),
  kg('sugar', 1.2),
  kg('oat', 1.1),
  kg('couscous', 2.2),
  kg('breadcrumb', 3.0),
  per('olive oil', 7.5, 1, 'l'),
  per('vegetable oil', 2.2, 1, 'l'),
  per('sunflower oil', 2.2, 1, 'l'),
  per('oil', 2.2, 1, 'l'),
  per('soya sauce', 6.0, 1, 'l'),
  per('worcestershire sauce', 8.0, 1, 'l'),
  per('vinegar', 2.0, 1, 'l'),
  each('stock cube', 0.12, 10, { cube: 1 }),
  kg('gravy granule', 5.0),
  kg('cumin', 25.0),
  kg('paprika', 22.0),
  kg('oregano', 55.0),
  kg('curry powder', 20.0),
  kg('chilli powder', 22.0),
  kg('turmeric', 22.0),
  kg('cinnamon', 25.0),
  kg('mixed herb', 55.0),
  // Frozen
  kg('pea', 1.6),
  kg('fish finger', 5.5, 28),
  kg('oven chip', 1.6),
];

/* ───────────────────────────── Storage lives ───────────────────────────── */

interface LifeDef {
  label: string;
  /** Typical best-quality life in the freezer, days. */
  freezerDays: number;
  words: string;
}

/** Typical best-quality freezer lives. Frozen food stays safe for longer; this is about when to use it by for it to still be good. */
const FREEZER_LIFE: LifeDef[] = [
  { label: 'Cooked meals and leftovers', freezerDays: 90, words: 'leftover, cooked, stew, casserole, chilli, curry, bolognese, soup, sauce, lasagne, pie, portion, batch, ragu, stock, gravy, meal' },
  { label: 'Raw mince and burgers', freezerDays: 120, words: 'mince, burger, meatball' },
  { label: 'Sausages and bacon', freezerDays: 60, words: 'sausage, bacon, chipolata, ham, gammon, chorizo' },
  { label: 'Raw chicken and turkey', freezerDays: 270, words: 'chicken, turkey, duck, poultry' },
  { label: 'Raw meat', freezerDays: 180, words: 'beef, pork, lamb, steak, chop, joint, meat, venison, brisket, rib' },
  { label: 'Oily fish', freezerDays: 90, words: 'salmon, mackerel, trout, sardine, tuna' },
  { label: 'Fish and seafood', freezerDays: 180, words: 'fish, cod, haddock, prawn, pollock, seafood, fish finger, scampi' },
  { label: 'Bread and baking', freezerDays: 90, words: 'bread, loaf, roll, bun, bagel, wrap, pitta, naan, crumpet, muffin, croissant, cake, pastry, dough, pizza base' },
  { label: 'Ice cream', freezerDays: 60, words: 'ice cream, ice lolly, lolly, sorbet' },
  { label: 'Fruit', freezerDays: 240, words: 'berry, fruit, banana, mango, raspberry, strawberry, blueberry, cherry' },
  { label: 'Vegetables', freezerDays: 300, words: 'pea, sweetcorn, spinach, veg, vegetable, bean, broccoli, carrot, chip, potato, onion, pepper, herb' },
  { label: 'Cheese and butter', freezerDays: 180, words: 'cheese, butter, cheddar, mozzarella' },
  { label: 'Pizza and ready meals', freezerDays: 90, words: 'pizza, ready meal, nugget, kiev' },
];
const LIFE_PHRASES = FREEZER_LIFE.flatMap((d) =>
  d.words
    .split(',')
    .map((w) => tokens(w).join(' '))
    .filter(Boolean)
    .map((phrase) => ({ def: d, phrase })),
);
const DEFAULT_FREEZER = { label: 'Frozen food', freezerDays: 90 };

function months(days: number): string {
  const m = Math.round(days / 30);
  return m <= 1 ? 'a month' : `${m} months`;
}

/**
 * A typical date to use something by, from its name and where it is kept — only ever a suggestion.
 * Freezer: best-quality life by type. Fridge: only for things that came out of the freezer or were cooked
 * (pass `defrosted`). Cupboard: nothing (read the packet).
 */
export function storageLife(name: string, place: StorePlace, opts: { defrosted?: boolean } = {}): { label: string; days: number; dateKind: DateKind; text: string } | null {
  const text = ` ${tokens(name).join(' ')} `;
  if (place === 'freezer') {
    let found: { def: LifeDef; phrase: string } | null = null;
    // The first list that matches wins, so "chicken curry" is a cooked meal, not raw chicken.
    for (const p of LIFE_PHRASES) {
      if (text.includes(` ${p.phrase} `) && (!found || FREEZER_LIFE.indexOf(p.def) < FREEZER_LIFE.indexOf(found.def))) found = p;
    }
    const d = found?.def ?? DEFAULT_FREEZER;
    return { label: d.label, days: d.freezerDays, dateKind: 'best-before', text: `Best within ${months(d.freezerDays)} in the freezer` };
  }
  if (place === 'fridge') {
    if (opts.defrosted) return { label: 'Defrosted food', days: 1, dateKind: 'use-by', text: 'Use within a day of defrosting' };
    if (/ (leftover|cooked) /.test(text)) return { label: 'Leftovers', days: 2, dateKind: 'use-by', text: 'Eat leftovers within two days' };
  }
  return null;
}
