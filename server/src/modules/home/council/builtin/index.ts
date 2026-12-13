/**
 * Councils Homewick can look up by itself ("works out of the box"), with no helper installed.
 *
 * To add one: write `./<council>.ts` exporting a `BuiltinCouncil` (see
 * ../types.ts) and add it to this list. That is all — the picker, the set-up
 * screens, the nightly refresh and the failure handling work from the list.
 * Every other council comes through the optional community helper.
 */
import type { BuiltinCouncil } from '../types.js';

export const builtinCouncils: BuiltinCouncil[] = [];
