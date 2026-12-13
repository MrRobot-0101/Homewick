/**
 * Writes docs/licensing/feature-matrix.json from the shared contract (packages/shared/src/licence.ts), so the
 * app, the website, the docs and the tests all use one list. Run: npm run licence:matrix -w server
 * A test fails if the file and the code disagree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EDITIONS, FEATURE_INFO, FEATURE_MATRIX, FREE_LIMITS, PLUS_FEATURES, PLUS_LIMITS } from '@homewick/shared';

const out = path.join(import.meta.dirname, '..', '..', 'docs', 'licensing', 'feature-matrix.json');
const doc = {
  $comment: 'Generated from packages/shared/src/licence.ts by `npm run licence:matrix -w server`. Do not edit by hand.',
  schema: 1,
  editions: EDITIONS,
  limits: { free: FREE_LIMITS, plus: PLUS_LIMITS },
  plusFeatures: PLUS_FEATURES,
  features: FEATURE_INFO,
  matrix: FEATURE_MATRIX,
};
fs.writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`Wrote ${path.relative(process.cwd(), out)} (${FEATURE_MATRIX.length} rows, ${PLUS_FEATURES.length} Plus capabilities)`);
