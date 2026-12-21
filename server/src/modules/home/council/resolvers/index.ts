import type { AddressResolver } from '../resolver.js';
import { wyreResolver } from './wyre.js';

/** Every resolver Homewick ships. Only those with a `liveCheckedOn` date are ever offered (see `resolverFor`). */
export const shippedResolvers: AddressResolver[] = [wyreResolver];
