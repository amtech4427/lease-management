import { and, asc, eq, sql } from 'drizzle-orm';
import { approvalRequest, businessPartner, document, installationSetting, journalEntry, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, workflow } from '../db/schema/index.js';
import { CONTRACT, OFFER, PERMIT } from '../auth/scopes.js';
import { listRecords } from '../masterdata/engine.js';
import { listApprovals } from './approval.js';

/*
 * Work that is open now, for the person who can do it. It is calculated, so it disappears as soon as it is done, whoever did it.
 * Each kind has its total and its first entries: { resource, recordId, versionNo, changeKind, code, name, dueOn }. No amounts.
 */

const TOP = 3;

const signed = sql`exists (select 1 from ${document} where ${document.contractVersionId} = ${leaseContractVersion.id} and (${leaseContractVersion.kind} = 'original' or ${document.uploadedAt} >
  coalesce((select max(${approvalRequest.decidedAt}) from ${approvalRequest} where ${approvalRequest.contractVersionId} = ${leaseContractVersion.id} and ${approvalRequest.status} = 'approved'), '-infinity')))`;
/** The same rule as `chooseWorkflow` for activation. */
const needsApproval = sql`(${leaseContractVersion.kind} = 'original' and exists (select 1 from ${workflow} where ${workflow.companyCodeId} = ${leaseContract.companyCodeId} and ${workflow.status} = 'active'
  and ${workflow.subjectKind} = 'activation' and (${workflow.contractTypeId} is null or ${workflow.contractTypeId} = ${leaseContract.contractTypeId})))`;
const isFirst = eq(leaseContractVersion.kind, 'original');
const has = (status) => eq(leaseContractVersion.status, status);
/** New contracts are signed as drafts, changes once they are approved. */
const isToSign = sql`(case when ${isFirst} then ${has('draft')} else ${has('approved')} end)`;
const isReady = sql`(${signed} and (${has('approved')} or (${isFirst} and ${has('draft')} and not ${needsApproval})))`;

export async function listActionItems(db, access, { top = TOP }) {
  const offers = async (where) => {
    const from = (selection) => db.select(selection).from(leaseOffer).innerJoin(businessPartner, eq(businessPartner.id, leaseOffer.partnerId))
      .innerJoin(leaseOfferRevision, and(eq(leaseOfferRevision.offerId, leaseOffer.id), eq(leaseOfferRevision.isCurrent, true)))
      .where(and(where, access.within('offer.read', OFFER)));
    const [items, [{ total }]] = await Promise.all([
      from({ resource: sql`'offers'`, recordId: leaseOffer.id, versionNo: leaseOfferRevision.revisionNo, code: leaseOffer.code, name: businessPartner.name, dueOn: leaseOfferRevision.validUntil }).orderBy(asc(leaseOfferRevision.validUntil), asc(leaseOffer.id)).limit(top),
      from({ total: sql`count(*)::int` }),
    ]);
    return { items, total };
  };
  const contracts = async (where) => {
    const from = (selection) => db.select(selection).from(leaseContract).innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId))
      .innerJoin(leaseContractVersion, eq(leaseContractVersion.contractId, leaseContract.id))
      .where(and(where, access.within('contract.read', CONTRACT), access.within('contract.write', CONTRACT)));
    const [items, [{ total }]] = await Promise.all([
      from({
        resource: sql`'contracts'`, recordId: leaseContract.id, versionNo: leaseContractVersion.versionNo, code: leaseContract.code, name: businessPartner.name, dueOn: leaseContractVersion.effectiveFrom,
        changeKind: sql`case ${leaseContractVersion.kind} when 'original' then 'activation' else ${leaseContractVersion.kind} end`,
      }).orderBy(asc(leaseContractVersion.effectiveFrom), asc(leaseContract.id)).limit(top),
      from({ total: sql`count(*)::int` }),
    ]);
    return { items, total };
  };
  const together = (...parts) => ({ items: parts.flatMap((p) => p.items).slice(0, top), total: parts.reduce((sum, p) => sum + p.total, 0) });
  /** Lists show what someone may read. Here `mayDo` leaves only what they can do something about. */
  const records = async (name, mayDo, query, toItem) => {
    const { items, total } = await listRecords(db, access, name, { top, ...query }, mayDo);
    return { items: items.map((r) => ({ resource: name, recordId: r.id, code: r.code, name: r.name, ...toItem(r) })), total };
  };
  const may = (permission) => access.canAnywhere(permission);
  const [writesOffers, writesContracts] = [may('offer.write') && may('offer.read'), may('contract.write') && may('contract.read')];
  const none = { items: [], total: 0 };

  const kinds = {
    async approve() {
      if (!may('offer.read') && !may('contract.read')) return none;
      const { items } = await listApprovals(db, access);
      return { items: items.slice(0, top).map((a) => ({ resource: a.offerId ? 'offers' : 'contracts', recordId: a.offerId ?? a.contractId, versionNo: a.revisionNo ?? a.versionNo, changeKind: a.changeKind, code: a.code, name: a.name, dueOn: a.validUntil })), total: items.length };
    },
    returned: async () => together(
      writesOffers ? await offers(and(eq(leaseOffer.status, 'returned'), access.within('offer.write', OFFER))) : none, writesContracts ? await contracts(has('returned')) : none,
    ),
    accept: () => (writesOffers ? offers(and(eq(leaseOffer.status, 'approved'), access.within('offer.write', OFFER))) : none),
    convert: () => (may('offer.read') && may('contract.write') ? offers(and(eq(leaseOffer.status, 'accepted'), access.within('contract.write', OFFER))) : none),
    sign: () => (writesContracts ? contracts(sql`${isToSign} and not ${signed}`) : none),
    submit: () => (writesContracts ? contracts(sql`${isFirst} and ${has('draft')} and ${signed} and ${needsApproval}`) : none),
    activate: () => (writesContracts ? contracts(isReady) : none),
    async permit() {
      if (!may('building.write')) return none;
      const toItem = (r) => ({ dueOn: r.validTo });
      const mayRenew = access.within('building.write', PERMIT);
      return together(await records('permits', mayRenew, { permitStatus: 'expired' }, toItem), await records('permits', mayRenew, { permitStatus: 'expiring' }, toItem));
    },
    async export() {
      if (!may('posting.write') || !may('posting.read')) return none;
      const [{ isOn }] = await db.select({ isOn: installationSetting.erpEnabled }).from(installationSetting);
      return isOn ? records('journals', access.filter('posting.write', journalEntry.companyCodeId), { erpStatus: 'rejected' }, () => ({})) : none;
    },
  };
  const found = await Promise.all(Object.entries(kinds).map(async ([kind, load]) => ({ kind, ...(await load()) })));
  return { items: found.filter((k) => k.total > 0), total: found.reduce((sum, k) => sum + k.total, 0) };
}
