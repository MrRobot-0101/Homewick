/**
 * Typical prices: what the family has told us (remembered and reused everywhere) on top of a
 * small built-in table of rough UK figures, and the sums that turn an amount of an ingredient
 * into pounds.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { PriceEntry, RecipeCost, RecipeIngredient } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { notFound, nowIso, parse } from '../../core/util.js';
import { ROUGH_PRICES, type RoughPrice } from './data.js';
import { canonUnit, matchKey, toBase } from './units.js';

export const priceMigrations: Migration[] = [
  {
    id: 'meals-006-prices',
    sql: `
      CREATE TABLE meals_prices (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        price REAL NOT NULL,
        quantity REAL NOT NULL DEFAULT 1,
        unit TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
    `,
  },
];

interface PriceRow {
  key: string;
  name: string;
  price: number;
  quantity: number;
  unit: string;
  updated_at: string;
}

const money = (n: number): number => Math.round(n * 100) / 100;

const ROUGH = new Map<string, RoughPrice>(ROUGH_PRICES.map((p) => [matchKey(p.name), p]));

interface Known {
  price: number;
  quantity: number;
  unit: string;
  rough: boolean;
  /** Conversion hints, borrowed from the built-in table when the family's own price has none. */
  eachG?: number;
  alt?: Record<string, number>;
}

export interface PriceBook {
  /** The price that applies to an ingredient name, the family's own first. */
  find(name: string): Known | null;
  /** Pounds for an amount of an ingredient; null when no price applies or the units cannot be compared. */
  cost(name: string, quantity: number | null, unit: string): { amount: number; rough: boolean } | null;
  /** Cost of a whole recipe. Ingredients with no amount (salt, a drizzle) are ignored; optional ones are left out. */
  recipeCost(ingredients: RecipeIngredient[], servings: number, manual: number | null): RecipeCost;
}

/** Pounds for `need` of something priced at `p`; null when the units cannot be related. */
export function priceFor(p: Known, quantity: number, unit: string): number | null {
  const need = toBase(quantity, unit);
  const priced = toBase(p.quantity, p.unit);
  if (priced.amount <= 0) return null;
  const perBase = p.price / priced.amount;
  if (need.family === priced.family && need.unit === priced.unit) return perBase * need.amount;
  const measured = (f: string) => f === 'mass' || f === 'volume';
  // Weight and volume are treated as 1 g ≈ 1 ml: near enough for a rough estimate.
  if (measured(need.family) && measured(priced.family)) return perBase * need.amount;
  if (need.family === 'other' && p.alt && p.alt[need.unit] !== undefined) return p.price * need.amount * p.alt[need.unit];
  if (p.eachG && p.eachG > 0) {
    // "2 onions" from a per-kilo price, or "400 g" from a per-tin one.
    if ((need.family === 'count' || need.family === 'other') && measured(priced.family)) return perBase * need.amount * p.eachG;
    if (measured(need.family) && (priced.family === 'count' || priced.family === 'other')) return perBase * (need.amount / p.eachG);
  }
  return null;
}

function roughFor(key: string): RoughPrice | null {
  // "pork sausage" falls back to "sausage", "beef stock cube" to "stock cube".
  const parts = key.split(' ');
  for (let at = 0; at < parts.length; at++) {
    const found = ROUGH.get(parts.slice(at).join(' '));
    if (found) return found;
  }
  return null;
}

export function createPriceBook(rows: PriceRow[]): PriceBook {
  const own = new Map(rows.map((r) => [r.key, r]));
  const cache = new Map<string, Known | null>();

  const find = (name: string): Known | null => {
    const key = matchKey(name);
    if (cache.has(key)) return cache.get(key)!;
    const rough = roughFor(key);
    const mine = own.get(key);
    const known: Known | null = mine
      ? { price: mine.price, quantity: mine.quantity, unit: mine.unit, rough: false, eachG: rough?.eachG, alt: rough?.alt }
      : rough
        ? { price: rough.price, quantity: rough.quantity, unit: rough.unit, rough: true, eachG: rough.eachG, alt: rough.alt }
        : null;
    cache.set(key, known);
    return known;
  };

  const cost: PriceBook['cost'] = (name, quantity, unit) => {
    if (quantity === null || quantity <= 0) return null;
    const p = find(name);
    if (!p) return null;
    const amount = priceFor(p, quantity, unit);
    return amount === null ? null : { amount, rough: p.rough };
  };

  return {
    find,
    cost,
    recipeCost(ingredients, servings, manual) {
      const perServing = (total: number) => money(total / Math.max(1, servings));
      if (manual !== null) return { total: money(manual), perServing: perServing(manual), source: 'manual', rough: false, missing: [] };
      let total = 0;
      let rough = false;
      let priced = 0;
      const missing: string[] = [];
      for (const ing of ingredients) {
        // A pinch of salt costs nothing worth counting (and should not be reported as unpriced).
        if (ing.optional || ing.quantity === null || ing.unit === 'pinch') continue;
        const c = cost(ing.name, ing.quantity, ing.unit);
        if (!c) {
          missing.push(ing.name);
          continue;
        }
        total += c.amount;
        rough = rough || c.rough;
        priced++;
      }
      // With most of it unpriced a total would mislead more than it helps.
      if (!priced || missing.length > priced) return { total: null, perServing: null, source: 'none', rough: false, missing };
      return { total: money(total), perServing: perServing(total), source: 'prices', rough, missing };
    },
  };
}

const priceSchema = z.object({
  name: z.string().trim().min(1, 'say what it is').max(80),
  price: z.number().finite().min(0, 'cannot be negative').max(1000),
  quantity: z.number().finite().positive('must be more than nothing').max(100_000).optional(),
  unit: z.string().trim().max(20).optional(),
});

export interface PriceStore {
  book(): PriceBook;
}

export function registerPrices(app: FastifyInstance): PriceStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM meals_prices ORDER BY name COLLATE NOCASE'),
    upsert: db.prepare(
      `INSERT INTO meals_prices (key, name, price, quantity, unit, updated_at) VALUES (@key, @name, @price, @quantity, @unit, @updated_at)
       ON CONFLICT(key) DO UPDATE SET name = excluded.name, price = excluded.price, quantity = excluded.quantity, unit = excluded.unit, updated_at = excluded.updated_at`,
    ),
    remove: db.prepare('DELETE FROM meals_prices WHERE key = ?'),
  };
  const rows = (): PriceRow[] => q.all.all() as PriceRow[];
  const toEntry = (r: PriceRow): PriceEntry => ({ key: r.key, name: r.name, price: r.price, quantity: r.quantity, unit: r.unit, rough: false, updatedAt: r.updated_at });

  app.get('/api/meals/prices', async (req): Promise<PriceEntry[]> => {
    // What the family pays for food is not for a wall display in the hall.
    if (req.auth?.role === 'display') return [];
    const own = rows();
    const taken = new Set(own.map((r) => r.key));
    const rough: PriceEntry[] = ROUGH_PRICES.filter((p) => !taken.has(matchKey(p.name))).map((p) => ({
      key: matchKey(p.name),
      name: p.name,
      price: p.price,
      quantity: p.quantity,
      unit: p.unit,
      rough: true,
      updatedAt: null,
    }));
    return [...own.map(toEntry), ...rough.sort((a, b) => a.name.localeCompare(b.name))];
  });

  app.put('/api/meals/prices', { config: { adult: true } }, async (req): Promise<PriceEntry> => {
    const body = parse(priceSchema, req.body);
    const row: PriceRow = {
      key: matchKey(body.name),
      name: body.name,
      price: money(body.price),
      quantity: body.quantity ?? 1,
      unit: canonUnit(body.unit ?? ''),
      updated_at: nowIso(),
    };
    q.upsert.run(row);
    app.bus.publish('meals');
    return toEntry(row);
  });

  app.delete('/api/meals/prices/:key', { config: { adult: true } }, async (req) => {
    const { key } = req.params as { key: string };
    if (!q.remove.run(key).changes) throw notFound('No price saved for that');
    app.bus.publish('meals');
    return { ok: true };
  });

  return { book: () => createPriceBook(rows()) };
}
