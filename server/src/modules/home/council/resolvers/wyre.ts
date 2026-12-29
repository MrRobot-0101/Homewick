/**
 * Wyre Council's own address list.
 *
 * Wyre's bin page looks addresses up with `POST https://www.wyre.gov.uk/singlepoint_ajax/<postcode>`
 * (`Accept: application/json`, `X-Requested-With: XMLHttpRequest`). The answer is an array or a sparse numbered object. Each address has exactly
 * two keys: `uprn` (digits) and `label` (the address line). Checked live once, on 2026-12-20, with the owner's consent.
 * Anything that is not exactly that is a `changed` failure rather than a guess.
 */
import type { CouncilAddress } from '@homewick/shared';
import { LookupFailure } from '../types.js';
import type { AddressResolver } from '../resolver.js';
import { fetchCouncilText, isObject, MAX_ADDRESSES, parseJson, singleLine } from './common.js';

export const WYRE_HOST = 'www.wyre.gov.uk';

export function parseWyreList(body: unknown): CouncilAddress[] {
  // The council sometimes preserves numeric keys when filtering its list.
  if (isObject(body)) {
    const keys = Object.keys(body);
    if (!keys.length || keys.length > MAX_ADDRESSES || !keys.every((k) => /^(0|[1-9]\d*)$/.test(k))) {
      throw new LookupFailure('changed', 'not a numbered list');
    }
    body = Object.values(body);
  }
  if (!Array.isArray(body) || body.length > MAX_ADDRESSES) throw new LookupFailure('changed', 'not a short list');
  return body.map((item) => {
    if (!isObject(item)) throw new LookupFailure('changed', 'item');
    const keys = Object.keys(item);
    if (keys.length !== 2 || !keys.includes('uprn') || !keys.includes('label')) throw new LookupFailure('changed', 'item keys');
    const uprn = typeof item.uprn === 'string' || typeof item.uprn === 'number' ? String(item.uprn) : '';
    const label = singleLine(item.label);
    if (!/^\d{1,12}$/.test(uprn) || label === null) throw new LookupFailure('changed', 'item values');
    return { id: uprn, label };
  });
}

export const wyreResolver: AddressResolver = {
  id: 'wyre-singlepoint',
  kind: 'council-address-list',
  supplies: 'uprn',
  councils: ['WyreCouncil'],
  liveCheckedOn: '2026-12-20',
  permitted: () => true,
  async resolve(postcode, ctx) {
    const text = await fetchCouncilText(ctx.fetch, {
      host: WYRE_HOST,
      url: `https://${WYRE_HOST}/singlepoint_ajax/${encodeURIComponent(postcode)}`,
      method: 'POST',
      headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' },
    });
    return parseWyreList(parseJson(text));
  },
};
