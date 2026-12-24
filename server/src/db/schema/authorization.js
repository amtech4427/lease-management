import { sql } from 'drizzle-orm';
import { check, pgTable, unique, varchar } from 'drizzle-orm/pg-core';
import { id, ref } from './columns.js';
import { role } from './control.js';
import { contractType } from './leasing.js';
import { companyCode } from './organization.js';
import { building, space } from './property.js';
import { permitType } from './site.js';

/**
 * What a role is limited to: one entry of an authorization object, or all ("*") when every value is empty.
 * An object without any row allows nothing. The objects are listed in auth/objects.js.
 */
export const roleAuthorization = pgTable(
  'role_authorization',
  {
    id: id(),
    roleId: ref('role_id').notNull().references(() => role.id, { onDelete: 'cascade' }),
    object: varchar('object', { length: 40 }).notNull(),
    companyCodeId: ref('company_code_id').references(() => companyCode.id),
    buildingId: ref('building_id').references(() => building.id),
    spaceId: ref('space_id').references(() => space.id),
    contractTypeId: ref('contract_type_id').references(() => contractType.id),
    permitTypeId: ref('permit_type_id').references(() => permitType.id),
  },
  (t) => [
    unique('role_authorization_key').on(t.roleId, t.object, t.companyCodeId, t.buildingId, t.spaceId, t.contractTypeId, t.permitTypeId).nullsNotDistinct(),
    check('role_authorization_value', sql`num_nonnulls(${t.companyCodeId}, ${t.buildingId}, ${t.spaceId}, ${t.contractTypeId}, ${t.permitTypeId}) <= 1
      and (${t.companyCodeId} is null or ${t.object} = 'company_code') and (${t.buildingId} is null or ${t.object} = 'building') and (${t.spaceId} is null or ${t.object} = 'space')
      and (${t.contractTypeId} is null or ${t.object} = 'contract_type') and (${t.permitTypeId} is null or ${t.object} = 'permit_type')`),
  ],
);
