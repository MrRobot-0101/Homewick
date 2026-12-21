/**
 * Demo mode's maps: a few made-up search answers and a plain placeholder tile, with no outbound request at all.
 * The places are real public holiday parks and stations (the demo household is fictional, the destinations are not).
 */
import zlib from 'node:zlib';
import type { PlaceSearchResult } from '@homewick/shared';

export const DEMO_PLACES: readonly PlaceSearchResult[] = [
  { name: 'Center Parcs Longleat Forest', address: 'Center Parcs Longleat Forest, Warminster, Wiltshire, BA12 7PU, United Kingdom', lat: 51.1998, lon: -2.2645, osmRef: null, kind: 'Holiday park' },
  { name: 'Center Parcs Sherwood Forest', address: 'Center Parcs Sherwood Forest, Rufford, Nottinghamshire, NG22 9DN, United Kingdom', lat: 53.1745, lon: -0.9852, osmRef: null, kind: 'Holiday park' },
  { name: 'Alton Towers Resort', address: 'Alton Towers Resort, Alton, Staffordshire, ST10 4DB, United Kingdom', lat: 52.9871, lon: -1.8883, osmRef: null, kind: 'Theme park' },
  { name: 'Bristol Temple Meads', address: 'Bristol Temple Meads, Station Approach, Bristol, BS1 6QF, United Kingdom', lat: 51.4491, lon: -2.5805, osmRef: null, kind: 'Train station' },
];

export function demoSearch(query: string): PlaceSearchResult[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return DEMO_PLACES.filter((p) => {
    const hay = `${p.name} ${p.address}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).map((p) => ({ ...p }));
}

export const demoReverse = (lat: number, lon: number): PlaceSearchResult => ({ name: 'Pinned place', address: '', lat, lon, osmRef: null, kind: '' });

let tile: Buffer | null = null;

/** A plain light 256 px tile with a faint grid line along two edges, built in memory the first time it is asked for. */
export function demoTile(): Buffer {
  if (tile) return tile;
  const size = 256;
  const row = Buffer.alloc(1 + size * 3);
  const raw = Buffer.alloc(row.length * size);
  for (let y = 0; y < size; y++) {
    const line = y === 0;
    for (let x = 0; x < size; x++) {
      const edge = line || x === 0;
      const o = y * row.length + 1 + x * 3;
      const [r, g, b] = edge ? [217, 222, 227] : [238, 241, 244];
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  tile = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return tile;
}
