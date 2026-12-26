import { describe, expect, it } from 'vitest';
import { safeHref } from './safeLink';

describe('safeHref', () => {
  it('lets web, mail, phone and in-app addresses through', () => {
    for (const ok of ['https://example.com/a?b=1', 'http://example.com', 'mailto:a@example.com', 'tel:+441234567890', '/photos?shared=1']) expect(safeHref(ok)).toBe(ok);
  });
  it('replaces anything else with the fallback', () => {
    for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,hi', 'vbscript:x', '//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', 'not a url', '', null, undefined]) expect(safeHref(bad)).toBe('#');
    expect(safeHref('javascript:x', '/')).toBe('/');
  });
});
