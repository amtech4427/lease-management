import Big from 'big.js';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { businessPartner, cashFlowItem, companyCode, currency, leaseContract, leaseContractVersion, termSet } from '../db/schema/index.js';
import { CONTRACT } from '../auth/scopes.js';
import { listRecords } from '../masterdata/engine.js';
import { listApprovals } from './approval.js';
import { countUnread } from './notification.js';
import { occupancy } from './occupancy.js';

/* What the start page shows: work that waits, and dates that come closer. A part is null for users who may not see it. */

const TOP = 5;
const LEASE_DAYS = 180;
const RENT_DAYS = 30;

const listPermits = (db, access, permitStatus, top) => listRecords(db, access, 'permits', { permitStatus, top });

const endingSoon = (access) => and(
  eq(leaseContract.status, 'active'), access.within('contract.read', CONTRACT),
  sql`${termSet.endDate} between current_date and current_date + ${LEASE_DAYS}::int`,
);

async function leasesEnding(db, access) {
  const from = (selection) => db.select(selection).from(leaseContract)
    .innerJoin(leaseContractVersion, and(eq(leaseContractVersion.contractId, leaseContract.id), eq(leaseContractVersion.isCurrent, true)))
    .innerJoin(termSet, eq(termSet.id, leaseContractVersion.termSetId)).innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId))
    .where(endingSoon(access));
  const [items, [{ total }]] = await Promise.all([
    from({ id: leaseContract.id, code: leaseContract.code, name: businessPartner.name, endDate: termSet.endDate, daysLeft: sql`${termSet.endDate} - current_date` })
      .orderBy(asc(termSet.endDate), asc(leaseContract.id)).limit(TOP),
    from({ total: sql`count(*)::int` }),
  ]);
  return { days: LEASE_DAYS, items, total };
}

/** What is due adds rents and advance rent together, so it needs both. */
const DUE = ['contract.read', 'rent.read', 'deposit.read'];
/** Amounts by contract and due date, from the schedules in force. What a contract that ended still has to pay counts too. Payments are recorded in the ERP, not here. */
async function rentDue(db, access) {
  const toCollect = sql`sum(${cashFlowItem.net} + ${cashFlowItem.tax} - ${cashFlowItem.withholding})::text`;
  const rows = await db.select({
    id: leaseContract.id, code: leaseContract.code, name: businessPartner.name, companyCode: companyCode.code, dueDate: cashFlowItem.dueDate,
    amount: toCollect, currencyCode: termSet.currencyCode, decimals: currency.decimals,
  }).from(cashFlowItem).innerJoin(termSet, eq(termSet.id, cashFlowItem.termSetId)).innerJoin(currency, eq(currency.code, termSet.currencyCode))
    .innerJoin(leaseContractVersion, and(eq(leaseContractVersion.termSetId, termSet.id), eq(leaseContractVersion.status, 'active')))
    .innerJoin(leaseContract, and(eq(leaseContract.id, leaseContractVersion.contractId), inArray(leaseContract.status, ['active', 'expired', 'terminated'])))
    .innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId)).innerJoin(companyCode, eq(companyCode.id, leaseContract.companyCodeId))
    .where(and(
      isNull(cashFlowItem.replacedById), ...DUE.map((permission) => access.within(permission, CONTRACT)),
      sql`${cashFlowItem.dueDate} between current_date and current_date + ${RENT_DAYS}::int`,
    ))
    .groupBy(leaseContract.id, businessPartner.name, companyCode.code, cashFlowItem.dueDate, termSet.currencyCode, currency.decimals)
    .orderBy(asc(cashFlowItem.dueDate), asc(leaseContract.id)).limit(5000);
  const totals = {};
  for (const { currencyCode, decimals, amount } of rows) {
    totals[currencyCode] ??= { currencyCode, decimals, amounts: [] };
    totals[currencyCode].amounts.push(amount);
  }
  return {
    days: RENT_DAYS, items: rows.slice(0, TOP), total: rows.length,
    totals: Object.values(totals).map(({ amounts, ...t }) => ({ ...t, amount: amounts.reduce((sum, a) => sum.plus(a), new Big(0)).toFixed(t.decimals) })),
  };
}

const mayApprove = (access) => access.canAnywhere('offer.read') || access.canAnywhere('contract.read');

export async function getHome(db, access) {
  const [approvals, site, expired, expiring, leases, rent] = await Promise.all([
    mayApprove(access) ? listApprovals(db, access) : null,
    access.canAnywhere('building.read') ? occupancy(db, access, { withPlan: true }) : null,
    access.canAnywhere('building.read') ? listPermits(db, access, 'expired', TOP) : null,
    access.canAnywhere('building.read') ? listPermits(db, access, 'expiring', TOP) : null,
    access.canAnywhere('contract.read') ? leasesEnding(db, access) : null,
    DUE.every((permission) => access.canAnywhere(permission)) ? rentDue(db, access) : null,
  ]);
  const permit = ({ id, name, code, buildingIdText, validTo, permitStatus }) => ({ id, name, code, building: buildingIdText, validTo, status: permitStatus });
  return {
    approvals: approvals?.isApprover ? { items: approvals.items.slice(0, TOP), total: approvals.items.length } : null,
    occupancy: site && {
      ...site, buildings: site.buildings.filter((b) => b.count.vacant).sort((a, b) => Number(b.area.vacant) - Number(a.area.vacant)).slice(0, TOP),
    },
    permits: expired && { expired: expired.total, expiring: expiring.total, items: [...expired.items, ...expiring.items].slice(0, TOP).map(permit) },
    leases, rent,
  };
}

/** The numbers beside the menu entries. */
export async function getReminders(db, access) {
  const [unread, approvals, expired, expiring] = await Promise.all([
    countUnread(db, access), mayApprove(access) ? listApprovals(db, access) : { items: [], isApprover: false },
    ...['expired', 'expiring'].map((status) => (access.canAnywhere('building.read') ? listPermits(db, access, status, 1) : { total: 0 })),
  ]);
  return { isApprover: approvals.isApprover, approvals: approvals.items.length, permits: expired.total + expiring.total, unread };
}
