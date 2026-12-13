/**
 * Environment variables that were renamed from HEARTH_* to HOMEWICK_*.
 *
 * Existing servers, systemd units, .env files and the Homewick Cloud host still set the older names, so
 * both are read: the HOMEWICK_ name wins, the HEARTH_ name is the fallback. When both are set to different
 * values the server refuses to start rather than guess which one was meant (a setup code or a trusted
 * proxy chosen by accident would be a security problem).
 */
export const RENAMED_ENV = {
  HOMEWICK_SETUP_TOKEN: 'HEARTH_SETUP_TOKEN',
  HOMEWICK_TRUST_PROXY: 'HEARTH_TRUST_PROXY',
  HOMEWICK_DISABLE_JOBS: 'HEARTH_DISABLE_JOBS',
  HOMEWICK_ALLOW_DOWNGRADE: 'HEARTH_ALLOW_DOWNGRADE',
  HOMEWICK_DEMO: 'HEARTH_DEMO',
  HOMEWICK_DEMO_SETUP: 'HEARTH_DEMO_SETUP',
  HOMEWICK_DEMO_RESET_HOURS: 'HEARTH_DEMO_RESET_HOURS',
  HOMEWICK_SEED_PROFILE: 'HEARTH_SEED_PROFILE',
} as const;

export type RenamedEnv = keyof typeof RENAMED_ENV;

/** The value of a renamed variable: the HOMEWICK_ name if it is set (even to ""), otherwise the older HEARTH_ name. */
export function envValue(name: RenamedEnv, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[name] ?? env[RENAMED_ENV[name]];
}

/** Older names in use, and pairs set to different values. */
export function legacyEnvUse(env: NodeJS.ProcessEnv = process.env): { legacy: string[]; conflicts: string[] } {
  const legacy: string[] = [];
  const conflicts: string[] = [];
  for (const [name, old] of Object.entries(RENAMED_ENV)) {
    if (env[old] === undefined) continue;
    if (env[name] === undefined) legacy.push(old);
    else if (env[name] !== env[old]) conflicts.push(`${name} and ${old}`);
  }
  return { legacy, conflicts };
}

/** Throws when a renamed variable is set twice with different values. */
export function checkRenamedEnv(env: NodeJS.ProcessEnv = process.env): void {
  const { conflicts } = legacyEnvUse(env);
  if (conflicts.length) {
    throw new Error(`${conflicts.join(', ')} are both set, to different values. Keep only the HOMEWICK_ name (see .env.example).`);
  }
}
