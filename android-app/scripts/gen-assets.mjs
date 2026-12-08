#!/usr/bin/env node
/**
 * Generates every Android launcher icon (square, round and adaptive layers), the notification
 * status-bar icon and the splash images for the Homewick app, from the web app's brand artwork:
 *
 *   web/public/icon.svg               the Woodland app tile (rounded), for the legacy square icon
 *   web/public/brand/homewick-mark.svg the mark on its own, recoloured here for each use
 *
 *   cd android-app && npm run assets
 *
 * The outputs are committed, so this only needs re-running when the artwork changes.
 * Requires the Android project to exist (npx cap add android).
 *
 * Resource names are kept from the Hearth app (ic_stat_hearth, hearth_background): code and styles refer to them.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const webPublic = path.resolve(here, '../../web/public');
const resDir = path.resolve(here, '../android/app/src/main/res');
const wwwDir = path.resolve(here, '../www');

/** Woodland: primary, background (paper), the leaf accent for the windows, and white. */
const PRIMARY = '#123D30';
const PAPER = '#F5F1E8';
const LEAF = '#B5D47A';
const WHITE = '#FFFFFF';

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

if (!existsSync(resDir)) {
  console.error(`Android project not found at ${resDir} — run "npx cap add android" first.`);
  process.exit(1);
}

const tile = await readFile(path.join(webPublic, 'icon.svg'), 'utf8');
const markSource = await readFile(path.join(webPublic, 'brand', 'homewick-mark.svg'), 'utf8');

// The mark's drawing (house, ground line, windows) and its view box, which is centred on the artwork.
const viewBox = (/viewBox="([^"]+)"/.exec(markSource)?.[1] ?? '').split(/\s+/).map(Number);
const body = markSource.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>[\s\S]*?<\/title>/, '');
if (viewBox.length !== 4 || !body.includes('<path') || !body.includes('<rect')) {
  console.error('Could not read the mark from brand/homewick-mark.svg — has its structure changed?');
  process.exit(1);
}
const [vx, vy, vw] = viewBox;

/** The mark in `ink`, windows in `windows`, its view box `fraction` of a square canvas, centred. */
function markSvg({ size = 512, fraction, ink, windows = ink, background = null, circle = false }) {
  const art = body
    .replace(/<g fill="#[0-9A-Fa-f]{6}">/, `<g fill="${windows}">`)
    .replace(/stroke="#[0-9A-Fa-f]{6}"/g, `stroke="${ink}"`);
  const scale = (size * fraction) / vw;
  const offset = (size - vw * scale) / 2;
  const bg = !background
    ? ''
    : circle
      ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="${background}"/>`
      : `<rect width="${size}" height="${size}" fill="${background}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${bg}<g transform="translate(${offset} ${offset}) scale(${scale}) translate(${-vx} ${-vy})">${art}</g></svg>`;
}

async function render(svg, size, file, { width = size, height = size } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  // Render the SVG at a density that gives crisp edges at the target size.
  const density = Math.min(2400, Math.max(72, Math.ceil((72 * Math.max(width, height)) / 512) * 2));
  await sharp(Buffer.from(svg), { density })
    .resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(file);
}

const written = [];
const note = (file) => written.push(path.relative(path.resolve(here, '..'), file));

// ── Launcher icons ───────────────────────────────────────────────────────────
// Adaptive layers are 108dp with a 66dp safe circle; at 0.48 the mark's furthest point stays inside it.
const ADAPTIVE_FRACTION = 0.48;
for (const [name, k] of Object.entries(DENSITIES)) {
  const dir = path.join(resDir, `mipmap-${name}`);

  // Legacy square icon (launchers that ignore adaptive icons): the web tile as-is.
  await render(tile, 48 * k, path.join(dir, 'ic_launcher.png'));
  note(path.join(dir, 'ic_launcher.png'));

  // Legacy round icon.
  await render(markSvg({ fraction: 0.62, ink: WHITE, windows: LEAF, background: PRIMARY, circle: true }), 48 * k, path.join(dir, 'ic_launcher_round.png'));
  note(path.join(dir, 'ic_launcher_round.png'));

  // Adaptive foreground (on the Woodland background colour below).
  await render(markSvg({ fraction: ADAPTIVE_FRACTION, ink: WHITE, windows: LEAF }), 108 * k, path.join(dir, 'ic_launcher_foreground.png'));
  note(path.join(dir, 'ic_launcher_foreground.png'));

  // Adaptive monochrome layer (Android 13+ themed icons): the same shape, one colour.
  await render(markSvg({ fraction: ADAPTIVE_FRACTION, ink: WHITE }), 108 * k, path.join(dir, 'ic_launcher_monochrome.png'));
  note(path.join(dir, 'ic_launcher_monochrome.png'));

  // Notification small icon (24dp, white on transparent — Android tints it).
  const stat = path.join(resDir, `drawable-${name}`, 'ic_stat_hearth.png');
  await render(markSvg({ fraction: 1, ink: WHITE }), 24 * k, stat);
  note(stat);
}

// Adaptive icon background colour.
const bgXml = path.join(resDir, 'values', 'ic_launcher_background.xml');
await writeFile(bgXml, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${PRIMARY}</color>\n</resources>\n`);
note(bgXml);

// Adaptive icon definitions: background colour, mark foreground, monochrome layer.
for (const file of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
  const xml = path.join(resDir, 'mipmap-anydpi-v26', file);
  await mkdir(path.dirname(xml), { recursive: true });
  await writeFile(
    xml,
    `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/ic_launcher_background"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>\n</adaptive-icon>\n`,
  );
  note(xml);
}

// ── Splash images: replace every splash.png Capacitor generated, at the same size ──
for (const dir of await readdir(resDir)) {
  const file = path.join(resDir, dir, 'splash.png');
  if (!dir.startsWith('drawable') || !existsSync(file)) continue;
  const { width, height } = await sharp(file).metadata();
  const side = Math.round(Math.min(width, height) * 0.34);
  const art = await sharp(Buffer.from(markSvg({ fraction: 1, ink: PRIMARY })), { density: 600 }).resize(side, side).png().toBuffer();
  const out = await sharp({ create: { width, height, channels: 4, background: PAPER } })
    .composite([{ input: art, gravity: 'centre' }])
    .png({ compressionLevel: 9 })
    .toBuffer();
  await writeFile(file, out);
  note(file);
}

// ── The connect screen's own copy of the icon ────────────────────────────────
await mkdir(wwwDir, { recursive: true });
await writeFile(path.join(wwwDir, 'icon.svg'), tile);
note(path.join(wwwDir, 'icon.svg'));

console.log(`Generated ${written.length} files:`);
for (const f of written) console.log(`  ${f}`);
