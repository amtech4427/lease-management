import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { Access, loadAccess } from '../auth/access.js';
import {
  accountDetermination, appUser, building, businessPartner, chartOfAccounts, companyCode, conditionType, contractType, costCenter, floor, glAccount,
  leaseContract, leaseContractVersion, leaseOffer, measurementType, numberRange, partnerAddress, postingRun,
  partnerCompany, partnerTaxNumber, paymentTerm, permit, permitType, profitCenter, role, space, spaceAllocation, spaceMeasurement, spaceRate, spaceType, taxCode, taxRate, termSet, workflow, workflowStep,
} from '../db/schema/index.js';
import { startExtensions } from '../masterdata/extension.js';
import { companyNumberRanges, RESOURCES } from '../masterdata/resources.js';
import { addDays, addMonths, dayOfMonth, parts, shiftMonth } from '../rules/dates.js';
import { activateContract, addDocument, convertOffer } from './contract.js';
import { startChange, submitChange } from './contractChange.js';
import { postRun, previewRun } from './posting.js';
import { addDefaultWorkflow } from './workflowSteps.js';
import { acceptOffer, createOffer, decideOffer, submitOffer } from './offer.js';
import { addOfferDocument } from './offerDocument.js';
import { SIGNED_LETTER } from './documentTypes.js';
import { saveUser } from './setup.js';

const BUILDINGS = [
  // company, code, name, address, city, region, postal, year, floors, spaces per floor, blocked
  ['1000', 'MKT-01', 'Salcedo Corporate Center', '118 Sample Street, Salcedo Village', 'Makati', 'Metro Manila', '1227', 2014, 6, 4, false],
  ['1000', 'MKT-02', 'Legazpi Exchange', '42 Sample Avenue, Legazpi Village', 'Makati', 'Metro Manila', '1229', 2008, 5, 3, false],
  ['1000', 'BGC-01', 'Fort Terraces', '9 Sample Drive, Bonifacio Global City', 'Taguig', 'Metro Manila', '1634', 2019, 8, 4, false],
  ['1000', 'CEB-01', 'Ayala Heights Hub', '27 Sample Road, Cebu Business Park', 'Cebu City', 'Cebu', '6000', 2016, 4, 4, false],
  ['1000', 'QC-01', 'Timog Arcade', '305 Sample Avenue, South Triangle', 'Quezon City', 'Metro Manila', '1103', 1996, 2, 6, true],
  ['2000', 'LAG-01', 'Calamba Logistics Park', 'Lot 4, Sample Industrial Estate', 'Calamba', 'Laguna', '4027', 2021, 1, 8, false],
  ['2000', 'PMP-01', 'Clark Distribution Center', 'Block 2, Sample Freeport Road', 'Mabalacat', 'Pampanga', '2023', 2020, 1, 6, false],
  ['3000', 'PSG-01', 'Kapitolyo Shops', '61 Sample Street, Kapitolyo', 'Pasig', 'Metro Manila', '1603', 2017, 2, 3, false],
];

const COMPANIES = [
  {
    code: '1000', name: 'Sample Properties, Inc.', taxNumber: '000-000-001-000',
    addressLine: '118 Sample Street, Salcedo Village', city: 'Makati', region: 'Metro Manila', postalCode: '1227',
  },
  {
    code: '2000', name: 'Sample Industrial Estates Corp.', taxNumber: '000-000-002-000',
    addressLine: 'Lot 4, Sample Industrial Estate', city: 'Calamba', region: 'Laguna', postalCode: '4027',
  },
  {
    code: '3000', name: 'Sample Retail Centers, Inc.', taxNumber: '000-000-003-000', erpSameCodes: true,
    addressLine: '61 Sample Street, Kapitolyo', city: 'Pasig', region: 'Metro Manila', postalCode: '1603',
  },
];
/** Company codes whose buildings hold one kind of space. Others have shops on the ground floor and offices above. */
const ONLY = { 2000: 'WAREHOUSE', 3000: 'RETAIL', 6000: 'RETAIL' };
const CENTERS = { 1000: ['COMM', 'Commercial leasing'], 2000: ['INDL', 'Industrial leasing'], 3000: ['RETL', 'Retail leasing'] };

export async function seedPhilippines(db, password, files) {
  if ((await db.select().from(companyCode).limit(1)).length) return false;
  if (!password) throw new Error('Set SAMPLE_PASSWORD for the sample users first.');

  await db.transaction(async (tx) => {
    const finance = await addFinance(tx);
    await tx.insert(spaceType).values([{ code: 'OFFICE', name: 'Office' }, { code: 'RETAIL', name: 'Retail' }, { code: 'WAREHOUSE', name: 'Warehouse' }]);
    await tx.insert(measurementType).values({ code: 'GLA', name: 'Gross leasable area', unit: 'sqm', isLeasable: true });
    const company = {};
    for (const values of COMPANIES) company[values.code] = await addCompany(tx, values, finance.chart);
    await addPartners(tx, company, finance);
  });

  await addSampleUsers(db, password);
  await addSampleOffers(db);
  await addSampleContracts(db, files);
  await addSampleSite(db, files);
  await addSampleChange(db);
  await addSamplePosting(db);
  return true;
}

/** One sample company code with its numbers, centers and buildings. Everything the client has is extended to it. */
export async function addCompany(tx, values, chartOfAccountsId, { centers: ownCenters = CENTERS[values.code], buildings = BUILDINGS } = {}) {
  const [{ id }] = await tx.insert(companyCode).values({ ...values, countryCode: 'PH', currencyCode: 'PHP', chartOfAccountsId }).returning();
  await tx.insert(numberRange).values(companyNumberRanges(id));
  await addDefaultWorkflow(tx, id);
  await startExtensions(tx, RESOURCES, id, 'all');
  const centers = await addCenters(tx, id, ownCenters);
  await addBuildings(tx, id, centers, buildings.filter(([co]) => co === values.code));
  return id;
}

/** The third company code, for installations with samples from before it existed. */
export async function addSampleCompany(db) {
  const companies = await sampleCompanies(db);
  const [values] = COMPANIES.filter((c) => c.code === '3000');
  if (!companies || (await db.select({ id: companyCode.id }).from(companyCode).where(eq(companyCode.code, values.code))).length) return false;
  // Someone may have changed the types the sample buildings need.
  const types = await db.select({ code: spaceType.code }).from(spaceType).where(eq(spaceType.code, 'RETAIL'));
  const measurements = await db.select({ id: measurementType.id }).from(measurementType).where(eq(measurementType.isLeasable, true));
  if (!types.length || !measurements.length) return false;
  await db.transaction(async (tx) => {
    const id = await addCompany(tx, values, companies[0].chartOfAccountsId);
    const [partner] = await tx.select({ id: businessPartner.id }).from(businessPartner).where(and(eq(businessPartner.code, 'P00003'), eq(businessPartner.name, PARTNERS[2][0])));
    const [settings] = partner ? await tx.select().from(partnerCompany).where(and(eq(partnerCompany.partnerId, partner.id), eq(partnerCompany.companyCodeId, companies.find((c) => c.code === '1000').id))) : [];
    if (partner) await tx.insert(partnerCompany).values({
      partnerId: partner.id, companyCodeId: id, erpCustomerNo: 'C30000003', receivableAccountId: settings?.receivableAccountId, paymentTermId: settings?.paymentTermId,
      outputTaxCodeId: settings?.outputTaxCodeId, withholdingTaxCodeId: settings?.withholdingTaxCodeId,
    });
  });
  return true;
}

async function addBuildings(tx, companyCodeId, centers, rows) {
  const types = Object.fromEntries((await tx.select().from(spaceType)).map((t) => [t.code, t.id]));
  const [leasable] = await tx.select().from(measurementType).where(eq(measurementType.isLeasable, true));
  for (const [co, code, name, addressLine, city, region, postalCode, yearBuilt, floors, perFloor, isBlocked] of rows) {
    const [b] = await tx.insert(building).values({
      companyCodeId, code, name, addressLine, city, region, postalCode, yearBuilt, isBlocked, countryCode: 'PH', ...centers,
    }).returning();
    for (let level = 1; level <= floors; level += 1) {
      const [f] = await tx.insert(floor).values({
        buildingId: b.id, code: `F${level}`, name: level === 1 ? 'Ground floor' : `Floor ${level}`, level,
      }).returning();
      const type = ONLY[co] ?? (level === 1 ? 'RETAIL' : 'OFFICE');
      const spaces = await tx.insert(space).values(
        Array.from({ length: perFloor }, (_, i) => ({
          buildingId: b.id, floorId: f.id, spaceTypeId: types[type],
          code: `${level}${String(i + 1).padStart(2, '0')}`,
          name: `${{ WAREHOUSE: 'Warehouse', RETAIL: 'Shop', OFFICE: 'Unit' }[type]} ${level}${String(i + 1).padStart(2, '0')}`,
        })),
      ).returning();
      const rate = { WAREHOUSE: 420, RETAIL: 1800, OFFICE: 950 }[type];
      await tx.insert(spaceRate).values(spaces.flatMap((s) => [
        { spaceId: s.id, basis: 'per_area', amount: String(rate), validFrom: '2025-01-01', validTo: '2025-12-31' },
        { spaceId: s.id, basis: 'per_area', amount: String(rate * 1.05), validFrom: '2026-01-01' },
      ]));
      await tx.insert(spaceMeasurement).values(spaces.map((s, i) => ({
        spaceId: s.id, measurementTypeId: leasable.id, validFrom: '2020-01-01',
        value: String(type === 'WAREHOUSE' ? 1200 + i * 150 : type === 'RETAIL' ? 45.5 + i * 12 : 120 + i * 35.25),
      })));
    }
  }
}

// Accounts, rates and terms are examples. A local accountant and tax adviser should confirm them before real use.
const ACCOUNTS = [
  ['110100', 'Trade receivables – tenants', 'asset'], ['110200', 'Withholding tax receivable', 'asset'], ['101000', 'Cash in bank', 'asset'],
  ['210100', 'Tenant security deposits', 'liability'], ['210200', 'Advance rent received', 'liability'], ['220100', 'Output VAT payable', 'liability'],
  ['410100', 'Rental income – office', 'income'], ['410200', 'Rental income – retail', 'income'], ['410300', 'Rental income – warehouse', 'income'],
  ['420100', 'Common area charges', 'income'], ['610100', 'Repairs and maintenance', 'expense'],
];

export async function addFinance(tx) {
  const [chart] = await tx.insert(chartOfAccounts).values({ code: 'PH01', name: 'Philippine sample chart of accounts' }).returning();
  const accounts = await tx.insert(glAccount).values(
    ACCOUNTS.map(([code, name, accountType]) => ({ chartOfAccountsId: chart.id, code, name, accountType })),
  ).returning();
  const terms = await tx.insert(paymentTerm).values([
    { code: 'NET0', name: 'Due on the billing date', netDays: 0 }, { code: 'NET5', name: 'Within 5 days', netDays: 5 },
    { code: 'NET30', name: 'Within 30 days', netDays: 30 },
  ]).returning();
  const taxes = await tx.insert(taxCode).values([
    { code: 'V12', name: 'VAT 12%', countryCode: 'PH', kind: 'output' },
    { code: 'V0', name: 'VAT exempt or zero-rated', countryCode: 'PH', kind: 'output' },
    { code: 'W5', name: 'Expanded withholding tax on rent 5%', countryCode: 'PH', kind: 'withholding' },
  ]).returning();
  const rates = { V12: '12', V0: '0', W5: '5' };
  await tx.insert(taxRate).values(taxes.map((t) => ({ taxCodeId: t.id, rate: rates[t.code], validFrom: '2020-01-01' })));
  const byCode = (rows) => Object.fromEntries(rows.map((row) => [row.code, row.id]));
  return { chart: chart.id, accounts: byCode(accounts), terms: byCode(terms), taxes: byCode(taxes) };
}

async function addCenters(tx, companyCodeId, [code, name]) {
  const [profit] = await tx.insert(profitCenter).values({ companyCodeId, code: `PC-${code}`, name }).returning();
  const [cost] = await tx.insert(costCenter).values({ companyCodeId, code: `CC-${code}`, name: `${name} operations`, profitCenterId: profit.id }).returning();
  return { profitCenterId: profit.id, costCenterId: cost.id };
}

const PARTNERS = [
  // name, type, contact, city, region, postal, company codes
  ['Bayanihan Coffee Roasters, Inc.', 'organization', 'Sample Contact A', 'Makati', 'Metro Manila', '1227', ['1000']],
  ['Northwind Legal Partners', 'organization', 'Sample Contact B', 'Taguig', 'Metro Manila', '1634', ['1000']],
  ['Luntian Pharmacy Corp.', 'organization', 'Sample Contact C', 'Quezon City', 'Metro Manila', '1103', ['1000', '2000', '3000']],
  ['Isla Freight Forwarders, Inc.', 'organization', 'Sample Contact D', 'Calamba', 'Laguna', '4027', ['2000']],
  ['Dalisay Reyes', 'person', null, 'Cebu City', 'Cebu', '6000', ['1000']],
];

export async function addPartners(tx, company, { accounts, terms, taxes }, rows = PARTNERS) {
  for (const [i, [name, partnerType, contactPerson, city, region, postalCode, companies]] of rows.entries()) {
    const n = String(i + 1);
    const [partner] = await tx.insert(businessPartner).values({
      code: `P${n.padStart(5, '0')}`, name, partnerType, contactPerson, email: `tenant${n}@example.test`,
    }).returning();
    await tx.insert(partnerAddress).values({
      partnerId: partner.id, addressType: 'registered', addressLine: `${n}0 Sample Avenue`, city, region, postalCode, countryCode: 'PH',
    });
    await tx.insert(partnerTaxNumber).values({
      partnerId: partner.id, countryCode: 'PH', taxNumberType: 'TIN', taxNumber: `000-000-10${n}-000`,
    });
    await tx.insert(partnerCompany).values(companies.map((co) => ({
      partnerId: partner.id, companyCodeId: company[co], erpCustomerNo: `C${co}${n.padStart(4, '0')}`,
      receivableAccountId: accounts['110100'], paymentTermId: terms.NET5, outputTaxCodeId: taxes.V12,
      withholdingTaxCodeId: partnerType === 'organization' ? taxes.W5 : null,
    })));
  }
  await tx.update(numberRange).set({ nextNumber: sql`${numberRange.nextNumber} + ${rows.length}` })
    .where(and(eq(numberRange.objectType, 'partner'), sql`${numberRange.companyCodeId} is null`));
}

/** The sample company codes with these codes, or null when one is missing or is a company code of someone's own. */
async function sampleCompanies(db, codes = ['1000', '2000']) {
  const wanted = COMPANIES.filter((c) => codes.includes(c.code));
  const companies = await db.select().from(companyCode).where(or(...wanted.map((c) => and(eq(companyCode.code, c.code), eq(companyCode.taxNumber, c.taxNumber)))));
  return companies.length === wanted.length ? companies : null;
}

/** Why an installation does not get all samples, in words. */
export async function missingSamples(db) {
  if (!(await sampleCompanies(db))) return 'Company codes 1000 and 2000 are not the samples (they are recognized by code and tax number), so nothing was added.';
  if (!(await sampleCompanies(db, COMPANIES.map((c) => c.code)))) return 'Sample company code 3000 is missing: the code is in use, or the space type RETAIL or the leasable area was removed. Without it the users for one, several and all company codes are not added.';
  return null;
}

const USERS = [
  // email, name, role, company code (null: all)
  ['data@example.test', 'Sample Data Officer', 'MASTER_DATA', '1000'], ['leasing@example.test', 'Sample Leasing Officer', 'LEASING_OFFICER', '1000'],
  ['manager@example.test', 'Sample Leasing Manager', 'LEASING_MANAGER', null], ['finance@example.test', 'Sample Finance Officer', 'FINANCE', '1000'],
  ['viewer@example.test', 'Sample Viewer', 'VIEWER', '2000'],
];

/** The sample users, and with the approvers a second step for large offers in company code 1000. Leaves existing users and steps alone. */
export async function addSampleUsers(db, password) {
  const companies = await sampleCompanies(db);
  if (!companies) return false;
  const ids = Object.fromEntries(companies.map((c) => [c.code, c.id]));
  const added = [];
  for (const [email, displayName, code, company] of USERS) {
    if ((await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.email, email))).length) continue;
    if (!password) throw new Error('Set SAMPLE_PASSWORD for the sample users first.');
    await saveUser(db, { email, displayName, password, roles: [{ code, companyCodeId: company && ids[company] }] });
    added.push(code);
  }
  const [finance] = await db.select({ id: role.id }).from(role).where(eq(role.code, 'FINANCE'));
  if (added.includes('LEASING_MANAGER') || added.includes('FINANCE')) {
    const [standard] = await db.select({ id: workflow.id }).from(workflow).where(and(eq(workflow.companyCodeId, ids['1000']), eq(workflow.status, 'active')));
    await db.insert(workflowStep).values({ workflowId: standard.id, stageNo: 2, position: 1, name: 'Finance', roleId: finance.id, minimumAmount: '10000000' }).onConflictDoNothing();
  }
  return added.length > 0;
}

export const SET_ROLES = [['data', 'Data Officer', 'MASTER_DATA'], ['leasing', 'Leasing Officer', 'LEASING_OFFICER'], ['manager', 'Leasing Manager', 'LEASING_MANAGER'], ['finance', 'Finance Officer', 'FINANCE'], ['viewer', 'Viewer', 'VIEWER']];

/** Users for trying what one, several and all company codes mean: one of each role for every set, such as leasing.1000@example.test. */
export async function addSampleUserSets(db, password) {
  const companies = await sampleCompanies(db, COMPANIES.map((c) => c.code));
  if (!companies) return false;
  const id = Object.fromEntries(companies.map((c) => [c.code, c.id]));
  const sets = [...COMPANIES.map(({ code }) => [code, code, [id[code]]]), ['multi', '1000 and 2000', [id['1000'], id['2000']]], ['all', 'all', [null]]];
  let added = 0;
  for (const [set, title, codes] of sets) for (const [name, displayName, code] of SET_ROLES) {
    const email = `${name}.${set}@example.test`;
    if ((await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.email, email))).length) continue;
    if (!password) throw new Error('Set SAMPLE_PASSWORD for the sample users first.');
    await saveUser(db, { email, displayName: `${displayName} (${title})`, password, roles: codes.map((companyCodeId) => ({ code, companyCodeId })) });
    added += 1;
  }
  return added > 0;
}

/** Offers for the sample companies, made the same way as on screen. Does nothing for other companies or when offers exist. */
export async function addSampleOffers(db) {
  if ((await db.select({ id: leaseOffer.id }).from(leaseOffer).limit(1)).length) return false;
  const make = await offerMaker(db);
  if (!make) return false;
  const { conditions, yearly, taxed, deposit } = make;
  await make([
    { company: '1000', partner: 'P00001', months: 36, spaces: [['MKT-01/101', '45.5']], submit: true, conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: '1890', frequency: 'monthly', freeMonths: 1, ...yearly('5'), ...taxed },
      { conditionTypeId: conditions.COMMON, calculation: 'per_area', amount: '180', frequency: 'monthly', ...taxed }, deposit,
      { conditionTypeId: conditions.ADVANCE, calculation: 'rent_months', amount: '2', frequency: 'one_time', applyTo: 'last', applyMonths: 2, ...taxed },
    ] },
    { company: '1000', partner: 'P00002', months: 60, spaces: [['BGC-01/201', '120'], ['BGC-01/202', '155.25']], conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: '997.5', frequency: 'monthly', freeMonths: 2, ...yearly('5'), ...taxed },
      { conditionTypeId: conditions.PARKING, calculation: 'fixed', amount: '9000', frequency: 'monthly', ...taxed }, deposit,
    ] },
    { company: '2000', partner: 'P00004', months: 24, spaces: [['LAG-01/101', '1200']], conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: '441', frequency: 'quarterly', ...yearly('4'), ...taxed }, deposit,
    ] },
  ]);
  return true;
}

/** Draft contracts made from offers that a sample manager approved. Nothing is active, because nobody signed. */
export async function addSampleContracts(db, files) {
  if ((await db.select({ id: leaseContract.id }).from(leaseContract).limit(1)).length) return false;
  const make = await offerMaker(db);
  const [manager] = await db.select().from(appUser).where(eq(appUser.email, 'manager@example.test'));
  if (!make || !manager) return false;
  const approver = await loadAccess(db, manager);
  const { conditions, yearly, taxed, deposit } = make;
  await convert(db, approver, files, await make([
    { company: '1000', partner: 'P00003', months: 36, spaces: [['MKT-01/102', '57.5']], submit: true, conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: '1890', frequency: 'monthly', ...yearly('5'), ...taxed },
      { conditionTypeId: conditions.COMMON, calculation: 'per_area', amount: '180', frequency: 'monthly', ...taxed }, deposit,
    ] },
    { company: '2000', partner: 'P00004', months: 24, spaces: [['LAG-01/102', '1350']], submit: true, conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: '441', frequency: 'monthly', ...yearly('4'), ...taxed }, deposit,
    ] },
  ]));
  return true;
}

export async function convert(db, approver, files, offers) {
  const contracts = [];
  for (let offer of offers) {
    offer = await decideOffer(db, approver, offer.id, 'approve', offer);
    offer = await addOfferDocument(db, SYSTEM, files, offer.id, { type: SIGNED_LETTER, name: 'sample-signed-letter.pdf' }, samplePdf('Sample file. This is not a signed letter.'));
    offer = await acceptOffer(db, SYSTEM, offer.id, offer);
    contracts.push(await convertOffer(db, SYSTEM, offer.id, offer));
  }
  return contracts;
}

/** Running leases, a space under renovation and permits, so occupancy and the start page have something to show. */
export async function addSampleSite(db, files) {
  if ((await db.select({ id: permit.id }).from(permit).limit(1)).length) return false;
  const make = await offerMaker(db);
  const [manager] = await db.select().from(appUser).where(eq(appUser.email, 'manager@example.test'));
  if (!make || !manager) return false;
  const { conditions, yearly, taxed, deposit, spaces, today } = make;
  const leases = [
    { company: '1000', partner: 'P00002', started: 20, months: 24, spaces: [['MKT-01/201', '120'], ['MKT-01/202', '155.25']], rent: '950' },
    { company: '1000', partner: 'P00001', started: 7, months: 36, spaces: [['MKT-02/101', '45.5']], rent: '1800' },
    { company: '2000', partner: 'P00004', started: 14, months: 60, spaces: [['LAG-01/103', '1500'], ['LAG-01/104', '1650']], rent: '420' },
  ];
  const renovated = spaces['MKT-01/204'];
  const wanted = [...leases.flatMap((l) => l.spaces.map(([code]) => spaces[code])), renovated];
  // Someone may have used these spaces since, or changed the sample buildings.
  if (wanted.some((id) => !id) || (await db.select({ id: spaceAllocation.id }).from(spaceAllocation).where(inArray(spaceAllocation.spaceId, wanted)).limit(1)).length) return false;

  const month = (shift) => dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), shift), 1);
  const drafts = await convert(db, await loadAccess(db, manager), files, await make(leases.map(({ started, rent, ...lease }) => ({
    ...lease, startDate: month(-started), submit: true, conditions: [
      { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: rent, frequency: 'monthly', ...yearly('5'), ...taxed },
      { conditionTypeId: conditions.COMMON, calculation: 'per_area', amount: lease.company === '1000' ? '180' : '40', frequency: 'monthly', ...taxed }, deposit,
    ],
  }))));
  for (const [i, draft] of drafts.entries()) {
    const { version } = await addDocument(db, SYSTEM, files, draft.id, { type: 'signed_contract', name: 'sample-signed-copy.pdf' }, samplePdf('Sample file. This is not a signed contract.'));
    await activateContract(db, SYSTEM, draft.id, { version, signedOn: month(-leases[i].started) });
  }

  await db.insert(spaceAllocation).values({ spaceId: renovated, kind: 'unavailable', validFrom: month(-1), validTo: addDays(month(3), -1), reason: 'Renovation' });
  const buildings = Object.fromEntries((await db.select({ id: building.id, code: building.code }).from(building)).map((b) => [b.code, b.id]));
  const types = Object.fromEntries((await db.select().from(permitType)).map((t) => [t.code, t.id]));
  const permits = [
    // building, type, number, issued by, first day and last day counted from today
    ['MKT-01', 'BUSINESS', 'SAMPLE-BP-01', 'Sample City Hall', -340, 25], ['MKT-01', 'FIRE', 'SAMPLE-FS-01', 'Sample Fire Bureau', -374, -9],
    ['MKT-01', 'OCCUPANCY', 'SAMPLE-OP-01', 'Sample Building Office', -4000, null], ['MKT-02', 'FIRE', 'SAMPLE-FS-02', 'Sample Fire Bureau', -100, 265],
    ['BGC-01', 'ELEVATOR', 'SAMPLE-EL-01', 'Sample Building Office', -350, 15], ['LAG-01', 'INSURANCE', 'SAMPLE-IN-01', 'Sample Insurer', -320, 45],
  ].filter(([code, type]) => buildings[code] && types[type]);
  await db.insert(permit).values(permits.map(([code, type, permitNo, issuedBy, first, last]) => ({
    buildingId: buildings[code], permitTypeId: types[type], permitNo, issuedBy, validFrom: addDays(today, first), validTo: last === null ? null : addDays(today, last),
  })));
  return true;
}

/** A renewal that waits for approval, for the sample lease that ends soon. */
export async function addSampleChange(db) {
  if (!(await sampleCompanies(db)) || (await db.select({ id: leaseContractVersion.id }).from(leaseContractVersion).where(ne(leaseContractVersion.kind, 'original')).limit(1)).length) return false;
  const [lease] = await db.select({ id: leaseContract.id, version: leaseContract.version, endDate: termSet.endDate }).from(leaseContract)
    .innerJoin(leaseContractVersion, and(eq(leaseContractVersion.contractId, leaseContract.id), eq(leaseContractVersion.isCurrent, true))).innerJoin(termSet, eq(termSet.id, leaseContractVersion.termSetId))
    .innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId))
    .where(and(eq(leaseContract.status, 'active'), eq(businessPartner.code, 'P00002'))).limit(1);
  if (!lease) return false;
  const change = await startChange(db, SYSTEM, lease.id, {
    version: lease.version, kind: 'renewal', endDate: addDays(addMonths(addDays(lease.endDate, 1), 12), -1), reason: 'The tenant asked for one more year.',
  });
  await submitChange(db, SYSTEM, lease.id, change);
  return true;
}

/** Accounts for every kind of amount, and the month before last posted for company code 1000. The sample ERP uses our own codes. */
export async function addSamplePosting(db) {
  const companies = await sampleCompanies(db);
  return companies ? assignAndPost(db, companies, '1000') : false;
}

/** Accounts for every kind of amount of these company codes, and the month before last posted for one of them. */
export async function assignAndPost(db, companies, posted) {
  const chart = companies[0].chartOfAccountsId;
  if ((await db.select({ id: accountDetermination.id }).from(accountDetermination).limit(1)).length) return false;
  const ids = async (table, where) => Object.fromEntries((await db.select().from(table).where(where)).map((row) => [row.code, row.id]));
  const [accounts, conditions, types, taxes] = await Promise.all([ids(glAccount, eq(glAccount.chartOfAccountsId, chart)), ids(conditionType), ids(spaceType), ids(taxCode)]);
  const rows = [
    ['receivable', '110100'], ['output_tax', '220100', { taxCodeId: taxes.V12 }],
    ['condition', '410100', { conditionTypeId: conditions.RENT }], ['condition', '410200', { conditionTypeId: conditions.RENT, spaceTypeId: types.RETAIL }],
    ['condition', '410300', { conditionTypeId: conditions.RENT, spaceTypeId: types.WAREHOUSE }], ['condition', '420100', { conditionTypeId: conditions.COMMON }],
    ['condition', '420100', { conditionTypeId: conditions.PARKING }], ['condition', '210100', { conditionTypeId: conditions.DEPOSIT }], ['condition', '210200', { conditionTypeId: conditions.ADVANCE }],
  ].filter(([, account, subject = {}]) => accounts[account] && Object.values(subject).every(Boolean));
  await db.insert(accountDetermination).values(rows.map(([accountKey, account, subject]) => ({ chartOfAccountsId: chart, accountKey, glAccountId: accounts[account], ...subject })));
  await db.update(companyCode).set({ erpSameCodes: true }).where(inArray(companyCode.id, companies.map((c) => c.id)));

  if ((await db.select({ id: postingRun.id }).from(postingRun).limit(1)).length) return true;
  const [{ today }] = (await db.execute(sql`select current_date::text as today`)).rows;
  const month = (shift) => dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), shift), 1);
  const run = { companyCodeId: companies.find((c) => c.code === posted).id, billedFrom: month(-2), billedTo: addDays(month(-1), -1) };
  const expected = await previewRun(db, SYSTEM, run);
  if (expected.entryCount && !expected.problems.length) await postRun(db, SYSTEM, { ...run, expected });
  return true;
}

/** A one-page PDF with one line of plain text. */
export function samplePdf(line) {
  const page = `BT /F1 16 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = text.length; text += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${text}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`, 'latin1');
}

export const SYSTEM = new Access({ id: null }, ['offer.read', 'offer.write', 'contract.read', 'contract.write', 'partner.read', 'posting.read', 'posting.write'].map((permission) => ({ permission, companyCodeId: null })));

/** A function that makes offers for the sample companies the way people do on screen, with the entries they need. */
export async function offerMaker(db, own = null) {
  const companies = own ?? (await sampleCompanies(db));
  if (!companies) return null;
  const ids = async (table, field = 'code') => Object.fromEntries((await db.select().from(table)).map((row) => [row[field], row.id]));
  const [partners, types, conditions, terms, taxes] = await Promise.all([businessPartner, contractType, conditionType, paymentTerm, taxCode].map((table) => ids(table)));
  const spaces = Object.fromEntries((await db.select({ id: space.id, building: building.code, code: space.code }).from(space)
    .innerJoin(building, eq(building.id, space.buildingId))).map((s) => [`${s.building}/${s.code}`, s.id]));
  const [{ today }] = (await db.execute(sql`select current_date::text as today`)).rows;
  const nextStart = dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), 2), 1);
  const taxed = { outputTaxCodeId: taxes.V12, withholdingTaxCodeId: taxes.W5 };
  const yearly = (escalationValue) => ({ escalationKind: 'percent', escalationValue, escalationEveryMonths: 12, escalationCompounds: true });
  const deposit = { conditionTypeId: conditions.DEPOSIT, calculation: 'rent_months', amount: '3', frequency: 'one_time' };

  const make = async (offers) => {
    const made = [];
    for (const { company, partner, months, spaces: leased, conditions: rows, submit, startDate = nextStart } of offers) {
      const offer = await createOffer(db, SYSTEM, {
        companyCodeId: companies.find((c) => c.code === company).id, partnerId: partners[partner], contractTypeId: types.COMMERCIAL, validUntil: addDays(today, 30),
        terms: {
          startDate, endDate: addDays(addMonths(startDate, months), -1), paymentTermId: terms.NET5,
          spaces: leased.map(([code, area]) => ({ spaceId: spaces[code], area })), conditions: rows,
        },
      });
      made.push(submit ? await submitOffer(db, SYSTEM, offer.id, offer) : offer);
    }
    return made;
  };
  return Object.assign(make, { conditions, yearly, taxed, deposit, spaces, today });
}
