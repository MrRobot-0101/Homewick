import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CollectionNote } from '@homewick/shared';
import { CollectionNotes } from './CollectionNotes';

const moved: CollectionNote = { kind: 'council_moved', text: 'Wyre’s notice of changed collection days says collections due on Friday 25 December will be made on Thursday 24 December.', url: 'https://example.invalid/notice', originalDate: '2026-12-25' };
const bank: CollectionNote = { kind: 'bank_holiday', text: 'Christmas Day is a bank holiday. Check your council’s website.', url: null };

describe('CollectionNotes', () => {
  it('shows the words and a link to the council when there is one', () => {
    const html = renderToStaticMarkup(<CollectionNotes notes={[moved]} />);
    expect(html).toContain('will be made on Thursday 24 December');
    expect(html).toContain('href="https://example.invalid/notice"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
  it('has no link for a hand-entered bin and none on a wall display', () => {
    expect(renderToStaticMarkup(<CollectionNotes notes={[bank]} />)).not.toContain('<a ');
    expect(renderToStaticMarkup(<CollectionNotes notes={[moved]} links={false} />)).not.toContain('<a ');
  });
  it('links only to an ordinary web address', () => {
    const html = renderToStaticMarkup(<CollectionNotes notes={[{ ...moved, url: 'data:text/html,hello' }]} />);
    expect(html).not.toContain('<a ');
  });
  it('renders nothing without notes', () => {
    expect(renderToStaticMarkup(<CollectionNotes notes={undefined} />)).toBe('');
    expect(renderToStaticMarkup(<CollectionNotes notes={[]} />)).toBe('');
  });
});
