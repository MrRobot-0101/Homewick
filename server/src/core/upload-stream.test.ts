import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { streamUpload } from './upload-stream.js';

it('finishes opening and closing rejected uploads before the caller cleans up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-upload-'));
  const tmp = path.join(dir, 'test.upload');
  try {
    const refusal = new Error('storage full');
    await expect(streamUpload(Readable.from([Buffer.alloc(1)]), tmp, () => { throw refusal; })).rejects.toBe(refusal);
    // The handler can remove the path immediately, and the next exclusive open must succeed.
    fs.rmSync(tmp, { force: true });
    await streamUpload(Readable.from([Buffer.from('saved')]), tmp, () => {});
    expect(fs.readFileSync(tmp, 'utf8')).toBe('saved');
    await expect(streamUpload(Readable.from([Buffer.from('other')]), tmp, () => {})).rejects.toMatchObject({ code: 'EEXIST' });
    expect(fs.readFileSync(tmp, 'utf8')).toBe('saved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
