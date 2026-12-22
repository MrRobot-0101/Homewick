// A copy of how server/src/index.ts starts the server, for the tests that need to make a reminder happen at a time of
// their own choosing. The jobs stay off (as in every test); instead the test writes "chore-reminders" on this process's
// input and the server runs its own reminder code (runReminderTick) as if it were 16:00:30 on the day, then answers
// with a line saying how many it sent. Nothing about reminders is faked: the same code, rules and stored rows.
import { createInterface } from 'node:readline';
import { buildApp } from '../../server/src/app.ts';
import { runReminderTick } from '../../server/src/modules/notifications/index.ts';
import { CHORE_REMINDER_TIME } from '../../server/src/modules/notifications/reminders.ts';
import { localDate, zonedToUtc } from '../../server/src/core/util.ts';

process.umask(0o027);
const app = await buildApp();
await app.listen({ port: app.config.port, host: app.config.host });

const tz = 'Europe/London';
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() !== 'chore-reminders') return;
  const day = localDate(tz, new Date());
  const now = new Date(zonedToUtc(tz, day, CHORE_REMINDER_TIME).getTime() + 30_000);
  runReminderTick(app, now).then(
    (sent) => console.log(`E2E_REMINDERS_DONE ${sent.length}`),
    (err) => console.log(`E2E_REMINDERS_FAILED ${String(err)}`),
  );
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    const force = setTimeout(() => process.exit(0), 5_000);
    force.unref();
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
