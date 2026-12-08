/**
 * Hearth's command line, for the person who looks after the server.
 *
 *   node --import tsx src/cli.ts reset-pin "<name>"
 *
 * With Docker Compose:
 *
 *   docker compose exec hearth node --import tsx src/cli.ts reset-pin "Kate"
 *
 * `reset-pin` prints a one-time link (good for 24 hours) that signs that person in and asks them
 * to choose a new PIN. It is for when the only admin has forgotten their PIN; an admin can make the
 * same link for anyone else in Settings → Family. It works while Hearth is running.
 */
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { loadConfig } from './core/config.js';
import { createResetLink, RESET_HOURS } from './core/auth.js';

function usage(): never {
  console.log(`Homewick command line

  reset-pin "<name>"   Print a one-time link (${RESET_HOURS} hours) that lets this person choose a new PIN.
  members              List the family members.
`);
  process.exit(1);
}

function open(): Database.Database {
  const config = loadConfig();
  if (!fs.existsSync(config.dbFile)) {
    console.error(`No Homewick database at ${config.dbFile}. Is DATA_DIR right?`);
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
    const link = createResetLink(db, member.id, publicUrl || 'http://<your Homewick address>');
    console.log(`A one-time sign-in link for ${member.name}. Open it on their phone or computer within ${RESET_HOURS} hours;`);
    console.log('it asks them to choose a new PIN and signs out their other devices.\n');
    console.log(`  ${link.url}\n`);
    if (!publicUrl) console.log('Replace <your Homewick address> with the address you normally open Homewick at (or set PUBLIC_URL).');
  } finally {
    db.close();
  }
}

main();
