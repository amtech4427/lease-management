import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const at = (folder) => path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', folder);
const folder = at('drizzle');

export const runMigrations = (db) => migrate(db, { migrationsFolder: folder });
/** The directory of a shared installation has tables of its own. */
export const runDirectoryMigrations = (db) => migrate(db, { migrationsFolder: at('drizzle-directory') });

const newest = JSON.parse(readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8')).entries.at(-1).when;
/** Whether a client's database has every migration this program needs. */
export async function isUpToDate(db) {
  const { rows: [{ exists }] } = await db.execute(sql`select to_regclass('drizzle.__drizzle_migrations') is not null as exists`);
  if (!exists) return false;
  const { rows: [{ last }] } = await db.execute(sql`select max(created_at)::text as last from drizzle.__drizzle_migrations`);
  return Number(last) >= newest;
}
