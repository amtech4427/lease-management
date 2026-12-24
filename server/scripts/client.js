// Clients of a shared installation (SaaS).
//   npm run client -- list
//   npm run client -- add <code> --name "Acme Properties" --email admin@acme.example [--zone Asia/Manila] [--color #333a42] [--logo acme.svg] [--user "Ana Cruz"]
//   npm run client -- block <code>      nobody can sign in there until it is opened again
//   npm run client -- open <code>
import { asc, eq } from 'drizzle-orm';
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { logSystem, setClientActive } from '../src/directory/platform.js';
import { addClient, prepareDirectory, reopenClient } from '../src/directory/provision.js';
import { client } from '../src/directory/schema.js';
import { askPassword, readOptions } from './ask.js';

const [action, code, ...rest] = process.argv.slice(2);
if (!config.directoryUrl) {
  console.error('This installation has one client. Set DIRECTORY_URL to serve several.');
  process.exit(1);
}
if (action === 'add') await prepareDirectory(config);
const { db, close } = connect(config.directoryUrl);
const log = async (what) => {
  const [{ id }] = await db.select({ id: client.id }).from(client).where(eq(client.code, code));
  await logSystem(db, { action: what, clientId: id });
};
try {
  if (action === 'list') {
    const rows = await db.select().from(client).orderBy(asc(client.code));
    for (const row of rows) console.log(`${row.code.padEnd(20)}  ${row.isActive ? 'open   ' : 'blocked'}  ${row.name} (${row.databaseName}, ${row.timeZone})`);
    if (!rows.length) console.log('There are no clients yet.');
  } else if (action === 'add') {
    const { name, email, zone, color, logo, user } = readOptions(rest, ['name', 'email', 'zone', 'color', 'logo', 'user']);
    if (!email) throw new Error('Name the first administrator with --email.');
    const password = await askPassword(`Password for ${email}`, process.env.ADMIN_PASSWORD);
    await addClient(config, db, { code, name, timeZone: zone, brandColor: color, logoFile: logo, admin: { email, displayName: user, password } });
    await log('client_added');
    console.log(`Client ${code} is ready. Its people sign in with the client code "${code}", or through the address /?client=${code}.`);
  } else if (action === 'block' || action === 'open') {
    if (action === 'open') {
      await reopenClient(config, db, code);
      await log('client_reopened');
    } else await setClientActive(db, code, false);
    console.log(`Client ${code} is ${action === 'open' ? 'open' : 'blocked'}.`);
  } else throw new Error('Use list, add, block or open.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await close();
}
