import { describe, expect, it } from 'vitest';
import { draftFromEmail } from './offers/email.js';
import { draftFromPage } from './offers/link.js';
import { pageText } from './offers/prices.js';
import { jsonLdObjects, metaContent } from './sources/events/jsonld.js';
import { firstImageSrc, htmlToText, scriptBodies, unwrapCdata } from './text.js';

/**
 * Text from feeds, pages and pasted emails is cleaned with patterns that must take time in proportion to
 * the size of the input. These inputs are shaped to make an open-ended pattern rescan the rest of the
 * text from every opening token; with linear patterns each takes milliseconds, and the limit here is
 * generous (seconds) so a slow machine does not make the test flaky.
 */
const LIMIT_MS = 3000;
const timed = (fn: () => unknown): number => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

const HOSTILE: Record<string, string> = {
  'open tags with no end': '<a'.repeat(500_000),
  'open tags with attributes': '<a href="x" '.repeat(100_000),
  'cdata that never closes': `<![CDATA[${'<a'.repeat(300_000)}`,
  'many cdata openers': '<![CDATA['.repeat(100_000),
  'comments that never close': '<!--'.repeat(250_000),
  'scripts that never close': '<script>'.repeat(100_000),
  'styles that never close': '<style type="text/css">'.repeat(60_000),
  'declarations that never close': '<!x'.repeat(300_000),
  'block tags that never close': '<p'.repeat(500_000),
  'images with no end': '<img src="x"'.repeat(80_000),
  'one huge tag': `<a ${'x'.repeat(1_000_000)}`,
  'closing tags without openers': '</a>'.repeat(200_000),
  'angle brackets': '<<<<>>>>'.repeat(200_000),
};

describe('cleaning remote text takes time in proportion to its size', () => {
  for (const [name, input] of Object.entries(HOSTILE)) {
    it(`htmlToText: ${name}`, () => {
      expect(timed(() => htmlToText(input))).toBeLessThan(LIMIT_MS);
    });
    it(`firstImageSrc: ${name}`, () => {
      expect(timed(() => firstImageSrc(input))).toBeLessThan(LIMIT_MS);
    });
    it(`script and link readers: ${name}`, () => {
      expect(timed(() => scriptBodies(input, /ld\+json/i))).toBeLessThan(LIMIT_MS);
      expect(timed(() => jsonLdObjects(input))).toBeLessThan(LIMIT_MS);
      expect(timed(() => metaContent(input, 'og:title'))).toBeLessThan(LIMIT_MS);
      expect(timed(() => pageText(input))).toBeLessThan(LIMIT_MS);
    });
  }

  it('reading a pasted email and a fetched page is linear too', () => {
    const links = '<a href="https://example.org/x">'.repeat(60_000); // links that never close
    const email = `From: Deals <deals@example.org>\nSubject: Offer\nContent-Type: text/html\n\n${links}`;
    expect(timed(() => draftFromEmail(email, { timezone: 'Europe/London', today: '2026-06-01' } as never))).toBeLessThan(LIMIT_MS);
    const url = new URL('https://example.org/offer');
    for (const page of ['<title>'.repeat(200_000), '<meta '.repeat(200_000), '<script type="application/ld+json">'.repeat(60_000), `<meta property="og:title" ${'x'.repeat(500_000)}`]) {
      expect(timed(() => draftFromPage(page, url))).toBeLessThan(LIMIT_MS);
    }
  });

  it('cuts a field before cleaning it', () => {
    const text = htmlToText(`${'a '.repeat(150_000)}END`);
    expect(text.endsWith('END')).toBe(false);
    expect(text.length).toBeLessThanOrEqual(200_000);
  });
});

describe('what the cleaning leaves is unchanged', () => {
  it('strips tags, comments, scripts and CDATA wrappers and decodes entities', () => {
    expect(htmlToText('<![CDATA[<p>Stay at a <strong>Georgian</strong> hotel &amp; spa.</p><!-- hidden --><script>alert(1)</script><p>Ends 30 June.</p>]]>')).toBe('Stay at a Georgian hotel & spa. Ends 30 June.');
    expect(htmlToText('&lt;p&gt;Escaped &lt;b&gt;markup&lt;/b&gt;&lt;/p&gt;')).toBe('Escaped markup');
    expect(htmlToText('Plain<br/>text<style>p{color:red}</style> here')).toBe('Plain text here');
    expect(htmlToText('<SCRIPT type="x">bad()</SCRIPT>ok')).toBe('ok');
  });

  it('leaves text after an unclosed block alone', () => {
    expect(htmlToText('before <script>never closed and then some text')).toBe('before never closed and then some text');
    expect(unwrapCdata('a<![CDATA[b]]>c<![CDATA[d')).toBe('abc<![CDATA[d');
  });

  it('finds the first image and reads JSON-LD blocks', () => {
    expect(firstImageSrc('<p>hi</p><img alt="x" src="https://example.org/a.jpg">')).toBe('https://example.org/a.jpg');
    expect(firstImageSrc("&lt;img src='/b.png'&gt;")).toBe('/b.png');
    expect(scriptBodies('<script>a</script><script type="application/ld+json">{"a":1}</script>', /ld\+json/i)).toEqual(['{"a":1}']);
    expect(jsonLdObjects('<script type="application/ld+json">{"@graph":[{"@type":"Event"}]}</script>')).toEqual([{ '@graph': [{ '@type': 'Event' }] }, { '@type': 'Event' }]);
  });
});
