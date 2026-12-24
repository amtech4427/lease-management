import { building, companyCode, contractType, permitType, space } from '../db/schema/index.js';

/**
 * Authorization objects: what a role can be limited to. A role has either "*" or chosen entries for each of them.
 * `field` is the column of role_authorization. A new object needs that column, a scope in auth/scopes.js for each record
 * it limits, and a migration that gives existing roles "*".
 */
export const OBJECTS = {
  company_code: { field: 'companyCodeId', table: companyCode },
  building: { field: 'buildingId', table: building },
  space: { field: 'spaceId', table: space },
  contract_type: { field: 'contractTypeId', table: contractType },
  permit_type: { field: 'permitTypeId', table: permitType },
};
