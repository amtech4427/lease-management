import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, numeric, pgTable, smallint, text, timestamp, unique, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { appUser } from './control.js';
import { contractType, leaseOffer, leaseOfferRevision, termSet } from './leasing.js';
import { companyCode } from './organization.js';
import { businessPartner } from './partner.js';
import { building, space } from './property.js';
import { journalEntry } from './posting.js';
import { permit } from './site.js';

/** A lease with a tenant (SAP: real estate contract). */
export const leaseContract = pgTable(
  'lease_contract',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    code: varchar('code', { length: 20 }).notNull(),
    partnerId: ref('partner_id').notNull().references(() => businessPartner.id),
    contractTypeId: ref('contract_type_id').notNull().references(() => contractType.id),
    offerId: ref('offer_id').notNull().unique().references(() => leaseOffer.id),
    status: varchar('status', { length: 12 }).notNull().default('draft'),
    ...tracked(),
  },
  (t) => [
    unique('lease_contract_code_key').on(t.companyCodeId, t.code),
    index('lease_contract_partner_idx').on(t.partnerId),
    check('lease_contract_status', sql`${t.status} in ('draft', 'active', 'expired', 'terminated', 'cancelled')`),
  ],
);

/**
 * Terms that apply from one date on. Version 1 is the signed contract. Each amendment, renewal or early termination
 * adds a version with complete terms, which goes through approval and signing before it becomes the current one.
 */
export const leaseContractVersion = pgTable(
  'lease_contract_version',
  {
    id: id(),
    contractId: ref('contract_id').notNull().references(() => leaseContract.id),
    versionNo: smallint('version_no').notNull(),
    kind: varchar('kind', { length: 12 }).notNull().default('original'),
    status: varchar('status', { length: 10 }).notNull().default('draft'),
    /** The newest version in force, or version 1 while the contract is a draft. */
    isCurrent: boolean('is_current').notNull().default(true),
    /** First day of these terms. For a termination, the day from which the schedule may change. */
    effectiveFrom: date('effective_from').notNull(),
    reason: varchar('reason', { length: 1000 }),
    termSetId: ref('term_set_id').notNull().unique().references(() => termSet.id),
    totalRent: numeric('total_rent', { precision: 19, scale: 4 }).notNull(),
    notes: varchar('notes', { length: 2000 }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: ref('submitted_by').references(() => appUser.id),
    signedOn: date('signed_on'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedBy: ref('activated_by').references(() => appUser.id),
  },
  (t) => [
    unique('lease_contract_version_key').on(t.contractId, t.versionNo),
    uniqueIndex('lease_contract_version_current_key').on(t.contractId).where(sql`${t.isCurrent}`),
    // One change at a time, and none before the contract itself is in force.
    uniqueIndex('lease_contract_version_open_key').on(t.contractId).where(sql`${t.status} in ('draft', 'submitted', 'returned', 'approved')`),
    check('lease_contract_version_kind', sql`${t.kind} in ('original', 'amendment', 'renewal', 'termination') and (${t.kind} = 'original') = (${t.versionNo} = 1)`),
    check('lease_contract_version_status', sql`${t.status} in ('draft', 'submitted', 'returned', 'rejected', 'approved', 'active', 'cancelled')`),
    check('lease_contract_version_active', sql`(${t.status} = 'active') = (${t.activatedAt} is not null)`),
    check('lease_contract_version_signed', sql`${t.activatedAt} is null or ${t.signedOn} is not null`),
  ],
);

/**
 * Which space is held when, and by what (SAP: occupancy). Vacant is whatever has no row.
 * A database constraint refuses two rows for one space on the same day.
 */
export const spaceAllocation = pgTable(
  'space_allocation',
  {
    id: id(),
    spaceId: ref('space_id').notNull().references(() => space.id),
    validFrom: date('valid_from').notNull(),
    /** Empty only for a space that is unavailable until further notice. */
    validTo: date('valid_to'),
    kind: varchar('kind', { length: 12 }).notNull(),
    offerId: ref('offer_id').references(() => leaseOffer.id),
    contractId: ref('contract_id').references(() => leaseContract.id),
    /** Why a space is unavailable, for example renovation. */
    reason: varchar('reason', { length: 200 }),
    ...tracked(),
  },
  (t) => [
    index('space_allocation_offer_idx').on(t.offerId),
    index('space_allocation_contract_idx').on(t.contractId),
    check('space_allocation_period', sql`${t.validTo} >= ${t.validFrom} and (${t.validTo} is not null or ${t.kind} = 'unavailable')`),
    check('space_allocation_kind', sql`(${t.kind} = 'reserved' and (${t.offerId} is not null or ${t.contractId} is not null))
      or (${t.kind} = 'leased' and ${t.contractId} is not null) or ${t.kind} = 'unavailable'`),
  ],
);

/** What an uploaded file is, for example a floor plan. Administrators add their own; the code is its key, so files keep it. */
export const documentType = pgTable(
  'document_type',
  {
    id: id(),
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 80 }).notNull(),
    forContracts: boolean('for_contracts').notNull().default(false),
    forBuildings: boolean('for_buildings').notNull().default(false),
    forSpaces: boolean('for_spaces').notNull().default(false),
    forPermits: boolean('for_permits').notNull().default(false),
    forOffers: boolean('for_offers').notNull().default(false),
    isBlocked: boolean('is_blocked').notNull().default(false),
    ...tracked(),
  },
  // Offers are accepted with a signed letter and contracts activated with a signed copy, so these types always work.
  (t) => [
    check('document_type_signed', sql`${t.code} <> 'SIGNED_CONTRACT' or (${t.forContracts} and not ${t.forBuildings} and not ${t.forSpaces} and not ${t.forPermits} and not ${t.forOffers} and not ${t.isBlocked})`),
    check('document_type_signed_offer', sql`${t.code} <> 'SIGNED_OFFER' or (${t.forOffers} and not ${t.forBuildings} and not ${t.forSpaces} and not ${t.forPermits} and not ${t.forContracts} and not ${t.isBlocked})`),
  ],
);

/** An uploaded file of an offer, contract, building, space or permit. The content is in the file store under `storage_key`. */
export const document = pgTable(
  'document',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    offerId: ref('offer_id').references(() => leaseOffer.id),
    /** The revision a signed letter belongs to. */
    offerRevisionId: ref('offer_revision_id').references(() => leaseOfferRevision.id),
    contractId: ref('contract_id').references(() => leaseContract.id),
    /** The version a signed copy belongs to. */
    contractVersionId: ref('contract_version_id').references(() => leaseContractVersion.id),
    buildingId: ref('building_id').references(() => building.id),
    spaceId: ref('space_id').references(() => space.id),
    permitId: ref('permit_id').references(() => permit.id),
    documentType: varchar('document_type', { length: 20 }).notNull().references(() => documentType.code),
    fileName: varchar('file_name', { length: 160 }).notNull(),
    mediaType: varchar('media_type', { length: 100 }).notNull(),
    size: integer('size').notNull(),
    storageKey: varchar('storage_key', { length: 40 }).notNull().unique(),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
    uploadedBy: ref('uploaded_by').references(() => appUser.id),
  },
  (t) => [
    index('document_offer_idx').on(t.offerId),
    index('document_contract_idx').on(t.contractId),
    index('document_building_idx').on(t.buildingId),
    index('document_space_idx').on(t.spaceId),
    index('document_permit_idx').on(t.permitId),
    check('document_subject', sql`num_nonnulls(${t.offerId}, ${t.contractId}, ${t.buildingId}, ${t.spaceId}, ${t.permitId}) = 1`),
    check('document_version', sql`(${t.contractVersionId} is not null) = (${t.documentType} = 'SIGNED_CONTRACT')`),
    check('document_revision', sql`(${t.offerRevisionId} is not null) = (${t.documentType} = 'SIGNED_OFFER')`),
  ],
);

/** A printout as it went out. Later changes to templates or addresses do not alter it. */
export const issuedDocument = pgTable(
  'issued_document',
  {
    id: id(),
    offerRevisionId: ref('offer_revision_id').unique().references(() => leaseOfferRevision.id),
    contractVersionId: ref('contract_version_id').unique().references(() => leaseContractVersion.id),
    /** A billing statement. */
    journalEntryId: ref('journal_entry_id').unique().references(() => journalEntry.id),
    html: text('html').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('issued_document_subject', sql`num_nonnulls(${t.offerRevisionId}, ${t.contractVersionId}, ${t.journalEntryId}) = 1`)],
);
