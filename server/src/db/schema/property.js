import { sql } from 'drizzle-orm';
import {
  boolean, char, check, date, foreignKey, index, numeric, pgTable, smallint, unique, uniqueIndex, varchar,
} from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { costCenter, profitCenter } from './finance.js';
import { companyCode, country } from './organization.js';

export const building = pgTable(
  'building',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    addressLine: varchar('address_line', { length: 200 }),
    city: varchar('city', { length: 80 }),
    region: varchar('region', { length: 80 }),
    postalCode: varchar('postal_code', { length: 20 }),
    countryCode: char('country_code', { length: 2 }).notNull().references(() => country.code),
    yearBuilt: smallint('year_built'),
    costCenterId: ref('cost_center_id'),
    profitCenterId: ref('profit_center_id'),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    unique('building_code_key').on(t.companyCodeId, t.code),
    foreignKey({ name: 'building_cost_center_fk', columns: [t.companyCodeId, t.costCenterId], foreignColumns: [costCenter.companyCodeId, costCenter.id] }),
    foreignKey({ name: 'building_profit_center_fk', columns: [t.companyCodeId, t.profitCenterId], foreignColumns: [profitCenter.companyCodeId, profitCenter.id] }),
  ],
);

export const floor = pgTable(
  'floor',
  {
    id: id(),
    buildingId: ref('building_id').notNull().references(() => building.id),
    code: varchar('code', { length: 10 }).notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    level: smallint('level').notNull(),
    ...tracked(),
  },
  (t) => [
    unique('floor_code_key').on(t.buildingId, t.code),
    unique('floor_building_key').on(t.buildingId, t.id),
  ],
);

export const spaceType = pgTable('space_type', {
  id: id(),
  code: varchar('code', { length: 20 }).notNull().unique(),
  name: varchar('name', { length: 80 }).notNull(),
  ...tracked(),
});

/** Leasable unit (SAP: rental object). */
export const space = pgTable(
  'space',
  {
    id: id(),
    buildingId: ref('building_id').notNull().references(() => building.id),
    floorId: ref('floor_id'),
    spaceTypeId: ref('space_type_id').notNull().references(() => spaceType.id),
    code: varchar('code', { length: 20 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    unique('space_code_key').on(t.buildingId, t.code),
    unique('space_building_key').on(t.buildingId, t.id),
    // The floor must belong to the same building as the space.
    foreignKey({ name: 'space_floor_fk', columns: [t.buildingId, t.floorId], foreignColumns: [floor.buildingId, floor.id] }),
    index('space_floor_idx').on(t.floorId),
  ],
);

export const measurementType = pgTable(
  'measurement_type',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 80 }).notNull(),
    unit: varchar('unit', { length: 10 }).notNull(),
    /** The one type whose values are summed as leasable area and multiplied by rates. */
    isLeasable: boolean('is_leasable').notNull().default(false),
    ...tracked(),
  },
  (t) => [uniqueIndex('measurement_type_leasable_key').on(t.isLeasable).where(sql`${t.isLeasable}`)],
);

/** Area by type and date. A custom migration stops overlapping periods. */
export const spaceMeasurement = pgTable(
  'space_measurement',
  {
    id: id(),
    spaceId: ref('space_id').notNull().references(() => space.id),
    measurementTypeId: ref('measurement_type_id').notNull().references(() => measurementType.id),
    value: numeric('value', { precision: 14, scale: 4 }).notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    ...tracked(),
  },
  (t) => [
    check('space_measurement_positive', sql`${t.value} > 0`),
    check('space_measurement_period', sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
  ],
);

/** Asking rent by date, the starting point for offers. In the company code's currency, per month. */
export const spaceRate = pgTable(
  'space_rate',
  {
    id: id(),
    spaceId: ref('space_id').notNull().references(() => space.id),
    basis: varchar('basis', { length: 20 }).notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    ...tracked(),
  },
  (t) => [
    check('space_rate_basis', sql`${t.basis} in ('per_area', 'fixed')`),
    check('space_rate_amount', sql`${t.amount} >= 0`),
    check('space_rate_period', sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
  ],
);
