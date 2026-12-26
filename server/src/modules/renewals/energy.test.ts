/**
 * The Ofgem price cap as stored reference data: built-in seed, a fetched price-cap file, an admin's
 * per-figure corrections, history, staleness by period end, who may see and change it, and the
 * comparison keeping the cap apart from the household's own tariff.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnergyComparison, EnergyPriceCapFile, EnergyPriceCapOverview, IntegrationHealth } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { PRICE_CAP_PAYMENT_TYPES, PRICE_CAP_PERIODS } from './data.js';
import { CAP_FETCHED_MAX, capPeriodLabel, chooseCapRow, isCapFeedUrl, mergeCapRows, parseCapFile, type StoredCapRow } from './energy.js';
import { renewalsState } from './state.js';
// The sandbox has no resolver: every test host answers with an ordinary public address.
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async (host: string) => [{ address: host === 'rebind.example.org' ? '10.0.0.5' : '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';

// Requests the server makes to outside addresses go to whatever `fetch` is stubbed as in these tests.
routeOutboundThroughFetch();

// Sunday 6 December 2026, 10:00 in London (GMT). The built-in figures end on 31 March 2026.
const NOW = '2026-12-06T10:00:00.000Z';
const TODAY = '2026-12-06';
const FEED = 'https://prices.example.org/price-cap.json';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const file = (over: Partial<EnergyPriceCapFile> = {}): EnergyPriceCapFile => ({
  format: 'homewick-energy-price-cap',
  version: 1,
  source: 'Test',
  periods: [
    {
      from: '2026-10-01',
      to: '2026-12-31',
      label: 'Oct–Dec 2026',
      rates: [
        { region: 'gb', paymentType: 'direct-debit', electricity: { unitRate: 26.01, standingCharge: 51.37 }, gas: { unitRate: 6.33, standingCharge: 29.82 } },
        { region: '_L', paymentType: 'direct-debit', electricity: { unitRate: 25.5, standingCharge: 55.1 }, gas: { unitRate: 6.2, standingCharge: 30.1 } },
        { region: 'gb', paymentType: 'prepayment', electricity: { unitRate: 25.4, standingCharge: 49.7 }, gas: null },
      ],
    },
  ],
  ...over,
});

async function as<T = any>(t: TestApp, cookie: string | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

const cap = (t: TestApp) => t.api<EnergyPriceCapOverview>('GET', '/api/energy/price-cap');
const health = async (t: TestApp) => (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body.find((i) => i.name === 'energy-reference');

describe('energy price cap reference data', () => {
  let t: TestApp;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    t = await createTestApp();
    renewalsState(t.app).now = () => new Date(NOW);
    // Nothing may reach the real network: every test says what the "server" answers.
    fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  describe('pure rules', () => {
    it('seeds the built-in periods and marks figures stale from the day after their period ends', () => {
      const onLastDay = mergeCapRows({}, '2026-03-31');
      expect(onLastDay.map((r) => r.id)).toEqual(['2026-01-01|gb|direct-debit', '2025-10-01|gb|direct-debit']);
      expect(onLastDay[0]).toMatchObject({ label: 'Jan–Mar 2026', source: 'built-in', overridden: [], stale: false, regionName: 'Great Britain average', electricityUnitRate: PRICE_CAP_PERIODS[1].electricityUnitRate });
      expect(mergeCapRows({}, '2026-04-01')[0].stale).toBe(true);
    });

    it('lays fetched figures over the built-in ones and typed-in figures over both', () => {
      const id = '2026-01-01|gb|direct-debit';
      const stored: Record<string, StoredCapRow> = {
        [id]: {
          periodFrom: '2026-01-01',
          periodTo: '2026-03-31',
          label: 'Jan–Mar 2026',
          region: 'gb',
          paymentType: 'direct-debit',
          fetched: { electricityUnitRate: 28, electricityStandingCharge: 55, gasUnitRate: 6, gasStandingCharge: 35, at: '2026-02-01T00:00:00.000Z' },
          manual: { gasUnitRate: 5.5 },
          manualAt: '2026-02-02T00:00:00.000Z',
        },
      };
      const row = mergeCapRows(stored, '2026-02-10').find((r) => r.id === id)!;
      expect(row).toMatchObject({ electricityUnitRate: 28, gasUnitRate: 5.5, source: 'manual', overridden: ['gasUnitRate'], updatedAt: '2026-02-02T00:00:00.000Z' });
    });

    it('chooses the household region and payment type, falling back to the GB average and saying so', () => {
      const stored: Record<string, StoredCapRow> = {};
      for (const r of parseCapFile(file()).rows) stored[`${r.periodFrom}|${r.region}|${r.paymentType}`] = { ...r, fetched: { ...r.figures, at: NOW } };
      const rates = mergeCapRows(stored, TODAY);
      expect(chooseCapRow(rates, TODAY, '_L', 'direct-debit')).toMatchObject({ row: { region: '_L' }, note: 'South West England, Direct Debit' });
      const swWales = chooseCapRow(rates, TODAY, '_K', 'direct-debit')!;
      expect(swWales.row.region).toBe('gb');
      expect(swWales.note).toContain('no Oct–Dec 2026 figures for');
      const prepay = chooseCapRow(rates, TODAY, '_L', 'prepayment')!;
      expect(prepay.row).toMatchObject({ region: 'gb', paymentType: 'prepayment', gasUnitRate: null });
      const credit = chooseCapRow(rates, TODAY, 'gb', 'standard-credit')!;
      expect(credit.row.paymentType).toBe('direct-debit');
      expect(credit.note).toContain('paying on receipt of a bill');
      // Newest period that has started wins; before any has started, the earliest.
      expect(chooseCapRow(rates, '2026-02-01', 'gb', 'direct-debit')!.row.label).toBe('Jan–Mar 2026');
      expect(chooseCapRow(rates, '2020-01-01', 'gb', 'direct-debit')!.row.label).toBe('Oct–Dec 2025');
      expect(chooseCapRow([], TODAY, 'gb', 'direct-debit')).toBeNull();
    });

    it('reads the documented file format, skipping and counting rows that make no sense', () => {
      const good = parseCapFile(file());
      // A file in the format's name from before 0.8.7 reads the same.
      expect(parseCapFile({ ...file(), format: 'hearth-energy-price-cap' })).toEqual(good);
      expect(good.rows).toHaveLength(3);
      expect(good.skipped).toBe(0);
      const mixed = parseCapFile(
        file({
          periods: [
            {
              from: '2027-01-01',
              to: '2027-03-31',
              rates: [
                { region: 'gb', paymentType: 'direct-debit', electricity: { unitRate: 27.1, standingCharge: 53.2 } },
                { region: 'gb', paymentType: 'direct-debit', electricity: { unitRate: 1, standingCharge: 1 } }, // duplicate
                { region: 'atlantis', paymentType: 'direct-debit', electricity: { unitRate: 27, standingCharge: 53 } },
                { region: 'gb', paymentType: 'cash', electricity: { unitRate: 27, standingCharge: 53 } },
                { region: 'gb', paymentType: 'prepayment', electricity: { unitRate: 0.27, standingCharge: 53 } }, // pounds, not pence
              ] as never,
            },
            { from: '2027-04-01', to: '2027-01-01', rates: [{}, {}] as never }, // ends before it starts
          ],
        }),
      );
      expect(mixed.rows).toHaveLength(1);
      expect(mixed.rows[0]).toMatchObject({ label: 'Jan–Mar 2027', figures: { gasUnitRate: null, gasStandingCharge: null } });
      expect(mixed.skipped).toBe(6);
      expect(() => parseCapFile({ hello: 'world' })).toThrow(/not a Homewick price-cap file/);
      expect(() => parseCapFile(file({ periods: [] }))).toThrow(/no price-cap figures/);
      expect(() => parseCapFile(file({ periods: [{ from: '2027-01-01', to: '2027-03-31', rates: [{}] as never }] }))).toThrow(/None of the 1 rows/);
      expect(capPeriodLabel('2027-01-01', '2027-03-31')).toBe('Jan–Mar 2027');
      expect(capPeriodLabel('2026-12-01', '2027-02-28')).toBe('Dec 2026–Feb 2027');
    });

    it('accepts only plain http(s) addresses', () => {
      expect(isCapFeedUrl(FEED)).toBe(true);
      expect(isCapFeedUrl('http://example.org/cap.json')).toBe(true);
      expect(isCapFeedUrl('http://192.168.1.5/cap.json')).toBe(false);
      expect(isCapFeedUrl('http://127.0.0.1:8500/v1/kv')).toBe(false);
      expect(isCapFeedUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
      expect(isCapFeedUrl('http://nas.local/cap.json')).toBe(false);
      expect(isCapFeedUrl('file:///etc/passwd')).toBe(false);
      expect(isCapFeedUrl('https://user:secret@example.org/cap.json')).toBe(false);
      expect(isCapFeedUrl('not a url')).toBe(false);
    });
  });

  describe('over HTTP', () => {
    it('shows the built-in figures as out of date, apart from the household tariff', async () => {
      const res = await cap(t);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ appliesHere: true, stale: true, region: 'gb', paymentType: 'direct-debit', feed: { url: '', enabled: false, lastSuccessAt: null } });
      expect(res.body.current).toMatchObject({ label: 'Jan–Mar 2026', source: 'built-in', stale: true });
      expect(res.body.staleMessage).toContain('Jan–Mar 2026, which ended on 31 March 2026');
      expect(res.body.rates).toHaveLength(2);

      await t.api('PUT', '/api/energy/tariff', { supplier: 'E.ON Next', electricityUnitRate: 30, electricityStandingCharge: 60 });
      const cmp = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      const ref = cmp.references.find((r) => r.source === 'price-cap')!;
      expect(ref).toMatchObject({ name: 'Ofgem price cap (Jan–Mar 2026)', periodTo: '2026-03-31', stale: true, basis: 'Great Britain average, Direct Debit' });
      expect(ref.electricityUnitRate).not.toBe(cmp.tariff!.electricityUnitRate);
      expect(cmp.message).toContain('out of date');
    });

    it('never says "no need to do anything" when all it has is an out-of-date price cap', async () => {
      // Cheaper than the old cap: but the cap is nine months out of date, so Homewick cannot be sure.
      await t.api('PUT', '/api/energy/tariff', { supplier: 'E.ON Next', electricityUnitRate: 15, electricityStandingCharge: 40 });
      const cmp = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(cmp.verdict).toBe('stay');
      expect(cmp.message).not.toContain('no need to do anything');
      expect(cmp.message).toContain('cannot tell whether your tariff is still good value');
    });

    it('lets an admin type in a new period, correct a figure, and undo it, keeping history', async () => {
      const added = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/override', {
        periodFrom: '2026-10-01',
        periodTo: '2026-12-31',
        electricityUnitRate: 26.01,
        electricityStandingCharge: 51.37,
        gasUnitRate: 6.33,
        gasStandingCharge: 29.82,
      });
      expect(added.status).toBe(200);
      expect(added.body.stale).toBe(false);
      expect(added.body.staleMessage).toBeNull();
      expect(added.body.current).toMatchObject({ label: 'Oct–Dec 2026', source: 'manual', electricityUnitRate: 26.01, stale: false });
      expect(added.body.history).toHaveLength(4);
      expect(added.body.history[0]).toMatchObject({ by: t.admin.id, source: 'manual', field: 'electricityUnitRate', from: null, to: 26.01 });

      // The comparison now uses it and no longer calls the cap out of date.
      await t.api('PUT', '/api/energy/tariff', { supplier: 'E.ON Next', electricityUnitRate: 30, electricityStandingCharge: 60 });
      const cmp = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(cmp.references.find((r) => r.source === 'price-cap')).toMatchObject({ name: 'Ofgem price cap (Oct–Dec 2026)', stale: false, electricityUnitRate: 26.01 });
      expect(cmp.message).not.toContain('out of date');

      // Correct one built-in figure, then put it back.
      const fixed = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/override', { periodFrom: '2026-01-01', gasUnitRate: 6 });
      const jan = fixed.body.rates.find((r) => r.id === '2026-01-01|gb|direct-debit')!;
      expect(jan).toMatchObject({ gasUnitRate: 6, overridden: ['gasUnitRate'], source: 'manual', electricityUnitRate: PRICE_CAP_PERIODS[1].electricityUnitRate });
      expect(fixed.body.history[0]).toMatchObject({ field: 'gasUnitRate', from: PRICE_CAP_PERIODS[1].gasUnitRate, to: 6 });
      const undone = await t.api<EnergyPriceCapOverview>('DELETE', '/api/energy/price-cap/override?periodFrom=2026-01-01');
      expect(undone.body.rates.find((r) => r.id === '2026-01-01|gb|direct-debit')).toMatchObject({ gasUnitRate: PRICE_CAP_PERIODS[1].gasUnitRate, source: 'built-in', overridden: [] });
      expect(undone.body.history[0]).toMatchObject({ field: 'gasUnitRate', from: 6, to: PRICE_CAP_PERIODS[1].gasUnitRate });

      // Removing a typed-in period altogether takes it out again.
      const gone = await t.api<EnergyPriceCapOverview>('DELETE', '/api/energy/price-cap/override?periodFrom=2026-10-01');
      expect(gone.body.rates.map((r) => r.label)).toEqual(['Jan–Mar 2026', 'Oct–Dec 2025']);
      expect(gone.body.stale).toBe(true);

      const bad = async (body: Record<string, unknown>) => (await t.api('PUT', '/api/energy/price-cap/override', body)).status;
      expect(await bad({ periodFrom: '2027-01-01', electricityUnitRate: 27 })).toBe(400); // no end date
      expect(await bad({ periodFrom: '2027-01-01', periodTo: '2027-03-31', gasUnitRate: 6 })).toBe(400); // no electricity
      expect(await bad({ periodFrom: '2027-01-01', periodTo: '2027-03-31', electricityUnitRate: 27, electricityStandingCharge: 53, gasUnitRate: 6 })).toBe(400); // half the gas
      expect(await bad({ periodFrom: '2027-01-01', periodTo: '2026-03-31', electricityUnitRate: 27, electricityStandingCharge: 53 })).toBe(400);
      expect(await bad({ periodFrom: '2026-01-01', electricityUnitRate: 0.27 })).toBe(400); // pounds, not pence
      expect(await bad({ periodFrom: '2026-01-01', region: 'atlantis', electricityUnitRate: 27 })).toBe(400);
    });

    it('fetches a configured price-cap file, keeps typed-in figures over it, and reports health', async () => {
      fetchMock.mockImplementation(async (url: string) => {
        expect(url).toBe(FEED);
        return json(file());
      });
      // Switching on without an address is refused; a non-web address too.
      expect((await t.api('PUT', '/api/energy/price-cap/settings', { feedEnabled: true })).status).toBe(400);
      expect((await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: 'file:///etc/passwd' })).status).toBe(400);
      expect((await t.api('POST', '/api/energy/price-cap/fetch')).status).toBe(400);

      const set = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED, feedEnabled: true, region: '_L' });
      expect(set.body.feed).toMatchObject({ url: FEED, enabled: true });
      expect(set.body.regionName).toBe('South West England');

      // An admin's correction made before the fetch stays on top of the fetched figure.
      await t.api('PUT', '/api/energy/price-cap/override', { periodFrom: '2026-10-01', periodTo: '2026-12-31', region: '_L', electricityUnitRate: 25.75, electricityStandingCharge: 55.1 });

      const fetched = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(fetched.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetched.body.feed).toMatchObject({ lastSuccessAt: NOW, lastError: null, lastCount: 3 });
      expect(fetched.body.stale).toBe(false);
      expect(fetched.body.current).toMatchObject({ region: '_L', regionName: 'South West England', electricityUnitRate: 25.75, overridden: ['electricityUnitRate', 'electricityStandingCharge'], gasUnitRate: 6.2 });
      expect(fetched.body.rates.find((r) => r.id === '2026-10-01|gb|direct-debit')).toMatchObject({ source: 'fetched', electricityUnitRate: 26.01 });
      expect(fetched.body.history.some((h) => h.source === 'fetched' && h.by === null && h.rateId === '2026-10-01|gb|direct-debit')).toBe(true);
      expect(await health(t)).toMatchObject({ status: 'ok', verified: false });

      // The same file again changes nothing in the history.
      const historyLength = fetched.body.history.length;
      const again = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(again.body.history).toHaveLength(historyLength);

      // A household on prepayment sees the prepayment row (electricity only in this file).
      const prepay = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/settings', { paymentType: 'prepayment', region: null });
      expect(prepay.body.current).toMatchObject({ paymentType: 'prepayment', gasUnitRate: null });
    });

    it('only fetches the price-cap file from public addresses', async () => {
      for (const feedUrl of ['http://127.0.0.1:8500/v1/kv/?recurse', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1:2375/containers/json', 'http://[::1]/x', 'http://nas.local/cap.json', 'http://router/cap.json']) {
        expect((await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl })).status, feedUrl).toBe(400);
      }
      // A public-looking name that resolves to a private address is refused when fetching, without a request.
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: 'https://rebind.example.org/cap.json' });
      const rebound = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(rebound.body.feed.lastError).toMatch(/not one on your own network/);
      // A redirect to a private address is refused too, and nothing is requested from it.
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      fetchMock.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/iam/' } }));
      const redirected = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(redirected.body.feed.lastError).toMatch(/not one on your own network/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // A redirect to another public address is followed.
      fetchMock.mockImplementationOnce(async () => new Response(null, { status: 301, headers: { location: 'https://cdn.example.org/cap.json' } }));
      fetchMock.mockImplementationOnce(async () => json(file()));
      const followed = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(followed.body.feed.lastError).toBeNull();
      expect(String(fetchMock.mock.calls.at(-1)![0])).toBe('https://cdn.example.org/cap.json');
    });

    it('keeps the figures it has when the file cannot be fetched or read, and says why', async () => {
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      fetchMock.mockImplementation(async () => json(file()));
      await t.api('POST', '/api/energy/price-cap/fetch');

      const cases: [() => Promise<Response>, RegExp][] = [
        [
          async () => {
            throw new TypeError('fetch failed');
          },
          /Could not reach/,
        ],
        [async () => json({ error: 'nope' }, 500), /answered with an error \(500\)/],
        [async () => new Response('<html>hello</html>', { status: 200 }), /not valid JSON/],
        [async () => json({ format: 'something-else' }), /not a Homewick price-cap file/],
        [async () => new Response('x'.repeat(600 * 1024), { status: 200 }), /too big/],
        [
          async () => {
            const err = new Error('timed out');
            err.name = 'TimeoutError';
            throw err;
          },
          /took too long/,
        ],
      ];
      for (const [answer, why] of cases) {
        fetchMock.mockImplementationOnce(answer);
        const res = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
        expect(res.status).toBe(200);
        expect(res.body.feed.lastError).toMatch(why);
        expect(res.body.feed.lastSuccessAt).toBe(NOW);
        // The good figures from before are still used.
        expect(res.body.current).toMatchObject({ label: 'Oct–Dec 2026', source: 'fetched' });
        const h = await health(t);
        expect(h).toMatchObject({ status: 'error', verified: false });
        expect(h!.message).toMatch(why);
        expect(JSON.stringify(h)).not.toContain('example.org');
      }
    });

    it('fetches once when two admins press "Check now" together', async () => {
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      let release!: () => void;
      fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = () => resolve(json(file())))));
      const both = Promise.all([t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch'), t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch')]);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      release();
      const [a, b] = await both;
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(a.body.current!.label).toBe('Oct–Dec 2026');
      expect(b.body.current!.label).toBe('Oct–Dec 2026');
      expect(a.body.history.filter((h) => h.rateId === '2026-10-01|gb|direct-debit' && h.field === 'electricityUnitRate')).toHaveLength(1);
    });

    it('keeps no figures from periods long past or far ahead', async () => {
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      const rates = file().periods[0].rates;
      const periods = [
        { from: '2019-01-01', to: '2019-03-31', rates },
        { from: '2026-10-01', to: '2026-12-31', rates },
        { from: '2040-01-01', to: '2040-03-31', rates },
      ];
      fetchMock.mockImplementation(async () => json(file({ periods })));
      const res = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(res.body.feed.lastCount).toBe(3);
      expect(res.body.rates.filter((r) => r.source === 'fetched').map((r) => r.periodFrom)).toEqual(['2026-10-01', '2026-10-01', '2026-10-01']);
      expect((await health(t))!.message).toBe('Read 3 price-cap figures');
    });

    it('keeps at most a set number of rows however many the file brings over time', async () => {
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      // 45 rows a period (15 regions, 3 ways of paying); every read brings 30 periods with new start dates.
      const regions = ['gb', '_A', '_B', '_C', '_D', '_E', '_F', '_G', '_H', '_J', '_K', '_L', '_M', '_N', '_P'];
      const rates = regions.flatMap((region) => PRICE_CAP_PAYMENT_TYPES.map((paymentType) => ({ region, paymentType, electricity: { unitRate: 25, standingCharge: 50 } })));
      for (const month of ['09', '10']) {
        const periods = Array.from({ length: 28 }, (_, i) => ({ from: `2026-${month}-${String(i + 1).padStart(2, '0')}`, to: '2026-12-31', rates }));
        fetchMock.mockImplementationOnce(async () => json(file({ periods })));
        await t.api('POST', '/api/energy/price-cap/fetch');
      }
      const fetched = (await cap(t)).body.rates.filter((r) => r.source === 'fetched');
      expect(fetched).toHaveLength(CAP_FETCHED_MAX);
      // What the latest file said is all still there.
      expect(fetched.filter((r) => r.periodFrom.startsWith('2026-10'))).toHaveLength(CAP_FETCHED_MAX);
    });

    it('drops the figures from a file that is changed or removed, keeping typed-in ones', async () => {
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      fetchMock.mockImplementation(async () => json(file()));
      await t.api('POST', '/api/energy/price-cap/fetch');
      await t.api('PUT', '/api/energy/price-cap/override', { periodFrom: '2026-10-01', region: '_L', electricityUnitRate: 24 });
      // The same address again changes nothing.
      const same = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED, paymentType: 'direct-debit' });
      expect(same.body.rates.some((r) => r.source === 'fetched')).toBe(true);

      const removed = await t.api<EnergyPriceCapOverview>('PUT', '/api/energy/price-cap/settings', { feedUrl: '' });
      expect(removed.body.rates.some((r) => r.source === 'fetched')).toBe(false);
      expect(removed.body.rates.map((r) => r.label)).toEqual(['Jan–Mar 2026', 'Oct–Dec 2025']);
      // The correction is still held: it shows again once there are figures under it.
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      const again = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(again.body.rates.find((r) => r.id === '2026-10-01|_L|direct-debit')).toMatchObject({ electricityUnitRate: 24, overridden: ['electricityUnitRate'] });
    });

    it('takes nothing from a read still going when the address is changed', async () => {
      const other = 'https://other.example.org/price-cap.json';
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: FEED });
      let release!: () => void;
      fetchMock.mockImplementation((url: string) =>
        url === FEED ? new Promise<Response>((resolve) => (release = () => resolve(json(file())))) : Promise.resolve(json({ error: 'nope' }, 500)),
      );
      const first = t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: other });
      // A read asked for now is of the new address, not the one still going.
      const second = await t.api<EnergyPriceCapOverview>('POST', '/api/energy/price-cap/fetch');
      expect(second.body.feed.lastError).toMatch(/answered with an error \(500\)/);
      release();
      await first;
      const after = (await cap(t)).body;
      expect(after.rates.some((r) => r.source === 'fetched')).toBe(false);
      expect(after.feed).toMatchObject({ url: other, lastSuccessAt: null });
      expect(after.feed.lastError).toMatch(/500/);
    });

    it('is for grown-ups; only an admin may change the figures or where they come from', async () => {
      const adult = await t.addMember({ name: 'Robin', role: 'adult' });
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      const display = await displayCookie(t);

      expect((await as(t, adult.cookie, 'GET', '/api/energy/price-cap')).status).toBe(200);
      // A grown-up may say how they pay and where they live…
      const mine = await as<EnergyPriceCapOverview>(t, adult.cookie, 'PUT', '/api/energy/price-cap/settings', { paymentType: 'prepayment', region: '_L' });
      expect(mine.status).toBe(200);
      expect(mine.body.paymentType).toBe('prepayment');
      // …but not where the figures come from, nor the figures themselves.
      expect((await as(t, adult.cookie, 'PUT', '/api/energy/price-cap/settings', { feedUrl: FEED })).status).toBe(403);
      expect((await as(t, adult.cookie, 'PUT', '/api/energy/price-cap/settings', { feedEnabled: false })).status).toBe(403);
      expect((await as(t, adult.cookie, 'POST', '/api/energy/price-cap/fetch')).status).toBe(403);
      expect((await as(t, adult.cookie, 'PUT', '/api/energy/price-cap/override', { periodFrom: '2026-01-01', gasUnitRate: 6 })).status).toBe(403);
      expect((await as(t, adult.cookie, 'DELETE', '/api/energy/price-cap/override?periodFrom=2026-01-01')).status).toBe(403);

      for (const cookie of [kid.cookie, display]) {
        for (const [method, url, body] of [
          ['GET', '/api/energy/price-cap'],
          ['GET', '/api/energy/tariff'],
          ['GET', '/api/energy/references'],
          ['GET', '/api/energy/comparison'],
          ['PUT', '/api/energy/price-cap/settings', { paymentType: 'prepayment' }],
          ['POST', '/api/energy/price-cap/fetch'],
          ['PUT', '/api/energy/price-cap/override', { periodFrom: '2026-01-01', gasUnitRate: 6 }],
          ['DELETE', '/api/energy/price-cap/override?periodFrom=2026-01-01'],
        ] as const) {
          const res = await as(t, cookie, method, url, body);
          expect(res.status, `${method} ${url}`).toBe(403);
          expect(JSON.stringify(res.body)).not.toContain('Jan–Mar');
        }
      }
      expect((await as(t, null, 'GET', '/api/energy/price-cap')).status).toBe(401);
      expect((await as(t, null, 'GET', '/api/energy/tariff')).status).toBe(401);
      // Nothing above changed the figures.
      expect((await cap(t)).body.history).toEqual([]);
    });

    it('says the cap does not apply in Northern Ireland', async () => {
      await t.api('PATCH', '/api/settings', { bankHolidayRegion: 'northern-ireland' });
      const res = await cap(t);
      expect(res.body.appliesHere).toBe(false);
    });

    it('keeps next quarter’s figures, typed in ahead of it, current through that quarter', async () => {
      const at = (iso: string) => void (renewalsState(t.app).now = () => new Date(iso));
      const save = (periodFrom: string) =>
        t.api('PUT', '/api/energy/references/manual', { name: 'Ofgem price cap (current)', electricityUnitRate: 26, electricityStandingCharge: 52, isPriceCap: true, periodFrom });
      const references = async () => (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body.references;
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 20, electricityStandingCharge: 40 });

      at('2026-12-28T10:00:00.000Z');
      // Only this quarter or the next can have been announced.
      expect((await save('2027-04-01')).status).toBe(400);
      expect((await save('2027-01-01')).status).toBe(200);
      // Until the quarter begins, the figures Homewick holds stay the cap.
      expect(await references()).toMatchObject([{ id: 'price-cap', stale: true }, { id: 'manual', stale: false, startsOn: '2027-01-01' }]);
      for (const day of ['2027-01-01', '2027-03-31']) {
        at(`${day}T10:00:00.000Z`);
        const list = await references();
        expect(list).toMatchObject([{ id: 'manual', stale: false }]);
        expect(list[0].startsOn).toBeUndefined();
      }
      at('2027-04-01T10:00:00.000Z');
      expect(await references()).toMatchObject([{ id: 'manual', stale: true, periodTo: '2027-03-31' }]);
    });

    it('compares with today’s cap, not next quarter’s typed-in figures, until they start', async () => {
      const at = (iso: string) => void (renewalsState(t.app).now = () => new Date(iso));
      const compare = async () => (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      await t.api('PUT', '/api/energy/price-cap/override', { periodFrom: '2026-10-01', periodTo: '2026-12-31', electricityUnitRate: 25, electricityStandingCharge: 50 });
      // Dearer than the cap now, cheaper than the one announced for January.
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 28, electricityStandingCharge: 50 });
      at('2026-12-31T10:00:00.000Z');
      await t.api('PUT', '/api/energy/references/manual', { name: 'Ofgem price cap (current)', electricityUnitRate: 30, electricityStandingCharge: 55, isPriceCap: true, periodFrom: '2027-01-01' });

      let cmp = await compare();
      expect(cmp.references.map((r) => [r.id, r.startsOn])).toEqual([['price-cap', undefined], ['manual', '2027-01-01']]);
      expect(cmp.verdict).toBe('check');
      expect(cmp.message).toContain('a year more than the Ofgem price cap');

      at('2027-01-01T10:00:00.000Z');
      cmp = await compare();
      expect(cmp.references.map((r) => r.id)).toEqual(['manual']);
      expect(cmp.verdict).toBe('stay');
    });

    it('typed-in cap figures are only current for their quarter, and a newer stored period then takes over', async () => {
      const at = (iso: string) => void (renewalsState(t.app).now = () => new Date(iso));
      const compare = async () => (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      const period = (periodFrom: string, periodTo: string) =>
        t.api('PUT', '/api/energy/price-cap/override', { periodFrom, periodTo, electricityUnitRate: 27, electricityStandingCharge: 55, gasUnitRate: 6.5, gasStandingCharge: 30 });
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 20, electricityStandingCharge: 40 });
      await t.api('PUT', '/api/energy/references/manual', { name: 'Ofgem price cap (current)', electricityUnitRate: 26, electricityStandingCharge: 52, isPriceCap: true });

      at('2026-12-31T10:00:00.000Z');
      expect((await compare()).references).toMatchObject([{ id: 'manual', source: 'price-cap', stale: false }]);

      // The next quarter, with nothing newer stored: still shown, and said to be out of date.
      at('2027-01-02T10:00:00.000Z');
      let cmp = await compare();
      expect(cmp.references).toMatchObject([{ id: 'manual', stale: true, periodTo: '2026-12-31' }]);
      expect(cmp.message).toContain('Oct–Dec 2026');
      expect(cmp.message).not.toContain('no need to do anything');

      // A period that has not started yet changes nothing; one that has started replaces the typed-in figures.
      await period('2027-04-01', '2027-06-30');
      expect((await compare()).references).toMatchObject([{ id: 'manual', stale: true }]);
      await period('2027-01-01', '2027-03-31');
      cmp = await compare();
      expect(cmp.references).toMatchObject([{ id: 'price-cap', name: 'Ofgem price cap (Jan–Mar 2027)', stale: false }]);
      expect(cmp.message).not.toContain('out of date');
    });
  });
});
