import { asc, eq } from 'drizzle-orm';
import { loadAccess } from '../auth/access.js';
import { appUser, companyCode, measurementType, spaceType } from '../db/schema/index.js';
import { dayOfMonth, parts, shiftMonth } from '../rules/dates.js';
import { activateContract, addDocument } from './contract.js';
import { addCompany, addFinance, addPartners, assignAndPost, convert, offerMaker, samplePdf, SET_ROLES, SYSTEM } from './sampleData.js';
import { saveUser } from './setup.js';

/* A second sample holding company, to show that the clients of a shared installation have nothing in common. All names are made up. */

const COMPANIES = [
  { code: '5000', name: 'Sample Harbor Towers, Inc.', taxNumber: '000-000-005-000', addressLine: '12 Sample Bay Road', city: 'Davao City', region: 'Davao del Sur', postalCode: '8000' },
  { code: '6000', name: 'Sample Harbor Malls Corp.', taxNumber: '000-000-006-000', addressLine: '80 Sample Plaza Street', city: 'Iloilo City', region: 'Iloilo', postalCode: '5000' },
];
const CENTERS = { 5000: ['TOWR', 'Office towers'], 6000: ['MALL', 'Malls'] };
const BUILDINGS = [
  ['5000', 'DVO-01', 'Sample Harbor Tower One', '12 Sample Bay Road', 'Davao City', 'Davao del Sur', '8000', 2018, 5, 4, false],
  ['5000', 'DVO-02', 'Sample Harbor Tower Two', '14 Sample Bay Road', 'Davao City', 'Davao del Sur', '8000', 2022, 7, 3, false],
  ['6000', 'ILO-01', 'Sample Harbor Mall Iloilo', '80 Sample Plaza Street', 'Iloilo City', 'Iloilo', '5000', 2015, 2, 8, false],
];
const PARTNERS = [
  ['Sample Reef Travel Agency, Inc.', 'organization', 'Sample Contact E', 'Davao City', 'Davao del Sur', '8000', ['5000']],
  ['Sample Lighthouse Accounting Co.', 'organization', 'Sample Contact F', 'Davao City', 'Davao del Sur', '8000', ['5000']],
  ['Sample Anchor Bookshop Corp.', 'organization', 'Sample Contact G', 'Iloilo City', 'Iloilo', '5000', ['5000', '6000']],
];

export async function seedHarbor(db, password, files) {
  if ((await db.select({ id: companyCode.id }).from(companyCode).limit(1)).length) return false;
  if (!password) throw new Error('Set SAMPLE_PASSWORD for the sample users first.');
  await db.transaction(async (tx) => {
    const finance = await addFinance(tx);
    await tx.insert(spaceType).values([{ code: 'OFFICE', name: 'Office' }, { code: 'RETAIL', name: 'Retail' }]);
    await tx.insert(measurementType).values({ code: 'GLA', name: 'Gross leasable area', unit: 'sqm', isLeasable: true });
    const ids = {};
    for (const values of COMPANIES) ids[values.code] = await addCompany(tx, values, finance.chart, { centers: CENTERS[values.code], buildings: BUILDINGS });
    await addPartners(tx, ids, finance, PARTNERS);
  });
  const companies = await db.select().from(companyCode).orderBy(asc(companyCode.code));
  const sets = [...companies.map((c) => [c.code, c.code, c.id]), ['all', 'all', null]];
  for (const [set, title, companyCodeId] of sets) for (const [name, displayName, code] of SET_ROLES)
    await saveUser(db, { email: `${name}.${set}@harbor.example.test`, displayName: `${displayName} (${title})`, password, roles: [{ code, companyCodeId }] });

  const make = await offerMaker(db, companies);
  const { conditions, yearly, taxed, deposit, today } = make;
  const terms = (rent) => [
    { conditionTypeId: conditions.RENT, calculation: 'per_area', amount: rent, frequency: 'monthly', ...yearly('5'), ...taxed },
    { conditionTypeId: conditions.COMMON, calculation: 'per_area', amount: '150', frequency: 'monthly', ...taxed }, deposit,
  ];
  const month = (shift) => dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), shift), 1);
  const leases = [
    { company: '5000', partner: 'P00002', months: 36, started: 10, spaces: [['DVO-01/201', '120'], ['DVO-01/202', '155.25']], rent: '950' },
    { company: '6000', partner: 'P00003', months: 24, started: 5, spaces: [['ILO-01/101', '45.5']], rent: '1800' },
  ];
  const [manager] = await db.select().from(appUser).where(eq(appUser.email, 'manager.all@harbor.example.test'));
  const offers = await make(leases.map(({ started, rent, ...lease }) => ({ ...lease, startDate: month(-started), submit: true, conditions: terms(rent) })));
  for (const [i, draft] of (await convert(db, await loadAccess(db, manager), files, offers)).entries()) {
    const { version } = await addDocument(db, SYSTEM, files, draft.id, { type: 'signed_contract', name: 'sample-signed-copy.pdf' }, samplePdf('Sample file. This is not a signed contract.'));
    await activateContract(db, SYSTEM, draft.id, { version, signedOn: month(-leases[i].started) });
  }
  await make([
    { company: '5000', partner: 'P00001', months: 36, spaces: [['DVO-02/101', '45.5']], submit: true, conditions: terms('1890') },
    { company: '6000', partner: 'P00003', months: 24, spaces: [['ILO-01/102', '57.5']], conditions: terms('1890') },
  ]);
  await assignAndPost(db, companies, '5000');
  return true;
}
