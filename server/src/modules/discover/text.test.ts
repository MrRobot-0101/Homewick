import { describe, expect, it } from 'vitest';
import { draftFromEmail, linksFromText, providerFrom, restrictionsIn } from './offers/email.js';
import { draftFromPage } from './offers/link.js';
import { pageText } from './offers/prices.js';
import { jsonLdObjects, metaContent } from './sources/events/jsonld.js';
import { firstImageSrc, htmlToText, plusEncode, scriptBodies, truncate, unwrapCdata } from './text.js';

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

  it('finds addresses in plain text quickly, however long the runs of spaces or dots', () => {
    for (const gap of [' ', '\n', ':', ' \n']) {
      expect(timed(() => linksFromText(`Book here${gap.repeat(30_000)}x`))).toBeLessThan(LIMIT_MS);
      expect(timed(() => linksFromText(`Book here${gap.repeat(30_000)}https://example.org/x`))).toBeLessThan(LIMIT_MS);
    }
    expect(timed(() => linksFromText(`https://a${'.'.repeat(100_000)}x`))).toBeLessThan(LIMIT_MS);
    const email = `Offer${' '.repeat(200_000)}https://example.org/book`;
    expect(timed(() => draftFromEmail(email, { timezone: 'Europe/London', today: '2026-06-01' }))).toBeLessThan(LIMIT_MS);
  });

  it('reads the sender, the conditions and a shortened line quickly', () => {
    expect(timed(() => providerFrom(`a${' '.repeat(100_000)}b`))).toBeLessThan(LIMIT_MS);
    const conditions = Array.from({ length: 100_000 }, (_, i) => `Excludes day ${i}.`).join(' ');
    expect(timed(() => restrictionsIn(conditions))).toBeLessThan(LIMIT_MS);
    expect(timed(() => truncate(`${'.'.repeat(80_000)}ab`, 80_001))).toBeLessThan(LIMIT_MS);
  });

  it('does not split an email on a part divider far longer than the mail standard allows', () => {
    const divider = `${'-'.repeat(10_000)}x${'-'.repeat(10_000)}`;
    const email = `Subject: Offer\nContent-Type: multipart/mixed; boundary="${divider}"\n\n${'-'.repeat(2_000_000)}`;
    expect(timed(() => draftFromEmail(email, { timezone: 'Europe/London', today: '2026-06-01' }))).toBeLessThan(LIMIT_MS);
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

  it('labels each address with the words just before it, across line breaks and spacing', () => {
    expect(linksFromText('Book now: https://example.org/book.\nOr <https://example.org/more>, today')).toEqual([
      { url: 'https://example.org/book', text: 'Book now:' },
      { url: 'https://example.org/more', text: 'Or' },
    ]);
    expect(linksFromText(`Claim your place:\n\n${' '.repeat(120)}https://example.org/claim;`)).toEqual([{ url: 'https://example.org/claim', text: 'Claim your place:' }]);
    expect(linksFromText(`Hello there${'\n'.repeat(3)}Unsubscribe https://example.org/stop`)).toEqual([{ url: 'https://example.org/stop', text: 'Unsubscribe' }]);
    expect(linksFromText('no address here: http:// nothing')).toEqual([]);
  });

  it('takes the sender name from before the address, else the domain', () => {
    expect(providerFrom('"Example Club" <news@club.example>')).toBe('Example Club');
    expect(providerFrom('Example Club<news@club.example>')).toBe('Example Club');
    expect(providerFrom('<news@club.example>')).toBe('club.example');
    expect(providerFrom('news@mail.club.example')).toBe('club.example');
  });

  it('keeps each condition once, in order, up to the length limit', () => {
    expect(restrictionsIn('Terms apply to all. Excludes Sundays. Terms apply to all.')).toBe('Terms apply to all. Excludes Sundays.');
    const many = restrictionsIn(Array.from({ length: 200 }, (_, i) => `Excludes day ${i}.`).join(' '));
    expect(many.length).toBeLessThanOrEqual(600);
    expect(many.startsWith('Excludes day 0. Excludes day 1.')).toBe(true);
    expect(many.endsWith('…')).toBe(true);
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

describe('two-part characters such as emoji', () => {
  it('are not cut in half, and half of one still makes a search link', () => {
    const cut = truncate(`${'a'.repeat(78)}\u{1F3A1} and more`, 80);
    expect(cut).toBe(`${'a'.repeat(78)}…`);
    expect(plusEncode('York \ud83c')).toBe('York+%EF%BF%BD');
    expect(plusEncode('Fair \u{1F3A1}')).toBe('Fair+%F0%9F%8E%A1');
  });
});
