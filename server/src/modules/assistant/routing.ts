/**
 * Which model answers. Three tiers, cheapest first:
 *   1. built-in: Homewick's own data, formatted without AI (builtin.ts)
 *   2. economy: the everyday model
 *   3. advanced: kept for planning, writing and multi-part questions
 * Then only the fallbacks an admin listed, never from a local model to a cloud one (providers/index.ts).
 */
import type { EmberConfig, EmberModelRef } from '@homewick/shared';
import type { UsageTier } from './ember-store.js';
import type { ModelCall, ProviderService } from './providers/index.js';

const ADVANCED_WORDS =
  /\b(plan|planning|organi[sz]e|compare|comparison|itinerary|draft|write|rewrite|summari[sz]e|work out|figure out|step by step|pros and cons|trade.?offs?|schedule (?:for|of) the week|meal plan|budget for)\b/i;

/** Auto routing: the advanced model only where it is worth paying for. */
export function wantsAdvanced(message: string): boolean {
  if (message.length > 400) return true;
  if ((message.match(/\?/g) ?? []).length >= 2) return true;
  return ADVANCED_WORDS.test(message);
}

export interface Route {
  tier: UsageTier;
  calls: ModelCall[];
}

export function route(providers: ProviderService, config: EmberConfig, message: string, allowCloud: boolean): Route {
  const { economy, advanced, fallbacks, mode } = config.routing;
  let tier: 'economy' | 'advanced' = mode === 'advanced' ? 'advanced' : mode === 'economy' ? 'economy' : wantsAdvanced(message) ? 'advanced' : 'economy';
  let primary: EmberModelRef | null = tier === 'advanced' ? advanced : economy;
  // Only one tier set up (or usable here): use it rather than fail. Never a cloud model in place of a local one.
  if (!providers.usable(primary, allowCloud)) {
    const other = tier === 'advanced' ? economy : advanced;
    const call = providers.usable(other, allowCloud);
    if (call && (call.row.location === 'local' || !providers.isLocal(primary))) {
      primary = other;
      tier = tier === 'advanced' ? 'economy' : 'advanced';
    }
  }
  return { tier, calls: providers.chain(primary, fallbacks, allowCloud) };
}
