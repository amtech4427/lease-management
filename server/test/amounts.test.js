import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import readXlsx from 'read-excel-file/node';
import { saveUser } from '../src/services/setup.js';
import { PASSWORD, startTestApp } from './helpers.js';

/* Amounts someone may not see are absent from every answer: pages, lists, files, history, reports. */

const ALL = { company_code: '*', building: '*', space: '*', contract_type: '*', permit_type: '*' };
const BASE = ['company.read', 'partner.read', 'building.read', 'setup.read', 'offer.read', 'contract.read', 'report.manage'];
const AREA = { rent: 'rent', charge: 'rent', deposit: 'deposit', advance: 'deposit' };
let t, admin, gets, ids;
/** The known amounts by area, without separators, as they are searched for. */
const secrets = { rent: new Set(), deposit: new Set(), rate: new Set(), both: new Set() };

const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
let count = 0;
async function person(permissions, objects = {}, more = []) {
  const roles = [];
  for (const [names, values] of [[permissions, objects], ...more]) {
    count += 1;
    roles.push((await ok(admin('POST', '/api/roles', { code: `AMT_${count}`, name: `Amounts ${count}`, permissions: names, objects: { ...ALL, ...values }, acceptWarnings: true }))).code);
  }
  const email = `amounts${count}@example.test`;
  await saveUser(t.db, { email, displayName: `Amounts ${count}`, password: PASSWORD, roles: roles.map((code) => ({ code })) });
  return t.signIn(email);
}
const whole = (value) => String(value).split('.')[0].replace('-', '');
const keep = (area, ...values) => values.filter((v) => v && Math.abs(Number(v)) >= 10_000).forEach((v) => secrets[area].add(whole(v)));

function learn({ terms, schedule }) {
  for (const c of terms.conditions) keep(AREA[c.kind], c.amount);
  const kinds = new Map(terms.conditions.map((c) => [c.conditionTypeIdText, c.kind]));
  for (const i of schedule.items) keep(AREA[kinds.get(i.conditionName)], i.net, i.gross, i.toCollect);
  const { rent, deposit, ...mixed } = schedule.totals ?? {};
  keep('rent', rent);
  keep('deposit', deposit);
  keep('both', ...Object.values(mixed));
}

beforeAll(async () => {
  t = await startTestApp();
  admin = await t.signIn('admin@example.test');
  const list = async (name) => (await ok(admin('GET', `/api/data/${name}?top=200`))).items;
  ids = Object.fromEntries(await Promise.all(['offers', 'contracts', 'buildings', 'spaces', 'journals', 'space-rates'].map(async (name) => [name, await list(name)])));
  // An asking rent nothing else is equal to, and a draft whose schedule is calculated when it is opened.
  const rate = ids['space-rates'].find((r) => !r.validTo);
  ids.priced = rate.spaceId;
  for (const b of ids.buildings) for (const s of (await ok(admin('GET', `/api/occupancy/${b.id}`))).items) keep('rate', s.askingRent, s.askingAmount);
  await ok(admin('PATCH', `/api/data/space-rates/${rate.id}`, { version: rate.version, amount: '76543.21' }));
  keep('rate', '76543.21');
  ids.document = (await ok(admin('POST', `/api/contracts/${ids.contracts[0].id}/documents?type=other&name=a.pdf`, Buffer.from('%PDF-1.7\nany')))).documents[0].id;
  for (const [name, path] of [['offers', 'offers'], ['contracts', 'contracts']]) for (const { id } of ids[name]) {
    const record = await ok(admin('GET', `/api/${path}/${id}`));
    learn(record);
    for (const v of (record.versions ?? []).filter((x) => x.kind !== 'original')) learn(await ok(admin('GET', `/api/contracts/${id}/changes/${v.versionNo}`)));
  }
  // The same number in two areas proves nothing about either.
  const all = Object.values(secrets).flatMap((s) => [...s]);
  for (const v of new Set(all.filter((x, i) => all.indexOf(x) !== i))) for (const s of Object.values(secrets)) s.delete(v);
  await t.app.ready();
  gets = t.app.routeList.filter((r) => r.method === 'GET' && r.url.startsWith('/api') && !r.url.startsWith('/api/v1') && !r.isPublic).map((r) => r.url);
});
afterAll(() => t?.close());

const REPORTS = [
  { source: 'payments', rows: [{ field: 'contract' }, { field: 'conditionType' }, { field: 'billingDate' }], values: [{ field: 'net' }, { field: 'toCollect' }] },
  { source: 'contracts', rows: [{ field: 'contract' }], values: [{ field: 'totalRent' }] },
  { source: 'offers', rows: [{ field: 'offer' }], values: [{ field: 'totalRent' }] },
  { source: 'spaces', rows: [{ field: 'space' }, { field: 'askingRent' }], values: [] },
];

/** Every answer this person can get, as text. */
async function everything(user) {
  const paths = new Set();
  for (const url of gets) {
    if (url.includes(':resource')) for (const name of ['offers', 'contracts', 'spaces', 'space-rates', 'buildings']) for (const { id } of [ids[name][0], ids[name].at(-1)]) paths.add(url.replace(':resource', name).replace(':field', name === 'space-rates' ? 'spaceId' : 'companyCodeId').replace(':id', id));
    else if (url.includes('/offers/:id')) for (const { id } of ids.offers) paths.add(url.replace(':id', id));
    else if (url.includes('/contracts/:id')) for (const { id } of ids.contracts) for (const no of url.includes(':versionNo') ? [2, 3] : [1]) paths.add(url.replace(':id', id).replace(':versionNo', no).replace(':documentId', ids.document));
    else if (url.includes('/journals/:id')) for (const { id } of ids.journals.slice(0, 3)) paths.add(url.replace(':id', id));
    else paths.add(url.replace(/:\w+/g, '1'));
  }
  const spaceId = ids.priced;
  for (const path of ['/api/data/offers', '/api/data/contracts', '/api/data/spaces?top=200', '/api/data/space-rates', `/api/data/spaces/${spaceId}`, `/api/data/spaces/${spaceId}/changes`, '/api/files/spaces', '/api/files/contracts', '/api/files/offers',
    ...ids.contracts.map((c) => `/api/data/contracts/${c.id}/changes`), ...ids.offers.map((c) => `/api/data/offers/${c.id}/changes`), ...ids.buildings.map((b) => `/api/occupancy/${b.id}`)]) paths.add(path);
  const answers = [];
  for (const path of paths) {
    const { status, body } = await user('GET', path);
    if (status < 300) answers.push([path, Buffer.isBuffer(body) && body.subarray(0, 2).toString() === 'PK' ? JSON.stringify(await readXlsx(body)) : Buffer.isBuffer(body) ? body.toString() : JSON.stringify(body)]);
  }
  for (const definition of REPORTS) for (const values of [definition.values, []]) {
    const { status, body } = await user('POST', '/api/reports/run', { definition: { ...definition, values } });
    if (status < 300) answers.push([`report ${definition.source}`, JSON.stringify(body)]);
  }
  return answers;
}

/** Which areas can be found, and where. */
function found(answers) {
  const out = {};
  for (const [path, text] of answers) {
    const numbers = new Set((text.match(/\d[\d,]*/g) ?? []).map((n) => n.replaceAll(',', '')));
    for (const [area, values] of Object.entries(secrets)) for (const v of values) if (numbers.has(v)) (out[area] ??= new Set()).add(path);
  }
  return Object.fromEntries(Object.entries(out).map(([area, paths]) => [area, [...paths]]));
}

describe('amounts', () => {
  it('knows amounts of every area, and finds them for someone who sees all', async () => {
    for (const [area, values] of Object.entries(secrets)) expect(values.size, area).toBeGreaterThan(0);
    const seen = found(await everything(await person([...BASE, 'rent.read', 'deposit.read', 'rate.read', 'report.financial'])));
    expect(Object.keys(seen).sort()).toEqual(['both', 'deposit', 'rate', 'rent']);
    expect(seen.rent).toEqual(expect.arrayContaining(['report payments', 'report contracts', '/api/files/contracts', '/api/data/contracts']));
    expect(seen.rate).toEqual(expect.arrayContaining(['report spaces', '/api/data/spaces?top=200']));
  });

  it.each([
    ['nothing', []], ['only amounts in reports', ['report.financial']], ['only rents', ['rent.read', 'report.financial']],
    ['only deposits', ['deposit.read', 'report.financial']], ['only asking rents', ['rate.read', 'report.financial']],
  ])('shows %s of them where the role says so', async (_name, permissions) => {
    const seen = found(await everything(await person([...BASE, ...permissions])));
    const allowed = permissions.filter((p) => p !== 'report.financial').map((p) => p.split('.')[0]);
    expect(Object.fromEntries(Object.entries(seen).filter(([area]) => !allowed.includes(area)))).toEqual({});
    for (const area of allowed) expect(Object.keys(seen)).toContain(area);
  });

  it('follows the building of the role that shows them', async () => {
    const contract = ids.contracts.find((c) => c.totalRent);
    const { terms } = await ok(admin('GET', `/api/contracts/${contract.id}`));
    const buildingId = ids.spaces.find((s) => s.id === terms.spaces[0].spaceId).buildingId;
    const other = ids.buildings.find((b) => b.id !== buildingId).id;
    const amounts = ['company.read', 'building.read', 'contract.read', 'rent.read', 'deposit.read', 'rate.read'];
    const sees = async (user) => (await ok(user('GET', `/api/contracts/${contract.id}`)));
    expect(await sees(await person(BASE, {}, [[amounts, { building: [buildingId] }]]))).toMatchObject({ hidden: [], totalRent: expect.any(String) });
    const user = await person([...BASE, 'report.financial'], {}, [[amounts, { building: [other] }]]);
    expect(await sees(user)).toMatchObject({ hidden: ['rent', 'deposit'], totalRent: null });
    expect((await ok(user('GET', `/api/data/contracts/${contract.id}`)))).toMatchObject({ totalRent: null, hidden: ['rent'] });
    const report = await ok(user('POST', '/api/reports/run', { definition: REPORTS[1] }));
    expect(report.isPartial).toBe(true);
  });

  it('follows the company code of the role that shows them in reports', async () => {
    const code = ids.contracts[0].companyCodeId;
    const other = ids.buildings.find((b) => b.companyCodeId !== code).companyCodeId;
    const user = await person([...BASE, 'posting.read', 'rent.read', 'deposit.read', 'rate.read'], {}, [[['company.read', 'report.financial', 'contract.read', 'rent.read', 'deposit.read'], { company_code: [other] }]]);
    const run = (definition) => ok(user('POST', '/api/reports/run', { definition, companyCodeIds: [code] }));
    expect(await run(REPORTS[1])).toMatchObject({ isPartial: true });
    expect(found([['contracts', JSON.stringify(await run(REPORTS[1]))], ['payments', JSON.stringify(await run(REPORTS[0]))]])).toEqual({});
    expect(await run(REPORTS[0])).toMatchObject({ isPartial: true, rows: [] });
    expect(await run({ source: 'journalLines', rows: [{ field: 'journal' }], values: [] })).toMatchObject({ rows: [] });
  });

  it('keeps the history of deleted asking rents for a role of one company code', async () => {
    const space = ids.spaces.find((s) => !ids['space-rates'].some((r) => r.spaceId === s.id)) ?? ids.spaces.at(-1);
    const { companyCodeId } = ids.buildings.find((b) => b.id === space.buildingId);
    const rate = await ok(admin('POST', '/api/data/space-rates', { spaceId: space.id, amount: '87654', basis: 'fixed', validFrom: '2040-01-01' }));
    await ok(admin('DELETE', `/api/data/space-rates/${rate.id}`));
    const history = async (names) => {
      const user = await person(names, { company_code: [companyCodeId] });
      return (await ok(user('GET', `/api/data/spaces/${space.id}/changes`))).items.filter((i) => i.entityType === 'space_rate' && i.entityId === rate.id).map((i) => i.action);
    };
    expect(await history(['company.read', 'building.read', 'rate.read'])).toEqual(['deleted', 'created']);
    expect(await history(['company.read', 'building.read'])).toEqual([]);
  });
});

describe('what stands in their place', () => {
  it('names the hidden areas, keeps names and dates, and refuses printed texts', async () => {
    const contract = ids.contracts[0];
    const user = await person([...BASE, 'rent.read']);
    const seen = await ok(user('GET', `/api/contracts/${contract.id}`));
    const all = await ok(admin('GET', `/api/contracts/${contract.id}`));
    expect(all.hidden).toEqual([]);
    expect(seen.hidden).toEqual(['deposit']);
    expect(seen.terms.conditions.map((c) => c.conditionTypeIdText)).toEqual(all.terms.conditions.map((c) => c.conditionTypeIdText));
    for (const c of seen.terms.conditions) expect(c.amount === null, c.kind).toBe(AREA[c.kind] === 'deposit');
    expect(seen.schedule.items.length).toBeLessThan(all.schedule.items.length);
    expect(seen.schedule.totals).toMatchObject({ rent: all.schedule.totals.rent, deposit: null, toCollect: null, firstBilling: null });
    for (const path of [`/api/contracts/${contract.id}/print`, `/api/contracts/${contract.id}/schedule`, `/api/contracts/${contract.id}/documents/${ids.document}`, `/api/offers/${ids.offers[0].id}/letter`]) {
      expect((await user('GET', path)).status, path).toBe(403);
      expect((await admin('GET', path)).status, path).toBe(200);
    }
  });

  it('keeps amounts out of reports without the activity for them', async () => {
    const user = await person([...BASE, 'rent.read', 'deposit.read', 'rate.read']);
    const { sources } = await ok(user('GET', '/api/reports/sources'));
    expect(Object.keys(sources).sort()).toEqual(['contracts', 'offers', 'permits', 'spaces']);
    expect(sources.contracts.fields.totalRent).toBeUndefined();
    expect(sources.spaces.fields.askingRent).toBeUndefined();
    const refused = await user('POST', '/api/reports/run', { definition: REPORTS[1] });
    expect(refused).toMatchObject({ status: 403, body: { message: expect.stringContaining('Total rent') } });
    const filtered = { source: 'contracts', rows: [{ field: 'contract' }], values: [], filters: [{ field: 'totalRent', op: 'range', from: '1' }] };
    expect((await user('POST', '/api/reports/run', { definition: filtered })).status).toBe(403);
    // Its owner is told what is missing, instead of that it does not exist.
    const saved = await ok(admin('POST', '/api/reports', { name: 'Payments for all', isShared: true, definition: REPORTS[0] }));
    expect(await user('GET', `/api/reports/${saved.id}`)).toMatchObject({ status: 403, body: { message: expect.stringContaining('amounts') } });
  });
});
