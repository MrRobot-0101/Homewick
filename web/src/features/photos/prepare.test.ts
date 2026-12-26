import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareImage } from './prepare';

/** The date a photo was taken stays with it when the browser makes a JPEG of it before sending. */

/** An 8 × 8 AVIF, the same kind of file as HEIC, written by libheif with the date 2023:07:14 12:30:05. */
const HEIF = Buffer.from(
  'AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAARdtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABOwABAAAAAAAAACQAAgAAAAABXwABAAAAAAAAAPAAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABhdjAxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAgAAAAIAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAaaXJlZgAAAAAAAAAOY2RzYwACAAEAAQAAARxtZGF0EgAKCDgIv2kBDQaQMhYZQmMEwAA0AACQQMkcYVdPizYnkb2AAAAABkV4aWYAAElJKgAIAAAABwAPAQIABQAAAHIAAAASAQMAAQAAAAEAAAAaAQUAAQAAAGIAAAAbAQUAAQAAAGoAAAAoAQMAAQAAAAIAAAATAgMAAQAAAAEAAABphwQAAQAAAHgAAAAAAAAAOGMAAOgDAAA4YwAA6AMAAFRlc3QAAAcAAJAHAAQAAAAwMjEwA5ACABQAAADSAAAAAZEHAAQAAAABAgMAAKAHAAQAAAAwMTAwAaADAAEAAAD//wAAAqAEAAEAAAAIAAAAA6AEAAEAAAAIAAAAAAAAADIwMjM6MDc6MTQgMTI6MzA6MDUA',
  'base64',
);
const DATE = '2023:07:14 12:30:05';

/** A browser that can open the picture at this size, and writes a JPEG with nothing in it but pixels. */
function browser(edge: number) {
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = edge;
      naturalHeight = edge;
      onload: () => void = () => undefined;
      set src(_url: string) {
        queueMicrotask(() => this.onload());
      }
    },
  );
  const jpeg = new Uint8Array(2048);
  jpeg.set([0xff, 0xd8, 0xff, 0xdb]);
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ fillRect: () => undefined, drawImage: () => undefined }), toBlob: (done: (b: Blob) => void) => done(new Blob([jpeg], { type: 'image/jpeg' })) }),
  });
}
afterEach(() => vi.unstubAllGlobals());

async function sent(data: Uint8Array, name: string, type: string) {
  const { file } = await prepareImage(new File([new Uint8Array(data)], name, { type }));
  expect(file.type).toBe('image/jpeg');
  return Buffer.from(await file.arrayBuffer());
}
/** A JPEG that starts with an EXIF block holding the date. */
const expectDated = (jpeg: Buffer) => {
  expect([...jpeg.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe1]);
  expect(jpeg.toString('latin1', 6, 12)).toBe('Exif\0\0');
  expect(['II*\0', 'MM\0*']).toContain(jpeg.toString('latin1', 12, 16));
  expect(jpeg.toString('latin1')).toContain(DATE);
};

/** The EXIF block inside the file above, on its own. */
const tiff = HEIF.subarray(HEIF.indexOf('Exif\0\0II') + 6);

describe('a converted or shrunk photo', () => {
  it('keeps the date from a HEIC file', async () => {
    browser(100);
    expectDated(await sent(HEIF, 'IMG_0001.HEIC', 'image/heic'));
  });

  it('keeps the date from a large PNG or WebP', async () => {
    browser(4000);
    const size = (n: number, littleEndian: boolean) => {
      const b = Buffer.alloc(4);
      if (littleEndian) b.writeUInt32LE(n);
      else b.writeUInt32BE(n);
      return b;
    };
    // Padded so that the JPEG made from it counts as smaller.
    const padding = Buffer.alloc(4096);
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), size(tiff.length, false), Buffer.from('eXIf'), tiff, size(0, false), size(padding.length, false), Buffer.from('IDAT'), padding, size(0, false)]);
    expectDated(await sent(png, 'scan.png', 'image/png'));
    const chunk = Buffer.concat([Buffer.from('EXIF'), size(tiff.length, true), tiff, Buffer.alloc(tiff.length % 2)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), size(4 + chunk.length + padding.length, true), Buffer.from('WEBP'), chunk, padding]);
    expectDated(await sent(webp, 'scan.webp', 'image/webp'));
  });

  it('is still sent when the file holds nothing that can be read', async () => {
    browser(100);
    for (const cut of [0, 30, 200, 360]) {
      const jpeg = await sent(HEIF.subarray(0, cut), 'IMG_0002.HEIC', 'image/heic');
      expect(jpeg.length, `cut at ${cut}`).toBe(2048);
    }
  });
});
