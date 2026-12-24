import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { manyClients } from '../src/clients.js';
import { config as base } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { installationSetting } from '../src/db/schema/index.js';
import { savePlatformAdmin } from '../src/directory/platform.js';
import { addClient, prepareDirectory } from '../src/directory/provision.js';
import { seedPhilippines } from '../src/services/sampleData.js';
import { PASSWORD } from './helpers.js';

/** A shared installation with two clients that have the same people and sample data, and one platform administrator without clients. */
export async function startTestClients({ recheckMs, empty = false } = {}) {
  const adminUrl = process.env.TEST_DATABASE_URL || base.databaseUrl;
  const tag = randomBytes(4).toString('hex');
  const [A, B] = [`a${tag}`, `b${tag}`];
  const own = `lease_test_directory_${tag}`;
  const url = new URL(adminUrl);
  Object.assign(url, { username: own, password: randomBytes(12).toString('hex'), pathname: `/${own}` });
  const config = {
    ...base, directoryUrl: url.href, adminDatabaseUrl: adminUrl, clientSecret: randomBytes(32).toString('hex'), filesDir: await mkdtemp(path.join(tmpdir(), 'lease-clients-')),
    logLevel: 'silent', cookieSecure: false, brand: { name: 'Lease Management' },
  };
  const open = [];
  const close = async () => {
    for (const end of open.reverse()) await end();
    const connection = new pg.Client({ connectionString: adminUrl });
    await connection.connect();
    for (const name of [...['a', 'b', 'c', 'd'].map((letter) => `lease_client_${letter}${tag}`), own]) {
      await connection.query(`drop database if exists "${name}" with (force)`);
      await connection.query(`drop role if exists "${name}"`);
    }
    await connection.end();
    await rm(config.filesDir, { recursive: true, force: true });
  };
  try {
    await prepareDirectory(config);
    const directory = connect(config.directoryUrl);
    open.push(directory.close);
    const admin = { email: 'admin@example.test', displayName: 'Admin', password: PASSWORD };
    await addClient(config, directory.db, { code: A, name: 'Client A', timeZone: 'Asia/Manila', brandColor: '#124a3c', admin });
    await addClient(config, directory.db, { code: B, name: 'Client B', admin });
    const clients = manyClients({ directory: directory.db, config, recheckMs });
    open.push(clients.close);
    const app = await buildApp({ clients, config });
    open.push(() => app.close());
    const dbs = {};
    for (const code of [A, B]) {
      dbs[code] = await clients.find(code);
      if (!empty) await seedPhilippines(dbs[code].db, PASSWORD, dbs[code].files);
      await dbs[code].db.update(installationSetting).set({ erpEnabled: true });
    }
    await savePlatformAdmin(directory.db, { email: 'help@provider.test', displayName: 'Helper', password: PASSWORD });
    return { app, clients, config, directory: directory.db, dbs, tag, A, B, own, adminUrl, close };
  } catch (error) {
    await close();
    throw error;
  }
}
