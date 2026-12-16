/** Telling a pasted .eml from plain text must take time in proportion to the text, whatever the text is. */
import { describe, expect, it } from 'vitest';
import { isHeaderBlock, parseEmail } from './email.js';

describe('recognising email headers', () => {
  it('accepts header lines and folded continuations, and nothing else', () => {
    expect(isHeaderBlock('Subject: Half-price tickets\r\nFrom: Larkmoor Zoo <news@zoo.example>')).toBe(true);
    expect(isHeaderBlock('Received: from a\n\tby b\n with c\nSubject: x\n')).toBe(true);
    expect(isHeaderBlock('Hello there\nSubject: x')).toBe(false);
    expect(isHeaderBlock(' folded first\nSubject: x')).toBe(false);
    expect(isHeaderBlock('Subject: x\nnot a header')).toBe(false);
    expect(isHeaderBlock('')).toBe(false);
  });

  it('reads a real message as an email and pasted prose as text', () => {
    expect(parseEmail('Subject: Kids go free\nFrom: zoo@example.test\n\nThis weekend only.').subject).toBe('Kids go free');
    expect(parseEmail('Kids go free this weekend. Book online.\n\nTerms apply.').from).toBe('');
  });

  it('stays quick on text built to look almost like headers', () => {
    const started = Date.now();
    for (const n of [50, 5_000, 200_000]) parseEmail(`${'a:'.repeat(n)}\n!\n\nbody text here`);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
