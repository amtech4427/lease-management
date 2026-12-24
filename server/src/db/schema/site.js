import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, pgTable, smallint, unique, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { building, space } from './property.js';

export const permitType = pgTable(
  'permit_type',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 80 }).notNull(),
    /** How many days before the end people are reminded. */
    reminderDays: smallint('reminder_days').notNull(),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('permit_type_reminder', sql`${t.reminderDays} >= 0`)],
);

/** A permit, certificate or policy that a building or one of its spaces needs. Whether it is due is calculated, never stored. */
export const permit = pgTable(
  'permit',
  {
    id: id(),
    buildingId: ref('building_id').notNull().references(() => building.id),
    /** Empty: for the whole building. */
    spaceId: ref('space_id'),
    permitTypeId: ref('permit_type_id').notNull().references(() => permitType.id),
    permitNo: varchar('permit_no', { length: 60 }).notNull(),
    issuedBy: varchar('issued_by', { length: 120 }),
    validFrom: date('valid_from').notNull(),
    /** Empty: does not expire. */
    validTo: date('valid_to'),
    /** The earlier permit this one renews. */
    replacesId: ref('replaces_id').unique(),
    isClosed: boolean('is_closed').notNull().default(false),
    notes: varchar('notes', { length: 1000 }),
    ...tracked(),
  },
  (t) => [
    unique('permit_key').on(t.buildingId, t.permitTypeId, t.permitNo, t.validFrom),
    foreignKey({ name: 'permit_replaces_fk', columns: [t.replacesId], foreignColumns: [t.id] }),
    // The space must be in the same building.
    foreignKey({ name: 'permit_space_fk', columns: [t.buildingId, t.spaceId], foreignColumns: [space.buildingId, space.id] }),
    index('permit_valid_to_idx').on(t.validTo),
    check('permit_period', sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
  ],
);
