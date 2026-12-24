import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { appUser } from './control.js';

/** A report people put together themselves. It stores what to show, never the figures. */
export const report = pgTable(
  'report',
  {
    id: id(),
    name: varchar('name', { length: 120 }).notNull(),
    description: varchar('description', { length: 500 }),
    /** One of the sources in reports/sources.js. */
    source: varchar('source', { length: 40 }).notNull(),
    definition: jsonb('definition').notNull(),
    isShared: boolean('is_shared').notNull().default(false),
    /** Empty for the reports that come with the application. */
    ownerId: ref('owner_id').references(() => appUser.id),
    ...tracked(),
  },
  (t) => [
    uniqueIndex('report_shared_name_key').on(sql`lower(${t.name})`).where(sql`${t.isShared}`),
    index('report_owner_idx').on(t.ownerId),
    check('report_reachable', sql`${t.isShared} or ${t.ownerId} is not null`),
  ],
);
