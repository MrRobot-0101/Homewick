#!/usr/bin/env node
/**
 * Renders the Homewick icons (Woodland, from the brand kit) into everything the browser, the PWA
 * manifest, iOS and push notifications need:
 *
 *   icons/icon-192.png              home-screen icon ("any"): rounded tile, from icon.svg
 *   icons/icon-512.png              splash / store-size icon ("any"), from icon.svg
 *   icons/icon-maskable-512.png     full-bleed tile, mark inside the maskable safe zone, from icons/icon-maskable.svg
 *   icons/apple-touch-icon-180.png  iOS home screen (square and opaque: iOS rounds the corners itself)
 *   icons/favicon-32.png            PNG fallback for browsers without SVG favicons
 *   icons/badge-96.png              monochrome (white on transparent) status-bar badge for notifications
 *   favicon.ico                     16, 32 and 48 px, for anything that asks for /favicon.ico
 *
 * favicon.svg is the tile with a larger mark (written here); icon.svg is the kit's tile, served as it is.
 * Every source SVG here was rebuilt from the kit's geometry only (no scripts, styles or links).
 * File names are kept from the Hearth icons so reverse-proxy rules for icons/* keep working.
 *
 * Run from anywhere:  node web/scripts/gen-icons.mjs
 * `sharp` is a server dependency, so it is resolved from the server workspace
 * (or the hoisted root node_modules) rather than added to the web package.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const repoRoot = path.resolve(webDir, '..');
const publicDir = path.join(webDir, 'public');
const outDir = path.join(publicDir, 'icons');

function loadSharp() {
  const bases = [path.join(repoRoot, 'server', 'package.json'), path.join(repoRoot, 'package.json'), path.join(webDir, 'package.json')];
  for (const base of bases) {
    try {
      return createRequire(base)('sharp');
    } catch {
      /* try the next workspace */
    }
  }
  throw new Error('Could not find "sharp". Run `npm install` at the repository root first.');
}

const sharp = loadSharp();
const read = (rel) => fs.readFileSync(path.join(publicDir, rel), 'utf8');
const tile = read('icon.svg');
const maskableTile = read('icons/icon-maskable.svg');
const mark = read('brand/homewick-mark.svg');
/** Favicons are tiny, so the mark fills more of the tile there (centred on the mark's own bounds). */
const faviconTile = tile.replace(/<g transform="[^"]*">/, '<g transform="translate(27.2 55.8) scale(4.4)">');
if (faviconTile === tile) throw new Error('icon.svg has changed shape: no mark group found');

/** Woodland primary: the tile colour, used to fill transparent corners where a square opaque icon is needed. */
const WOODLAND = /<rect\b[^>]*\bfill="(#[0-9a-fA-F]{6})"/.exec(maskableTile)?.[1] ?? '#123D30';

const render = (svg, size) =>
  sharp(Buffer.from(svg), { density: Math.max(72, Math.ceil((72 * size) / 512) * 4) }).resize(size, size, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  });

async function png(svg, size, file, { opaque = false } = {}) {
  let img = render(svg, size);
  if (opaque) img = img.flatten({ background: WOODLAND });
  await img.png({ compressionLevel: 9 }).toFile(path.join(outDir, file));
}

/** The mark alone, every colour turned white: Android and Chrome only read the badge's alpha channel. */
async function badge(size, file) {
  const white = mark.replace(/#[0-9a-fA-F]{6}\b/g, '#FFFFFF');
  const pad = Math.round(size * 0.08);
  const inner = size - pad * 2;
  const art = await render(white, inner * 4).png().toBuffer();
  const alpha = await sharp(art).trim().resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().extractChannel('alpha').toBuffer();
  await sharp({ create: { width: inner, height: inner, channels: 3, background: '#ffffff' } })
    .joinChannel(alpha)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(outDir, file));
}

/** An .ico holding PNG images (supported by every browser that still asks for /favicon.ico). */
async function ico(sizes, file) {
  const images = await Promise.all(sizes.map((s) => render(faviconTile, s).png({ compressionLevel: 9 }).toBuffer()));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], at);
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(img.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += img.length;
  });
  fs.writeFileSync(path.join(publicDir, file), Buffer.concat([header, ...images]));
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(publicDir, 'favicon.svg'), faviconTile);
await png(tile, 192, 'icon-192.png');
await png(tile, 512, 'icon-512.png');
await png(maskableTile, 512, 'icon-maskable-512.png', { opaque: true });
await png(maskableTile, 180, 'apple-touch-icon-180.png', { opaque: true });
await png(faviconTile, 32, 'favicon-32.png');
await badge(96, 'badge-96.png');
await ico([16, 32, 48], 'favicon.ico');

for (const file of fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort()) {
  const meta = await sharp(path.join(outDir, file)).metadata();
  console.log(`${path.join('web/public/icons', file)}  ${meta.width}x${meta.height}  ${fs.statSync(path.join(outDir, file)).size} bytes`);
}
console.log(`web/public/favicon.ico  ${fs.statSync(path.join(publicDir, 'favicon.ico')).size} bytes`);
