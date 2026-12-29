import fs from 'node:fs';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A quota refusal can reject the pipeline while the file is still opening.
 * Wait for close before the caller unlinks the temporary path, including on failure. */
export async function streamUpload(source: Readable, path: string, count: (bytes: number) => void): Promise<void> {
  const output = fs.createWriteStream(path, { flags: 'wx' });
  const closed = new Promise<void>((resolve) => output.once('close', resolve));
  try {
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          count(chunk.length);
          yield chunk;
        }
      },
      output,
    );
  } finally {
    output.destroy();
    await closed;
  }
}
