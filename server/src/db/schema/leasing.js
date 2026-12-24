import { sql } from 'drizzle-orm';
import {
  boolean, char, check, date, foreignKey, index, integer, numeric, pgTable, smallint, text, timestamp, unique, uniqueIndex, varchar,
} from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { appUser } from './control.js';
import { paymentTerm, taxCode } from './finance.js';
import { companyCode, currency } from './organization.js';
import { businessPartner } from './partner.js';
import { journalEntry } from './posting.js';
import { space } from './property.js';

const money = (name) => numeric(name, { precision: 19, scale: 4 });

// ---- Setup --------------------------------------------------------------------------------

/** Wording of a printed document, with merge fields such as {{partner.name}}. */
export const documentTemplate = pgTable(
  'document_template',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    documentType: varchar('document_type', { length: 20 }).notNull(),
    body: text('body').notNull(),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('document_template_type', sql`${t.documentType} in ('offer_letter', 'contract', 'amendment', 'renewal', 'termination', 'billing_statement')`)],
);

/** Kind of lease and its calculation rules (SAP: contract type). */
export const contractType = pgTable(
  'contract_type',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    /** out: the company is the lessor. "in" is kept for contracts where it is the tenant. */
    direction: varchar('direction', { length: 3 }).notNull().default('out'),
    proration: varchar('proration', { length: 10 }).notNull(),
    offerTemplateId: ref('offer_template_id').references(() => documentTemplate.id),
    contractTemplateId: ref('contract_template_id').references(() => documentTemplate.id),
    amendmentTemplateId: ref('amendment_template_id').references(() => documentTemplate.id),
    renewalTemplateId: ref('renewal_template_id').references(() => documentTemplate.id),
    terminationTemplateId: ref('termination_template_id').references(() => documentTemplate.id),
    billingTemplateId: ref('billing_template_id').references(() => documentTemplate.id),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [
    check('contract_type_direction', sql`${t.direction} in ('out', 'in')`),
    check('contract_type_proration', sql`${t.proration} in ('actual', '30_360')`),
  ],
);

/** What an amount is for (SAP: condition type and flow type). Accounts are assigned to it for posting. */
export const conditionType = pgTable(
  'condition_type',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    kind: varchar('kind', { length: 10 }).notNull(),
    /** New conditions take the tenant's tax codes. */
    isTaxable: boolean('is_taxable').notNull().default(false),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('condition_type_kind', sql`${t.kind} in ('rent', 'charge', 'deposit', 'advance')`)],
);

// ---- Commercial terms, shared by offers and contracts -------------------------------------

export const termSet = pgTable(
  'term_set',
  {
    id: id(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    paymentTermId: ref('payment_term_id').references(() => paymentTerm.id),
    // Copied from the contract type and company code, so later setup changes do not alter agreed terms.
    proration: varchar('proration', { length: 10 }).notNull(),
    currencyCode: char('currency_code', { length: 3 }).notNull().references(() => currency.code),
  },
  (t) => [
    check('term_set_period', sql`${t.endDate} >= ${t.startDate}`),
    check('term_set_proration', sql`${t.proration} in ('actual', '30_360')`),
  ],
);

/** A leased space with the area agreed for it. */
export const termSpace = pgTable(
  'term_space',
  {
    id: id(),
    termSetId: ref('term_set_id').notNull().references(() => termSet.id),
    spaceId: ref('space_id').notNull().references(() => space.id),
    area: numeric('area', { precision: 14, scale: 4 }),
  },
  (t) => [
    unique('term_space_key').on(t.termSetId, t.spaceId),
    index('term_space_space_idx').on(t.spaceId),
    check('term_space_area', sql`${t.area} > 0`),
  ],
);

/** One agreed amount: rent, a charge, a deposit or advance rent (SAP: condition). */
export const termCondition = pgTable(
  'term_condition',
  {
    id: id(),
    termSetId: ref('term_set_id').notNull().references(() => termSet.id),
    lineNo: smallint('line_no').notNull(),
    conditionTypeId: ref('condition_type_id').notNull().references(() => conditionType.id),
    /** Empty: for all spaces together. */
    spaceId: ref('space_id'),
    calculation: varchar('calculation', { length: 12 }).notNull(),
    /** Per month for repeating conditions. With rent_months, a number of months. */
    amount: money('amount').notNull(),
    frequency: varchar('frequency', { length: 12 }).notNull(),
    timing: varchar('timing', { length: 8 }).notNull(),
    billingDay: smallint('billing_day'),
    validFrom: date('valid_from'),
    validTo: date('valid_to'),
    freeMonths: smallint('free_months').notNull().default(0),
    escalationKind: varchar('escalation_kind', { length: 8 }),
    escalationValue: money('escalation_value'),
    escalationEveryMonths: smallint('escalation_every_months'),
    escalationCompounds: boolean('escalation_compounds').notNull().default(false),
    /** When the first increase comes. Empty: one interval after the condition starts. */
    firstIncreaseOn: date('first_increase_on'),
    /** Advance rent only: the rent it is set against. */
    applyTo: varchar('apply_to', { length: 5 }),
    applyMonths: smallint('apply_months'),
    outputTaxCodeId: ref('output_tax_code_id').references(() => taxCode.id),
    withholdingTaxCodeId: ref('withholding_tax_code_id').references(() => taxCode.id),
  },
  (t) => [
    unique('term_condition_line_key').on(t.termSetId, t.lineNo),
    foreignKey({ name: 'term_condition_space_fk', columns: [t.termSetId, t.spaceId], foreignColumns: [termSpace.termSetId, termSpace.spaceId] }),
    check('term_condition_calculation', sql`${t.calculation} in ('fixed', 'per_area', 'rent_months')`),
    check('term_condition_amount', sql`${t.amount} > 0`),
    check('term_condition_frequency', sql`${t.frequency} in ('one_time', 'monthly', 'quarterly', 'semiannual', 'annual')`),
    check('term_condition_timing', sql`${t.timing} in ('advance', 'arrears')`),
    check('term_condition_billing_day', sql`${t.billingDay} between 1 and 31`),
    check('term_condition_period', sql`${t.validTo} >= ${t.validFrom}`),
    check('term_condition_free', sql`${t.freeMonths} >= 0`),
    check('term_condition_escalation', sql`(${t.escalationKind} is null and ${t.escalationValue} is null and ${t.escalationEveryMonths} is null)
      or (${t.escalationKind} in ('percent', 'amount') and ${t.escalationValue} > 0 and ${t.escalationEveryMonths} > 0)`),
    check('term_condition_first_increase', sql`${t.firstIncreaseOn} is null or (${t.escalationKind} is not null and (${t.validFrom} is null or ${t.firstIncreaseOn} > ${t.validFrom}))`),
    check('term_condition_apply', sql`(${t.applyTo} is null and ${t.applyMonths} is null) or (${t.applyTo} in ('first', 'last') and ${t.applyMonths} > 0)`),
  ],
);

/**
 * The schedule as it was when the terms were agreed (SAP: cash flow). Later rate changes do not alter it.
 * A changed contract adds lines and marks those they replace, so its schedule is every line of its versions that was not replaced.
 */
export const cashFlowItem = pgTable(
  'cash_flow_item',
  {
    id: id(),
    termSetId: ref('term_set_id').notNull().references(() => termSet.id),
    conditionId: ref('condition_id').notNull().references(() => termCondition.id),
    lineNo: integer('line_no').notNull(),
    itemKind: varchar('item_kind', { length: 16 }).notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    billingDate: date('billing_date').notNull(),
    dueDate: date('due_date').notNull(),
    net: money('net').notNull(),
    tax: money('tax').notNull(),
    /** Tax the tenant is expected to hold back. Shown only; the ERP records it when the tenant pays. */
    withholding: money('withholding').notNull(),
    /** Posted while a journal holds it. Reversing that journal makes it planned again. */
    status: varchar('status', { length: 10 }).notNull().default('planned'),
    journalEntryId: ref('journal_entry_id').references(() => journalEntry.id),
    /** The later terms of the same contract that took this line out. */
    replacedById: ref('replaced_by_id').references(() => termSet.id),
  },
  (t) => [
    unique('cash_flow_item_line_key').on(t.termSetId, t.lineNo),
    index('cash_flow_item_condition_idx').on(t.conditionId),
    index('cash_flow_item_journal_idx').on(t.journalEntryId),
    index('cash_flow_item_billing_idx').on(t.billingDate).where(sql`${t.status} = 'planned' and ${t.replacedById} is null`),
    check('cash_flow_item_kind', sql`${t.itemKind} in ('billing', 'advance_applied', 'advance_returned')`),
    check('cash_flow_item_status', sql`${t.status} in ('planned', 'posted') and (${t.status} = 'posted') = (${t.journalEntryId} is not null)`),
    check('cash_flow_item_replaced', sql`${t.replacedById} is null or (${t.status} = 'planned' and ${t.replacedById} <> ${t.termSetId})`),
    check('cash_flow_item_period', sql`${t.periodTo} >= ${t.periodFrom}`),
  ],
);

// ---- Offers -------------------------------------------------------------------------------

export const leaseOffer = pgTable(
  'lease_offer',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    contractTypeId: ref('contract_type_id').notNull().references(() => contractType.id),
    status: varchar('status', { length: 12 }).notNull().default('draft'),
    ...tracked(),
  },
  (t) => [
    unique('lease_offer_code_key').on(t.companyCodeId, t.code),
    index('lease_offer_partner_idx').on(t.partnerId),
    check('lease_offer_status', sql`${t.status} in ('draft', 'submitted', 'returned', 'rejected', 'approved', 'accepted', 'converted', 'expired', 'withdrawn')`),
  ],
);

/** One round of negotiation. Only the current revision of a draft can change; submitted ones stay as they were. */
export const leaseOfferRevision = pgTable(
  'lease_offer_revision',
  {
    id: id(),
    offerId: ref('offer_id').notNull().references(() => leaseOffer.id),
    revisionNo: smallint('revision_no').notNull(),
    isCurrent: boolean('is_current').notNull().default(true),
    termSetId: ref('term_set_id').notNull().unique().references(() => termSet.id),
    validUntil: date('valid_until').notNull(),
    notes: varchar('notes', { length: 2000 }),
    /** Net rent over the whole term, the value approval limits look at. */
    totalRent: money('total_rent').notNull().default('0'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: ref('submitted_by').references(() => appUser.id),
  },
  (t) => [
    unique('lease_offer_revision_key').on(t.offerId, t.revisionNo),
    uniqueIndex('lease_offer_revision_current_key').on(t.offerId).where(sql`${t.isCurrent}`),
  ],
);
