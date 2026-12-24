import { eq } from 'drizzle-orm';
import { filesFolder } from '../src/clients.js';
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { clientUrl } from '../src/directory/login.js';
import { client } from '../src/directory/schema.js';

/** The database a script works with: the one of a private server, or that of the client named by its code. */
export async function openDatabase(code) {
  if (!config.directoryUrl) return { ...connect(config.databaseUrl), filesDir: config.filesDir };
  if (!code) throw new Error('This installation has several clients. Add the code of one, for example: node scripts/seed-ph.js acme');
  const directory = connect(config.directoryUrl);
  const [row] = await directory.db.select().from(client).where(eq(client.code, code)).finally(directory.close);
  if (!row) throw new Error(`There is no client ${code}.`);
  return { ...connect(clientUrl(config, row.databaseName), { timeZone: row.timeZone }), filesDir: filesFolder(config, row) };
}
