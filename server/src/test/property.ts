/**
 * Settings for the property tests (fast-check). Every run uses the same seed unless PROPERTY_SEED says otherwise, so a
 * failure in CI can be reproduced on any machine; fast-check also prints the seed and the failing case when one fails.
 *
 *   PROPERTY_SEED=123 npm test -w server -- property      run with another seed
 *   PROPERTY_RUNS=2000 npm test -w server -- property     look much harder (the default keeps the suite quick)
 */
import type { Parameters } from 'fast-check';

export const PROPERTY_SEED = Number(process.env.PROPERTY_SEED) || 20260901;

/** `runs` is how many cases to try by default; PROPERTY_RUNS replaces it. */
export function property(runs: number): Parameters {
  return { seed: PROPERTY_SEED, numRuns: Number(process.env.PROPERTY_RUNS) || runs, endOnFailure: false };
}
