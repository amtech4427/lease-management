import { deleteExpiredSessions } from './auth/sessions.js';
import { forEachClient } from './clients.js';
import { config } from './config.js';
import { connect } from './db/client.js';
import { deleteExpiredPlatformSessions } from './directory/platform.js';
import { closeEnded } from './services/contract.js';
import { deleteOldNotifications } from './services/notification.js';
import { expireOffers } from './services/offer.js';

/** Background work, every hour. Permit reminders need no job, because they are calculated. */
const EVERY_MS = 60 * 60_000;
const JOBS = [
  ['delete expired sessions', deleteExpiredSessions],
  ['close offers past their validity', (db) => expireOffers(db)],
  ['close contracts past their last day', (db) => closeEnded(db)],
  ['delete old notifications', deleteOldNotifications],
];

const { db, pool, close } = connect(config.directoryUrl || config.databaseUrl);
pool.on('error', (error) => console.error('database connection lost:', error.message));

const now = () => new Date().toISOString();
/** One job that fails does not stop the others. */
async function runJobs(database, jobs, where = '') {
  for (const [name, run] of jobs)
    await run(database).then(() => console.log(`${now()} done: ${where}${name}`), (error) => console.error(`${now()} failed: ${where}${name}:`, error.message));
}
async function runAll() {
  if (!config.directoryUrl) return runJobs(db, JOBS);
  await runJobs(db, [['delete expired platform sessions', deleteExpiredPlatformSessions]]);
  await forEachClient({ directory: db, config, onlyReady: true }, (own, { code }) => runJobs(own, JOBS, `${code}: `), (message) => console.error(`${now()} failed: ${message}`));
}

let running = null;
const start = () => { running ??= runAll().catch((error) => console.error(`${now()} failed:`, error.message)).finally(() => { running = null; }); };
start();
const timer = setInterval(start, EVERY_MS);

for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    clearInterval(timer);
    await close();
    process.exit(0);
  });
