/** Pictures on event and deal cards load straight from outside websites: how they load, hiding them, and never on a wall display. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';
import { IntegrationsSection, OutsidePicturesPanel } from '../settings/IntegrationsSection';
import { CoverImage } from './CoverImage';

const PICTURE = 'https://pictures.example/show.jpg';

beforeAll(() => vi.stubGlobal('window', { location: { origin: 'https://home.example' } }));
afterAll(() => vi.unstubAllGlobals());

const household = (over: Partial<HouseholdSettings> = {}) =>
  ({
    integrations: { ticketmasterApiKey: '', anthropicApiKey: '', dealFeeds: [], googleClientId: '', googleClientSecret: '' },
    integrationStatus: { ticketmaster: false, ai: false, dealFeeds: 0, providedByCloud: false },
    ...over,
  }) as HouseholdSettings;

function render(node: ReactNode, settings?: HouseholdSettings): string {
  const client = new QueryClient();
  if (settings) client.setQueryData(['settings'], settings);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const cover = <CoverImage src={PICTURE} emoji="🎭" />;

describe('a picture from an outside website', () => {
  it('is shown unless the household hides them, also with settings from an older server', () => {
    expect(render(cover, household())).toContain(`src="${PICTURE}"`);
    expect(render(cover, household({ hideOutsidePictures: false }))).toContain(`src="${PICTURE}"`);
  });

  it('loads lazily and without a referrer, both set before the address', () => {
    const img = render(cover, household()).match(/<img[^>]*>/)![0];
    const src = img.indexOf(' src=');
    for (const attribute of [' loading="lazy"', ' referrerPolicy="no-referrer"']) {
      expect(img).toContain(attribute);
      expect(img.indexOf(attribute)).toBeLessThan(src);
    }
  });

  it('is not asked for when the household hides them, or before the setting is known', () => {
    for (const html of [render(cover, household({ hideOutsidePictures: true })), render(cover)]) {
      expect(html).not.toContain('<img');
      expect(html).not.toContain('pictures.example');
      expect(html).toContain('🎭');
    }
  });
});

describe('Settings → Integrations', () => {
  it('has a switch that follows the household setting', () => {
    expect(render(<OutsidePicturesPanel settings={household()} />)).toContain('aria-checked="true"');
    expect(render(<OutsidePicturesPanel settings={household({ hideOutsidePictures: true })} />)).toContain('aria-checked="false"');
  });

  it('says where Ticketmaster and deal feeds are set up that pictures come from outside websites', () => {
    const html = render(<IntegrationsSection />, household());
    expect(html).toContain('Event pictures load straight from Ticketmaster');
    expect(html).toContain('Deal pictures load straight from the website that hosts them');
    expect(html).toContain('Show pictures from outside websites');
  });
});

describe('the wall display', () => {
  /** Every file of ours the wall display can load, following its imports (type-only ones load nothing). */
  function filesFrom(entry: string): string[] {
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const code = readFileSync(file, 'utf8')
        .replace(/^\s*(?:\/\*[\s\S]*?\*\/|\/\/.*$)/gm, '') // comments may show an example import
        .replace(/^(?:import|export) type [^;]*;/gm, '');
      for (const [, path] of code.matchAll(/(?:\bfrom|\bimport|\bimport\()\s*['"](\.[^'"]+)['"]/g)) {
        const base = resolve(dirname(file), path!);
        const found = [`${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`].find((f) => existsSync(f));
        if (found) queue.push(found);
        else if (!/\.(css|json|svg|png)$/.test(path!)) throw new Error(`${relative(src, file)}: cannot follow ${path}`);
      }
    }
    return [...seen].map((f) => relative(src, f));
  }
  const src = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

  it('never loads the picture component or reads a picture address', () => {
    const files = filesFrom(resolve(src, 'features/display/index.tsx'));
    // It did follow the panels that show events and ideas.
    expect(files).toEqual(expect.arrayContaining(['features/display/panels/Nearby.tsx', 'features/display/panels/Suggestions.tsx']));
    expect(files).not.toContain('features/discover/CoverImage.tsx');
    expect(files.filter((f) => /\bimageUrl\b/.test(readFileSync(resolve(src, f), 'utf8')))).toEqual([]);
  });
});
