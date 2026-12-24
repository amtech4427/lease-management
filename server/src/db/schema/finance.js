import { sql } from 'drizzle-orm';
import {
  boolean, char, check, date, foreignKey, integer, numeric, pgTable, unique, varchar,
} from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { chartOfAccounts, companyCode, country } from './organization.js';

export const glAccount = pgTable(
  'gl_account',
  {
    id: id(),
    chartOfAccountsId: ref('chart_of_accounts_id').notNull().references(() => chartOfAccounts.id),
    code: varchar('code', { length: 20 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    accountType: varchar('account_type', { length: 20 }).notNull(),
    /** What the ERP calls it. */
    erpCode: varchar('erp_code', { length: 40 }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    unique('gl_account_code_key').on(t.chartOfAccountsId, t.code),
    check('gl_account_type', sql`${t.accountType} in ('asset', 'liability', 'equity', 'income', 'expense')`),
  ],
);

export const profitCenter = pgTable(
  'profit_center',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    /** What the ERP calls it. */
    erpCode: varchar('erp_code', { length: 40 }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    unique('profit_center_code_key').on(t.companyCodeId, t.code),
    unique('profit_center_company_key').on(t.companyCodeId, t.id),
  ],
);

export const costCenter = pgTable(
  'cost_center',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    profitCenterId: ref('profit_center_id'),
    /** What the ERP calls it. */
    erpCode: varchar('erp_code', { length: 40 }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    unique('cost_center_code_key').on(t.companyCodeId, t.code),
    unique('cost_center_company_key').on(t.companyCodeId, t.id),
    // Both must belong to the same company code.
    foreignKey({ name: 'cost_center_profit_center_fk', columns: [t.companyCodeId, t.profitCenterId], foreignColumns: [profitCenter.companyCodeId, profitCenter.id] }),
  ],
);

export const paymentTerm = pgTable(
  'payment_term',
  {
    id: id(),
    code: varchar('code', { length: 10 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    netDays: integer('net_days').notNull().default(0),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('payment_term_days', sql`${t.netDays} between 0 and 365`)],
);

/** Tax added to rent (output) or held back by the tenant (withholding). Rates are dated. */
export const taxCode = pgTable(
  'tax_code',
  {
    id: id(),
    code: varchar('code', { length: 10 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    countryCode: char('country_code', { length: 2 }).notNull().references(() => country.code),
    kind: varchar('kind', { length: 20 }).notNull(),
    /** What the ERP calls it. */
    erpCode: varchar('erp_code', { length: 40 }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('tax_code_kind', sql`${t.kind} in ('output', 'withholding')`)],
);

export const taxRate = pgTable(
  'tax_rate',
  {
    id: id(),
    taxCodeId: ref('tax_code_id').notNull().references(() => taxCode.id),
    rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    ...tracked(),
  },
  (t) => [
    check('tax_rate_range', sql`${t.rate} between 0 and 100`),
    check('tax_rate_period', sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
  ],
);
