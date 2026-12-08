/** Writes src/styles/palettes.css from packages/shared/src/palettes.ts. Run: npm run palettes -w web */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { paletteCss } from '../../packages/shared/src/palettes.ts';

const target = fileURLToPath(new URL('../src/styles/palettes.css', import.meta.url));
fs.writeFileSync(target, paletteCss());
console.log(`Wrote ${target}`);
