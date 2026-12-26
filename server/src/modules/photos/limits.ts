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

/** The most a picture that must be held whole may take once opened. 50 megapixels at 8 bits with transparency fits. */
export const MAX_HELD_BYTES = 200_000_000;

type Header = Pick<Metadata, 'width' | 'height' | 'pageHeight'> & Partial<Pick<Metadata, 'channels' | 'depth' | 'isProgressive' | 'orientation'>>;

/** Is the whole picture in memory while it is opened? So for an interlaced or progressive one, and one to be turned upright. */
export const heldWhole = (meta: Header): boolean => meta.isProgressive === true || (meta.orientation ?? 1) > 1;

/**
 * Does the header say this picture is bigger than we open: too many pixels, or too many bytes for one that must be held
 * whole (16 bits a channel is twice the size of 8)? Animated files count one frame.
 */
export function overPixelLimit(meta: Header): boolean {
  const width = meta.width ?? 0;
  const height = meta.pageHeight ?? meta.height ?? 0;
  if (width * height > MAX_INPUT_PIXELS) return true;
  if (!heldWhole(meta)) return false;
  const bytesPerChannel = meta.depth === undefined || meta.depth === 'uchar' || meta.depth === 'char' ? 1 : meta.depth === 'ushort' || meta.depth === 'short' ? 2 : 4;
  return width * height * (meta.channels ?? 4) * bytesPerChannel > MAX_HELD_BYTES;
}
