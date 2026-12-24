import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { companyCode, journalEntry, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, termSet } from '../db/schema/index.js';
import { getRecord, visible } from '../masterdata/engine.js';
import { RESOURCES } from '../masterdata/resources.js';
import { notFound } from '../errors.js';

/* Documents that belong together: offer, contract, changes and journals of one lease, or all of one partner. No amounts. */

const MOST = 100;

/** Which offers, contracts and journals belong to a record. Changes follow their contract. */
const BELONGS = {
  partners: (id) => ({ offers: eq(leaseOffer.partnerId, id), contracts: eq(leaseContract.partnerId, id), changes: eq(leaseContract.partnerId, id), journals: eq(journalEntry.partnerId, id) }),
  offers: (id) => ({ contracts: eq(leaseContract.offerId, id), changes: eq(leaseContract.offerId, id), journals: sql`${journalEntry.contractId} in (select id from lease_contract where offer_id = ${id})` }),
  contracts: (id) => ({ offers: sql`${leaseOffer.id} = (select offer_id from lease_contract where id = ${id})`, changes: eq(leaseContract.id, id), journals: eq(journalEntry.contractId, id) }),
};

export async function relatedDocuments(db, access, resource, id) {
  if (!Object.hasOwn(BELONGS, resource)) throw notFound('This list');
  await getRecord(db, access, resource, id);
  const belongs = BELONGS[resource](id);
  const { offers, contracts, journals } = RESOURCES;
  const queries = {
    offers: (where) => db.select({ recordId: leaseOffer.id, code: leaseOffer.code, companyCode: companyCode.code, status: leaseOffer.status, date: termSet.startDate }).from(leaseOffer)
      .innerJoin(companyCode, eq(companyCode.id, leaseOffer.companyCodeId))
      .innerJoin(leaseOfferRevision, and(eq(leaseOfferRevision.offerId, leaseOffer.id), eq(leaseOfferRevision.isCurrent, true))).innerJoin(termSet, eq(termSet.id, leaseOfferRevision.termSetId))
      .where(and(where, visible(offers, access))).orderBy(desc(leaseOffer.id)).limit(MOST),
    contracts: (where) => db.select({ recordId: leaseContract.id, code: leaseContract.code, companyCode: companyCode.code, status: contracts.fields.contractStatus.expr, date: termSet.startDate }).from(leaseContract)
      .innerJoin(companyCode, eq(companyCode.id, leaseContract.companyCodeId))
      .innerJoin(leaseContractVersion, and(eq(leaseContractVersion.contractId, leaseContract.id), eq(leaseContractVersion.isCurrent, true))).innerJoin(termSet, eq(termSet.id, leaseContractVersion.termSetId))
      .where(and(where, visible(contracts, access))).orderBy(desc(leaseContract.id)).limit(MOST),
    changes: (where) => db.select({
      recordId: leaseContract.id, code: leaseContract.code, companyCode: companyCode.code, versionNo: leaseContractVersion.versionNo, changeKind: leaseContractVersion.kind, status: leaseContractVersion.status, date: leaseContractVersion.effectiveFrom,
    }).from(leaseContractVersion).innerJoin(leaseContract, eq(leaseContract.id, leaseContractVersion.contractId)).innerJoin(companyCode, eq(companyCode.id, leaseContract.companyCodeId))
      .where(and(where, ne(leaseContractVersion.kind, 'original'), visible(contracts, access))).orderBy(desc(leaseContractVersion.id)).limit(MOST),
    journals: (where) => db.select({ recordId: journalEntry.id, code: journalEntry.code, companyCode: companyCode.code, status: journals.computed.journalKind.expr, date: journalEntry.postingDate }).from(journalEntry)
      .innerJoin(companyCode, eq(companyCode.id, journalEntry.companyCodeId)).where(and(where, visible(journals, access))).orderBy(desc(journalEntry.id)).limit(MOST),
  };
  const found = await Promise.all(Object.entries(queries).map(async ([kind, load]) => (belongs[kind] ? (await load(belongs[kind])).map((row) => ({ resource: kind === 'changes' ? 'contracts' : kind, ...row })) : [])));
  return { items: found.flat() };
}
