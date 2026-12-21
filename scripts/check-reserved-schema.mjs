#!/usr/bin/env node
/**
 * Stable-stream guard: fails if the stable codebase contains database schema for Linked Households.
 *
 * The stable releases (0.9.x and later stable releases before 1.0.0) must not carry any database changes that depend
 * on unfinished Linked Households work. That work happens in a separate private repository. To make an accidental
 * merge of it into this repository obvious, these names are RESERVED for it and must not appear in migrations or
 * schema sources here:
 *
 *   tables, indexes, views and triggers named   linked_*   link_*   lh_*   relay_*
 *   migration ids starting with                  linked-   links-   link-   lh-   relay-
 *
 * The private development branch should use these prefixes for everything it adds, so this check can catch it.
 * No existing stable table or migration uses them (this script passes on the current tree, and the tests check it).
 *
 * This is a guard against accidental merges, not a security control: anyone can rename a table, and nothing here
 * inspects behaviour. Review still decides what gets merged.
 *
 * Remove this when Linked Households is released: delete this file, scripts/check-reserved-schema.test.mjs, the
 * "Check reserved schema names" step in .github/workflows/ci.yml, the "test:scripts" entry for it if you list
 * files individually, and the paragraph in CONTRIBUTING.md.
 *
 * Usage: node scripts/check-reserved-schema.mjs [repository-root]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Names of tables, indexes, views and triggers (matched case-insensitively). */
export const RESERVED_NAME_PREFIXES = ['linked_', 'link_', 'lh_', 'relay_'];
/** Migration ids (the `id` of a Migration, such as 'home-006-council-notice'). */
export const RESERVED_MIGRATION_PREFIXES = ['linked-', 'links-', 'link-', 'lh-', 'relay-'];

/** Where schema lives: migrations are written inline in the server's modules. Tests are not scanned. */
export const SCAN_DIRS = ['server/src', 'packages/shared/src'];
const SCAN_EXTENSIONS = ['.ts', '.mts', '.js', '.mjs', '.sql'];
const isTest = (file) => /\.test\.[cm]?[jt]s$/.test(file) || file.split('/').includes('test');

const OBJECT = String.raw`(?:TABLE|INDEX|VIEW|TRIGGER)`;
const NAME = String.raw`["\`\[]?([A-Za-z_][A-Za-z_0-9]*)`;
// CREATE/ALTER/DROP [VIRTUAL] [UNIQUE] TABLE|INDEX|VIEW|TRIGGER [IF [NOT] EXISTS] name
const DDL = new RegExp(String.raw`\b(?:CREATE|ALTER|DROP)\s+(?:TEMP(?:ORARY)?\s+)?(?:VIRTUAL\s+)?(?:UNIQUE\s+)?${OBJECT}\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?${NAME}`, 'gi');
// A table named after ON (CREATE INDEX ... ON name) or REFERENCES name
const TABLE_REF = new RegExp(String.raw`\b(?:ON|REFERENCES)\s+${NAME}`, 'gi');
const MIGRATION_ID = /\bid:\s*['"`]([A-Za-z0-9_.-]+)['"`]/g;

/** @returns {{ line: number, kind: 'name' | 'migration', value: string }[]} */
export function findReserved(source) {
  const found = [];
  const lineOf = (index) => source.slice(0, index).split('\n').length;
  for (const m of source.matchAll(DDL)) if (reservedName(m[1])) found.push({ line: lineOf(m.index), kind: 'name', value: m[1] });
  for (const m of source.matchAll(TABLE_REF)) if (reservedName(m[1])) found.push({ line: lineOf(m.index), kind: 'name', value: m[1] });
  for (const m of source.matchAll(MIGRATION_ID)) {
    if (RESERVED_MIGRATION_PREFIXES.some((p) => m[1].toLowerCase().startsWith(p))) found.push({ line: lineOf(m.index), kind: 'migration', value: m[1] });
  }
  return found.sort((a, b) => a.line - b.line);
}

const reservedName = (name) => RESERVED_NAME_PREFIXES.some((p) => name.toLowerCase().startsWith(p));

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (SCAN_EXTENSIONS.includes(path.extname(entry))) yield full;
  }
}

/** Scan a repository root; returns one entry per reserved name found, with the file path relative to the root. */
export function scan(root) {
  const hits = [];
  for (const dir of SCAN_DIRS) {
    const abs = path.join(root, dir);
    if (!statSync(abs, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${dir} was not found under ${root}`);
    for (const file of walk(abs)) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (isTest(rel)) continue;
      for (const hit of findReserved(readFileSync(file, 'utf8'))) hits.push({ file: rel, ...hit });
    }
  }
  return hits;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  try {
    const hits = scan(root);
    if (hits.length) {
      for (const h of hits) console.error(`${h.file}:${h.line}: reserved ${h.kind === 'migration' ? 'migration id' : 'schema name'} "${h.value}"`);
      console.error(
        `::error::Linked Households schema names are reserved for the 1.0.0 development branch and must not be in the stable code. ` +
          `See scripts/check-reserved-schema.mjs.`,
      );
      process.exit(1);
    }
    console.log(`No reserved Linked Households schema names found (${SCAN_DIRS.join(', ')}).`);
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
