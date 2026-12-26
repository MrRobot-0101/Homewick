import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pathId, pathKey } from './apiPath';

describe('pathId', () => {
  it('passes every kind of id Homewick makes', () => {
    for (const id of ['V1StGXR8_Z5jdH', '-abc_123', 'food', 'osm-overpass', 'idea-coastal-walk', 'demo-2026-12-19', 'tmp-9f8a']) expect(pathId(id)).toBe(id);
  });
  it('turns anything else into no record, so the path keeps its shape', () => {
    for (const bad of ['', '.', '..', '../a/b', '..%2Fa', 'a/b', 'a\\b', 'abc?x=1', 'abc#y', 'two words', null, undefined]) expect(pathId(bad), String(bad)).toBe('_');
  });
  it('keeps a name used as a key in one part', () => {
    expect(pathKey('m&s / sparks?')).toBe('m%26s%20%2F%20sparks%3F');
    for (const bad of ['', '.', '..']) expect(pathKey(bad)).toBe('_');
  });
});

/** The parts that are fixed words chosen by the code itself. */
const FIXED = new Set(['what', 'mark', "approve ? 'approve' : 'reject'"]);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? sources(full) : /\.tsx?$/.test(e.name) && !e.name.includes('.test.') ? [full] : [];
  });
}

describe('API paths across the app', () => {
  it('put no bare value into a path', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const bare: string[] = [];
    for (const file of sources(root)) {
      const text = fs.readFileSync(file, 'utf8');
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line) || !/`(\/api\/|\$\{B\})|tripUrl\(|\bv\(id\)/.test(line)) return;
        // `e(…)` and `enc(…)` are short names some files give pathId.
        for (const m of line.matchAll(/\/\$\{([^{}]*)/g)) {
          const part = m[1]!;
          if (!/^(pathId|pathKey|e|enc)\(/.test(part) && !FIXED.has(part)) bare.push(`${path.relative(root, file)}:${i + 1} ${part}`);
        }
      });
      expect(/const (e|enc) = encodeURIComponent\b/.test(text), path.relative(root, file)).toBe(false);
    }
    expect(bare).toEqual([]);
  });
});
