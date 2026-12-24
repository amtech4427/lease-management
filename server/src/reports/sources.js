import { sql } from 'drizzle-orm';
import {
  building, businessPartner, cashFlowItem, companyCode, conditionType, contractType, costCenter, floor, glAccount, journalEntry, journalLine, leaseContract,
  leaseContractVersion, leaseOffer, leaseOfferRevision, permit, permitType, profitCenter, space, spaceType, taxCode, termCondition, termSet, termSpace,
} from '../db/schema/index.js';
import { CONTRACT, OFFER, PERMIT, SPACE } from '../auth/scopes.js';
import { RESOURCES } from '../masterdata/resources.js';
import { SOURCE_READ } from './access.js';

/*
 * What a report can be about. Each source is one kind of row, with the fields people can drag into a report.
 *
 * from      the tables, joined so that every row appears once
 * company   the company code of a row
 * scope     its value of each authorization object; with the permission in access.js it decides who sees the row
 * currency  the currency of the row's amounts. Amounts of different currencies are never added up.
 * rows      for rows that are amounts themselves: a condition for those the user sees, from a function that checks an activity
 * fields    `amount` is the activity a field needs, `label` its name in a message
 *           text, enum, bool, date, int, area, money, or ref: an entry with an id (`key`) and a text; `erp` marks those that are only offered with an ERP
 */

const text = (expr) => ({ type: 'text', expr });
const date = (expr) => ({ type: 'date', expr });
const money = (expr) => ({ type: 'money', expr });
const area = (expr) => ({ type: 'area', expr });
const int = (expr) => ({ type: 'int', expr });
const entry = (table, label = sql`${table.code} || ' – ' || ${table.name}`) => ({ type: 'ref', key: table.id, expr: label });
/** The same choices a list offers. */
const choice = (resource, name) => {
  const def = RESOURCES[resource];
  const field = def.computed?.[name] ?? def.fields[name];
  return { type: 'enum', values: field.values, expr: field.expr ?? def.table[name] };
};
/** A calculated value of a list. */
const listed = (resource, name) => RESOURCES[resource].computed[name].expr;

const nameOf = (table) => ({ type: 'ref', key: table.id, expr: sql`${table.name}` });
const codeOf = (table) => ({ type: 'ref', key: table.id, expr: sql`${table.code}` });
const leasedArea = sql`(select sum(${termSpace.area}) from ${termSpace} where ${termSpace.termSetId} = ${termSet.id})`;

/** Fields that name a record with a page of its own, and the list it is in. */
export const RECORDS = { partner: 'partners', contract: 'contracts', offer: 'offers', journal: 'journals', building: 'buildings', space: 'spaces' };

export const SOURCES = {
  /** The payment schedule of contracts in force: every line that no later change replaced. */
  payments: {
    icon: 'payment-approval', company: leaseContract.companyCodeId, scope: CONTRACT, currency: termSet.currencyCode,
    from: sql`${cashFlowItem} join ${termSet} on ${termSet.id} = ${cashFlowItem.termSetId}
      join ${leaseContractVersion} on ${leaseContractVersion.termSetId} = ${termSet.id} and ${leaseContractVersion.status} = 'active'
      join ${leaseContract} on ${leaseContract.id} = ${leaseContractVersion.contractId}
      join ${companyCode} on ${companyCode.id} = ${leaseContract.companyCodeId}
      join ${businessPartner} on ${businessPartner.id} = ${leaseContract.partnerId}
      join ${contractType} on ${contractType.id} = ${leaseContract.contractTypeId}
      join ${termCondition} on ${termCondition.id} = ${cashFlowItem.conditionId}
      join ${conditionType} on ${conditionType.id} = ${termCondition.conditionTypeId}`,
    where: sql`not exists (select 1 from lease_contract_version as later where later.term_set_id = ${cashFlowItem.replacedById} and later.status = 'active')`,
    rows: (sees) => sql`(case when ${conditionType.kind} in ('rent', 'charge') then ${sees('rent.read')} else ${sees('deposit.read')} end)`,
    fields: {
      companyCode: entry(companyCode), partner: entry(businessPartner), contract: codeOf(leaseContract), contractType: nameOf(contractType),
      contractStatus: choice('contracts', 'contractStatus'), spaces: text(listed('contracts', 'spaces')),
      conditionType: nameOf(conditionType), conditionKind: { type: 'enum', values: ['rent', 'charge', 'deposit', 'advance'], expr: conditionType.kind },
      billingDate: date(cashFlowItem.billingDate), dueDate: date(cashFlowItem.dueDate), periodFrom: date(cashFlowItem.periodFrom), periodTo: date(cashFlowItem.periodTo),
      paymentStatus: { type: 'enum', values: ['planned', 'posted'], expr: cashFlowItem.status }, currencyCode: text(termSet.currencyCode),
      net: money(cashFlowItem.net), tax: money(cashFlowItem.tax), gross: money(sql`${cashFlowItem.net} + ${cashFlowItem.tax}`),
      withholding: money(cashFlowItem.withholding), toCollect: money(sql`${cashFlowItem.net} + ${cashFlowItem.tax} - ${cashFlowItem.withholding}`),
    },
  },

  journalLines: {
    icon: 'accounting-document-verification', company: journalEntry.companyCodeId, scope: { company_code: journalEntry.companyCodeId }, currency: journalEntry.currencyCode,
    rows: (sees) => sees('posting.read'),
    from: sql`${journalLine} join ${journalEntry} on ${journalEntry.id} = ${journalLine.entryId}
      join ${companyCode} on ${companyCode.id} = ${journalEntry.companyCodeId}
      join ${leaseContract} on ${leaseContract.id} = ${journalEntry.contractId}
      join ${businessPartner} on ${businessPartner.id} = ${journalEntry.partnerId}
      join ${glAccount} on ${glAccount.id} = ${journalLine.glAccountId}
      left join ${costCenter} on ${costCenter.id} = ${journalLine.costCenterId}
      left join ${profitCenter} on ${profitCenter.id} = ${journalLine.profitCenterId}
      left join ${taxCode} on ${taxCode.id} = ${journalLine.taxCodeId}`,
    fields: {
      companyCode: entry(companyCode), account: entry(glAccount), accountType: { type: 'enum', values: ['asset', 'liability', 'equity', 'income', 'expense'], expr: glAccount.accountType },
      journal: codeOf(journalEntry), journalKind: choice('journals', 'journalKind'), partner: entry(businessPartner), contract: codeOf(leaseContract),
      postingDate: date(journalEntry.postingDate), billingDate: date(journalEntry.documentDate), dueDate: date(journalLine.dueDate),
      lineKind: { type: 'enum', values: ['receivable', 'condition', 'output_tax'], expr: journalLine.lineKind }, costCenter: entry(costCenter), profitCenter: entry(profitCenter), taxCode: entry(taxCode),
      erpStatus: { ...choice('journals', 'erpStatus'), erp: true }, erpDocumentNo: { ...text(journalEntry.erpDocumentNo), erp: true }, currencyCode: text(journalEntry.currencyCode),
      debit: money(journalLine.debit), credit: money(journalLine.credit), balance: money(sql`${journalLine.debit} - ${journalLine.credit}`),
      income: money(sql`case when ${glAccount.accountType} = 'income' then ${journalLine.credit} - ${journalLine.debit} end`),
      outputTax: money(sql`case when ${journalLine.lineKind} = 'output_tax' then ${journalLine.credit} - ${journalLine.debit} end`),
      taxBase: money(sql`case when ${journalLine.debit} > 0 then -${journalLine.taxBase} else ${journalLine.taxBase} end`),
    },
  },

  contracts: {
    icon: 'signature', company: leaseContract.companyCodeId, scope: CONTRACT, currency: termSet.currencyCode,
    from: sql`${leaseContract} join ${companyCode} on ${companyCode.id} = ${leaseContract.companyCodeId}
      join ${businessPartner} on ${businessPartner.id} = ${leaseContract.partnerId}
      join ${contractType} on ${contractType.id} = ${leaseContract.contractTypeId}
      join ${leaseContractVersion} on ${leaseContractVersion.contractId} = ${leaseContract.id} and ${leaseContractVersion.isCurrent}
      join ${termSet} on ${termSet.id} = ${leaseContractVersion.termSetId}`,
    fields: {
      companyCode: entry(companyCode), contract: codeOf(leaseContract), partner: entry(businessPartner), contractType: nameOf(contractType),
      contractStatus: choice('contracts', 'contractStatus'), spaces: text(listed('contracts', 'spaces')),
      startDate: date(termSet.startDate), endDate: date(termSet.endDate), signedOn: date(leaseContractVersion.signedOn), currencyCode: text(termSet.currencyCode),
      leasedArea: area(leasedArea), totalRent: { ...money(leaseContractVersion.totalRent), amount: 'rent.read', label: 'Total rent' },
    },
  },

  offers: {
    icon: 'document-text', company: leaseOffer.companyCodeId, scope: OFFER, currency: termSet.currencyCode,
    from: sql`${leaseOffer} join ${companyCode} on ${companyCode.id} = ${leaseOffer.companyCodeId}
      join ${businessPartner} on ${businessPartner.id} = ${leaseOffer.partnerId}
      join ${contractType} on ${contractType.id} = ${leaseOffer.contractTypeId}
      join ${leaseOfferRevision} on ${leaseOfferRevision.offerId} = ${leaseOffer.id} and ${leaseOfferRevision.isCurrent}
      join ${termSet} on ${termSet.id} = ${leaseOfferRevision.termSetId}`,
    fields: {
      companyCode: entry(companyCode), offer: codeOf(leaseOffer), partner: entry(businessPartner), contractType: nameOf(contractType),
      offerStatus: choice('offers', 'offerStatus'), spaces: text(listed('offers', 'spaces')), createdOn: date(sql`${leaseOffer.createdAt}::date`),
      startDate: date(termSet.startDate), endDate: date(termSet.endDate), validUntil: date(leaseOfferRevision.validUntil), currencyCode: text(termSet.currencyCode),
      leasedArea: area(leasedArea), totalRent: { ...money(leaseOfferRevision.totalRent), amount: 'rent.read', label: 'Total rent' },
    },
  },

  spaces: {
    icon: 'grid', company: building.companyCodeId, scope: SPACE,
    from: sql`${space} join ${building} on ${building.id} = ${space.buildingId} join ${companyCode} on ${companyCode.id} = ${building.companyCodeId}
      join ${spaceType} on ${spaceType.id} = ${space.spaceTypeId} left join ${floor} on ${floor.id} = ${space.floorId}`,
    fields: {
      companyCode: entry(companyCode), building: entry(building), city: text(building.city), floor: nameOf(floor), space: entry(space), spaceType: nameOf(spaceType),
      spaceStatus: choice('spaces', 'spaceStatus'), isBlocked: { type: 'bool', expr: space.isBlocked }, askingRent: { ...text(listed('spaces', 'askingRent')), amount: 'rate.read', label: 'Asking rent' }, area: area(listed('spaces', 'area')),
    },
  },

  permits: {
    icon: 'accelerated', company: building.companyCodeId, scope: PERMIT,
    from: sql`${permit} join ${building} on ${building.id} = ${permit.buildingId} join ${companyCode} on ${companyCode.id} = ${building.companyCodeId}
      join ${permitType} on ${permitType.id} = ${permit.permitTypeId} left join ${space} on ${space.id} = ${permit.spaceId}`,
    fields: {
      companyCode: entry(companyCode), building: entry(building), space: entry(space), permitType: nameOf(permitType), permitNo: text(permit.permitNo), issuedBy: text(permit.issuedBy),
      permitStatus: choice('permits', 'permitStatus'), validFrom: date(permit.validFrom), validTo: date(permit.validTo),
    },
  },
};

for (const [name, source] of Object.entries(SOURCES)) source.read = SOURCE_READ[name];

/** What each kind of field can be used for. `records` counts rows and belongs to every source. */
export const FUNCTIONS = {
  money: ['sum', 'avg', 'min', 'max'], area: ['sum', 'avg', 'min', 'max'], int: ['sum', 'avg', 'min', 'max'], date: ['min', 'max', 'count'],
  text: ['count'], enum: ['count'], bool: ['count'], ref: ['count'],
};
export const NUMBERS = ['money', 'area', 'int'];
export const GRAINS = ['day', 'month', 'quarter', 'year'];

/** Periods that move with the calendar: a unit, and where the period starts and ends, counted from now. */
export const PERIODS = {
  this_month: ['month', 0, 1], last_month: ['month', -1, 0], next_month: ['month', 1, 2], last_12_months: ['month', -11, 1], next_12_months: ['month', 0, 12],
  this_quarter: ['quarter', 0, 1], last_quarter: ['quarter', -1, 0], this_year: ['year', 0, 1], last_year: ['year', -1, 0], next_year: ['year', 1, 2],
  past: ['day', null, 0], next_30_days: ['day', 0, 30], next_90_days: ['day', 0, 90], next_180_days: ['day', 0, 180],
};
