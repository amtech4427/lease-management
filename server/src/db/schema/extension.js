import { sql } from 'drizzle-orm';
import { check, index, pgTable, unique } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { glAccount, paymentTerm, taxCode } from './finance.js';
import { documentType } from './contract.js';
import { conditionType, contractType } from './leasing.js';
import { companyCode } from './organization.js';
import { measurementType, spaceType } from './property.js';
import { permitType } from './site.js';

/**
 * Makes one record of the client usable in one company code. Exactly one of the references is filled in.
 * Partners are extended by their row in partner_company, which also holds their settings there.
 */
export const masterExtension = pgTable(
  'master_extension',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    glAccountId: ref('gl_account_id').references(() => glAccount.id),
    taxCodeId: ref('tax_code_id').references(() => taxCode.id),
    paymentTermId: ref('payment_term_id').references(() => paymentTerm.id),
    contractTypeId: ref('contract_type_id').references(() => contractType.id),
    conditionTypeId: ref('condition_type_id').references(() => conditionType.id),
    spaceTypeId: ref('space_type_id').references(() => spaceType.id),
    measurementTypeId: ref('measurement_type_id').references(() => measurementType.id),
    permitTypeId: ref('permit_type_id').references(() => permitType.id),
    documentTypeId: ref('document_type_id').references(() => documentType.id),
    ...tracked(),
  },
  (t) => {
    const kinds = [t.glAccountId, t.taxCodeId, t.paymentTermId, t.contractTypeId, t.conditionTypeId, t.spaceTypeId, t.measurementTypeId, t.permitTypeId, t.documentTypeId];
    return [
      unique('master_extension_key').on(...kinds, t.companyCodeId).nullsNotDistinct(),
      check('master_extension_one', sql`num_nonnulls(${sql.join(kinds.map((k) => sql`${k}`), sql`, `)}) = 1`),
      ...kinds.map((k) => index(`master_extension_${k.name.replace(/_id$/, '')}_idx`).on(k)),
    ];
  },
);
