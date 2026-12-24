import { sql } from 'drizzle-orm';
import { char, check, date, index, integer, json, numeric, pgTable, smallint, timestamp, unique, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, ref, tracked } from './columns.js';
import { leaseContract } from './contract.js';
import { appUser } from './control.js';
import { costCenter, glAccount, profitCenter, taxCode } from './finance.js';
import { cashFlowItem, conditionType } from './leasing.js';
import { chartOfAccounts, companyCode, currency } from './organization.js';
import { businessPartner } from './partner.js';
import { spaceType } from './property.js';

const money = (name) => numeric(name, { precision: 19, scale: 4 });

/** Which account an amount is posted to (SAP: account determination). The entry for a space type goes before the one without. */
export const accountDetermination = pgTable(
  'account_determination',
  {
    id: id(),
    chartOfAccountsId: ref('chart_of_accounts_id').notNull().references(() => chartOfAccounts.id),
    accountKey: varchar('account_key', { length: 12 }).notNull(),
    conditionTypeId: ref('condition_type_id').references(() => conditionType.id),
    spaceTypeId: ref('space_type_id').references(() => spaceType.id),
    taxCodeId: ref('tax_code_id').references(() => taxCode.id),
    glAccountId: ref('gl_account_id').notNull().references(() => glAccount.id),
    ...tracked(),
  },
  (t) => [
    unique('account_determination_key').on(t.chartOfAccountsId, t.accountKey, t.conditionTypeId, t.spaceTypeId, t.taxCodeId).nullsNotDistinct(),
    check('account_determination_subject', sql`(${t.accountKey} = 'receivable' and num_nonnulls(${t.conditionTypeId}, ${t.spaceTypeId}, ${t.taxCodeId}) = 0)
      or (${t.accountKey} = 'condition' and ${t.conditionTypeId} is not null and ${t.taxCodeId} is null)
      or (${t.accountKey} = 'output_tax' and ${t.taxCodeId} is not null and num_nonnulls(${t.conditionTypeId}, ${t.spaceTypeId}) = 0)`),
  ],
);

/** One posting of everything billed in a period (SAP: periodic posting). */
export const postingRun = pgTable(
  'posting_run',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    billedFrom: date('billed_from').notNull(),
    billedTo: date('billed_to').notNull(),
    /** Empty: every journal is posted on its billing date. */
    postingDate: date('posting_date'),
    currencyCode: char('currency_code', { length: 3 }).notNull().references(() => currency.code),
    entryCount: integer('entry_count').notNull(),
    totalAmount: money('total_amount').notNull(),
    createdAt: createdAt(),
    createdBy: ref('created_by').references(() => appUser.id),
  },
  (t) => [
    unique('posting_run_code_key').on(t.companyCodeId, t.code),
    check('posting_run_period', sql`${t.billedTo} >= ${t.billedFrom}`),
  ],
);

/** Journals handed to the ERP together. The content is kept as it was sent. */
export const exportBatch = pgTable(
  'export_batch',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    status: varchar('status', { length: 10 }).notNull().default('sent'),
    currencyCode: char('currency_code', { length: 3 }).notNull().references(() => currency.code),
    entryCount: integer('entry_count').notNull(),
    totalAmount: money('total_amount').notNull(),
    content: json('content').notNull(),
    createdAt: createdAt(),
    createdBy: ref('created_by').references(() => appUser.id),
  },
  (t) => [
    unique('export_batch_code_key').on(t.companyCodeId, t.code),
    check('export_batch_status', sql`${t.status} in ('sent', 'accepted', 'rejected', 'cancelled')`),
  ],
);

/**
 * What one contract is billed on one date, or the reversal of that. Triggers refuse journals that do not balance
 * and any change except what the ERP answered.
 */
export const journalEntry = pgTable(
  'journal_entry',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    runId: ref('run_id').references(() => postingRun.id),
    reversesId: ref('reverses_id').unique().references(() => journalEntry.id),
    contractId: ref('contract_id').notNull().references(() => leaseContract.id),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    documentDate: date('document_date').notNull(),
    postingDate: date('posting_date').notNull(),
    currencyCode: char('currency_code', { length: 3 }).notNull().references(() => currency.code),
    totalAmount: money('total_amount').notNull(),
    reason: varchar('reason', { length: 1000 }),
    /** open → sent → accepted or rejected. A reversed journal the ERP never took needs no export. */
    erpStatus: varchar('erp_status', { length: 10 }).notNull().default('open'),
    exportBatchId: ref('export_batch_id').references(() => exportBatch.id),
    erpDocumentNo: varchar('erp_document_no', { length: 60 }),
    erpMessage: varchar('erp_message', { length: 1000 }),
    erpAnsweredAt: timestamp('erp_answered_at', { withTimezone: true }),
    createdAt: createdAt(),
    createdBy: ref('created_by').references(() => appUser.id),
  },
  (t) => [
    unique('journal_entry_code_key').on(t.companyCodeId, t.code),
    index('journal_entry_run_idx').on(t.runId),
    index('journal_entry_contract_idx').on(t.contractId),
    index('journal_entry_batch_idx').on(t.exportBatchId),
    index('journal_entry_erp_idx').on(t.companyCodeId, t.erpStatus),
    check('journal_entry_origin', sql`num_nonnulls(${t.runId}, ${t.reversesId}) = 1`),
    check('journal_entry_erp_status', sql`${t.erpStatus} in ('open', 'sent', 'accepted', 'rejected', 'not_needed')`),
    check('journal_entry_exported', sql`${t.erpStatus} not in ('sent', 'accepted', 'rejected') or ${t.exportBatchId} is not null`),
  ],
);

export const journalLine = pgTable(
  'journal_line',
  {
    id: id(),
    entryId: ref('entry_id').notNull().references(() => journalEntry.id),
    lineNo: smallint('line_no').notNull(),
    /** The schedule line it posts. */
    cashFlowItemId: ref('cash_flow_item_id').notNull().references(() => cashFlowItem.id),
    lineKind: varchar('line_kind', { length: 12 }).notNull(),
    glAccountId: ref('gl_account_id').notNull().references(() => glAccount.id),
    debit: money('debit').notNull().default('0'),
    credit: money('credit').notNull().default('0'),
    taxCodeId: ref('tax_code_id').references(() => taxCode.id),
    /** Tax lines: the amount the tax was calculated on. */
    taxBase: money('tax_base'),
    costCenterId: ref('cost_center_id').references(() => costCenter.id),
    profitCenterId: ref('profit_center_id').references(() => profitCenter.id),
    /** Receivable lines: when the tenant pays, and the tax they are expected to hold back. That tax is not posted here. */
    dueDate: date('due_date'),
    withholdingTaxCodeId: ref('withholding_tax_code_id').references(() => taxCode.id),
    withholding: money('withholding'),
    text: varchar('text', { length: 200 }).notNull(),
  },
  (t) => [
    unique('journal_line_key').on(t.entryId, t.lineNo),
    index('journal_line_item_idx').on(t.cashFlowItemId),
    index('journal_line_account_idx').on(t.glAccountId),
    check('journal_line_side', sql`(${t.debit} > 0 and ${t.credit} = 0) or (${t.credit} > 0 and ${t.debit} = 0)`),
    check('journal_line_kind', sql`${t.lineKind} in ('receivable', 'condition', 'output_tax')`),
  ],
);
