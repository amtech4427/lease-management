import { sql } from 'drizzle-orm';
import { boolean, char, check, pgTable, smallint, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';

export const country = pgTable('country', {
  code: char('code', { length: 2 }).primaryKey(),
  name: varchar('name', { length: 80 }).notNull(),
});

export const currency = pgTable(
  'currency',
  {
    code: char('code', { length: 3 }).primaryKey(),
    name: varchar('name', { length: 80 }).notNull(),
    decimals: smallint('decimals').notNull().default(2),
  },
  (t) => [check('currency_decimals_range', sql`${t.decimals} between 0 and 4`)],
);

/** List of general ledger accounts that one or more company codes share. */
export const chartOfAccounts = pgTable('chart_of_accounts', {
  id: id(),
  code: varchar('code', { length: 10 }).notNull().unique(),
  name: varchar('name', { length: 120 }).notNull(),
  ...tracked(),
});

/** Legal entity that owns or manages property and keeps its own books (SAP: company code). */
export const companyCode = pgTable('company_code', {
  id: id(),
  code: varchar('code', { length: 10 }).notNull().unique(),
  name: varchar('name', { length: 120 }).notNull(),
  countryCode: char('country_code', { length: 2 }).notNull().references(() => country.code),
  currencyCode: char('currency_code', { length: 3 }).notNull().references(() => currency.code),
  chartOfAccountsId: ref('chart_of_accounts_id').references(() => chartOfAccounts.id),
  taxNumber: varchar('tax_number', { length: 40 }),
  addressLine: varchar('address_line', { length: 200 }),
  city: varchar('city', { length: 80 }),
  region: varchar('region', { length: 80 }),
  postalCode: varchar('postal_code', { length: 20 }),
  erpCode: varchar('erp_code', { length: 40 }),
  /** Records without an ERP code are exported with their own code. Otherwise they stop the export. */
  erpSameCodes: boolean('erp_same_codes').notNull().default(false),
  isBlocked: boolean('is_blocked').notNull().default(false),
  ...tracked(),
});
