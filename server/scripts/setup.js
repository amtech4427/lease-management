// Service of a shared installation: makes and updates databases of clients asked for on the system page. It alone has ADMIN_DATABASE_URL.
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { failInterrupted, workOnNext } from '../src/directory/requests.js';

const LOOK_EVERY = 10_000;
const LOCK = 7_301_001;
if (!config.directoryUrl || !config.adminDatabaseUrl) {
  console.error('This service needs DIRECTORY_URL and ADMIN_DATABASE_URL.');
  process.exit(1);
}
// The lock lasts as long as this connection. Without it another copy could work on the same request, so losing it ends the program.
const guard = new pg.Client({ connectionString: config.directoryUrl });
guard.on('error', (error) => { console.error(error.message); process.exit(1); });
await guard.connect();
await guard.query('select pg_advisory_lock($1)', [LOCK]);

const { db, close } = connect(config.directoryUrl);
let isStopping = false;
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { isStopping = true; stop.abort(); });
await failInterrupted(db);
console.log('Waiting for clients to set up.');
while (!isStopping) {
  try {
    while (!isStopping && (await workOnNext(config, db, console.error)));
  } catch (error) {
    console.error(error.cause?.message ?? error.message);
  }
  await wait(LOOK_EVERY, undefined, { signal: stop.signal }).catch(() => {});
}
await close();
await guard.end();
