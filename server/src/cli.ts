/**
 * Homewick's command line, for the person who looks after the server.
 *
 *   node --import tsx src/cli.ts reset-pin "<name>"
 *
 * With Docker Compose:
 *
 *   docker compose exec homewick node --import tsx src/cli.ts reset-pin "Kate"
 *
 * `reset-pin` prints a one-time link (good for 24 hours) that asks that person to choose a new PIN.
 * For an admin it is a recovery link, good for 30 minutes: the phone or computer it is opened on also becomes a trusted
 * device, so a household whose parents have lost every trusted device (or forgotten their PINs) can get
 * back in. Only someone who can run commands on the server can make one: knowing the household's
 * address is never enough. For anyone else it is an ordinary reset link, and a parent still approves
 * the device it is opened on. It works while Homewick is running. See "Recovery" in docs/SECURITY.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from './core/config.js';
import { LEGACY_DB_FILE_NAME } from './core/datafile.js';
import { createResetLink, RECOVERY_MINUTES, RESET_HOURS } from './core/auth.js';

function usage(): never {
  console.log(`Homewick command line

  reset-pin "<name>"   Print a one-time link that lets this person choose a new PIN (${RESET_HOURS} hours).
                       For an admin it is a recovery link: it also trusts the device it is opened on,
                       and lasts ${RECOVERY_MINUTES} minutes.
  members              List the family members.
`);
  process.exit(1);
}

function open(): Database.Database {
  const config = loadConfig();
  if (!fs.existsSync(config.dbFile)) {
    // A server from before the rename: the server copies hearth.db to homewick.db when it starts (core/datafile.ts).
    if (fs.existsSync(path.join(config.dataDir, LEGACY_DB_FILE_NAME))) console.error(`Start Homewick once first, so it can update its database file in ${config.dataDir}.`);
    else console.error(`No Homewick database at ${config.dbFile}. Is DATA_DIR right?`);
    process.exit(1);
  }
  const db = new Database(config.dbFile);
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  return db;
}

type Row = { id: string; name: string; role: string; pin_hash: string | null };

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) usage();
  const db = open();
  try {
    const members = db.prepare('SELECT id, name, role, pin_hash FROM members ORDER BY created_at').all() as Row[];
    if (command === 'members') {
      for (const m of members) console.log(`${m.name}  (${m.role}${m.pin_hash ? ', has a PIN' : ', no PIN'})`);
      return;
    }
    if (command !== 'reset-pin') usage();
    const name = rest.join(' ').trim();
    if (!name) usage();
    const exact = members.filter((m) => m.name.toLowerCase() === name.toLowerCase());
    const matches = exact.length ? exact : members.filter((m) => m.name.toLowerCase().includes(name.toLowerCase()));
    if (matches.length !== 1) {
      console.error(matches.length ? `More than one person matches "${name}":` : `Nobody called "${name}". The family is:`);
      for (const m of matches.length ? matches : members) console.error(`  ${m.name}`);
      process.exit(1);
    }
    const member = matches[0]!;
    const publicUrl = loadConfig().publicUrl;
    const recovery = member.role === 'admin';
    const link = createResetLink(db, member.id, publicUrl || 'http://<your Homewick address>', recovery ? 'recovery' : 'reset');
    console.log(`A one-time ${recovery ? 'recovery' : 'PIN reset'} link for ${member.name}. Open it on their phone or computer within ${recovery ? `${RECOVERY_MINUTES} minutes` : `${RESET_HOURS} hours`};`);
    console.log('it asks them to choose a new PIN and signs out their other devices.');
    console.log(
      recovery
        ? 'The device it is opened on becomes trusted, so keep this link private: anyone holding it can get in as them.\n'
        : 'A family admin then approves the device it is opened on (Settings → Trusted devices).\n',
    );
    console.log(`  ${link.url}\n`);
    if (!publicUrl) console.log('Replace <your Homewick address> with the address you normally open Homewick at (or set PUBLIC_URL).');
  } finally {
    db.close();
  }
}

main();
