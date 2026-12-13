/**
 * Example text in address, town and postcode fields is neutral on every install: no real town, street
 * or postcode is ever offered as an example (PLACEHOLDERS in @homewick/shared).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLACEHOLDERS } from '@homewick/shared';

const WEB_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../web/src');
/** Aberdeen's districts since its codes were reorganised: AB1 is not among them. */
const AB_DISTRICTS_IN_USE = [10, 11, 12, 13, 14, 15, 16, 21, 22, 23, 24, 25, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 41, 42, 43, 44, 45, 51, 52, 53, 54, 55, 56];

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

describe('placeholders', () => {
  it('uses a well-formed postcode in a district that is not issued', () => {
    const m = /^e\.g\. (AB)(\d+) (\d[A-Z]{2})$/.exec(PLACEHOLDERS.postcode);
    expect(m).not.toBeNull();
    expect(AB_DISTRICTS_IN_USE).not.toContain(Number(m![2]));
    expect(PLACEHOLDERS.townOrPostcode).toContain(PLACEHOLDERS.postcode.replace('e.g. ', ''));
    expect(PLACEHOLDERS.address).toContain(PLACEHOLDERS.postcode.replace('e.g. ', ''));
  });

  it('names no real town', () => {
    for (const text of Object.values(PLACEHOLDERS)) {
      expect(text).toMatch(/^e\.g\. /);
      expect(text).not.toMatch(/Bristol|London|Leeds|Manchester|Birmingham/);
    }
    expect(PLACEHOLDERS.town).toBe('e.g. your town');
  });

  it('is what the web app shows: no real town or postcode is written into a placeholder there', () => {
    const offenders: string[] = [];
    // A UK-style postcode (outward and inward halves) or a big town, inside a placeholder.
    const bad = /placeholder=(?:"[^"]*|\{['`][^'`]*)(?:\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b|Bristol|London|Birmingham)/;
    for (const file of sources(WEB_SRC)) {
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (bad.test(line)) offenders.push(`${path.relative(WEB_SRC, file)}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
