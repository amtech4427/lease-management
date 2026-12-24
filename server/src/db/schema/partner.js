import { sql } from 'drizzle-orm';
import { boolean, char, check, pgTable, unique, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { glAccount, paymentTerm, taxCode } from './finance.js';
import { companyCode, country } from './organization.js';

/** Tenant or other party. It belongs to the client; partner_company makes it usable in a company code. */
export const businessPartner = pgTable(
  'business_partner',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    partnerType: varchar('partner_type', { length: 20 }).notNull(),
    name: varchar('name', { length: 160 }).notNull(),
    contactPerson: varchar('contact_person', { length: 120 }),
    email: varchar('email', { length: 254 }),
    phone: varchar('phone', { length: 40 }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [check('business_partner_type', sql`${t.partnerType} in ('organization', 'person')`)],
);

export const partnerAddress = pgTable(
  'partner_address',
  {
    id: id(),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    addressType: varchar('address_type', { length: 20 }).notNull(),
    addressLine: varchar('address_line', { length: 200 }).notNull(),
    city: varchar('city', { length: 80 }),
    region: varchar('region', { length: 80 }),
    postalCode: varchar('postal_code', { length: 20 }),
    countryCode: char('country_code', { length: 2 }).notNull().references(() => country.code),
    ...tracked(),
  },
  (t) => [
    unique('partner_address_type_key').on(t.partnerId, t.addressType),
    check('partner_address_type', sql`${t.addressType} in ('registered', 'billing', 'mailing')`),
  ],
);

export const partnerTaxNumber = pgTable(
  'partner_tax_number',
  {
    id: id(),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    countryCode: char('country_code', { length: 2 }).notNull().references(() => country.code),
    taxNumberType: varchar('tax_number_type', { length: 20 }).notNull(),
    taxNumber: varchar('tax_number', { length: 40 }).notNull(),
    ...tracked(),
  },
  (t) => [unique('partner_tax_number_key').on(t.partnerId, t.countryCode, t.taxNumberType)],
);

/** Extends a partner to a company code, with how that one bills it (SAP: customer company code data). */
export const partnerCompany = pgTable(
  'partner_company',
  {
    id: id(),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    erpCustomerNo: varchar('erp_customer_no', { length: 40 }),
    receivableAccountId: ref('receivable_account_id').references(() => glAccount.id),
    paymentTermId: ref('payment_term_id').references(() => paymentTerm.id),
    outputTaxCodeId: ref('output_tax_code_id').references(() => taxCode.id),
    withholdingTaxCodeId: ref('withholding_tax_code_id').references(() => taxCode.id),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  (t) => [unique('partner_company_key').on(t.partnerId, t.companyCodeId)],
);
