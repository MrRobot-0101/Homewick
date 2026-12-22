import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { RestoreStuck } from './core/restore-undo.js';
import { UpgradeRefused } from './core/upgrade.js';

// Files Homewick makes (the database, backups, photos, documents) are for its own user and group, not for every
// account on the machine. HOMEWICK_UMASK overrides it (octal, for a set-up where something else must read them).
const umask = Number.parseInt(process.env.HOMEWICK_UMASK ?? '027', 8);
process.umask(Number.isInteger(umask) && umask >= 0 && umask <= 0o777 ? umask : 0o027);

let app: FastifyInstance;
try {
  app = await buildApp();
} catch (err) {
  // Refused before touching the data (a failed pre-update backup, or data from a newer version): say why
  // plainly and exit non-zero, so `docker compose logs` shows it and Docker tries again later.
  if (err instanceof UpgradeRefused) {
    console.error(`\n${err.message}\n`);
    process.exit(err.exitCode);
  }
  // A restore that was cut short and can't be undone without help: never start as if the household were new.
  if (err instanceof RestoreStuck) {
    console.error(`\n${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
await app.listen({ port: app.config.port, host: app.config.host });

// A promise nobody waited for (a background job, an outside service that timed out) must not take the
// whole household offline: log it and keep serving. Node would otherwise exit on the first one.
process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'Unhandled promise rejection (kept running)');
});

// Stop cleanly on `docker stop` / systemd stop / Ctrl-C: finish in-flight requests,
// run module onClose hooks and close the database before the process exits.
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    app.log.info(`${signal} received, shutting down`);
    // Open event streams never finish on their own, so do not wait for them forever.
    const force = setTimeout(() => process.exit(0), 5_000);
    force.unref();
    app.close().then(
      () => process.exit(0),
      (err) => {
        app.log.error(err);
        process.exit(1);
      },
    );
  });
}
