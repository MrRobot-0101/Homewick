/**
 * Files Homewick makes (the database, backups, photos, documents) are for its own user and group, not for every
 * account on the machine. HOMEWICK_UMASK overrides it (octal, for a set-up where something else must read them).
 * Anything that creates household files calls this first.
 */
export function restrictNewFiles(): void {
  const umask = Number.parseInt(process.env.HOMEWICK_UMASK ?? '027', 8);
  process.umask(Number.isInteger(umask) && umask >= 0 && umask <= 0o777 ? umask : 0o027);
}
