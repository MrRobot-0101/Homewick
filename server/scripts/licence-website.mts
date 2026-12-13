/** Writes docs/licensing/website/pricing-section.html (see src/core/licensing/website.ts). */
import fs from 'node:fs';
import path from 'node:path';
import { FEATURE_MATRIX } from '@homewick/shared';
import { pricingSection } from '../src/core/licensing/website.js';

const out = path.join(import.meta.dirname, '..', '..', 'docs', 'licensing', 'website', 'pricing-section.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, pricingSection());
console.log(`Wrote ${path.relative(process.cwd(), out)} (${FEATURE_MATRIX.length} matrix rows)`);
