import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { hashPassword } from '../auth/sessions.js';
import {
  accountDetermination, apiClient, appUser, building, businessPartner, chartOfAccounts, companyCode, conditionType, contractType, costCenter, country, currency,
  documentTemplate, documentType, exportBatch, floor, glAccount, journalEntry, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, measurementType, numberRange, partnerAddress, partnerCompany, partnerTaxNumber, paymentTerm, permit, permitType, postingRun, profitCenter, report, role, session,
  space, spaceAllocation, spaceMeasurement, spaceRate, spaceType, taxCode, taxRate, termSet, termSpace, userRole, workflow,
} from '../db/schema/index.js';
import { PROVIDER } from '../auth/permissions.js';
import { conflict, invalid } from '../errors.js';
import { coversPartner, dropOtherCharts, extendAlways, MANAGE, startExtensions, visibleChart } from './extension.js';
import { SOURCE_READ, sourcesOf } from '../reports/access.js';
import { unknownFields } from '../rules/template.js';
import { checkDocumentType, FIXED_TYPES } from '../services/documentTypes.js';
import { SUBJECT_KINDS } from '../rules/workflow.js';
import { checkAssignment } from '../services/roleRules.js';
import { addDefaultWorkflow } from '../services/workflowSteps.js';
import { BUILDING, CONTRACT, CONTRACT_TYPE, FLOOR, OFFER, PERMIT, PERMIT_TYPE, SPACE, partOfSpace } from '../auth/scopes.js';

/*
 * Describes every kind of master data. The engine, Excel files and screens all follow this file.
 *
 * fields     what can be stored. `within` limits a reference to entries that match other values.
 * company    the company code a record belongs to. Without it, the record belongs to the client.
 * extension  a record of the client that must be extended to a company code to be seen and used there (masterdata/extension.js).
 * alwaysExtended   with extension: SQL for the records every company code needs; they cannot be withdrawn.
 * follows    a part that is seen where the record it belongs to is.
 * covers     SQL, from a permission: this user may change or delete this record.
 * create, remove   permissions for adding and deleting, where `write` is not enough. `mayCreate` decides it from the company code.
 * newIn      the company code a new record is made for, when it is not a field of the record itself.
 * onlyNew    a field that is only asked for a new record and not kept in it. `isAsked`: required on screen, though programs may leave it out.
 * confirm    asks before a new record is kept. `beforeRemove` refuses or prepares deleting.
 * scope      its values of the authorization objects (auth/scopes.js), and with that who may see and change it.
 * object     the authorization object whose entries these records are; adding one needs "*" for it.
 * opens      the permission to open the pages, where `read` is only for seeing the names elsewhere.
 * isOpenChoice   everyone who may fill in a field that refers to it sees all names.
 * key        fields that identify a record in an Excel file; also makes upload possible.
 * numbered   the code is taken from a number range when left empty. `defaulted`: filled in by `defaults`.
 * managedBy  the permission of a service that creates and changes these records; the engine only lists them.
 * madeElsewhere   with managedBy: created from another record, so the list offers no Create button.
 * ownPage    the screen of a managedBy resource.
 * group      the section of the menu; `configuration` is the page behind the gear, where `area` is the section.
 * visible    for records that belong to people instead of company codes: SQL that is true for those the user may see.
 * dated      fields that share one timeline of validFrom/validTo periods.
 * editable   SQL that is true for records people may change here; `notEditable` explains the others.
 * documents  files can be attached: the column of the document table. The types to choose from are records of `document-types`.
 * lookup     a list that grows long: it is chosen from in a search dialog with these columns.
 * choices    references of the terms of an offer or contract, which are no columns of the record itself.
 * erp        a field or list that only matters with an ERP; the screens leave it out without one.
 * opensTo    who may open the pages, where no single permission decides it.
 * columns, filters, facts, sections, children    what the screens show, in order.
 */

const code = (max = 20) => ({ type: 'code', max, required: true, createOnly: true });
const name = (max = 120) => ({ type: 'text', max, required: true });
const text = (max) => ({ type: 'text', max });
const ref = (to, more) => ({ type: 'ref', to, ...more });
const erpCode = { ...text(40), erp: true };
const required = { required: true };
const fixed = { required: true, createOnly: true };
const blocked = { type: 'bool' };
const countryRef = (more) => ref('countries', { textKey: true, ...more });

const address = { addressLine: text(200), city: text(80), region: text(80), postalCode: text(20) };
const ADDRESS_FIELDS = ['addressLine', 'city', 'region', 'postalCode', 'countryCode'];
const period = { validFrom: { type: 'date', required: true }, validTo: { type: 'date' } };

const codeAndName = (table) => sql`${table.code} || ' – ' || ${table.name}`;
const companyOfBuilding = (id) => sql`(select ${building.companyCodeId} from ${building} where ${building.id} = ${id})`;
const companyOfSpace = (id) => sql`(
  select ${building.companyCodeId} from ${space} join ${building} on ${building.id} = ${space.buildingId} where ${space.id} = ${id})`;

const today = (table) => sql`${table.validFrom} <= current_date and (${table.validTo} is null or ${table.validTo} >= current_date)`;
const leasableToday = (spaceId) => sql`(
  select ${spaceMeasurement.value} from ${spaceMeasurement}
  join ${measurementType} on ${measurementType.id} = ${spaceMeasurement.measurementTypeId} and ${measurementType.isLeasable}
  where ${spaceMeasurement.spaceId} = ${spaceId} and ${today(spaceMeasurement)})`;

/** What holds a space on a day, as { kind }. Vacant is whatever nothing holds. */
const spaceStatusToday = sql`coalesce((select ${spaceAllocation.kind} from ${spaceAllocation} where ${spaceAllocation.spaceId} = ${space.id} and ${today(spaceAllocation)}), 'vacant')`;

/** Renewed and closed permits need no attention. The others do from their type's reminder time on. */
const permitStatus = sql`(case when ${permit.isClosed} then 'closed'
  when exists (select 1 from permit as renewal where renewal.replaces_id = ${permit.id}) then 'replaced'
  when ${permit.validTo} < current_date then 'expired'
  when ${permit.validTo} - (select ${permitType.reminderDays} from ${permitType} where ${permitType.id} = ${permit.permitTypeId}) <= current_date then 'expiring'
  else 'valid' end)`;

const codeOf = (table, id) => sql`(select ${table.code} from ${table} where ${table.id} = ${id})`;

/** Trailing zeros carry no meaning in a rate or an area. */
const plain = (value) => sql`trim_scale(${value})::text`;

/** Number ranges every company code starts with. */
export const companyNumberRanges = (companyCodeId) => [
  { companyCodeId, objectType: 'building', prefix: 'B', width: 4 },
  { companyCodeId, objectType: 'offer', prefix: 'LO-', width: 5 },
  { companyCodeId, objectType: 'contract', prefix: 'LC-', width: 5 },
  { companyCodeId, objectType: 'posting_run', prefix: 'PR-', width: 5 },
  { companyCodeId, objectType: 'journal', prefix: 'JE-', width: 6 },
  { companyCodeId, objectType: 'export', prefix: 'EX-', width: 5 },
];

/** The kinds of accounts that make sense for an amount. A charge that is only passed on may also reduce an expense or a debt. */
const ACCOUNT_TYPES = { receivable: ['asset'], output_tax: ['liability'], rent: ['income'], charge: ['income', 'expense', 'liability'], deposit: ['liability'], advance: ['liability'] };

async function checkDetermination(tx, { accountKey, conditionTypeId, spaceTypeId, taxCodeId, glAccountId }, errors) {
  const wanted = { receivable: [], condition: ['conditionTypeId'], output_tax: ['taxCodeId'] }[accountKey];
  for (const field of wanted) if (!({ conditionTypeId, taxCodeId })[field]) errors[field] = 'This field is required.';
  for (const [field, value] of Object.entries({ conditionTypeId, spaceTypeId, taxCodeId }))
    if (value && !wanted.includes(field) && !(field === 'spaceTypeId' && accountKey === 'condition')) errors[field] = 'Leave this empty for this purpose.';
  if (!Object.keys(errors).length) {
    const [account] = await tx.select().from(glAccount).where(eq(glAccount.id, glAccountId));
    const [condition] = conditionTypeId ? await tx.select().from(conditionType).where(eq(conditionType.id, conditionTypeId)) : [];
    const types = ACCOUNT_TYPES[condition?.kind ?? accountKey];
    if (!types.includes(account.accountType)) errors.glAccountId = `Choose an account of this type: ${types.join(', ')}.`;
  }
}

async function takeCountryOfCompany(tx, values) {
  if (values.countryCode || !values.companyCodeId) return;
  const [company] = await tx.select().from(companyCode).where(eq(companyCode.id, values.companyCodeId));
  if (company) values.countryCode = company.countryCode;
}

/** A value of the revision an offer list shows. */
const ofRevision = (value) => sql`(
  select ${value} from ${leaseOfferRevision} join ${termSet} on ${termSet.id} = ${leaseOfferRevision.termSetId}
  where ${leaseOfferRevision.offerId} = ${leaseOffer.id} and ${leaseOfferRevision.isCurrent})`;

/** The same for the current version of a contract. */
const ofContract = (value) => sql`(
  select ${value} from ${leaseContractVersion} join ${termSet} on ${termSet.id} = ${leaseContractVersion.termSetId}
  where ${leaseContractVersion.contractId} = ${leaseContract.id} and ${leaseContractVersion.isCurrent})`;
const spaceList = (version, owner, table) => sql`(select string_agg(${building.code} || '/' || ${space.code}, ', ' order by ${building.code}, ${space.code})
  from ${version} join ${termSpace} on ${termSpace.termSetId} = ${version.termSetId}
  join ${space} on ${space.id} = ${termSpace.spaceId} join ${building} on ${building.id} = ${space.buildingId}
  where ${owner} = ${table.id} and ${version.isCurrent})`;

/** Someone must always be able to manage users. The lock stops two administrators removing each other. */
async function keepAnAdministrator(tx) {
  const [admin] = await tx.select().from(role).where(eq(role.code, 'ADMIN')).for('update');
  const left = await tx
    .select({ id: appUser.id })
    .from(userRole)
    .innerJoin(appUser, and(eq(appUser.id, userRole.userId), eq(appUser.isActive, true), eq(appUser.isPlatform, false)))
    .where(and(eq(userRole.roleId, admin.id), isNull(userRole.companyCodeId)))
    .limit(1);
  if (!left.length) throw conflict('last_administrator', 'At least one active user must stay administrator for all company codes.');
}

// ---- Partners -----------------------------------------------------------------------------

/** A partner is made for one company code. Someone who works for only one need not say which. */
async function companyOfNewPartner(tx, access, values) {
  if (!values.extendTo) {
    const own = await tx.select({ id: companyCode.id }).from(companyCode).where(and(access.filter('partner.create', companyCode.id), eq(companyCode.isBlocked, false))).limit(2);
    if (own.length === 1) values.extendTo = own[0].id;
    // A program that keeps the records of the client may leave extending them to an administrator.
    else if (!access.user.apiClientId || !access.canAll(MANAGE)) throw invalid('Some fields need correcting.', { extendTo: 'This field is required.' });
  }
  return values.extendTo ?? null;
}

/** The same partner twice would split its contracts. Of partners of other company codes only that there may be one is told. */
async function confirmPartner(tx, access, id) {
  const plainName = (name) => sql`regexp_replace(lower(${name}), '[^[:alnum:]]', '', 'g')`;
  const isSame = sql`exists (select 1 from business_partner as made where made.id = ${id} and ${businessPartner.id} <> made.id
    and (${plainName(businessPartner.name)} = ${plainName(sql`made.name`)} or lower(${businessPartner.email}) = lower(made.email)))`;
  const isSeen = sql`(exists (select 1 from ${partnerCompany} where ${partnerCompany.partnerId} = ${businessPartner.id} and ${access.filter('partner.read', partnerCompany.companyCodeId)}) or ${access.canAll(MANAGE)})`;
  const [found] = await tx.select({ code: businessPartner.code, name: businessPartner.name, isSeen: isSeen.mapWith(Boolean) }).from(businessPartner).where(isSame).orderBy(sql`${isSeen} desc`, businessPartner.code).limit(1);
  if (!found) return;
  throw conflict('maybe_duplicate', found.isSeen ? `${found.code} – ${found.name} has the same name or email. Create this partner anyway?`
    : 'Another company code may already have this partner. An administrator can extend it to yours. Create a new one anyway?');
}

const leasesOf = (partnerId, companyCodeId) => (table) => and(eq(table.partnerId, partnerId), companyCodeId ? eq(table.companyCodeId, companyCodeId) : undefined);
async function isInLeases(tx, partnerId, companyCodeId) {
  const where = leasesOf(partnerId, companyCodeId);
  for (const table of [leaseOffer, leaseContract]) if ((await tx.select({ id: table.id }).from(table).where(where(table)).limit(1)).length) return true;
  return false;
}
/** The extension is locked already, so no offer for this partner can appear in between. */
async function keepUsedPartner(tx, { partnerId, companyCodeId }) {
  if (await isInLeases(tx, partnerId, companyCodeId)) throw conflict('in_use', 'This partner has offers or contracts in this company code. Block it there instead.');
}
async function removePartsOfPartner(tx, { id }) {
  await tx.select({ id: partnerCompany.id }).from(partnerCompany).where(eq(partnerCompany.partnerId, id)).for('update');
  if (await isInLeases(tx, id)) throw conflict('in_use', 'This partner has offers or contracts, so it cannot be deleted. Block it instead.');
  for (const table of [partnerAddress, partnerTaxNumber, partnerCompany]) await tx.delete(table).where(eq(table.partnerId, id));
}

export const RESOURCES = {
  // ---- Leasing ----------------------------------------------------------------------------
  offers: {
    title: 'Offer', group: 'transactions', icon: 'document-text', page: true, managedBy: 'offer.write', ownPage: 'offer',
    choices: { paymentTermId: ref('payment-terms') },
    entity: 'lease_offer', table: leaseOffer, company: leaseOffer.companyCodeId, scope: OFFER, read: 'offer.read',
    text: sql`${leaseOffer.code}`, sort: 'code', search: ['code', 'name', 'spaces'],
    key: ['companyCodeId', 'code'],
    fields: {
      companyCodeId: ref('company-codes', fixed),
      code: code(),
      partnerId: ref('partners', required),
      contractTypeId: ref('contract-types', required),
      offerStatus: { type: 'enum', values: ['draft', 'submitted', 'returned', 'rejected', 'approved', 'accepted', 'converted', 'expired', 'withdrawn'], expr: leaseOffer.status },
    },
    computed: {
      companyCode: { type: 'text', expr: sql`(select ${companyCode.code} from ${companyCode} where ${companyCode.id} = ${leaseOffer.companyCodeId})` },
      name: { type: 'text', expr: sql`(select ${businessPartner.name} from ${businessPartner} where ${businessPartner.id} = ${leaseOffer.partnerId})` },
      revisionNo: { type: 'int', expr: ofRevision(leaseOfferRevision.revisionNo) },
      spaces: {
        type: 'text',
        expr: spaceList(leaseOfferRevision, leaseOfferRevision.offerId, leaseOffer),
      },
      startDate: { type: 'date', expr: ofRevision(termSet.startDate) },
      endDate: { type: 'date', expr: ofRevision(termSet.endDate) },
      validUntil: { type: 'date', expr: ofRevision(leaseOfferRevision.validUntil) },
      totalRent: { type: 'decimal', amount: 'rent', expr: ofRevision(leaseOfferRevision.totalRent) },
      currencyCode: { type: 'text', expr: ofRevision(termSet.currencyCode) },
    },
    links: { name: [{ to: 'partners', key: 'partnerId' }] },
    columns: ['name', 'companyCode', 'spaces', 'startDate', 'endDate', 'validUntil', 'totalRent', 'currencyCode', 'offerStatus'],
    filters: ['partnerId', 'contractTypeId', 'offerStatus'],
  },

  contracts: {
    title: 'Contract', group: 'transactions', icon: 'signature', page: true, managedBy: 'contract.write', ownPage: 'contract', madeElsewhere: true,
    choices: { paymentTermId: ref('payment-terms') },
    entity: 'lease_contract', table: leaseContract, company: leaseContract.companyCodeId, scope: CONTRACT, read: 'contract.read',
    text: sql`${leaseContract.code}`, sort: 'code', search: ['code', 'name', 'spaces'],
    key: ['companyCodeId', 'code'],
    fields: {
      companyCodeId: ref('company-codes', fixed),
      code: code(),
      partnerId: ref('partners', required),
      contractTypeId: ref('contract-types', required),
      contractStatus: { type: 'enum', values: ['draft', 'submitted', 'returned', 'approved', 'active', 'expired', 'terminated', 'cancelled'],
        // How far the approval before activation is stands in the version.
        expr: sql`case when ${leaseContract.status} = 'draft' then ${ofContract(leaseContractVersion.status)} else ${leaseContract.status} end` },
    },
    computed: {
      companyCode: { type: 'text', expr: sql`(select ${companyCode.code} from ${companyCode} where ${companyCode.id} = ${leaseContract.companyCodeId})` },
      name: { type: 'text', expr: sql`(select ${businessPartner.name} from ${businessPartner} where ${businessPartner.id} = ${leaseContract.partnerId})` },
      offerCode: { type: 'text', expr: sql`(select ${leaseOffer.code} from ${leaseOffer} where ${leaseOffer.id} = ${leaseContract.offerId})` },
      spaces: { type: 'text', expr: spaceList(leaseContractVersion, leaseContractVersion.contractId, leaseContract) },
      startDate: { type: 'date', expr: ofContract(termSet.startDate) },
      endDate: { type: 'date', expr: ofContract(termSet.endDate) },
      signedOn: { type: 'date', expr: ofContract(leaseContractVersion.signedOn) },
      totalRent: { type: 'decimal', amount: 'rent', expr: ofContract(leaseContractVersion.totalRent) },
      currencyCode: { type: 'text', expr: ofContract(termSet.currencyCode) },
    },
    links: { name: [{ to: 'partners', key: 'partnerId' }] },
    columns: ['name', 'companyCode', 'spaces', 'startDate', 'endDate', 'signedOn', 'totalRent', 'currencyCode', 'contractStatus'],
    filters: ['partnerId', 'contractTypeId', 'contractStatus'],
  },

  // ---- Organization and property ----------------------------------------------------------
  buildings: {
    title: 'Building', group: 'master', icon: 'building', page: true,
    entity: 'building', table: building, company: building.companyCodeId, scope: BUILDING, object: 'building', read: 'building.read', write: 'building.write',
    text: codeAndName(building), sort: 'code', search: ['code', 'name', 'addressLine'],
    key: ['companyCodeId', 'code'], upload: true,
    fields: {
      companyCodeId: ref('company-codes', fixed),
      code: { type: 'code', max: 20, createOnly: true, numbered: 'building' },
      name: name(),
      yearBuilt: { type: 'int', min: 1500, max: 2200 },
      ...address,
      countryCode: countryRef({ defaulted: true }),
      costCenterId: ref('cost-centers', { within: { companyCodeId: 'companyCodeId' } }),
      profitCenterId: ref('profit-centers', { within: { companyCodeId: 'companyCodeId' } }),
      isBlocked: blocked,
    },
    computed: {
      companyCode: { type: 'text', expr: sql`(select ${companyCode.code} from ${companyCode} where ${companyCode.id} = ${building.companyCodeId})` },
      spaceCount: { type: 'int', expr: sql`(select count(*)::int from ${space} where ${space.buildingId} = ${building.id})` },
      totalArea: { type: 'area', expr: sql`(select coalesce(sum(${leasableToday(space.id)}), 0) from ${space} where ${space.buildingId} = ${building.id})` },
    },
    defaults: takeCountryOfCompany,
    columns: ['name', 'companyCode', 'city', 'spaceCount', 'totalArea', 'isBlocked'],
    filters: ['city', 'isBlocked'],
    facts: ['isBlocked', 'totalArea', 'spaceCount', 'companyCodeId', 'city'],
    sections: [
      { title: 'groupBuilding', fields: ['companyCodeId', 'code', 'name', 'yearBuilt', 'costCenterId', 'profitCenterId'] },
      { title: 'groupAddress', fields: ADDRESS_FIELDS },
    ],
    children: ['floors', 'spaces', 'permits'], documents: { column: 'buildingId' },
  },

  floors: {
    title: 'Floor', entity: 'floor', table: floor, company: companyOfBuilding(floor.buildingId), scope: FLOOR, parent: 'buildingId',
    read: 'building.read', write: 'building.write', removable: true,
    text: codeAndName(floor), sort: 'level', thenSort: ['code'], search: ['code', 'name'],
    key: ['buildingId', 'code'], upload: true,
    fields: {
      buildingId: ref('buildings', fixed),
      code: code(10), name: name(80),
      level: { type: 'int', min: -20, max: 300, required: true },
    },
    computed: { spaceCount: { type: 'int', expr: sql`(select count(*)::int from ${space} where ${space.floorId} = ${floor.id})` } },
    columns: ['name', 'level', 'spaceCount'],
    sections: [{ fields: ['buildingId', 'code', 'name', 'level'] }],
  },

  spaces: {
    title: 'Space', group: 'master', icon: 'grid', page: true,
    entity: 'space', table: space, company: companyOfBuilding(space.buildingId), scope: SPACE, object: 'space', parent: 'buildingId',
    read: 'building.read', write: 'building.write',
    text: codeAndName(space), sort: 'buildingId', thenSort: ['code'], search: ['code', 'name'],
    key: ['buildingId', 'code'], upload: true,
    fields: {
      buildingId: ref('buildings', fixed),
      code: code(), name: name(),
      floorId: ref('floors', { within: { buildingId: 'buildingId' } }),
      spaceTypeId: ref('space-types', required),
      isBlocked: blocked,
    },
    computed: {
      spaceStatus: { type: 'enum', values: ['vacant', 'reserved', 'leased', 'unavailable'], expr: spaceStatusToday },
      area: { type: 'area', expr: sql`${leasableToday(space.id)}` },
      askingRent: {
        amount: 'rate',
        type: 'text',
        expr: sql`(select ${companyCode.currencyCode} || ' ' || to_char(${spaceRate.amount}, 'FM999,999,999,999,990.0099')
            || case when ${spaceRate.basis} = 'per_area' then ' / ' || coalesce((select ${measurementType.unit} from ${measurementType} where ${measurementType.isLeasable}), 'area') else '' end
          from ${spaceRate} join ${building} on ${building.id} = ${space.buildingId}
          join ${companyCode} on ${companyCode.id} = ${building.companyCodeId}
          where ${spaceRate.spaceId} = ${space.id} and ${today(spaceRate)})`,
      },
    },
    columns: ['name', 'buildingId', 'floorId', 'spaceTypeId', 'area', 'askingRent', 'spaceStatus', 'isBlocked'],
    filters: ['buildingId', 'spaceTypeId', 'spaceStatus', 'isBlocked'],
    facts: ['isBlocked', 'spaceStatus', 'area', 'askingRent', 'buildingId'],
    sections: [{ title: 'groupSpace', fields: ['buildingId', 'code', 'name', 'floorId', 'spaceTypeId'] }],
    children: ['space-measurements', 'space-rates', 'space-occupancy'], documents: { column: 'spaceId' },
  },

  // Offers and contracts hold spaces through services/allocation.js. Here people see that, and take a space out of use.
  'space-occupancy': {
    title: 'Period', entity: 'space_allocation', table: spaceAllocation, company: companyOfSpace(spaceAllocation.spaceId), scope: partOfSpace(spaceAllocation.spaceId),
    parent: 'spaceId', read: 'building.read', write: 'building.write', removable: true,
    editable: sql`${spaceAllocation.kind} = 'unavailable'`, notEditable: 'This period belongs to an offer or a contract and changes with it.',
    text: sql`${spaceAllocation.kind}`, sort: 'validFrom', search: [], key: ['spaceId', 'validFrom'],
    fields: { spaceId: ref('spaces', fixed), ...period, reason: { ...text(200), required: true } },
    computed: {
      allocationKind: { type: 'enum', values: ['reserved', 'leased', 'unavailable'], expr: sql`${spaceAllocation.kind}` },
      holder: {
        type: 'text',
        expr: sql`coalesce((select ${leaseContract.code} from ${leaseContract} where ${leaseContract.id} = ${spaceAllocation.contractId}),
          (select ${leaseOffer.code} from ${leaseOffer} where ${leaseOffer.id} = ${spaceAllocation.offerId}))`,
      },
    },
    // Numbers of offers and contracts need their own permissions, as on the occupancy page.
    redact: (row, can) => (can('contract.read') && can('offer.read') ? {} : { holder: null, holderContractId: null, holderOfferId: null }),
    toRow: (values) => ({ ...values, kind: 'unavailable' }),
    // The first one with an id is opened: a lease that came from an offer has both.
    links: { holder: [{ to: 'contracts', key: 'holderContractId', expr: sql`${spaceAllocation.contractId}` }, { to: 'offers', key: 'holderOfferId', expr: sql`${spaceAllocation.offerId}` }] },
    columns: ['allocationKind', 'validFrom', 'validTo', 'holder', 'reason'],
    sections: [{ fields: ['spaceId', 'validFrom', 'validTo', 'reason'] }],
  },

  permits: {
    title: 'Permit', group: 'transactions', icon: 'accelerated', page: true,
    entity: 'permit', table: permit, company: companyOfBuilding(permit.buildingId), scope: PERMIT, parent: 'buildingId',
    read: 'building.read', write: 'building.write', removable: true,
    text: sql`${permit.permitNo} || coalesce(' (' || ${permit.validTo} || ')', '')`, sort: 'validTo', search: ['code', 'name', 'issuedBy'],
    key: ['buildingId', 'permitTypeId', 'permitNo', 'validFrom'], upload: true,
    fields: {
      buildingId: ref('buildings', fixed),
      permitTypeId: ref('permit-types', fixed),
      permitNo: { ...text(60), required: true },
      spaceId: ref('spaces', { within: { buildingId: 'buildingId' } }),
      issuedBy: text(120),
      ...period,
      replacesId: ref('permits', { createOnly: true, notInFiles: true, within: { buildingId: 'buildingId', permitTypeId: 'permitTypeId' } }),
      isClosed: { type: 'bool' },
      notes: { ...text(1000), multiline: true },
    },
    uniqueErrors: { permit_replaces_id_unique: 'replacesId' },
    computed: {
      name: { type: 'text', expr: sql`(select ${permitType.name} from ${permitType} where ${permitType.id} = ${permit.permitTypeId})` },
      code: { type: 'text', expr: sql`${permit.permitNo}` },
      permitStatus: { type: 'enum', values: ['valid', 'expiring', 'expired', 'replaced', 'closed'], expr: permitStatus },
    },
    columns: ['name', 'buildingId', 'spaceId', 'issuedBy', 'validFrom', 'validTo', 'permitStatus'],
    filters: ['buildingId', 'permitTypeId', 'permitStatus'],
    facts: ['permitStatus', 'validTo', 'buildingId', 'spaceId'],
    sections: [
      { title: 'groupPermit', fields: ['buildingId', 'spaceId', 'permitTypeId', 'permitNo', 'issuedBy'] },
      { title: 'groupValidity', fields: ['validFrom', 'validTo', 'replacesId', 'isClosed', 'notes'] },
    ],
    documents: { column: 'permitId' },
  },

  'space-measurements': {
    title: 'Measurement', entity: 'space_measurement', table: spaceMeasurement, company: companyOfSpace(spaceMeasurement.spaceId), scope: partOfSpace(spaceMeasurement.spaceId),
    parent: 'spaceId', read: 'building.read', write: 'building.write', removable: true,
    text: sql`${spaceMeasurement.value}::text`, sort: 'measurementTypeId', thenSort: ['validFrom'], search: [],
    key: ['spaceId', 'measurementTypeId', 'validFrom'], upload: true, dated: ['spaceId', 'measurementTypeId'],
    fields: {
      spaceId: ref('spaces', fixed),
      measurementTypeId: ref('measurement-types', fixed),
      value: { type: 'decimal', digits: 14, scale: 4, min: 0.0001, required: true },
      ...period,
    },
    computed: { unit: { type: 'text', expr: sql`(select ${measurementType.unit} from ${measurementType} where ${measurementType.id} = ${spaceMeasurement.measurementTypeId})` } },
    columns: ['measurementTypeId', 'value', 'unit', 'validFrom', 'validTo'],
    sections: [{ fields: ['spaceId', 'measurementTypeId', 'value', 'validFrom', 'validTo'] }],
  },

  'space-rates': {
    title: 'Asking rent', entity: 'space_rate', table: spaceRate, company: companyOfSpace(spaceRate.spaceId), scope: partOfSpace(spaceRate.spaceId),
    parent: 'spaceId', read: 'rate.read', write: 'building.write', removable: true,
    text: sql`${spaceRate.amount}::text`, sort: 'validFrom', search: [],
    key: ['spaceId', 'validFrom'], upload: true, dated: ['spaceId'],
    fields: {
      spaceId: ref('spaces', fixed),
      basis: { type: 'enum', values: ['per_area', 'fixed'], required: true },
      amount: { type: 'decimal', digits: 19, scale: 4, min: 0, required: true },
      ...period,
    },
    columns: ['basis', 'amount', 'validFrom', 'validTo'],
    sections: [{ fields: ['spaceId', 'basis', 'amount', 'validFrom', 'validTo'] }],
  },

  // ---- Partners ---------------------------------------------------------------------------
  partners: {
    title: 'Partner', group: 'master', icon: 'customer', page: true, extension: 'partner', removable: true,
    entity: 'business_partner', table: businessPartner, read: 'partner.read', write: 'partner.write', create: 'partner.create', remove: 'partner.delete',
    covers: (access, permission) => coversPartner(businessPartner.id, access, permission),
    notCovered: 'Other company codes use this partner too, so your role cannot change its general data.',
    mayCreate: (access, company) => access.canAnywhere('partner.create') && (company === undefined || access.canAll(MANAGE) || access.can('partner.create', company)),
    newIn: companyOfNewPartner, confirm: confirmPartner, beforeRemove: removePartsOfPartner,
    text: codeAndName(businessPartner), sort: 'name', search: ['code', 'name', 'contactPerson', 'email'], lookup: ['code', 'name', 'contactPerson', 'email'],
    key: ['code'], upload: true,
    fields: {
      code: { type: 'code', max: 20, createOnly: true, numbered: 'partner' },
      name: name(160),
      partnerType: { type: 'enum', values: ['organization', 'person'], required: true },
      extendTo: ref('company-codes', { onlyNew: true, isAsked: true, needs: 'partner.create' }),
      contactPerson: text(120), email: { type: 'email', max: 254 }, phone: text(40),
      isBlocked: blocked,
    },
    async afterSave(tx, { before, after, values }) {
      if (!before && values.extendTo) await tx.insert(partnerCompany).values({ partnerId: after.id, companyCodeId: values.extendTo });
    },
    columns: ['name', 'partnerType', 'contactPerson', 'email', 'phone', 'isBlocked'],
    filters: ['partnerType', 'isBlocked'],
    facts: ['isBlocked', 'partnerType', 'contactPerson', 'email', 'phone'],
    sections: [
      { title: 'groupPartner', fields: ['extendTo', 'code', 'name', 'partnerType'] },
      { title: 'groupContact', fields: ['contactPerson', 'email', 'phone'] },
    ],
    children: ['partner-addresses', 'partner-tax-numbers', 'partner-companies'],
  },

  'partner-addresses': {
    title: 'Address', entity: 'partner_address', table: partnerAddress, parent: 'partnerId', follows: true,
    covers: (access, permission) => coversPartner(partnerAddress.partnerId, access, permission),
    read: 'partner.read', write: 'partner.write', removable: true,
    text: sql`${partnerAddress.addressLine}`, sort: 'addressType', search: [],
    key: ['partnerId', 'addressType'], upload: true,
    fields: {
      partnerId: ref('partners', fixed),
      addressType: { type: 'enum', values: ['registered', 'billing', 'mailing'], ...fixed },
      ...address, addressLine: { ...text(200), required: true },
      countryCode: countryRef(required),
    },
    columns: ['addressType', 'addressLine', 'city', 'postalCode', 'countryCode'],
    sections: [{ fields: ['partnerId', 'addressType', ...ADDRESS_FIELDS] }],
  },

  'partner-tax-numbers': {
    title: 'Tax number', entity: 'partner_tax_number', table: partnerTaxNumber, parent: 'partnerId', follows: true,
    covers: (access, permission) => coversPartner(partnerTaxNumber.partnerId, access, permission),
    read: 'partner.read', write: 'partner.write', removable: true,
    text: sql`${partnerTaxNumber.taxNumber}`, sort: 'taxNumberType', search: [],
    key: ['partnerId', 'countryCode', 'taxNumberType'], upload: true,
    fields: {
      partnerId: ref('partners', fixed),
      countryCode: countryRef(fixed),
      taxNumberType: code(),
      taxNumber: { ...text(40), required: true },
    },
    columns: ['taxNumberType', 'taxNumber', 'countryCode'],
    sections: [{ fields: ['partnerId', 'countryCode', 'taxNumberType', 'taxNumber'] }],
  },

  'partner-companies': {
    title: 'Company code settings', entity: 'partner_company', table: partnerCompany, company: partnerCompany.companyCodeId,
    parent: 'partnerId', read: 'partner.read', write: 'partner.write', removable: true, remove: MANAGE, beforeRemove: keepUsedPartner,
    // Adding one extends the partner. For a program its administrator has set how far it reaches.
    mayCreate: (access, company) => access.canAll(MANAGE) || (Boolean(access.user.apiClientId) && (company === undefined ? access.canAnywhere('partner.write') : access.can('partner.write', company))),
    text: sql`${partnerCompany.erpCustomerNo}`, sort: 'companyCodeId', search: [],
    key: ['partnerId', 'companyCodeId'], upload: true,
    fields: {
      partnerId: ref('partners', fixed),
      companyCodeId: ref('company-codes', fixed),
      erpCustomerNo: { ...text(40), erp: true },
      receivableAccountId: ref('gl-accounts', {
        within: { chartOfAccountsId: { of: 'company-codes', field: 'companyCodeId', take: 'chartOfAccountsId' }, accountType: { value: 'asset' } },
      }),
      paymentTermId: ref('payment-terms'),
      outputTaxCodeId: ref('tax-codes', { within: { kind: { value: 'output' } } }),
      withholdingTaxCodeId: ref('tax-codes', { within: { kind: { value: 'withholding' } } }),
      isBlocked: blocked,
    },
    columns: ['companyCodeId', 'erpCustomerNo', 'paymentTermId', 'outputTaxCodeId', 'withholdingTaxCodeId', 'receivableAccountId', 'isBlocked'],
    sections: [{ fields: ['partnerId', 'companyCodeId', 'erpCustomerNo', 'receivableAccountId', 'paymentTermId', 'outputTaxCodeId', 'withholdingTaxCodeId', 'isBlocked'] }],
  },

  // ---- Finance ----------------------------------------------------------------------------
  'posting-runs': {
    title: 'Posting run', group: 'transactions', icon: 'begin', page: true, managedBy: 'posting.write', ownPage: 'postingRun',
    entity: 'posting_run', table: postingRun, company: postingRun.companyCodeId, read: 'posting.read',
    text: sql`${postingRun.code}`, sort: 'postedOn', search: ['code'], key: ['companyCodeId', 'code'],
    fields: {
      companyCodeId: ref('company-codes', fixed), code: code(),
      billedFrom: { type: 'date' }, billedTo: { type: 'date' }, entryCount: { type: 'int' }, totalAmount: { type: 'decimal' }, currencyCode: text(3),
    },
    computed: {
      companyCode: { type: 'text', expr: codeOf(companyCode, postingRun.companyCodeId) },
      postedOn: { type: 'date', expr: sql`${postingRun.createdAt}::date` },
      createdBy: { type: 'text', expr: sql`(select ${appUser.displayName} from ${appUser} where ${appUser.id} = ${postingRun.createdBy})` },
    },
    columns: ['code', 'companyCode', 'billedFrom', 'billedTo', 'entryCount', 'totalAmount', 'currencyCode', 'postedOn', 'createdBy'],
  },

  journals: {
    title: 'Journal', group: 'reporting', icon: 'accounting-document-verification', page: true, managedBy: 'posting.write', ownPage: 'journal', madeElsewhere: true,
    entity: 'journal_entry', table: journalEntry, company: journalEntry.companyCodeId, read: 'posting.read',
    text: sql`${journalEntry.code}`, sort: 'postingDate', search: ['code', 'name', 'contractCode', 'erpDocumentNo'], key: ['companyCodeId', 'code'],
    fields: {
      companyCodeId: ref('company-codes', fixed), code: code(), partnerId: ref('partners', required),
      postingDate: { type: 'date' }, documentDate: { type: 'date' }, totalAmount: { type: 'decimal' }, currencyCode: text(3), erpDocumentNo: { ...text(60), erp: true },
      erpStatus: { erp: true, type: 'enum', values: ['open', 'sent', 'accepted', 'rejected', 'not_needed'] },
    },
    computed: {
      name: { type: 'text', expr: sql`(select ${businessPartner.name} from ${businessPartner} where ${businessPartner.id} = ${journalEntry.partnerId})` },
      companyCode: { type: 'text', expr: codeOf(companyCode, journalEntry.companyCodeId) },
      contractCode: { type: 'text', expr: codeOf(leaseContract, journalEntry.contractId) },
      journalKind: {
        type: 'enum', values: ['posting', 'reversed', 'reversal'],
        expr: sql`(case when ${journalEntry.reversesId} is not null then 'reversal' when exists (select 1 from journal_entry as r where r.reverses_id = ${journalEntry.id}) then 'reversed' else 'posting' end)`,
      },
    },
    links: { name: [{ to: 'partners', key: 'partnerId' }], contractCode: [{ to: 'contracts', key: 'contractId', expr: sql`${journalEntry.contractId}` }] },
    columns: ['name', 'companyCode', 'contractCode', 'postingDate', 'totalAmount', 'currencyCode', 'journalKind', 'erpDocumentNo', 'erpStatus'],
    filters: ['partnerId', 'journalKind', 'erpStatus'],
  },

  exports: {
    title: 'Export', erp: true, group: 'transactions', icon: 'outbox', page: true, managedBy: 'posting.write', ownPage: 'export',
    entity: 'export_batch', table: exportBatch, company: exportBatch.companyCodeId, read: 'posting.read',
    text: sql`${exportBatch.code}`, sort: 'createdOn', search: ['code'], key: ['companyCodeId', 'code'],
    fields: {
      companyCodeId: ref('company-codes', fixed), code: code(), entryCount: { type: 'int' }, totalAmount: { type: 'decimal' }, currencyCode: text(3),
      exportStatus: { type: 'enum', values: ['sent', 'accepted', 'rejected', 'cancelled'], expr: exportBatch.status },
    },
    computed: {
      companyCode: { type: 'text', expr: codeOf(companyCode, exportBatch.companyCodeId) },
      createdOn: { type: 'date', expr: sql`${exportBatch.createdAt}::date` },
    },
    columns: ['code', 'companyCode', 'createdOn', 'entryCount', 'totalAmount', 'currencyCode', 'exportStatus'], filters: ['exportStatus'],
  },

  'charts-of-accounts': {
    title: 'Chart of accounts', group: 'master', icon: 'course-book', page: true,
    entity: 'chart_of_accounts', table: chartOfAccounts, read: 'finance.read', write: MANAGE, visible: (access) => visibleChart(RESOURCES['charts-of-accounts'], access),
    text: codeAndName(chartOfAccounts), sort: 'code', search: ['code', 'name'],
    key: ['code'],
    fields: { code: code(10), name: name() },
    computed: { accountCount: { type: 'int', expr: sql`(select count(*)::int from ${glAccount} where ${glAccount.chartOfAccountsId} = ${chartOfAccounts.id})` } },
    columns: ['name', 'accountCount'], facts: ['accountCount'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name'] }],
    children: ['gl-accounts', 'account-determinations'],
  },

  'account-determinations': {
    title: 'Account assignment', group: 'configuration', area: 'finance', icon: 'org-chart', page: true,
    entity: 'account_determination', table: accountDetermination, parent: 'chartOfAccountsId', follows: true, read: 'finance.read', write: MANAGE, removable: true,
    text: sql`${accountDetermination.accountKey}`, sort: 'accountKey', thenSort: ['conditionTypeId', 'taxCodeId'], search: [], key: ['chartOfAccountsId'],
    fields: {
      chartOfAccountsId: ref('charts-of-accounts', fixed),
      accountKey: { type: 'enum', values: ['receivable', 'condition', 'output_tax'], required: true },
      conditionTypeId: ref('condition-types'),
      spaceTypeId: ref('space-types'),
      taxCodeId: ref('tax-codes', { within: { kind: { value: 'output' } } }),
      glAccountId: ref('gl-accounts', { required: true, within: { chartOfAccountsId: 'chartOfAccountsId' } }),
    },
    uniqueErrors: { account_determination_key: 'accountKey' },
    check: checkDetermination,
    columns: ['accountKey', 'conditionTypeId', 'spaceTypeId', 'taxCodeId', 'glAccountId', 'chartOfAccountsId'], filters: ['chartOfAccountsId', 'accountKey', 'conditionTypeId'],
    facts: ['glAccountId', 'chartOfAccountsId'],
    sections: [{ title: 'sectionGeneral', fields: ['chartOfAccountsId', 'accountKey', 'conditionTypeId', 'spaceTypeId', 'taxCodeId', 'glAccountId'] }],
  },

  'gl-accounts': {
    title: 'GL account', group: 'master', icon: 'list', page: true,
    entity: 'gl_account', table: glAccount, parent: 'chartOfAccountsId', extension: 'glAccountId', read: 'finance.read', write: MANAGE,
    text: codeAndName(glAccount), sort: 'code', search: ['code', 'name'],
    key: ['chartOfAccountsId', 'code'], upload: true,
    fields: {
      chartOfAccountsId: ref('charts-of-accounts', fixed),
      code: code(), name: name(),
      accountType: { type: 'enum', values: ['asset', 'liability', 'equity', 'income', 'expense'], required: true },
      erpCode,
      isBlocked: blocked,
    },
    columns: ['name', 'chartOfAccountsId', 'accountType', 'erpCode', 'isBlocked'],
    filters: ['chartOfAccountsId', 'accountType', 'isBlocked'],
    facts: ['isBlocked', 'accountType', 'chartOfAccountsId'],
    sections: [{ title: 'sectionGeneral', fields: ['chartOfAccountsId', 'code', 'name', 'accountType', 'erpCode'] }],
  },

  'profit-centers': {
    title: 'Profit center', group: 'master', icon: 'lead', page: true,
    entity: 'profit_center', table: profitCenter, company: profitCenter.companyCodeId, read: 'finance.read', write: 'finance.write',
    text: codeAndName(profitCenter), sort: 'code', search: ['code', 'name'],
    key: ['companyCodeId', 'code'], upload: true,
    fields: { companyCodeId: ref('company-codes', fixed), code: code(), name: name(), erpCode, isBlocked: blocked },
    columns: ['name', 'companyCodeId', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'companyCodeId'],
    sections: [{ title: 'sectionGeneral', fields: ['companyCodeId', 'code', 'name', 'erpCode'] }],
  },

  'cost-centers': {
    title: 'Cost center', group: 'master', icon: 'money-bills', page: true,
    entity: 'cost_center', table: costCenter, company: costCenter.companyCodeId, read: 'finance.read', write: 'finance.write',
    text: codeAndName(costCenter), sort: 'code', search: ['code', 'name'],
    key: ['companyCodeId', 'code'], upload: true,
    fields: {
      companyCodeId: ref('company-codes', fixed), code: code(), name: name(),
      profitCenterId: ref('profit-centers', { within: { companyCodeId: 'companyCodeId' } }),
      erpCode,
      isBlocked: blocked,
    },
    columns: ['name', 'companyCodeId', 'profitCenterId', 'isBlocked'], filters: ['isBlocked'],
    facts: ['isBlocked', 'companyCodeId', 'profitCenterId'],
    sections: [{ title: 'sectionGeneral', fields: ['companyCodeId', 'code', 'name', 'profitCenterId', 'erpCode'] }],
  },

  'payment-terms': {
    title: 'Payment term', group: 'master', icon: 'payment-approval', page: true,
    entity: 'payment_term', table: paymentTerm, extension: 'paymentTermId', read: 'finance.read', write: MANAGE,
    text: codeAndName(paymentTerm), sort: 'code', search: ['code', 'name'], lookup: ['code', 'name', 'netDays'],
    key: ['code'],
    fields: { code: code(10), name: name(), netDays: { type: 'int', min: 0, max: 365, required: true }, isBlocked: blocked },
    columns: ['name', 'netDays', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'netDays'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'netDays'] }],
  },

  'tax-codes': {
    title: 'Tax code', group: 'master', icon: 'waiver', page: true,
    entity: 'tax_code', table: taxCode, extension: 'taxCodeId', read: 'finance.read', write: MANAGE,
    text: codeAndName(taxCode), sort: 'code', search: ['code', 'name'],
    key: ['code'],
    fields: {
      code: code(10), name: name(), countryCode: countryRef(required),
      kind: { type: 'enum', values: ['output', 'withholding'], ...fixed },
      erpCode,
      isBlocked: blocked,
    },
    computed: { currentRate: { type: 'percent', expr: sql`(select ${plain(taxRate.rate)} from ${taxRate} where ${taxRate.taxCodeId} = ${taxCode.id} and ${today(taxRate)})` } },
    columns: ['name', 'kind', 'currentRate', 'countryCode', 'isBlocked'], filters: ['kind', 'isBlocked'],
    facts: ['isBlocked', 'currentRate', 'kind', 'countryCode'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'kind', 'countryCode', 'erpCode'] }],
    children: ['tax-rates'],
  },

  'tax-rates': {
    title: 'Tax rate', entity: 'tax_rate', table: taxRate, parent: 'taxCodeId', follows: true, read: 'finance.read', write: MANAGE, removable: true,
    text: sql`${taxRate.rate}::text`, sort: 'validFrom', search: [],
    key: ['taxCodeId', 'validFrom'], dated: ['taxCodeId'],
    fields: {
      taxCodeId: ref('tax-codes', fixed),
      rate: { type: 'decimal', digits: 7, scale: 4, min: 0, max: 100, required: true },
      ...period,
    },
    columns: ['rate', 'validFrom', 'validTo'],
    sections: [{ fields: ['taxCodeId', 'rate', 'validFrom', 'validTo'] }],
  },

  // ---- Setup ------------------------------------------------------------------------------
  'company-codes': {
    title: 'Company code', group: 'configuration', area: 'enterprise', opens: 'company.write', icon: 'official-service', page: true, createNeedsAll: true,
    entity: 'company_code', table: companyCode, company: companyCode.id, read: 'company.read', write: 'company.write',
    text: codeAndName(companyCode), sort: 'code', search: ['code', 'name'],
    key: ['code'], upload: true,
    fields: {
      code: code(10), name: name(),
      currencyCode: ref('currencies', { textKey: true, ...required }),
      chartOfAccountsId: ref('charts-of-accounts'),
      taxNumber: text(40), ...address, countryCode: countryRef(required),
      startWith: { type: 'enum', values: ['none', 'all', 'copy'], onlyNew: true }, copyFromId: ref('company-codes', { onlyNew: true }),
      erpCode, erpSameCodes: { type: 'bool', erp: true },
      isBlocked: blocked,
    },
    check: (_tx, { startWith, copyFromId }, errors) => {
      if (startWith === 'copy' && !copyFromId) errors.copyFromId = 'This field is required.';
    },
    async afterSave(tx, { before, after, values }) {
      if (before && before.chartOfAccountsId !== after.chartOfAccountsId) await dropOtherCharts(tx, after.id, after.chartOfAccountsId);
      if (!before) {
        const [other] = await tx.select({ id: companyCode.id }).from(companyCode).where(ne(companyCode.id, after.id)).limit(1);
        // The first company code could not do anything without types and tax codes.
        await startExtensions(tx, RESOURCES, after.id, values.startWith ?? (other ? 'none' : 'all'), values.copyFromId);
        await tx.insert(numberRange).values(companyNumberRanges(after.id));
        await addDefaultWorkflow(tx, after.id);
      } else if (before.chartOfAccountsId && before.chartOfAccountsId !== after.chartOfAccountsId) {
        // Accounts already chosen for partners belong to the old chart.
        const [used] = await tx.select({ id: partnerCompany.id }).from(partnerCompany)
          .where(and(eq(partnerCompany.companyCodeId, after.id), isNotNull(partnerCompany.receivableAccountId))).limit(1);
        if (used) throw conflict('chart_in_use', 'Partners of this company code use accounts from the current chart.', { chartOfAccountsId: 'Already in use.' });
      }
      if (before && before.currencyCode !== after.currencyCode) {
        // Amounts of offers, contracts and postings would silently mean another currency. Every contract began as an offer.
        const [used] = await tx.select({ id: leaseOffer.id }).from(leaseOffer).where(eq(leaseOffer.companyCodeId, after.id)).limit(1);
        if (used) throw conflict('currency_in_use', 'This company code already has offers in the current currency.', { currencyCode: 'Already in use.' });
      }
    },
    columns: ['name', 'currencyCode', 'countryCode', 'chartOfAccountsId', 'isBlocked'], filters: ['isBlocked'],
    facts: ['isBlocked', 'currencyCode', 'countryCode', 'taxNumber'],
    sections: [
      { title: 'groupCompany', fields: ['code', 'name', 'currencyCode', 'chartOfAccountsId', 'taxNumber', 'startWith', 'copyFromId'] },
      { title: 'groupAddress', fields: ADDRESS_FIELDS },
      { title: 'groupErp', fields: ['erpCode', 'erpSameCodes'] },
    ],
  },

  // Designed in services/workflow.js.
  workflows: {
    title: 'Approval workflow', group: 'configuration', area: 'leasing', icon: 'org-chart', page: true, managedBy: 'workflow.manage', ownPage: 'workflow',
    entity: 'workflow', table: workflow, company: workflow.companyCodeId, read: 'workflow.manage', text: sql`${workflow.name}`, sort: 'name', search: ['name'], key: ['companyCodeId', 'name'],
    fields: {
      companyCodeId: ref('company-codes', fixed), name: name(80), contractTypeId: ref('contract-types'),
      workflowStatus: { type: 'enum', values: ['draft', 'active', 'retired'], expr: workflow.status },
    },
    computed: { workflowKind: { type: 'enum', values: ['all', ...SUBJECT_KINDS], expr: sql`coalesce(${workflow.subjectKind}, 'all')` } },
    columns: ['name', 'companyCodeId', 'workflowKind', 'contractTypeId', 'workflowStatus'], filters: ['workflowStatus'],
  },

  'contract-types': {
    title: 'Contract type', group: 'configuration', area: 'leasing', icon: 'document', page: true,
    entity: 'contract_type', table: contractType, scope: CONTRACT_TYPE, object: 'contract_type', extension: 'contractTypeId', read: 'setup.read', write: MANAGE,
    text: sql`${contractType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: {
      code: code(), name: name(),
      proration: { type: 'enum', values: ['actual', '30_360'], required: true },
      offerTemplateId: ref('document-templates', { within: { documentType: { value: 'offer_letter' } } }),
      contractTemplateId: ref('document-templates', { within: { documentType: { value: 'contract' } } }),
      amendmentTemplateId: ref('document-templates', { within: { documentType: { value: 'amendment' } } }),
      renewalTemplateId: ref('document-templates', { within: { documentType: { value: 'renewal' } } }),
      terminationTemplateId: ref('document-templates', { within: { documentType: { value: 'termination' } } }),
      billingTemplateId: ref('document-templates', { within: { documentType: { value: 'billing_statement' } } }),
      isBlocked: blocked,
    },
    columns: ['name', 'proration', 'offerTemplateId', 'contractTemplateId', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'proration'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'proration'] },
      { title: 'groupTemplates', fields: ['offerTemplateId', 'contractTemplateId', 'amendmentTemplateId', 'renewalTemplateId', 'terminationTemplateId', 'billingTemplateId'] }],
  },

  'condition-types': {
    title: 'Condition type', group: 'configuration', area: 'leasing', icon: 'simple-payment', page: true,
    entity: 'condition_type', table: conditionType, extension: 'conditionTypeId', read: 'setup.read', write: MANAGE,
    text: sql`${conditionType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: {
      code: code(), name: name(),
      conditionKind: { type: 'enum', values: ['rent', 'charge', 'deposit', 'advance'], ...fixed, expr: conditionType.kind },
      isTaxable: { type: 'bool' },
      isBlocked: blocked,
    },
    toRow: ({ conditionKind, ...values }) => ({ ...values, ...(conditionKind === undefined ? {} : { kind: conditionKind }) }),
    columns: ['name', 'conditionKind', 'isTaxable', 'isBlocked'], filters: ['conditionKind', 'isBlocked'],
    facts: ['isBlocked', 'conditionKind', 'isTaxable'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'conditionKind', 'isTaxable'] }],
  },

  'document-templates': {
    title: 'Document template', group: 'configuration', area: 'leasing', icon: 'attachment-text-file', page: true, ownPage: 'template',
    entity: 'document_template', table: documentTemplate, read: 'setup.read', write: 'setup.write',
    text: codeAndName(documentTemplate), sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: {
      code: code(), name: name(),
      documentType: { type: 'enum', values: ['offer_letter', 'contract', 'amendment', 'renewal', 'termination', 'billing_statement'], ...fixed },
      body: { ...text(20_000), required: true, multiline: true },
      isBlocked: blocked,
    },
    async afterSave(tx, { after }) {
      const unknown = after ? unknownFields(after.body, after.documentType) : [];
      if (unknown.length) throw invalid('Some fields need correcting.', { body: `This document type has no such fields: ${unknown.join(', ')}` });
    },
    columns: ['name', 'documentType', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'documentType'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'documentType', 'body'] }],
  },

  // What uploaded files are. The code is stored with each file, so it never changes.
  'document-types': {
    title: 'Document type', group: 'configuration', area: 'leasing', icon: 'documents', page: true,
    entity: 'document_type', table: documentType, extension: 'documentTypeId', alwaysExtended: inArray(documentType.code, FIXED_TYPES), read: 'setup.read', write: MANAGE,
    text: sql`${documentType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: {
      code: code(), name: name(80),
      forOffers: { type: 'bool' }, forContracts: { type: 'bool' }, forBuildings: { type: 'bool' }, forSpaces: { type: 'bool' }, forPermits: { type: 'bool' },
      isBlocked: blocked,
    },
    check: (_tx, values, errors) => checkDocumentType(values, errors),
    columns: ['name', 'code', 'forOffers', 'forContracts', 'forBuildings', 'forSpaces', 'forPermits', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name'] }, { title: 'groupUsedFor', fields: ['forOffers', 'forContracts', 'forBuildings', 'forSpaces', 'forPermits'] }],
  },

  'permit-types': {
    title: 'Permit type', group: 'configuration', area: 'property', icon: 'badge', page: true,
    entity: 'permit_type', table: permitType, scope: PERMIT_TYPE, object: 'permit_type', extension: 'permitTypeId', read: 'building.read', write: MANAGE,
    text: sql`${permitType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: { code: code(), name: name(80), reminderDays: { type: 'int', min: 0, max: 730, required: true }, isBlocked: blocked },
    columns: ['name', 'reminderDays', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'reminderDays'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'reminderDays'] }],
  },

  'space-types': {
    title: 'Space type', group: 'configuration', area: 'property', icon: 'tags', page: true,
    entity: 'space_type', table: spaceType, extension: 'spaceTypeId', read: 'building.read', write: MANAGE,
    text: sql`${spaceType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    fields: { code: code(), name: name(80) },
    columns: ['name'], sections: [{ title: 'sectionGeneral', fields: ['code', 'name'] }],
  },

  'measurement-types': {
    title: 'Measurement type', group: 'configuration', area: 'property', icon: 'measuring-point', page: true,
    entity: 'measurement_type', table: measurementType, extension: 'measurementTypeId', alwaysExtended: eq(measurementType.isLeasable, true), read: 'building.read', write: MANAGE,
    afterSave: async (tx, { after }) => { if (after?.isLeasable) await extendAlways(tx, RESOURCES['measurement-types']); },
    text: sql`${measurementType.name}`, sort: 'name', search: ['code', 'name'], key: ['code'],
    uniqueErrors: { measurement_type_leasable_key: 'isLeasable' },
    fields: { code: code(), name: name(80), unit: { ...text(10), required: true }, isLeasable: { type: 'bool' } },
    columns: ['name', 'unit', 'isLeasable'], facts: ['unit', 'isLeasable'],
    sections: [{ title: 'sectionGeneral', fields: ['code', 'name', 'unit', 'isLeasable'] }],
  },

  users: {
    title: 'User', group: 'configuration', area: 'access', icon: 'employee', page: true, needsAll: true,
    entity: 'app_user', table: appUser, read: 'user.manage', write: 'user.manage',
    text: sql`${appUser.displayName}`, sort: 'displayName', search: ['displayName', 'email'], key: ['email'],
    uniqueErrors: { app_user_email_key: 'email' },
    fields: {
      displayName: name(), email: { type: 'email', max: 254, required: true },
      password: { type: 'password', required: true, createOnly: true },
      isBlocked: { type: 'bool', expr: sql`(not ${appUser.isActive})` },
    },
    computed: {
      isPlatform: { type: 'bool', expr: appUser.isPlatform, shared: true },
      roles: {
        type: 'text',
        expr: sql`(select string_agg(distinct ${role.name}, ', ') from ${userRole} join ${role} on ${role.id} = ${userRole.roleId} where ${userRole.userId} = ${appUser.id})`,
      },
    },
    async toRow({ password, isBlocked, ...values }) {
      return {
        ...values,
        ...(isBlocked === undefined ? {} : { isActive: !isBlocked }),
        ...(password === undefined ? {} : { passwordHash: await hashPassword(password), mustChangePassword: true }),
      };
    },
    async afterSave(tx, { before, after, access }) {
      if (before?.isPlatform) {
        // The history names them by this name, so nobody changes it here.
        if (after.email !== before.email || after.displayName !== before.displayName) throw conflict('platform_user', 'This person belongs to Product Support and Development, so name and email are changed there. You can block them here.');
        if (access.user.isPlatform && after.isBlocked !== before.isBlocked) throw conflict('platform_user', 'Only the administrators of this client block and unblock people of Product Support and Development.');
      }
      if (!before || !after.isBlocked || before.isBlocked) return;
      if (after.id === access.user.id) throw conflict('own_account', 'You cannot block your own account.');
      await tx.delete(session).where(eq(session.userId, after.id));
      await keepAnAdministrator(tx);
    },
    columns: ['displayName', 'email', 'roles', 'isPlatform', 'isBlocked'], filters: ['isBlocked'], facts: ['isBlocked', 'email', 'roles', 'isPlatform'],
    sections: [{ title: 'sectionGeneral', fields: ['displayName', 'email', 'password'] }],
    children: ['user-roles'],
  },

  'user-roles': {
    title: 'Role', entity: 'user_role', table: userRole, parent: 'userId', needsAll: true, addOnly: true,
    read: 'user.manage', write: 'user.manage', removable: true,
    text: sql`${userRole.id}::text`, sort: 'roleId', search: [], key: ['userId', 'roleId'],
    fields: { userId: ref('users', fixed), roleId: ref('roles', fixed), companyCodeId: ref('company-codes', { createOnly: true }) },
    check: (tx, values, errors) => checkAssignment(tx, values, errors),
    async afterSave(tx, { before, after }) {
      const [{ isPlatform }] = await tx.select({ isPlatform: appUser.isPlatform }).from(appUser).where(eq(appUser.id, (after ?? before).userId));
      if (isPlatform) throw conflict('platform_user', 'This person belongs to Product Support and Development, whose role is fixed. You can block them here.');
      if (!after) await keepAnAdministrator(tx);
    },
    columns: ['roleId', 'companyCodeId'],
    sections: [{ fields: ['userId', 'roleId', 'companyCodeId'] }],
  },

  // Designed in services/role.js, on a page of its own. Everyone who may choose a role sees its name.
  roles: {
    title: 'Role', group: 'configuration', area: 'access', icon: 'role', page: true, needsAll: true, managedBy: 'user.manage', ownPage: 'role', isOpenChoice: ne(role.code, PROVIDER),
    entity: 'role', table: role, read: 'user.manage', text: sql`${role.name}`, sort: 'name', search: ['code', 'name', 'description'], key: ['code'],
    fields: { code: code(40), name: name(80), description: text(500) },
    computed: { userCount: { type: 'int', expr: sql`(select count(distinct ${userRole.userId})::int from ${userRole} where ${userRole.roleId} = ${role.id})` } },
    columns: ['code', 'name', 'description', 'userCount'],
  },

  // Programs that use the interface in routes/v1. Their token is made in services/apiClient.js.
  'api-clients': {
    title: 'ERP access', group: 'configuration', area: 'access', icon: 'connected', page: true, needsAll: true,
    entity: 'api_client', table: apiClient, read: 'user.manage', write: 'user.manage',
    text: sql`${apiClient.name}`, sort: 'name', search: ['name'], key: ['name'], uniqueErrors: { api_client_name_unique: 'name' },
    fields: { name: name(), roleId: ref('roles', required), companyCodeId: ref('company-codes'), extendsNew: { type: 'bool' }, isBlocked: blocked },
    check: (tx, values, errors) => checkAssignment(tx, values, errors),
    computed: {
      tokenCreatedOn: { type: 'date', expr: sql`${apiClient.tokenCreatedAt}::date` },
      lastUsedOn: { type: 'date', expr: sql`${apiClient.lastUsedAt}::date` },
    },
    columns: ['name', 'roleId', 'companyCodeId', 'extendsNew', 'tokenCreatedOn', 'lastUsedOn', 'isBlocked'], filters: ['isBlocked'],
    facts: ['isBlocked', 'roleId', 'extendsNew', 'tokenCreatedOn', 'lastUsedOn'],
    sections: [{ title: 'sectionGeneral', fields: ['name', 'roleId', 'companyCodeId', 'extendsNew'] }],
  },

  // ---- Reports ----------------------------------------------------------------------------
  // Saved in services/report.js. The builder and the report itself are pages of their own.
  reports: {
    title: 'Report', group: 'reporting', icon: 'manager-insight', page: true, opensTo: (access) => sourcesOf(access).length > 0, ownPage: 'report',
    entity: 'report', table: report, visible: (access) => and(or(report.isShared, eq(report.ownerId, access.user.id)), inArray(report.source, sourcesOf(access))),
    text: sql`${report.name}`, sort: 'name', search: ['name', 'description'], key: ['name'],
    fields: { name: name(), description: text(500), reportSource: { type: 'enum', values: Object.keys(SOURCE_READ), expr: report.source }, isShared: { type: 'bool' } },
    computed: {
      ownerName: { type: 'text', expr: sql`(select ${appUser.displayName} from ${appUser} where ${appUser.id} = ${report.ownerId})` },
      changedOn: { type: 'date', expr: sql`${report.updatedAt}::date` },
    },
    columns: ['name', 'description', 'reportSource', 'isShared', 'ownerName', 'changedOn'], filters: ['reportSource'],
  },

  // ---- Fixed lists, only used for choosing ------------------------------------------------
  countries: { title: 'Country', hidden: true, table: country, idColumn: country.code, read: 'company.read', text: sql`${country.name}`, sort: 'name', search: [], key: ['code'], fields: { code: code(2), name: name(80) } },
  currencies: { title: 'Currency', hidden: true, table: currency, idColumn: currency.code, read: 'company.read', text: codeAndName(currency), sort: 'code', search: [], key: ['code'], fields: { code: code(3), name: name(80) } },
};
