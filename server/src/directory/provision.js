import path from 'node:path';
import pg from 'pg';
import { eq } from 'drizzle-orm';
import { contrastWithWhite } from '../branding.js';
import { CLIENT_CODE, forEachClient } from '../clients.js';
import { connect } from '../db/client.js';
import { runDirectoryMigrations, runMigrations } from '../db/migrate.js';
import { ensureStandardData, saveUser } from '../services/setup.js';
import { clientPassword, clientUrl } from './login.js';
import { invalid } from '../errors.js';
import { client } from './schema.js';

/* Making databases. Only the scripts do this, with the login of the server's administrator, which the application itself never gets. */

/** Runs statements in the server's own database. Names and passwords in them have only letters, digits, "_" and "-". */
async function asAdministrator(config, work) {
  if (!config.adminDatabaseUrl) throw new Error('Set ADMIN_DATABASE_URL to a login that may create databases.');
  const connection = new pg.Client({ connectionString: config.adminDatabaseUrl });
  await connection.connect();
  try {
    return await work((statement, values) => connection.query(statement, values));
  } finally {
    await connection.end();
  }
}

const SAFE = /^[A-Za-z0-9_-]+$/;
async function makeLogin(run, name, password) {
  if (!SAFE.test(name) || !SAFE.test(password)) throw new Error('A database name or password has characters that are not allowed. Use letters and digits.');
  const { rowCount: hasLogin } = await run('select 1 from pg_roles where rolname = $1', [name]);
  await run(`${hasLogin ? 'alter' : 'create'} role "${name}" with login nosuperuser nocreatedb nocreaterole password '${password}'`);
}
async function makeDatabase(run, name, password) {
  await makeLogin(run, name, password);
  const { rowCount: exists } = await run('select 1 from pg_database where datname = $1', [name]);
  if (!exists) await run(`create database "${name}" owner "${name}"`);
  // By default PostgreSQL lets every login open every database.
  await run(`revoke all on database "${name}" from public`);
}

/** Creates the directory when it is missing, and brings it up to date. */
export async function prepareDirectory(config) {
  const url = new URL(config.directoryUrl);
  const name = url.pathname.slice(1);
  if (decodeURIComponent(url.username) !== name) throw new Error('In DIRECTORY_URL the login and the database must have the same name.');
  await asAdministrator(config, (run) => makeDatabase(run, name, decodeURIComponent(url.password)));
  const { db, close } = connect(config.directoryUrl);
  await runDirectoryMigrations(db).finally(close);
}

const wrong = (field, message) => invalid(message, { [field]: message });
export function checkCode(code) {
  // The backup keeps the list of clients under this name.
  if (code === 'directory') throw wrong('code', 'The code "directory" is reserved. Choose another one.');
  if (!CLIENT_CODE.test(code ?? '')) throw wrong('code', 'The code needs 2 to 20 small letters, digits or hyphens, and starts with a letter.');
}
export function checkClient({ name, timeZone, brandColor, logoFile }) {
  if (!name?.trim()) throw wrong('name', 'Give the client a name.');
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw wrong('timeZone', `"${timeZone}" is not a time zone. Use one like Asia/Manila.`); }
  if (brandColor && (!/^#[0-9a-f]{6}$/i.test(brandColor) || contrastWithWhite(brandColor.toLowerCase()) < 4.5)) throw wrong('brandColor', 'The color must look like #333a42 and be dark enough for white text.');
  if (logoFile && logoFile !== path.basename(logoFile)) throw wrong('logoFile', 'Name a logo file inside the branding folder.');
}

export const databaseNameOf = (code) => `lease_client_${code.replaceAll('-', '_')}`;

/** Makes a client: its database with standard data and the first administrator, then its entry in the directory. */
export async function addClient(config, directory, { code, name, timeZone = 'UTC', brandColor = null, logoFile = null, admin }) {
  checkCode(code);
  checkClient({ name, timeZone, brandColor, logoFile });
  if ((await directory.select({ id: client.id }).from(client).where(eq(client.code, code))).length) throw new Error(`There is already a client ${code}.`);
  // The middle part keeps clients apart from the directory and from anything else on this server.
  const databaseName = databaseNameOf(code);
  const isUsed = await asAdministrator(config, async (run) => {
    const { rowCount } = await run('select 1 from pg_database where datname = $1 union all select 1 from pg_roles where rolname = $1', [databaseName]);
    // Fails when another program takes the name at this moment, so what is removed below is always our own.
    if (!rowCount) await run(`create role "${databaseName}"`);
    return rowCount > 0;
  });
  // Left from an attempt that stopped halfway, or something else entirely: never touched.
  if (isUsed) throw new Error(`There is already a database or a login ${databaseName}. If it is left from an attempt that failed and holds nothing you need, remove it and try again.`);
  try {
    await asAdministrator(config, (run) => makeDatabase(run, databaseName, clientPassword(config, databaseName)));
    const { db, close } = connect(clientUrl(config, databaseName), { timeZone });
    try {
      await runMigrations(db);
      await ensureStandardData(db);
      await saveUser(db, { email: admin.email, displayName: admin.displayName || 'Administrator', password: admin.password, passwordHash: admin.passwordHash, mustChangePassword: Boolean(admin.passwordHash), roles: [{ code: 'ADMIN' }] });
    } finally {
      await close();
    }
    await directory.insert(client).values({ code, name: name.trim(), databaseName, filesFolder: code, timeZone, brandColor, logoFile });
  } catch (error) {
    await asAdministrator(config, async (run) => {
      await run(`drop database if exists "${databaseName}" with (force)`);
      await run(`drop role if exists "${databaseName}"`);
    });
    throw error;
  }
}

/** Makes the logins of all clients, or sets their passwords again: after moving to a new server, or after CLIENT_SECRET changed. */
export async function prepareLogins(config, directory) {
  const rows = await directory.select({ databaseName: client.databaseName }).from(client);
  await asAdministrator(config, async (run) => { for (const { databaseName } of rows) await makeLogin(run, databaseName, clientPassword(config, databaseName)); });
}

/** Opens a blocked client. Updates leave blocked ones out, so it is brought up to date first. */
export async function reopenClient(config, directory, code) {
  const [row] = await directory.select().from(client).where(eq(client.code, code));
  if (!row) throw new Error(`There is no client ${code}.`);
  const { db, close } = connect(clientUrl(config, row.databaseName), { timeZone: row.timeZone });
  try {
    await runMigrations(db);
    await ensureStandardData(db);
  } finally {
    await close();
  }
  await directory.update(client).set({ isActive: true }).where(eq(client.id, row.id));
}

/** Brings every active client up to date. Returns the codes of those that failed. */
export const updateClients = (config, directory, each = async () => {}, report) => forEachClient({ directory, config }, async (db, row) => {
  await runMigrations(db);
  await ensureStandardData(db);
  await each(db, row);
}, report);
