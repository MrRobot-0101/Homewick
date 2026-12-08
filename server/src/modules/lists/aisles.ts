/**
 * Built-in UK supermarket aisle map for shopping lists.
 *
 * `aisleFor("Semi-skimmed milk")` → "Dairy & eggs". Matching is case, accent
 * and plural tolerant and works on whole words. In English the last noun says
 * what a thing is ("chicken soup" is soup, "red onion chutney" is chutney,
 * "cream crackers" are crackers), so the known phrase that ends nearest the
 * end of the text wins, and at the same position the longest one wins
 * ("peanut butter" beats "butter", "toilet roll" beats "roll").
 */
import { dict, tokens } from './text.js';

export const AISLES = [
  'Fruit & veg',
  'Bakery',
  'Dairy & eggs',
  'Meat & fish',
  'Frozen',
  'Cupboard',
  'Drinks',
  'Household',
  'Toiletries',
  'Baby',
  'Pets',
  'Other',
] as const;
export type Aisle = (typeof AISLES)[number];

/** Comma/newline separated keywords and phrases per aisle. Written singular or plural; either form is matched. */
const KEYWORDS: Record<Exclude<Aisle, 'Other'>, string> = {
  'Fruit & veg': `
    apple, banana, orange, satsuma, clementine, tangerine, mandarin, easy peeler, lemon, lime, grape, strawberry,
    raspberry, blueberry, blackberry, cherry, pear, peach, nectarine, plum, apricot, melon, watermelon, pineapple,
    mango, kiwi, avocado, pomegranate, grapefruit, fig, rhubarb, berries, fruit, passion fruit, papaya, lychee,
    cranberry, coconut, potato, sweet potato, new potato, baking potato, jacket potato, carrot, onion,
    red onion, spring onion, shallot, garlic, ginger, tomato, cherry tomato, vine tomato, cucumber, lettuce,
    iceberg, little gem, salad, salad bag, rocket, spinach, kale, cabbage, red cabbage, broccoli, tenderstem,
    cauliflower, courgette, aubergine, pepper, bell pepper, chilli, jalapeno, mushroom, leek, celery, parsnip,
    swede, turnip, beetroot, radish, corn on the cob, baby corn, green bean, runner bean, broad bean, fine bean,
    mangetout, sugar snap, sugar snap pea, asparagus, butternut, butternut squash, pumpkin, sprout,
    brussels sprout, pak choi, bok choy, fennel, herb, fresh herb, basil, coriander, parsley, mint, thyme,
    rosemary, dill, chive, sage, bay leaf, lemongrass, veg, veggies, vegetable, stir fry, beansprout,
    plantain, okra, watercress, cress, celeriac, artichoke, chard, cavolo nero, greens, spring greens,
    marrow, samphire, edamame, flowers, bouquet
  `,
  Bakery: `
    bread, loaf, white bread, brown bread, wholemeal bread, sliced bread, roll, bread roll, bun, burger bun,
    hot dog bun, hot dog roll, bap, bagel, baguette, wrap, tortilla, tortilla wrap, pitta, pitta bread, naan,
    naan bread, chapati, crumpet, muffin, english muffin, croissant, pain au chocolat, brioche, scone, teacake,
    hot cross bun, iced bun, chelsea bun, sourdough, ciabatta, focaccia, flatbread, doughnut, cake,
    birthday cake, cupcake, fairy cake, pancake, scotch pancake, waffle, pastry, danish, danish pastry,
    cinnamon swirl, cinnamon roll, garlic bread, malt loaf, soreen, tiger bread, tiger loaf, flapjack, brownie,
    mince pie, apple pie, cherry pie, lemon meringue pie, crumble, tart, bakewell, eclair, swiss roll,
    fruit loaf, panettone, stollen, sausage roll, cookie, sandwich thins, thins, part baked, petit pain, cob,
    farmhouse loaf, cheese straw, cheese twist
  `,
  'Dairy & eggs': `
    milk, semi skimmed, skimmed, whole milk, oat milk, almond milk, soya milk, soy milk, lactose free milk,
    butter, margarine, spread, lurpak, flora, clover, anchor, cheese, cheddar, mozzarella, parmesan, feta,
    halloumi, brie, camembert, stilton, cream cheese, cottage cheese, soft cheese, mascarpone, ricotta, paneer,
    babybel, cheese string, cheestring, dairylea, grated cheese, red leicester, gouda, edam, goats cheese,
    emmental, gruyere, wensleydale, philadelphia, boursin, yoghurt, greek yoghurt, natural yoghurt,
    fromage frais, petit filous, actimel, yakult, kefir, cream, double cream, single cream, whipping cream,
    soured cream, sour cream, creme fraiche, clotted cream, squirty cream, custard, egg, free range egg,
    quark, buttermilk, hummus, houmous, coleslaw, guacamole, tzatziki, dip, fresh pasta, fresh soup,
    cheesecake, trifle, rice pudding, mousse, tofu, oatly, alpro
  `,
  'Meat & fish': `
    chicken, chicken breast, chicken thigh, chicken wing, chicken drumstick, whole chicken, roast chicken,
    cooked chicken, beef, mince, beef mince, lamb mince, pork mince, turkey mince, steak, sirloin,
    rump, ribeye, pork, pork chop, pork loin, pork belly, pulled pork, lamb, lamb chop, leg of lamb, bacon,
    back bacon, streaky bacon, lardon, pancetta, sausage, chipolata, cocktail sausage, ham, sliced ham, gammon,
    turkey, duck, chorizo, salami, pepperoni, prosciutto, parma ham, burger, beef burger, meatball, rib, joint,
    roasting joint, brisket, liver, kidney, venison, meat, cooked meat, hot dog, frankfurter, black pudding,
    haggis, pate, kebab, drumstick, fillet, salmon, smoked salmon, cod, haddock, smoked haddock, prawn,
    king prawn, mackerel, smoked mackerel, sea bass, trout, kipper, fish, white fish, fishcake, fish cake,
    tuna steak, crab, crab stick, mussel, squid, scallop, seafood, pie, pork pie, steak pie, chicken pie,
    scotch egg, pasty, cornish pasty
  `,
  Frozen: `
    ice cream, ice lolly, ice pop, lolly, fish finger, chips, oven chips, french fries, fries,
    sweet potato fries, potato waffle, hash brown, peas, garden peas, petits pois, pizza, ice, ice cube,
    sorbet, magnum, cornetto, choc ice, chicken nugget, nugget, kiev, chicken kiev, chicken dipper,
    yorkshire pudding, potato wedge, wedges, onion ring, scampi, battered fish, breaded fish, veggie burger,
    veggie sausage, veggie mince, vegan burger, vegan sausage, veggie finger, smiley faces, croquette, gyoza,
    spring roll, ready meal, cottage pie, shepherds pie, fish pie, mixed veg, viennetta, arctic roll,
    ben and jerrys, haagen dazs, linda mccartney, birds eye
  `,
  Cupboard: `
    pasta, spaghetti, penne, fusilli, macaroni, lasagne, lasagne sheet, tagliatelle, noodle, egg noodle,
    rice, basmati, long grain rice, risotto rice, microwave rice, couscous, quinoa, bulgur, lentil, chickpea,
    beans, baked beans, kidney beans, black beans, butter beans, cannellini, mushy peas, sweetcorn,
    chopped tomatoes, plum tomatoes, passata, tomato puree, tomato paste, sundried, soup, stock, stock cube,
    stock pot, gravy, gravy granules, bisto, oxo, flour, plain flour, self raising flour, bread flour,
    cornflour, sugar, caster sugar, icing sugar, brown sugar, demerara, sweetener, baking powder, baking soda,
    bicarbonate, bicarbonate of soda, yeast, salt, sea salt, black pepper, white pepper, ground pepper,
    peppercorn, salt and pepper, spice, paprika, cumin, turmeric, cinnamon, nutmeg, curry powder,
    chilli powder, chilli flakes, garlic powder, garlic granules, ground ginger, oregano, mixed herbs,
    garam masala, five spice, seasoning, vanilla, vanilla extract, food colouring, oil, olive oil,
    vegetable oil, sunflower oil, rapeseed oil, sesame oil, oil spray, cooking spray, frylight, fry light,
    vinegar, balsamic, soy sauce, ketchup, mayonnaise, mayo, mustard, brown sauce, bbq sauce, salad cream,
    salad dressing, dressing, sauce, pasta sauce, curry sauce, stir fry sauce, pesto, paste, curry paste,
    chutney, mango chutney, pickle, branston, gherkin, capers, olives, salsa, jam, marmalade, honey,
    peanut butter, almond butter, nut butter, marmite, nutella, chocolate spread, lemon curd, curd, syrup,
    golden syrup, maple syrup, treacle, cereal, cornflakes, weetabix, porridge, oats, porridge oats, granola,
    muesli, shreddies, cheerios, rice krispies, coco pops, bran flakes, crunchy nut, crisps, pringles,
    tortilla chips, nachos, doritos, monster munch, biscuit, digestive, hobnob, shortbread, rich tea, bourbon,
    custard cream, jaffa cake, cracker, cream cracker, oatcake, rice cake, ryvita, crispbread, breadstick,
    chocolate, chocolate bar, chocolate orange, chocolate chips, kitkat, kinder, kinder egg, creme egg,
    sweets, haribo, wine gums, jelly babies, pastilles, polo, tic tac, mint imperial, after eight, lollipop,
    chewing gum, gum, popcorn, nuts, peanuts, almonds, cashews, walnuts, pistachios, raisins, sultanas,
    dried fruit, dates, prunes, seeds, sesame seeds, chia, cereal bar, snack bar, tuna, sardines, anchovies,
    corned beef, spam, coconut milk, coconut cream, condensed milk, evaporated milk, milk powder,
    desiccated coconut, taco, taco shell, fajita kit, fajita, poppadom, stuffing, breadcrumbs, custard powder,
    jelly, cocoa, cake mix, sprinkles, icing, marzipan, mincemeat, pot noodle, super noodles, cup a soup,
    instant mash, smash, lemon juice, lime juice, worcestershire sauce, sriracha, hot sauce,
    sweet chilli sauce, hoisin, tahini, tinned tomatoes, tinned tuna, easter egg, advent calendar,
    selection box, croutons, pasta bake, cooking sauce, dolmio, ice cream cone, ice cream wafer, cone, wafer
  `,
  Drinks: `
    water, sparkling water, still water, bottled water, coconut water, juice, orange juice, apple juice,
    fruit juice, squash, orange squash, cordial, coke, coca cola, diet coke, coke zero, cola, pepsi,
    pepsi max, lemonade, fanta, sprite, 7up, tango, dr pepper, tonic, tonic water, soda, soda water,
    fizzy drink, pop, energy drink, red bull, monster, lucozade, ribena, vimto, irn bru, fruit shoot,
    capri sun, robinsons, tea, tea bags, teabags, green tea, herbal tea, peppermint tea, earl grey, coffee,
    instant coffee, ground coffee, coffee beans, coffee pods, coffee capsules, decaf, nescafe, hot chocolate,
    horlicks, ovaltine, beer, lager, ale, ginger ale, ginger beer, cider, wine, red wine, white wine,
    rose wine, prosecco, champagne, cava, gin, vodka, whisky, whiskey, rum, brandy, baileys, pimms, smoothie,
    milkshake, kombucha, drink
  `,
  Household: `
    toilet roll, loo roll, toilet paper, loo paper, toilet tissue, kitchen roll, kitchen towel, paper towel,
    bin bags, bin liners, black bags, refuse sacks, caddy liners, compost bags, washing up liquid, dish soap,
    washing, washing powder, washing liquid, washing tablets, washing pods, laundry, laundry detergent,
    detergent, non bio, fabric conditioner, fabric softener, softener, stain remover, vanish, dishwasher,
    dishwasher tablets, dishwasher salt, rinse aid, bleach, cleaner, toilet cleaner, toilet duck, oven cleaner,
    floor cleaner, glass cleaner, bathroom cleaner, kitchen cleaner, cleaning spray, antibacterial spray,
    antibac spray, antibacterial, antibacterial wipes, cleaning wipes, surface wipes, floor wipes,
    toilet wipes, dettol wipes, disinfectant, descaler, limescale, limescale remover, soda crystals,
    air freshener, febreze, zoflora, fairy, fairy liquid, persil, ariel, comfort, lenor, domestos, dettol,
    cif, flash, sponge, scourer, cloth, dishcloth, j cloth, microfibre cloth, duster, tea towel, foil,
    tin foil, kitchen foil, cling film, baking paper, greaseproof paper, parchment, sandwich bags,
    freezer bags, food bags, batteries, light bulb, lightbulb, candle, tealight, tea light, matches,
    firelighter, lighter, tissues, napkins, serviettes, mop, bucket, brush, toilet brush, dustpan,
    rubber gloves, marigolds, pegs, clothes pegs, string, sellotape, tape, glue, envelope, stamps,
    wrapping paper, gift wrap, gift bag, birthday card, card, vacuum bags, hoover bags, ironing water,
    carrier bags, paper plates, paper cups, straws, cocktail sticks, bbq charcoal, charcoal, logs, kindling,
    de icer, screenwash, plug in, washing line, shoe polish, drain unblocker, mouse trap, ant powder,
    fly spray, hot water bottle
  `,
  Toiletries: `
    shampoo, conditioner, hair conditioner, shower gel, body wash, wash, soap, hand wash, hand soap, bar soap,
    toothpaste, tooth paste, toothbrush, tooth brush, toothbrush heads, mouthwash, floss, dental floss,
    interdental, deodorant, antiperspirant, razor, razor blades, shaving foam, shaving gel, shaving cream,
    moisturiser, moisturising cream, face cream, hand cream, body cream, foot cream, eye cream, night cream,
    body lotion, lotion, body butter, sun cream, suncream, sunscreen, sun lotion, after sun, aftersun,
    lip balm, vaseline, cotton wool, cotton buds, cotton pads, tampons, sanitary towels, sanitary pads,
    panty liners, plasters, paracetamol, ibuprofen, aspirin, calpol, nurofen, vitamins, multivitamins,
    tablets, cough medicine, cough syrup, lemsip, strepsils, throat lozenges, antihistamine,
    hayfever tablets, rennie, gaviscon, bandage, antiseptic, antiseptic cream, savlon, germolene, hair gel,
    hairspray, hair spray, body spray, face wash, cleanser, micellar water, make up remover, face wipes,
    makeup wipes, cleansing wipes, nail varnish, nail polish, nail varnish remover, bubble bath, bath bomb,
    hand sanitiser, hand gel, sanitiser, contact lens solution, condoms, perfume, aftershave, hair dye,
    hair bobbles, hair bands, comb, hairbrush, hair brush, talc, talcum powder, tweezers, nail clippers,
    pregnancy test, eye drops, ear buds, thermometer, heat pack, deep heat, corn plasters, denture tablets,
    incontinence pads, shower cap, flannel, loofah, makeup, mascara, foundation, lipstick
  `,
  Baby: `
    nappies, swim nappies, nappy bags, nappy sacks, nappy cream, sudocrem, pull ups, pampers, huggies, wipes,
    baby wipes, wet wipes, water wipes, baby food, baby milk, baby formula, formula, formula milk,
    follow on milk, toddler milk, growing up milk, aptamil, cow and gate, sma, hipp, ellas kitchen,
    baby pouches, baby rice, baby porridge, baby snacks, rusks, baby bath, baby shampoo, baby lotion, baby oil,
    baby powder, baby wash, baby bottles, bottle teats, teats, dummy, soother, teether, bibs, muslins,
    steriliser, sterilising tablets, milton, sippy cup, beaker, breast pads, nipple cream, teething gel,
    teething granules, baby calpol, baby sun cream, baby toothpaste, baby toothbrush, baby
  `,
  Pets: `
    dog food, cat food, pet food, kitten food, puppy food, dog treats, cat treats, dog biscuits, cat biscuits,
    dog chews, dog bone, cat litter, litter, poo bags, dog poo bags, dog toy, cat toy, cat milk, catnip,
    bird seed, bird food, fat balls, fish food, hamster food, hamster, rabbit food, guinea pig, guinea pig food,
    hay, sawdust, pet bedding, flea treatment, flea, wormer, worming tablets, dreamies, whiskas, felix,
    pedigree, iams, sheba, cesar, dentastix, bonio, dog, cat, kitten, puppy, pet
  `,
};

/**
 * Words that settle the aisle wherever they appear ("frozen chicken breast",
 * "tinned peaches"), unless the text names a pet or baby product.
 */
const MODIFIERS = dict<Aisle>({
  frozen: 'Frozen',
  quorn: 'Frozen',
  tinned: 'Cupboard',
  canned: 'Cupboard',
  dried: 'Cupboard',
  pickled: 'Cupboard',
  jarred: 'Cupboard',
});

const index = new Map<string, Aisle>();
let longestPhrase = 1;
for (const [aisle, list] of Object.entries(KEYWORDS) as [Aisle, string][]) {
  for (const keyword of list.split(/[,\n]/)) {
    const phrase = tokens(keyword);
    if (!phrase.length) continue;
    const key = phrase.join(' ');
    if (!index.has(key)) index.set(key, aisle);
    longestPhrase = Math.max(longestPhrase, phrase.length);
  }
}

/** How many distinct keywords and phrases the map knows. */
export const AISLE_KEYWORD_COUNT = index.size;

/** The supermarket aisle for an item's text; "Other" when nothing matches. */
export function aisleFor(text: string): Aisle {
  const toks = tokens(text);
  if (!toks.length) return 'Other';

  let match: { aisle: Aisle; length: number } | null = null;
  search: for (let end = toks.length; end >= 1; end--) {
    for (let length = Math.min(longestPhrase, end); length >= 1; length--) {
      const aisle = index.get(toks.slice(end - length, end).join(' '));
      if (aisle) {
        match = { aisle, length };
        break search;
      }
    }
  }

  // "tinned dog food" and "frozen baby food" still belong with the pet and baby things.
  if (match && match.length > 1 && (match.aisle === 'Pets' || match.aisle === 'Baby')) return match.aisle;
  for (const tok of toks) {
    const forced = MODIFIERS[tok];
    if (forced) return forced;
  }
  return match?.aisle ?? 'Other';
}
