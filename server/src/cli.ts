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
 *
 * To restore a backup, with Homewick stopped (the full steps are in docs/BACKUP.md):
 *
 *   restore <.tar.gz or folder> [--ignore-manifest]
 *                                           Checks the backup first and changes nothing if it isn't complete, then
 *                                           swaps it in and keeps the replaced data (core/restore-files.ts).
 *                                           Asks for the passphrase or recovery key of a protected backup, or reads
 *                                           it from standard input when that is not a terminal.
 *
 * For whoever hosts the household (Homewick Cloud runs these inside the household's container), two commands
 * with machine-readable output (one JSON object on stdout; exit code 0 when it worked, 2 when refused):
 *
 *   members --json                          Everyone's id, name and role (no PINs).
 *   recovery-link "<name or id>" --json     A recovery link for a family admin: { url, expiresAt, minutes, member }.
 *                                           Refuses anyone who is not an admin, and names that match nobody or
 *                                           more than one person. [--origin https://…] if PUBLIC_URL is not set.
 *   reset-devices [--keep-displays] [--json]
 *                                           Every trusted device stops being trusted and everyone is signed out
 *                                           (wall displays stay, with --keep-displays). An admin then needs a
 *                                           recovery link to get back in.
 *
 * `--by cloud-support` makes the household's activity log say Homewick Cloud support did it.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from './core/config.js';
import { LEGACY_DB_FILE_NAME } from './core/datafile.js';
import { createResetLink, RECOVERY_MINUTES, RESET_HOURS } from './core/auth.js';
import { NO_LONGER_PROTECTED } from './core/backup-protection.js';
import { forTerminal, RestoreRefused, restoreFiles } from './core/restore-files.js';
import { listMembers, OperatorError, recoveryLink, resetDevices, type OperatorActor } from './core/operator.js';

function usage(): never {
  console.log(`Homewick command line

  reset-pin "<name>"   Print a one-time link that lets this person choose a new PIN (${RESET_HOURS} hours).
                       For an admin it is a recovery link: it also trusts the device it is opened on,
                       and lasts ${RECOVERY_MINUTES} minutes.
  members [--json]     List the family members.
  recovery-link "<name or id>" --json [--origin https://…]
                       A recovery link for a family admin, as JSON ({ url, expiresAt, minutes, member }).
  reset-devices [--keep-displays] [--json]
                       Stop trusting every phone, computer and wall display (keep the displays with
                       --keep-displays) and sign everyone out. An admin then needs a recovery link.
  restore <.tar.gz or folder> [--ignore-manifest]
                       Restore a backup. Stop Homewick first. The backup is checked before anything is
                       changed, and the data it replaces is kept. A backup protected with a passphrase asks for
                       it (or for the recovery key).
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

const FLAGS = new Set(['--json', '--keep-displays', '--ignore-manifest']);

/**
 * Pulls `--flag` and `--flag value` out of the arguments; what is left is the positional text. Only the flags there are:
 * a person's id is random, and can start with two dashes.
 */
function options(args: string[]): { flags: Set<string>; values: Map<string, string>; text: string } {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--origin' || a === '--by') {
      values.set(a.slice(2), args[++i] ?? '');
    } else if (FLAGS.has(a)) flags.add(a.slice(2));
    else rest.push(a);
  }
  return { flags, values, text: rest.join(' ').trim() };
}

function refuse(json: boolean, err: unknown): never {
  if (err instanceof OperatorError) {
    if (json) console.log(JSON.stringify({ ok: false, error: err.code, message: err.message }));
    // The message can name people, as they typed their names.
    else console.error(forTerminal(err.message));
    process.exit(2);
  }
  throw err;
}

/** Read a line, without showing it unless `shown`. From a terminal, or the first line of whatever is piped in. Null: nothing to read. */
async function readSecret(prompt: string, shown = false): Promise<string | null> {
  const { stdin, stdout } = process;
  stdin.setEncoding('utf8');
  if (!stdin.isTTY) {
    let all = '';
    for await (const chunk of stdin) all += chunk as string;
    return all.split(/\r?\n/)[0] || null;
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = '';
      const onData = (chunk: string) => {
        for (const c of chunk) {
          if (c === '\r' || c === '\n' || c === '\u0004') {
            stdin.off('data', onData);
            resolve(typed);
            return;
          }
          if (c === '\u0003') {
            stdin.off('data', onData);
            reject(new RestoreRefused('Stopped.')); // Ctrl+C: the temporary folder is still removed
            return;
          }
          if (c === '\u007f' || c === '\b') {
            if (shown && typed) stdout.write('\b \b');
            typed = [...typed].slice(0, -1).join('');
          } else if (c >= ' ') {
            typed += c;
            if (shown) stdout.write(c);
          }
        }
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\n');
  }
}

async function askPassphrase(wrong: boolean): Promise<string | null> {
  // Piped in, there is one answer and no second go.
  if (wrong && !process.stdin.isTTY) return null;
  if (wrong) console.log("That didn't open it. Nothing has been changed. Try again.");
  return readSecret('This backup is protected. Type its passphrase or its recovery key (it is not shown): ');
}

/** A clear yes before restoring a backup that has stopped being protected. Anything else is no. */
async function confirmUnprotected(): Promise<boolean> {
  console.log(NO_LONGER_PROTECTED);
  const answer = await readSecret('Type yes to restore it anyway: ', true);
  return answer?.trim().toLowerCase() === 'yes';
}

/** Before anything opens the database: there may not be one yet, or not one that works. */
async function restore(args: string[]): Promise<void> {
  const opts = options(args);
  if (!opts.text) usage();
  const config = loadConfig();
  if (config.cloud) {
    console.error('A Homewick Cloud household is restored from Settings → Backups.');
    process.exit(1);
  }
  console.log(`Checking ${forTerminal(opts.text)} before restoring it into ${config.dataDir} ...`);
  try {
    const done = await restoreFiles({ source: opts.text, dataDir: config.dataDir, ignoreManifest: opts.flags.has('ignore-manifest'), allowDowngrade: config.allowDowngrade, askPassphrase, confirmUnprotected });
    for (const w of done.warnings) console.log(`Note: ${forTerminal(w)}`);
    console.log(`Restored. Family members: ${done.members}. Photos: ${done.photos}.`);
    console.log(`Everyone was signed out.${done.accessKept ? ' PINs, roles, trusted devices, wall displays and invites are as they were just before this restore, and sharing and consents switched off since the backup stay off.' : ''}`);
    if (done.wentBack) console.log('This is data an earlier restore put aside, so it has its own people, PINs, roles and trusted devices again. Check Settings → Trusted devices and Settings → Family, and that your calendar links are the ones you expect.');
    if (done.kept) console.log(`The data it replaced is in ${done.kept}. Delete that folder once Homewick is running and looks right.`);
  } catch (err) {
    if (!(err instanceof RestoreRefused)) {
      // Such an error can name a file in the backup too.
      console.error(`The restore stopped: ${forTerminal(String((err as Error)?.message ?? err))}`);
      process.exit(1);
    }
    console.error(`${forTerminal(err.message)}\nNothing was restored, and your data is as it was.`);
    process.exit(1);
  }
}

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) usage();
  const opts = options(rest);
  const json = opts.flags.has('json');
  const by: OperatorActor = opts.values.get('by') === 'cloud-support' ? 'cloud-support' : 'command-line';
  const db = open();
  try {
    if (command === 'members' && json) {
      console.log(JSON.stringify({ ok: true, members: listMembers(db) }));
      return;
    }
    if (command === 'recovery-link') {
      if (!opts.text) usage();
      try {
        const link = recoveryLink(db, opts.text, opts.values.get('origin') || loadConfig().publicUrl, by);
        if (json) console.log(JSON.stringify({ ok: true, ...link }));
        else console.log(`A one-time recovery link for ${forTerminal(link.member.name)}, good for ${link.minutes} minutes:\n\n  ${link.url}\n`);
      } catch (err) {
        refuse(json, err);
      }
      return;
    }
    if (command === 'reset-devices') {
      const done = resetDevices(db, { keepDisplays: opts.flags.has('keep-displays'), by });
      if (json) console.log(JSON.stringify({ ok: true, ...done }));
      else
        console.log(
          `${done.revoked} trusted ${done.revoked === 1 ? 'device' : 'devices'} removed${done.keptDisplays ? ` (${done.keptDisplays} wall displays kept)` : ''}, ${done.expiredRequests} waiting requests ended, everyone signed out.\n` +
            'Make a recovery link for a family admin (recovery-link "<name>") so they can get back in and approve the others.',
        );
      return;
    }
    const members = db.prepare('SELECT id, name, role, pin_hash FROM members ORDER BY created_at').all() as Row[];
    if (command === 'members') {
      for (const m of members) console.log(`${forTerminal(m.name)}  (${m.role}${m.pin_hash ? ', has a PIN' : ', no PIN'})`);
      return;
    }
    if (command !== 'reset-pin') usage();
    const name = rest.join(' ').trim();
    if (!name) usage();
    const exact = members.filter((m) => m.name.toLowerCase() === name.toLowerCase());
    const matches = exact.length ? exact : members.filter((m) => m.name.toLowerCase().includes(name.toLowerCase()));
    if (matches.length !== 1) {
      console.error(forTerminal(matches.length ? `More than one person matches "${name}":` : `Nobody called "${name}". The family is:`));
      for (const m of matches.length ? matches : members) console.error(`  ${forTerminal(m.name)}`);
      process.exit(1);
    }
    const member = matches[0]!;
    const publicUrl = loadConfig().publicUrl;
    const recovery = member.role === 'admin';
    const link = createResetLink(db, member.id, publicUrl || 'http://<your Homewick address>', recovery ? 'recovery' : 'reset');
    console.log(`A one-time ${recovery ? 'recovery' : 'PIN reset'} link for ${forTerminal(member.name)}. Open it on their phone or computer within ${recovery ? `${RECOVERY_MINUTES} minutes` : `${RESET_HOURS} hours`};`);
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

if (process.argv[2] === 'restore') await restore(process.argv.slice(3));
else main();
