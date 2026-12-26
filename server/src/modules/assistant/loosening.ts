/**
 * Which changes to Ember's settings leave children less protected. An admin confirms those with their PIN
 * (ember-admin.ts); a change that keeps things as they are, or tightens them, needs none.
 */
import type { EmberConfig, EmberSafetySettings } from '@homewick/shared';
import type { ProviderRow } from './ember-store.js';
import { PROVIDER_CATALOG } from './providers/index.js';
import { TOOL_POLICY } from './tool-policy.js';

/** The moderation service that checks messages under these settings, if one can run at all. */
function checker(config: EmberConfig, rows: ProviderRow[]): ProviderRow | null {
  const { providerModeration, moderationProviderId } = config.safeguarding;
  const row = providerModeration ? rows.find((r) => r.id === moderationProviderId) : undefined;
  if (!row || !row.enabled || !PROVIDER_CATALOG[row.kind].capabilities.moderation) return null;
  return row.location === 'local' || config.privacy.allowCloud ? row : null;
}

/** Whether a model on the home network is chosen, so chats with AI carry on with cloud processing off. */
const hasLocalModel = (config: EmberConfig, rows: ProviderRow[]): boolean =>
  [config.routing.economy, config.routing.advanced, ...config.routing.fallbacks].some((ref) => rows.some((r) => r.id === ref?.providerId && r.enabled && r.location === 'local'));

/**
 * Whether the content check is weaker afterwards: another service, address or key does the checking, or messages
 * that were checked now go unchecked. Where children only chat when the check works, having no check stops
 * their chats with AI, which is not weaker.
 */
export function weakensCheck(before: EmberConfig, beforeRows: ProviderRow[], next: EmberConfig, nextRows: ProviderRow[]): boolean {
  const was = checker(before, beforeRows);
  if (!was) return false;
  const now = checker(next, nextRows);
  // A key that stops working leaves messages unchecked, so a new one is confirmed too.
  if (now) return now.id !== was.id || now.baseUrl !== was.baseUrl || now.apiKey !== was.apiKey;
  if (next.safeguarding.requireModerationForChildren) return false;
  // Only cloud processing stands in the way: with no local model, there are then no chats with AI to check.
  const cloudOffOnly = checker({ ...next, privacy: { ...next.privacy, allowCloud: true } }, nextRows)?.id === was.id;
  return !cloudOffOnly || hasLocalModel(next, nextRows);
}

/**
 * `hasChildren`: there is a child in the household. `childMayUseCloud`: a child has Ember and an admin has not
 * kept them to local AI.
 */
export function loosensConfig(before: EmberConfig, next: EmberConfig, rows: ProviderRow[], hasChildren: boolean, childMayUseCloud: boolean): boolean {
  return (
    (before.safeguarding.requireModerationForChildren && !next.safeguarding.requireModerationForChildren) ||
    weakensCheck(before, rows, next, rows) ||
    // The daily allowance of every child without one of their own.
    (hasChildren && next.limits.memberDailyMessages > before.limits.memberDailyMessages) ||
    before.tools.disabled.some((id) => TOOL_POLICY[id]?.children && !next.tools.disabled.includes(id)) ||
    (childMayUseCloud && !before.privacy.allowCloud && next.privacy.allowCloud)
  );
}

/** Whether a category restricted for children no longer is. The household's list applies to them too. */
export function liftsRestriction(before: EmberSafetySettings, next: EmberSafetySettings): boolean {
  const forChildren = (s: EmberSafetySettings) => new Set([...s.childRestricted, ...s.householdRestricted]);
  const now = forChildren(next);
  return [...forChildren(before)].some((c) => !now.has(c));
}
