import { sql } from 'drizzle-orm';
import { building, contractType, floor, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, permit, permitType, space, termSpace } from '../db/schema/index.js';

/*
 * Which value each kind of record has for each authorization object, for Access.within().
 * A value is a column, or a function from the allowed ids to a condition.
 */

const companyOf = (buildingId) => sql`(select ${building.companyCodeId} from ${building} where ${building.id} = ${buildingId})`;
const buildingOf = (spaceId) => sql`(select ${space.buildingId} from ${space} where ${space.id} = ${spaceId})`;

/** An offer or contract is covered only when all spaces it ever had are: its amounts are for all of them together. */
const allSpaces = (version, owner, table) => (column) => (ids) => sql`not exists (select 1 from ${version} join ${termSpace} on ${termSpace.termSetId} = ${version.termSetId}
  join ${space} on ${space.id} = ${termSpace.spaceId} where ${owner} = ${table.id} and ${column} not in (${ids}))`;
const ofOffer = allSpaces(leaseOfferRevision, leaseOfferRevision.offerId, leaseOffer);
const ofContract = allSpaces(leaseContractVersion, leaseContractVersion.contractId, leaseContract);

export const OFFER = { company_code: leaseOffer.companyCodeId, contract_type: leaseOffer.contractTypeId, building: ofOffer(space.buildingId), space: ofOffer(space.id) };
export const CONTRACT = { company_code: leaseContract.companyCodeId, contract_type: leaseContract.contractTypeId, building: ofContract(space.buildingId), space: ofContract(space.id) };
export const BUILDING = { company_code: building.companyCodeId, building: building.id };
export const FLOOR = { company_code: companyOf(floor.buildingId), building: floor.buildingId };
export const SPACE = { company_code: companyOf(space.buildingId), building: space.buildingId, space: space.id };
/** A permit for the whole building has no space, so a limit to spaces does not hide it. */
export const PERMIT = {
  company_code: companyOf(permit.buildingId), building: permit.buildingId, permit_type: permit.permitTypeId,
  space: (ids) => sql`(${permit.spaceId} is null or ${permit.spaceId} in (${ids}))`,
};
export const CONTRACT_TYPE = { contract_type: contractType.id };
export const PERMIT_TYPE = { permit_type: permitType.id };
/** Something that belongs to a space, such as a measurement. */
export const partOfSpace = (spaceId) => ({ company_code: companyOf(buildingOf(spaceId)), building: buildingOf(spaceId), space: spaceId });
