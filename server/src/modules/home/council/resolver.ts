/**
 * Address resolution, kept apart from collection retrieval.
 *
 * Two different jobs sit behind "check my bins":
 *
 *  1. Resolving: turning what a household knows (a postcode) into the identifier
 *     a council's lookup consumes: a true UPRN, or a council's own property number.
 *  2. Retrieving: asking the council (built-in provider or the optional helper)
 *     for the collections of that identifier. That is `lookup` in ./index.ts.
 *
 * They meet only at an identifier. A resolver hands over an ID and its kind;
 * retrieval never cares where the ID came from, so a household that typed it in
 * and one that picked it from a list go through exactly the same check.
 *
 * No resolver is installed today. The address button appears for a council only
 * when a resolver that is permitted on this server supplies the kind of
 * identifier that council consumes. See docs/reports/council-coverage.md.
 */
import type { CouncilAddress, CouncilCapability, CouncilIdentifierKind } from '@homewick/shared';
import { fieldProblem } from '@homewick/shared';
import { shippedResolvers } from './resolvers/index.js';
import type { FetchFn } from './types.js';

export interface ResolverContext {
  fetch: FetchFn;
  /** This server is Homewick Cloud: outside access is limited. */
  cloud: boolean;
}

export interface AddressResolver {
  id: string;
  /** Matches an entry of a capability's `search.possible`. */
  kind: 'licensed-property-search' | 'council-address-list';
  /** What its results are. A resolver is only offered where a council consumes exactly this. */
  supplies: CouncilIdentifierKind;
  /** Only for these councils (a council's own address list). Empty = any council whose identifier it supplies. */
  councils?: string[];
  /**
   * The day someone ran one consenting check of this resolver against the council's own site, or null when it has only
   * been built from the helper's source. A resolver with null is never offered: no address button appears for it.
   */
  liveCheckedOn: string | null;
  /** May it be used here? False when its terms, its key or this server's restrictions do not allow it. */
  permitted(ctx: ResolverContext): boolean;
  /** The addresses at a postcode. Throws `LookupFailure` when it cannot be done. */
  resolve(postcode: string, ctx: ResolverContext): Promise<CouncilAddress[]>;
}

/** Resolvers shipped with Homewick (./resolvers). A resolver that has not been live-checked stays switched off. */
export const builtinResolvers: AddressResolver[] = [...shippedResolvers];

/** The resolver that can fill in this council's identifier, or null. */
export function resolverFor(cap: CouncilCapability, list: readonly AddressResolver[], ctx: ResolverContext): AddressResolver | null {
  const search = cap.search;
  if (!search || search.possible.includes('builtin')) return null;
  const target = cap.fields.find((f) => f.key === search.target);
  if (!target) return null;
  return (
    list.find((r) => r.liveCheckedOn !== null && r.supplies === target.kind && search.possible.includes(r.kind) && (!r.councils || r.councils.includes(cap.id)) && r.permitted(ctx)) ?? null
  );
}

/** Results fit to show: each ID must be something the council's lookup would accept; duplicates and oddities dropped. */
export function usableResults(cap: CouncilCapability, found: readonly CouncilAddress[]): CouncilAddress[] {
  const target = cap.fields.find((f) => f.key === cap.search?.target);
  if (!target) return [];
  const seen = new Set<string>();
  const out: CouncilAddress[] = [];
  for (const a of found.slice(0, 500)) {
    if (!a || typeof a.id !== 'string' || typeof a.label !== 'string') continue;
    const id = a.id.replace(/\s+/g, '');
    if (id === '' || seen.has(id) || fieldProblem(target, id)) continue;
    seen.add(id);
    out.push({ id, label: a.label });
  }
  return out.slice(0, 100);
}
