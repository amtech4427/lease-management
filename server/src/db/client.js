import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config.js';
import * as schema from './schema/index.js';

export function connect(databaseUrl, { timeZone = config.timeZone, max = 10 } = {}) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max, options: `-c timezone=${timeZone}` });
  return { db: drizzle(pool, { schema }), pool, close: () => pool.end() };
}

/** Finds the PostgreSQL error inside Drizzle's wrapper. */
export function pgError(error) {
  for (let e = error; e; e = e.cause) if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e;
  return null;
}
