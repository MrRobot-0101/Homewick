/** "Places near you": the page, what a card says, why the list can be empty, and the cinemas under What's On. Made-up places. */
import { MutationObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LocalEvent, NearbyPlace } from '@homewick/shared';
import { localTimes } from '../local/format';
import { CDLA_PERMISSIVE_2, CreditsPage } from './CreditsPage';
import { SessionsStrip } from './SessionsStrip';
import { apiRequestIsCacheable } from '../../../pwa/cachePolicy';
import { cinemaLink, openingText } from './format';
import { HiddenPlacesPage } from './HiddenPlacesPage';
import { hider, withHidden, type Hidden } from './hidden';
import { OtherCinemas } from './OtherCinemas';
import { NoPlaces, PlaceCard, PlacesView } from './PlacesView';
import { EventSources } from '../local/EventSources';

let role = 'admin';
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ role, isAdmin: role === 'admin', isAdult: role !== 'child' }) }));

/** What the page's reads answer with, set by each test. */
let list: Record<string, unknown> = {};
let cinemas: { places: NearbyPlace[]; total: number } | undefined;
/** What "Where places come from" is answered with. */
let held: { sources: string[]; catalogue: boolean } | undefined;
/** What the hidden places are. */
let hiddenPlaces: unknown[] | undefined;
vi.mock('./data', () => ({ useHiddenPlaces: () => ({ data: hiddenPlaces, isError: false }), usePlaceDataSources: () => ({ data: held, isError: false }), useNearbyPlaces: () => list, useOtherCinemas: () => ({ data: cinemas }), useMarkPlace: () => ({ mutateAsync: async () => ({ hidden: true }) }) }));
/** What the classes-and-sessions strip is answered with. */
let sessions: { events: LocalEvent[]; total: number } | undefined;
vi.mock('../local/data', () => ({
  useLocalEvents: () => ({ data: sessions }),
  useSources: () => ({
    isPending: false,
    data: {
      sources: [{ id: 'osm-places', kind: 'places', label: 'OpenStreetMap places', status: 'error', method: 'api', homepage: 'https://www.openstreetmap.org/', config: [], runs: [] }],
      running: [], upcomingEvents: 0, duplicatesRemoved: 0, apiCallsToday: 0, aiCalls: 0, syncIntervalMinutes: 360,
    },
  }),
  useSourceActions: () => ({ syncAll: {}, sync: {}, update: {}, test: {} }),
}));

beforeAll(() => vi.stubGlobal('window', { location: { origin: 'https://home.example' }, dispatchEvent: () => true }));
afterAll(() => vi.unstubAllGlobals());
afterEach(() => (role = 'admin'));

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

const place: NearbyPlace = {
  id: 'p1', name: 'Larkmoor Museum', group: 'museums', kind: 'Museum', town: 'Larkmoor', distanceKm: 2.4, distanceApprox: false,
  opening: { state: 'open', closes: '17:00' }, price: 'free', indoor: true, wheelchair: 'yes', dogs: 'no', facilities: ['Baby changing'],
  plannedHours: 'open', hygiene: { rating: '5', date: '2026-03-06', url: 'https://ratings.food.gov.uk/', credit: 'Food hygiene rating: Food Standards Agency (Open Government Licence)' }, website: 'https://museum.example', mapUrl: 'https://www.google.com/maps/dir/?api=1&destination=1,2',
  provider: 'osm-overpass', source: 'OpenStreetMap', attribution: '© OpenStreetMap contributors, ODbL 1.0',
  credits: [{ text: '© OpenStreetMap contributors, ODbL 1.0', url: 'https://www.openstreetmap.org/copyright' }], reasons: [], recommended: false,
};

describe('a place card', () => {
  const card = (p: NearbyPlace = place) => render(<PlaceCard place={p} units="metric" timeFormat="24h" />);

  it('says what is known, with the credit and named links', () => {
    const html = card();
    for (const words of ['Larkmoor Museum', 'Open now · closes 17:00', '2.4 km', 'Free', 'Indoors', 'Wheelchair access', 'No dogs', 'Baby changing', 'Food hygiene rating 5 out of 5 (rated 6 Mar 2026)', 'From OpenStreetMap', 'openstreetmap.org/copyright', 'Food Standards Agency (Open Government Licence)'])
      expect(html).toContain(words);
    expect(html).toContain('aria-label="Website of Larkmoor Museum"');
    expect(html).toContain('aria-label="Directions to Larkmoor Museum"');
  });

  it('leaves out what is not known', () => {
    const html = card({ ...place, opening: null, price: null, indoor: null, wheelchair: null, dogs: null, facilities: [], hygiene: null, website: null });
    for (const words of ['Open now', 'Free', 'Indoors', 'hygiene', 'Website of']) expect(html).not.toContain(words);
  });

  it('gives the reasons, in the family’s clock, and a way to hide it', () => {
    const html = render(<PlaceCard place={{ ...place, reasons: ['Opens at 14:00', 'Good for rain'], recommended: true }} units="metric" timeFormat="12h" onHide={() => undefined} />);
    for (const words of ['Opens at 2 pm', 'Good for rain', 'aria-label="Not for us: Larkmoor Museum"']) expect(html).toContain(words);
    expect(html).not.toContain('Opening times not listed');
  });

  it('does not let the best-for-you order promise opening times we do not have', () => {
    const unknown: NearbyPlace = { ...place, opening: null, plannedHours: 'unlisted' };
    expect(card(unknown)).toContain('Opening times not listed, check first');
    // Nearest first says it too, and never anything about tomorrow.
    expect(render(<PlaceCard place={unknown} units="metric" timeFormat="24h" order="near" />)).toContain('Opening times not listed, check first');
    expect(render(<PlaceCard place={{ ...place, plannedHours: 'closed' }} units="metric" timeFormat="24h" order="near" tomorrow />)).not.toContain('Closed tomorrow');
    expect(card({ ...unknown, plannedHours: 'holiday' })).toContain('Hours may differ on a bank holiday, check first');
    expect(card({ ...unknown, plannedHours: 'holiday' })).not.toContain('not listed');
    expect(card({ ...unknown, plannedHours: 'unsure' })).toContain('Opening times may differ, check first');
    expect(card(place)).not.toContain('check first');
    expect(card({ ...unknown, plannedHours: 'open-air' })).not.toContain('check first');
    expect(render(<PlaceCard place={{ ...place, plannedHours: 'closed' }} units="metric" timeFormat="24h" tomorrow />)).toContain('Closed tomorrow');
  });

  it('words opening times in the family’s clock', () => {
    expect(openingText({ state: 'open', closes: '17:30' }, '12h')).toBe('Open now · closes 5:30 pm');
    expect(openingText({ state: 'opens-later', opens: '10:00' }, '24h')).toBe('Opens today at 10:00');
    expect(openingText({ state: 'closed-today' }, '24h')).toBe('Closed today');
  });
});

describe('when there are no places', () => {
  it('tells an admin what they can do about it, and nobody how it works underneath', () => {
    expect(render(<NoPlaces status="no-home" cloud={false} />)).toContain('href="/settings/household"');
    const off = render(<NoPlaces status="off" cloud={false} />);
    expect(off).toContain('href="/settings/integrations"');
    expect(render(<NoPlaces status="off" cloud />)).not.toContain('href=');
    expect(render(<NoPlaces status="not-covered" cloud />)).toContain('Not covered yet');
    const failing = render(<NoPlaces status="failing" cloud={false} />);
    expect(failing).toContain('get places just now');
    expect(failing).toContain('try again automatically');
    expect(failing).not.toContain('href=');
    expect(render(<NoPlaces status="free-plan" cloud={false} />)).toContain('part of Homewick Plus');
    role = 'adult';
    for (const status of ['no-home', 'off', 'failing'] as const) {
      const html = render(<NoPlaces status={status} cloud={false} />);
      if (status === 'no-home') expect(html).toContain('family admin');
      expect(html).not.toContain('href=');
      expect(html).not.toMatch(/source|OpenStreetMap|Data providers/);
    }
  });
});

describe('a cinema with no film times', () => {
  it('links to its website, or a map search by name', () => {
    expect(cinemaLink(place)).toEqual({ href: 'https://museum.example/', text: 'Website' });
    expect(cinemaLink({ ...place, name: 'Regal', website: null })).toEqual({ href: 'https://www.google.com/maps/search/?api=1&query=Regal%2C%20Larkmoor', text: 'Find on a map' });
    expect(cinemaLink({ ...place, website: null, town: null }).href).toBe(place.mapUrl);
  });
});

describe('the page', () => {
  const answer = (more: Record<string, unknown> = {}, total = 1) => ({
    data: { pages: [{ status: 'ok', places: [place], total, offset: 0, radiusKm: 25, cloud: false, checkedAt: '2026-12-16T10:00:00Z', goodFor: 'today' }] },
    isPending: false, isFetching: false, isRefetchError: false, isFetchNextPageError: false, isFetchingNextPage: false, hasNextPage: total > 1, fetchStatus: 'idle', error: null,
    ...more,
  });
  const page = (url = '/discover/places') =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[url]}>
          <PlacesView />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it('shows the places, how many, and a way to see more', () => {
    list = answer({}, 40);
    const html = page();
    for (const words of ['Good for today near you', 'Best for you', 'Nearest first', '40 places', 'Larkmoor Museum', 'Show more places']) expect(html).toContain(words);
    expect(html).not.toContain('40 places, nearest first');
    expect(page('/discover/places?sort=near')).toContain('40 places, nearest first');
    expect(html).not.toContain('load more');
  });

  it('says in the evening that the order is for tomorrow', () => {
    const later = answer();
    list = { ...later, data: { pages: [{ ...later.data.pages[0]!, goodFor: 'tomorrow' }] } };
    expect(page()).toContain('Good for tomorrow near you');
  });

  it('says when more could not be loaded', () => {
    list = answer({ isFetchNextPageError: true }, 40);
    expect(page()).toContain('load more places. Try again.');
  });

  it('has an error state, a no-match state and an offline one', () => {
    list = { ...answer(), data: undefined, error: new Error('Server said no') };
    expect(page()).toContain('load places');
    list = answer({ data: { pages: [{ status: 'ok', places: [], total: 0, offset: 0, radiusKm: 25, cloud: false }] } });
    expect(page('/discover/places?free=1')).toContain('Nothing matches');
    list = { ...answer(), data: undefined, isPending: true, fetchStatus: 'paused' };
    expect(page()).toContain('need a connection');
  });

  it('does not show an old list as what is open now', () => {
    list = answer({ isRefetchError: true });
    const html = page('/discover/places?open=1');
    expect(html).toContain('open now');
    expect(html).not.toContain('Larkmoor Museum');
    expect(page()).toContain('Larkmoor Museum');
  });
});

describe('other cinemas under What’s On', () => {
  const block = (enabled = true) => render(<OtherCinemas maxDistanceKm={undefined} enabled={enabled} />);
  const regal: NearbyPlace = { ...place, id: 'c1', name: 'Regal', kind: 'Cinema', group: 'cinema-theatre', website: null };

  it('lists them with distance, a link and the source’s credit', () => {
    cinemas = { places: [regal, { ...regal, id: 'c2', name: 'Palace' }], total: 2 };
    const html = block();
    for (const words of ['Other cinemas near you', 'have film times for these', 'Regal', 'Palace', '2.4 km', 'Find on a map', 'openstreetmap.org/copyright']) expect(html).toContain(words);
    expect(html.match(/From OpenStreetMap/g)).toHaveLength(1);
    expect(html).not.toContain('See all');
  });

  it('points to the rest when there are more than it shows', () => {
    cinemas = { places: [regal], total: 11 };
    expect(block()).toContain('href="/discover/places?group=cinema-theatre"');
  });

  it('is not there with no cinemas, none to be had, or on a wall display', () => {
    cinemas = { places: [], total: 0 };
    expect(block()).toBe('');
    cinemas = undefined;
    expect(block()).toBe('');
    cinemas = { places: [regal], total: 1 };
    expect(block(false)).toBe('');
  });
});

describe('the places source in Discover', () => {
  it('is listed with the others', () => {
    const html = render(<EventSources />);
    expect(html).toContain('Place sources');
    expect(html).toContain('OpenStreetMap places');
  });
});

describe('places you have hidden', () => {
  it('lists each with a way to show it again and its source’s credit', () => {
    hiddenPlaces = [{ id: 'p1', name: 'Larkmoor Museum', kind: 'Museum', town: 'Larkmoor', provider: 'osm-overpass', source: 'OpenStreetMap', attribution: place.attribution, credits: place.credits }];
    const html = render(<HiddenPlacesPage />);
    for (const words of ['Places you have hidden', 'Larkmoor Museum', 'Museum · Larkmoor', 'aria-label="Show again: Larkmoor Museum"', 'openstreetmap.org/copyright', 'href="/discover/places"']) expect(html).toContain(words);
    hiddenPlaces = [];
    expect(render(<HiddenPlacesPage />)).toContain('hidden any places');
    hiddenPlaces = undefined;
    expect(render(<HiddenPlacesPage />)).toContain('Loading');
  });

  it('is reached from the places page, and never kept on a phone', () => {
    list = { data: { pages: [{ status: 'ok', places: [], total: 0, offset: 0, radiusKm: 25, cloud: false }] }, isPending: false, isRefetchError: false, hasNextPage: false, fetchStatus: 'idle', error: null };
    expect(render(<PlacesView />)).toContain('href="/discover/places/hidden"');
    expect(apiRequestIsCacheable({ method: 'GET', pathname: '/api/discover/places/hidden', destination: '' })).toBe(false);
  });
});

describe('the list on a phone', () => {
  it('is never kept: its providers limit how long it may be', () => {
    expect(apiRequestIsCacheable({ method: 'GET', pathname: '/api/discover/places', destination: '' })).toBe(false);
  });
});

describe('classes and sessions on the places page', () => {
  const credit = { name: 'Saltmere Leisure', url: 'https://data.example.org/OpenActive/', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' };
  const swim = {
    id: 'ev1', title: 'Family Swim', venue: 'Saltmere Baths', town: 'Saltmere', distanceKm: 2, allDay: false, startDate: '2027-01-09', endDate: '2027-01-09',
    startTime: '12:45', endTime: null, times: ['12:45', '14:00'], publisherCredits: [credit],
  } as unknown as LocalEvent;

  it('shows from three upwards, each with its publisher and licence', () => {
    sessions = { events: [swim], total: 2 };
    expect(render(<SessionsStrip units="metric" />)).toBe('');
    sessions = { events: [swim], total: 3 };
    const html = render(<SessionsStrip units="metric" />);
    for (const words of ['Classes and sessions this week', 'Family Swim', '12:45, 14:00', 'Saltmere Baths', 'Source:', 'Saltmere Leisure', credit.url, credit.licenceUrl, 'adapted by Homewick', 'Check and book with the venue.', 'href="/discover?sessions=1"'])
      expect(html).toContain(words);
    sessions = undefined;
  });

  it('is linked from near the top of the page when there is one', () => {
    const data = { pages: [{ status: 'ok', places: [place], total: 1, offset: 0, radiusKm: 25, cloud: false, checkedAt: '2027-01-04T10:00:00Z', goodFor: 'today' }] };
    list = { data, isPending: false, isRefetchError: false, hasNextPage: false, fetchStatus: 'idle', error: null };
    sessions = { events: [swim], total: 2 };
    expect(render(<PlacesView />)).not.toContain('places-jump');
    sessions = { events: [swim], total: 3 };
    const html = render(<PlacesView />);
    expect(html.indexOf('places-jump')).toBeGreaterThan(0);
    expect(html.indexOf('places-jump')).toBeLessThan(html.indexOf('Larkmoor Museum'));
    sessions = undefined;
  });

  it('gives each start time of a session that runs more than once a day', () => {
    expect(localTimes(swim, (d) => new Date(d).toTimeString().slice(0, 5))).toBe('12:45, 14:00');
  });
});

describe('where places come from', () => {
  const page = (sources: string[], catalogue = false) => {
    held = { sources, catalogue };
    return render(<CreditsPage />);
  };

  it('gives every credit and the licence that must be passed on, in full', () => {
    const html = page(['osm', 'os-greenspace', 'overture', 'openactive', 'food-hygiene', 'wikidata', 'datathistle'], true);
    for (const words of ['OpenStreetMap contributors', 'Contains OS data', 'Royal Mail', 'National Statistics', 'overturemaps.org', 'AllThePlaces', 'CC BY 4.0', 'Food Standards Agency', 'Wikidata', 'Data Thistle', 'Community Data License Agreement'])
      expect(html).toContain(words);
    expect(CDLA_PERMISSIVE_2).toContain('Community Data License Agreement - Permissive - Version 2.0');
    expect(CDLA_PERMISSIVE_2).toContain('5.4. "Results"');
  });

  it('names only what this home holds', () => {
    const own = page(['osm']);
    expect(own).toContain('OpenStreetMap contributors');
    for (const words of ['Overture', 'OpenActive', 'Contains OS data', 'Community Data License', 'CDLA', 'Food Standards', 'Homewick Cloud']) expect(own).not.toContain(words);
    const cloud = page(['osm', 'os-greenspace'], true);
    for (const words of ['Contains OS data']) expect(cloud).toContain(words);
    for (const words of ['Overture', 'OpenActive', 'CDLA', 'Royal Mail']) expect(cloud).not.toContain(words);
    expect(page([])).toContain('from an outside source');
    expect(page(['sample'])).toContain('made up for the demo');
    held = undefined;
    expect(render(<CreditsPage />)).toContain('Loading');
  });
});

describe('hiding places', () => {
  /** A save that answers only when told to, run as the page's own mutation runs it. */
  function saving() {
    const answers: { ok: () => void; fail: () => void }[] = [];
    const mutation = new MutationObserver(new QueryClient(), {
      mutationFn: (_v: { placeId: string; mark: 'never' | null }) => new Promise<void>((resolve, reject) => answers.push({ ok: () => resolve(), fail: () => reject(new Error('no')) })),
    });
    let hidden: Hidden[] = [];
    let failed = false;
    const marks = hider((v) => mutation.mutate(v), (next) => (hidden = next(hidden)), (yes) => (failed = yes));
    const sent = () => vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    return { marks, answers, sent, hidden: () => hidden, failed: () => failed };
  }
  const h = (id: string, at: number): Hidden => ({ id, name: id, at, view: 'v' });
  const shape = (hidden: Hidden[], view = 'v') => withHidden([{ id: 'a' }, { id: 'b' }, { id: 'c' }], hidden, view).map((r) => (r.hidden ? `undo ${r.hidden.id}` : r.place.id));

  it('keeps an Undo for each of two hidden before the first answer, where its card was', async () => {
    const s = saving();
    const both = [s.marks.hide(h('a', 0)), s.marks.hide(h('c', 2))];
    expect(shape(s.hidden())).toEqual(['undo a', 'b', 'undo c']);
    await vi.waitFor(() => expect(s.answers).toHaveLength(2));
    for (const a of s.answers) a.ok();
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(shape(s.hidden())).toEqual(['undo a', 'b', 'undo c']);
    // Under other filters the rows have no place in the list.
    expect(shape(s.hidden(), 'other')).toEqual(['b']);
  });

  it('brings the card back when saving fails, and keeps the row until an Undo is saved', async () => {
    const s = saving();
    const failing = s.marks.hide(h('b', 1));
    await s.sent();
    s.answers[0]!.fail();
    expect(await failing).toBe(false);
    expect([shape(s.hidden()), s.failed()]).toEqual([['a', 'b', 'c'], true]);
    const kept = s.marks.hide(h('b', 1));
    await vi.waitFor(() => expect(s.answers).toHaveLength(2));
    s.answers[1]!.ok();
    await kept;
    const undone = s.marks.undo('b');
    expect(shape(s.hidden())).toEqual(['a', 'undo b', 'c']);
    await vi.waitFor(() => expect(s.answers).toHaveLength(3));
    s.answers[2]!.ok();
    expect(await undone).toBe(true);
    expect([shape(s.hidden()), s.failed()]).toEqual([['a', 'b', 'c'], false]);
  });
});
