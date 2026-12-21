/**
 * Address lists built from the bins helper's own source (uk-bin-collection 0.173.9). Each one repeats the request the
 * helper's adapter for that council makes, and reads the answer in the shape that adapter reads. None of them has been
 * tried on the council's site: every one ships switched off (`liveCheckedOn: null`) until someone runs one consenting
 * check and puts the date here. Do not set a date from a test, a fixture or a reading of the source.
 */
import type { CouncilAddress } from '@homewick/shared';
import { LookupFailure } from '../types.js';
import type { AddressResolver } from '../resolver.js';
import { fetchCouncilText, isObject, MAX_ADDRESSES, parseJson, singleLine } from './common.js';

const changed = (what: string) => new LookupFailure('changed', what);
const digits = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  return new RegExp(`^\\d{1,${max}}$`).test(s) ? s : null;
};
const list = (v: unknown): unknown[] => {
  if (!Array.isArray(v) || v.length > MAX_ADDRESSES) throw changed('not a short list');
  return v;
};
const clean = (s: string) => s.replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();

function make(spec: Omit<AddressResolver, 'liveCheckedOn' | 'permitted' | 'kind'>): AddressResolver {
  return { ...spec, kind: 'council-address-list', liveCheckedOn: null, permitted: () => true };
}

/* ───────────── Fenland: GET bins.azurewebsites.net/api/getaddress?postcode= → [{PremiseID, Address1, Address2, Street}] ───────────── */

export const FENLAND_HOST = 'bins.azurewebsites.net';
export function parseFenland(body: unknown): CouncilAddress[] {
  return list(body).map((item) => {
    if (!isObject(item)) throw changed('item');
    const id = digits(item.PremiseID, 10);
    const parts = ['Address1', 'Address2', 'Street'].map((k) => (typeof item[k] === 'string' ? clean(item[k] as string) : '')).filter(Boolean);
    const label = singleLine(parts.join(', '));
    if (!id || !label) throw changed('item values');
    return { id, label };
  });
}
export const fenlandResolver = make({
  id: 'fenland-getaddress',
  supplies: 'premise_id',
  councils: ['FenlandDistrictCouncil'],
  async resolve(postcode, ctx) {
    const text = await fetchCouncilText(ctx.fetch, { host: FENLAND_HOST, url: `https://${FENLAND_HOST}/api/getaddress?postcode=${encodeURIComponent(postcode)}`, method: 'GET', headers: { accept: 'application/json' } });
    return parseFenland(parseJson(text));
  },
});

/* ───────────── Malvern Hills: GET swict.malvernhills.gov.uk/.../PostCode → {jArray: [{UPRN, Address_Short}]} ───────────── */

export const MALVERN_HOST = 'swict.malvernhills.gov.uk';
export function parseMalvern(body: unknown): CouncilAddress[] {
  if (!isObject(body)) throw changed('not an object');
  return list(body.jArray).map((item) => {
    if (!isObject(item)) throw changed('item');
    const id = digits(item.UPRN, 12);
    const label = singleLine(item.Address_Short);
    if (!id || !label) throw changed('item values');
    return { id, label };
  });
}
export const malvernResolver = make({
  id: 'malvern-hills-postcode',
  supplies: 'uprn',
  councils: ['MalvernHillsDC'],
  async resolve(postcode, ctx) {
    const q = new URLSearchParams({ simple: 'T', pcode: postcode, authority: 'MHDC', historical: 'false', hidedummyuprn: '1' });
    const text = await fetchCouncilText(ctx.fetch, { host: MALVERN_HOST, url: `https://${MALVERN_HOST}/sw2AddressLookupWS/jaxrs/PostCode?${q.toString()}`, method: 'GET', headers: { accept: 'application/json' } });
    return parseMalvern(parseJson(text));
  },
});

/* ───────────── Stratford-on-Avon: GET api.stratford.gov.uk/v1/addresses/postcode/<PC> → {data: [{uprn, fullAddress}]} ───────────── */

export const STRATFORD_HOST = 'api.stratford.gov.uk';
export function parseStratford(body: unknown): CouncilAddress[] {
  if (!isObject(body)) throw changed('not an object');
  return list(body.data).map((item) => {
    if (!isObject(item)) throw changed('item');
    const id = digits(item.uprn, 12);
    const label = singleLine(item.fullAddress ?? item.addressLine1);
    if (!id || !label) throw changed('item values');
    return { id, label };
  });
}
export const stratfordResolver = make({
  id: 'stratford-postcode',
  supplies: 'uprn',
  councils: ['StratfordUponAvonCouncil'],
  async resolve(postcode, ctx) {
    const url = `https://${STRATFORD_HOST}/v1/addresses/postcode/${encodeURIComponent(postcode.replace(/\s+/g, ''))}?national=false&includeNonPostal=false`;
    return parseStratford(parseJson(await fetchCouncilText(ctx.fetch, { host: STRATFORD_HOST, url, method: 'GET', headers: { accept: 'application/json' } })));
  },
});

/* ───────────── Haringey and Dover: POST <host>/api/getPropertySearch {councilId, searchQuery} → {data: [{uprn, name, id}]} ───────────── */

export function parsePropertySearch(body: unknown): CouncilAddress[] {
  if (!isObject(body)) throw changed('not an object');
  return list(body.data).map((item) => {
    if (!isObject(item)) throw changed('item');
    const id = digits(item.uprn, 12);
    const label = singleLine(item.name);
    if (!id || !label) throw changed('item values');
    return { id, label };
  });
}
function propertySearch(spec: { id: string; council: string; host: string; councilId: string; extra?: Record<string, string> }): AddressResolver {
  return make({
    id: spec.id,
    supplies: 'uprn',
    councils: [spec.council],
    async resolve(postcode, ctx) {
      const text = await fetchCouncilText(ctx.fetch, {
        host: spec.host,
        url: `https://${spec.host}/api/getPropertySearch`,
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...spec.extra },
        body: JSON.stringify({ councilId: spec.councilId, searchQuery: postcode }),
      });
      return parsePropertySearch(parseJson(text));
    },
  });
}
export const HARINGEY_HOST = 'wastecollections.haringey.gov.uk';
export const DOVER_HOST = 'portal.waste.dover.gov.uk';
export const haringeyResolver = propertySearch({ id: 'haringey-property-search', council: 'HaringeyCouncil', host: HARINGEY_HOST, councilId: '45' });
export const doverResolver = propertySearch({ id: 'dover-property-search', council: 'DoverDistrictCouncil', host: DOVER_HOST, councilId: '39', extra: { 'x-recaptcha-token': '' } });

/* ───────────── Newark and Sherwood: an ASP.NET search form; the addresses are links "collection.aspx?pid=<digits>" ───────────── */

export const NEWARK_HOST = 'app.newark-sherwooddc.gov.uk';
const NEWARK_BASE = `https://${NEWARK_HOST}/bincollection/`;
const entities = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#43;/g, '+').replace(/&amp;/g, '&');

/** The `value` of the <input> with this id; null when there is not exactly one. */
export function inputValue(html: string, id: string): string | null {
  const tags = [...html.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]).filter((t) => new RegExp(`\\bid\\s*=\\s*["']${id}["']`, 'i').test(t));
  if (tags.length !== 1) return null;
  const v = /\bvalue\s*=\s*"([^"]*)"/i.exec(tags[0]) ?? /\bvalue\s*=\s*'([^']*)'/i.exec(tags[0]);
  return v ? entities(v[1]) : null;
}
export function parseNewarkLinks(html: string): CouncilAddress[] {
  const out: CouncilAddress[] = [];
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = entities(m[1]);
    const pid = /collection\.aspx[^"]*[?&]pid=(\d+)/i.exec(href)?.[1];
    if (!pid) continue;
    const id = digits(pid, 12);
    const label = singleLine(clean(entities(m[2].replace(/<[^>]*>/g, ' '))));
    if (!id || !label) throw changed('item values');
    out.push({ id, label });
  }
  if (out.length > MAX_ADDRESSES) throw changed('not a short list');
  return out;
}
export const newarkResolver = make({
  id: 'newark-sherwood-search',
  supplies: 'pid',
  councils: ['NewarkAndSherwoodDC'],
  async resolve(postcode, ctx) {
    const page = await fetchCouncilText(ctx.fetch, { host: NEWARK_HOST, url: NEWARK_BASE, method: 'GET', headers: { accept: 'text/html' } });
    const tokens = ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION'].map((id) => inputValue(page, id));
    if (tokens.some((t) => t === null)) throw changed('form tokens');
    const form = new URLSearchParams({
      __VIEWSTATE: tokens[0] as string,
      __VIEWSTATEGENERATOR: tokens[1] as string,
      __EVENTVALIDATION: tokens[2] as string,
      __EVENTTARGET: 'ctl00$MainContent$LinkButtonSearch',
      __EVENTARGUMENT: '',
      ctl00$MainContent$TextBoxSearch: postcode,
    });
    const answer = await fetchCouncilText(ctx.fetch, { host: NEWARK_HOST, url: NEWARK_BASE, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' }, body: form.toString() });
    return parseNewarkLinks(answer);
  },
});

/** Every list built from a helper's source, all off. Each id is the council whose own list it reads. */
export const gatedResolvers: AddressResolver[] = [fenlandResolver, newarkResolver, malvernResolver, stratfordResolver, haringeyResolver, doverResolver];
