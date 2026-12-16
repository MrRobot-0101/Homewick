import type { Metadata, SharpOptions } from 'sharp';

/**
 * The largest picture (in pixels) Homewick will open. A 48 megapixel phone photo fits; a file that claims more is
 * refused before it is decoded, because some formats (interlaced PNG) must be held in memory whole while they are read.
 */
export const MAX_INPUT_PIXELS = 50_000_000;

/** Options for every `sharp()` call that opens an upload: read in strips where the format allows, and never past the pixel limit. */
export const SHARP_INPUT: SharpOptions = { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS, sequentialRead: true };

/** Same, for the pictures that are only being scrubbed of their location and must still open whatever is wrong with them. */
export const SHARP_INPUT_LENIENT: SharpOptions = { failOn: 'none', limitInputPixels: MAX_INPUT_PIXELS, sequentialRead: true };

/** What to tell someone whose picture is over the limit. Completes the sentence `"<file name>" …`. */
export const TOO_LARGE_REASON = 'is too large to open. Use a picture under 50 megapixels (a typical phone photo is fine)';

/** Does the header say this picture has more pixels than we open? (Animated files count one frame.) */
export function overPixelLimit(meta: Pick<Metadata, 'width' | 'height' | 'pageHeight'>): boolean {
  const width = meta.width ?? 0;
  const height = meta.pageHeight ?? meta.height ?? 0;
  return width * height > MAX_INPUT_PIXELS;
}
