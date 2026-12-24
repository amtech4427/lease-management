// Brings the database up to date. In a shared installation: the directory, then every active client, one after the other.
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { prepareDirectory, prepareLogins, updateClients } from '../src/directory/provision.js';
import { clientsWithoutWrite } from '../src/services/erpSetting.js';
import { ensureStandardData } from '../src/services/setup.js';

async function warnAboutAccesses(db, where = '') {
  const lost = await clientsWithoutWrite(db);
  if (lost.length) console.warn(`${where}These ERP accesses can no longer change accounts, tax codes and payment terms: ${lost.join(', ')}.\nGive each a role of its own that includes "Shared records of all company codes" (Configuration, ERP access).`);
}

if (config.directoryUrl) {
  await prepareDirectory(config);
  const { db, close } = connect(config.directoryUrl);
  await prepareLogins(config, db);
  const failed = await updateClients(config, db, async (own, { code }) => {
    await warnAboutAccesses(own, `${code}: `);
    console.log(`${code}: up to date.`);
  }).finally(close);
  // The others can work, so the application starts. These answer "being updated" until this succeeds.
  if (failed.length) console.error(`NOT UPDATED: ${failed.join(', ')}. Nobody can work there until the cause above is corrected and this has run again.`);
  else console.log('All clients are up to date.');
} else {
  const { db, close } = connect(config.databaseUrl);
  await runMigrations(db);
  await ensureStandardData(db);
  await warnAboutAccesses(db);
  await close();
  console.log('Database is up to date.');
}
