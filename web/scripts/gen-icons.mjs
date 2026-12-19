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
 *   icons/badge-96.png              monochrome (white on transparent) status-bar badge for notifications, bolder strokes
 *   icons/notification-192.png      the large picture on a notification: full-bleed tile (Android crops it to a circle)
 *   icons/shortcut-<name>-96/192.png and shortcut-<name>-maskable-192.png
 *                                   long-press shortcuts (event, shopping, ember): one glyph each, so they are told apart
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
  const white = mark.replace(/#[0-9a-fA-F]{6}\b/g, '#FFFFFF').replace(/stroke-width="([\d.]+)"/g, (_, w) => `stroke-width="${(Number(w) * 1.45).toFixed(2)}"`);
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

/* ───────────── Shortcut and notification art (drawn here, brand colours only) ───────────── */

const ACCENT = '#B5D47A';
const tileSvg = (body, { rounded }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">` +
  `<rect width="512" height="512" rx="${rounded ? 112 : 0}" fill="${WOODLAND}"/>${body}</svg>`;

/** The house mark, centred and larger than on the kit's tile (the mark spans x 12–92, y 11–80 in its own units). */
const bigMark = (scale) => {
  const inner = /<g transform="[^"]*">([\s\S]*)<\/g><\/svg>/.exec(maskableTile)?.[1];
  if (!inner) throw new Error('icons/icon-maskable.svg has changed shape: no mark group found');
  return `<g transform="translate(${(256 - 52 * scale).toFixed(1)} ${(240 - 45.5 * scale).toFixed(1)}) scale(${scale})">${inner}</g>`;
};

const GLYPHS = {
  // Calendar page with a green plus.
  event:
    `<g fill="none" stroke="#FFFFFF" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">` +
    `<rect x="140" y="150" width="232" height="222" rx="34"/><path d="M140 214H372"/><path d="M204 118V170M308 118V170"/></g>` +
    `<path d="M256 252V340M212 296H300" fill="none" stroke="${ACCENT}" stroke-width="26" stroke-linecap="round"/>`,
  // Shopping basket with green slats.
  shopping:
    `<g fill="none" stroke="#FFFFFF" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M196 222L236 136M316 222L276 136"/><path d="M124 222H388L356 370Q352 384 338 384H174Q160 384 156 370Z"/></g>` +
    `<path d="M214 270V336M256 270V336M298 270V336" fill="none" stroke="${ACCENT}" stroke-width="22" stroke-linecap="round"/>`,
  // Ember: the assistant's flame and face, as in the app header.
  ember:
    `<defs><linearGradient id="o" x1="0.35" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#cc4c27"/><stop offset="0.45" stop-color="#d9542b"/><stop offset="1" stop-color="#e27132"/></linearGradient>` +
    `<radialGradient id="i" cx="0.5" cy="0.74" r="0.66"><stop offset="0" stop-color="#fadaa6"/><stop offset="0.52" stop-color="#f0a13c"/><stop offset="1" stop-color="#eb9038"/></radialGradient></defs>` +
    `<g transform="translate(82 85) scale(2.9)">` +
    `<path d="M61 7C64 20 79 29 90 45C99 58 101 77 93 92C86 105 73 111 60 111C45 111 31 104 24 91C15 76 27 58 30 38C33 46 38 51 44 52C44 36 50 20 61 7Z" fill="url(#o)"/>` +
    `<path d="M60 37C62 46 73 51 80 61C87 71 88 85 82 95C77 103 68 107 60 107C51 107 42 103 37 95C30 84 33 71 40 62C42 67 46 70 50 70C49 58 53 46 60 37Z" fill="url(#i)"/>` +
    `<ellipse cx="48.5" cy="78" rx="4.7" ry="6.3" fill="#3b1408"/><ellipse cx="71.5" cy="78" rx="4.7" ry="6.3" fill="#3b1408"/>` +
    `<path d="M54.5 87.5Q60 93 65.5 87.5" fill="none" stroke="#3b1408" stroke-width="2.6" stroke-linecap="round"/></g>`,
};

async function shortcuts() {
  for (const [name, glyph] of Object.entries(GLYPHS)) {
    await png(tileSvg(glyph, { rounded: true }), 96, `shortcut-${name}-96.png`);
    await png(tileSvg(glyph, { rounded: true }), 192, `shortcut-${name}-192.png`);
    // Maskable: the glyph already sits inside the central safe circle, so the full-bleed tile can be cropped to any shape.
    await png(tileSvg(glyph, { rounded: false }), 192, `shortcut-${name}-maskable-192.png`, { opaque: true });
  }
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
await png(tileSvg(bigMark(3.6), { rounded: false }), 192, 'notification-192.png', { opaque: true });
await shortcuts();
for (const old of ['shortcut-96.png', 'shortcut-192.png', 'shortcut-maskable-192.png']) fs.rmSync(path.join(outDir, old), { force: true });
await ico([16, 32, 48], 'favicon.ico');

for (const file of fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort()) {
  const meta = await sharp(path.join(outDir, file)).metadata();
  console.log(`${path.join('web/public/icons', file)}  ${meta.width}x${meta.height}  ${fs.statSync(path.join(outDir, file)).size} bytes`);
}
console.log(`web/public/favicon.ico  ${fs.statSync(path.join(publicDir, 'favicon.ico')).size} bytes`);
