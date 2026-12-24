import path from 'node:path';
import { and, eq, gt, sql } from 'drizzle-orm';
import { connect } from './db/client.js';
import { isUpToDate } from './db/migrate.js';
import { clientUrl } from './directory/login.js';
import { client as clientTable } from './directory/schema.js';
import { AppError } from './errors.js';
import { fileStore } from './services/fileStore.js';

/*
 * Whose data a request works with. A private server has one client, set from its settings. A shared one (SaaS) has a database for
 * each client and finds them in the directory. Every request gets its client from here, never from a shared variable.
 */

/** Connections one client may use at the same time, and how long an unused pool stays open. */
const MOST_CONNECTIONS = 5;
const IDLE_MS = 15 * 60_000;
/** How long a client counts as up to date. A backup of an earlier version may be restored while the application runs. */
const RECHECK_MS = 60_000;

export const CLIENT_CODE = /^[a-z][a-z0-9-]{1,19}$/;
export const asCode = (text) => String(text ?? '').trim().toLowerCase();

/** The one client of a private server. */
export function oneClient({ db, config }) {
  const client = { id: null, code: null, name: config.brand.name, db, files: fileStore(config.filesDir), brand: config.brand };
  return { isShared: false, directory: null, find: async () => client, check: () => db.execute(sql`select 1`), close: async () => {} };
}

/**
 * The clients of a shared installation.
 * @param {object} options.directory database of the directory
 * @param {object} options.config with `directoryUrl`, `clientSecret`, `filesDir`
 * @param {function} [options.onError] told when a connection is lost
 */
export function manyClients({ directory, config, onError = () => {}, recheckMs = RECHECK_MS }) {
  const open = new Map();

  const drop = (code) => {
    const entry = open.get(code);
    open.delete(code);
    return entry?.connection.close().catch(onError);
  };
  const opened = (row) => {
    const known = open.get(row.code);
    if (known?.timeZone === row.timeZone) return known;
    if (known) drop(row.code);
    const connection = connect(clientUrl(config, row.databaseName), { timeZone: row.timeZone, max: MOST_CONNECTIONS });
    const entry = { connection, timeZone: row.timeZone, usedAt: Date.now(), ready: null, checkedAt: 0 };
    connection.pool.on('error', (error) => {
      // Perhaps the database was replaced.
      entry.checkedAt = 0;
      onError(error);
    });
    open.set(row.code, entry);
    return entry;
  };

  const sweeper = setInterval(() => {
    for (const [code, { connection: { pool }, usedAt }] of open)
      if (Date.now() - usedAt > IDLE_MS && pool.totalCount === pool.idleCount && !pool.waitingCount) drop(code);
  }, 60_000);
  sweeper.unref();

  return {
    isShared: true,
    directory,
    /** The client with this code, or null when there is none or it is blocked. Asks the directory each time, so blocking works at once. */
    async find(code) {
      if (!CLIENT_CODE.test(code ?? '')) return null;
      const [row] = await directory.select().from(clientTable).where(and(eq(clientTable.code, code), eq(clientTable.isActive, true)));
      if (!row) return null;
      const entry = opened(row);
      entry.usedAt = Date.now();
      if (!entry.ready || Date.now() - entry.checkedAt >= recheckMs) {
        entry.checkedAt = Date.now();
        entry.ready = isUpToDate(entry.connection.db);
      }
      const isReady = await entry.ready.catch((error) => {
        if (open.get(code) === entry) drop(code);
        onError(error);
        throw new AppError(503, 'unavailable', 'This client cannot be reached at the moment. Try again in a few minutes.');
      });
      if (!isReady) {
        // Asked again next time, when the update may be done.
        if (open.get(code) === entry) drop(code);
        throw new AppError(503, 'updating', 'This client is being updated. Try again in a few minutes.');
      }
      return { id: row.id, code, name: row.name, db: entry.connection.db, files: fileStore(filesFolder(config, row)), brand: { name: row.name, color: row.brandColor ?? '', logoFile: row.logoFile ? path.join(config.brandingDir, path.basename(row.logoFile)) : '' } };
    },
    check: () => directory.execute(sql`select 1`),
    async close() {
      clearInterval(sweeper);
      await Promise.all([...open.keys()].map(drop));
    },
  };
}

export const filesFolder = (config, row) => `${config.filesDir}/${row.filesFolder}`;

/**
 * Runs `work` for every active client, one after the other. One that fails is reported and does not stop the rest.
 * With `onlyReady`, a client whose database is behind this program is reported and left alone.
 */
export async function forEachClient({ directory, config, onlyReady = false }, work, report = console.error) {
  const failed = [];
  // Page by page, so a client added meanwhile is found too.
  for (let after = 0; ;) {
    const [row] = await directory.select().from(clientTable).where(and(eq(clientTable.isActive, true), gt(clientTable.id, after))).orderBy(clientTable.id).limit(1);
    if (!row) return failed;
    after = row.id;
    const connection = connect(clientUrl(config, row.databaseName), { timeZone: row.timeZone, max: 2 });
    connection.pool.on('error', (error) => report(`${row.code}: ${error.message}`));
    try {
      if (onlyReady && !(await isUpToDate(connection.db))) throw new Error('its database is not up to date.');
      await work(connection.db, row);
    } catch (error) {
      failed.push(row.code);
      // Drizzle names the query; what went wrong is in the cause.
      report(`${row.code}: ${error.cause?.message ?? error.message}`);
    } finally {
      await connection.close();
    }
  }
}
