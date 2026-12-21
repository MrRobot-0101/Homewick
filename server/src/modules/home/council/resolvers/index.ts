import type { AddressResolver } from '../resolver.js';
import { gatedResolvers } from './lists.js';
import { wyreResolver } from './wyre.js';

/**
 * Every resolver Homewick ships. Only those with a `liveCheckedOn` date are ever offered (see `resolverFor`): Wyre's was
 * tried once on the council's own site; the rest were built from the helper's source and stay off until someone does the same.
 */
export const shippedResolvers: AddressResolver[] = [wyreResolver, ...gatedResolvers];
