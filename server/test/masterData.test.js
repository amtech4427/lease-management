import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RESOURCES } from '../src/masterdata/resources.js';
import { loadLabels } from '../src/masterdata/labels.js';
import { config } from '../src/config.js';
import { saveUser } from '../src/services/setup.js';
import { PASSWORD, startTestApp } from './helpers.js';

let t, admin, data1000, viewer2000, finance1000, c1000, c2000;
const list = async (user, name, query = '') => (await user('GET', `/api/data/${name}?top=200${query}`)).body.items;
const find = async (user, name, code) => (await list(user, name)).find((r) => r.code === code);

beforeAll(async () => {
  t = await startTestApp();
  const id = (await t.db.query.companyCode.findFirst({ where: (c, { eq }) => eq(c.code, '1000') })).id;
  await saveUser(t.db, { email: 'finance@example.test', displayName: 'Finance', password: PASSWORD, roles: [{ code: 'FINANCE', companyCodeId: id }] });
  [admin, data1000, viewer2000, finance1000] = await Promise.all(
    ['admin@example.test', 'data@example.test', 'viewer@example.test', 'finance@example.test'].map((e) => t.signIn(e)));
  [c1000, c2000] = await Promise.all(['1000', '2000'].map((c) => find(admin, 'company-codes', c)));
  // Journals and an export in both company codes. The sample data only posts for 1000.
  const day = (shift) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + shift, 1)).toISOString().slice(0, 10); };
  const run = { companyCodeId: c2000.id, billedFrom: day(-2), billedTo: day(-2) };
  const { entryCount, totalAmount, fingerprint } = (await admin('POST', '/api/posting-runs/preview', run)).body;
  await admin('POST', '/api/posting-runs', { ...run, expected: { entryCount, totalAmount, fingerprint } });
  for (const { id: companyCodeId } of [c1000, c2000]) await admin('POST', '/api/exports', { companyCodeId });
});
afterAll(() => t?.close());

describe('access to every record type', () => {
  const names = Object.keys(RESOURCES);

  it('never shows records of another company code', async () => {
    for (const name of names.filter((n) => RESOURCES[n].company && !RESOURCES[n].opens && n !== 'workflows')) { // Workflows are for administrators, see workflow.test.js.
      const mine = await list(data1000, name);
      const all = await list(admin, name);
      const foreign = (await list(admin, name, `&companyCodeId=${c2000.id}`)).map((r) => r.id);
      expect(foreign.length, name).toBeGreaterThan(0);
      expect(mine.length, name).toBeGreaterThan(0);
      expect(all.length, name).toBeGreaterThanOrEqual(mine.length);
      expect(mine.some((r) => foreign.includes(r.id)), name).toBe(false);
      for (const [method, path, body] of [['GET', ''], ['GET', '/changes'], ['PATCH', '', { version: 1 }], ['DELETE', '']])
        expect((await data1000(method, `/api/data/${name}/${foreign[0]}${path}`, body)).status, `${method} ${name}${path}`).toBe(404);
    }
  });

  it('lets a viewer change nothing at all', async () => {
    for (const name of names) {
      const { status } = await viewer2000('POST', `/api/data/${name}`, {});
      expect(status, name).toBe(403);
      const [row] = (await viewer2000('GET', `/api/data/${name}`)).body.items ?? [];
      if (!row) continue;
      expect(row.canEdit, name).toBe(false);
      expect((await viewer2000('PATCH', `/api/data/${name}/${row.id}`, { version: row.version ?? 1 })).status, name).toBeGreaterThanOrEqual(400);
      expect((await viewer2000('DELETE', `/api/data/${name}/${row.id}`)).status, name).toBeGreaterThanOrEqual(400);
    }
  });

  it('keeps user administration to administrators', async () => {
    for (const user of [data1000, viewer2000, finance1000])
      for (const name of ['users', 'user-roles', 'roles']) expect((await user('GET', `/api/data/${name}`)).status).toBe(403);
    expect(JSON.stringify(await list(admin, 'users'))).not.toMatch(/password|\$2[aby]\$/i);
  });

  it('needs rights in every company code to change shared data', async () => {
    const term = await find(finance1000, 'payment-terms', 'NET5');
    expect(term.canEdit).toBe(false);
    expect((await finance1000('PATCH', `/api/data/payment-terms/${term.id}`, { version: 1, name: 'X' })).status).toBe(403);
    expect((await finance1000('POST', '/api/data/profit-centers', { companyCodeId: c1000.id, code: 'NEW', name: 'New' })).status).toBe(201);
    expect((await finance1000('POST', '/api/data/profit-centers', { companyCodeId: c2000.id, code: 'NEW', name: 'New' })).status).toBe(403);
  });

  it('describes only what the user may open', async () => {
    const mine = (await data1000('GET', '/api/resources')).body.resources;
    expect(mine).not.toHaveProperty('users');
    expect(mine).not.toHaveProperty('countries');
    expect(mine.buildings.canCreate).toBe(true);
    expect(mine['payment-terms'].canCreate).toBe(false);
    expect(mine).not.toHaveProperty('company-codes');
  });
});

describe('references', () => {
  it('refuses entries of another company code and does not list them', async () => {
    const foreign = await find(admin, 'cost-centers', 'CC-INDL');
    const [building] = await list(data1000, 'buildings');
    const r = await data1000('PATCH', `/api/data/buildings/${building.id}`, { version: building.version, costCenterId: foreign.id });
    expect(r.body.fields).toHaveProperty('costCenterId');
    const { items } = (await admin('GET', `/api/options/buildings/costCenterId?companyCodeId=${c1000.id}`)).body;
    expect(items.map((i) => i.text)).toEqual(['CC-COMM – Commercial leasing operations']);
  });

  it('offers only company codes the user can save in', async () => {
    const { items } = (await data1000('GET', '/api/options/buildings/companyCodeId')).body;
    expect(items.map((i) => i.key)).toEqual([c1000.id]);
  });

  it('keeps a space inside its own building', async () => {
    const [a, b] = await list(data1000, 'buildings');
    const [floorOfB] = await list(data1000, 'floors', `&buildingId=${b.id}`);
    const [type] = (await data1000('GET', '/api/options/spaces/spaceTypeId')).body.items;
    const r = await data1000('POST', '/api/data/spaces', { buildingId: a.id, code: 'X1', name: 'X', floorId: floorOfB.id, spaceTypeId: type.key });
    expect(r.body.fields).toHaveProperty('floorId');
  });

  it('accepts only the right kind of tax code and account', async () => {
    const [row] = await list(admin, 'partner-companies');
    const vat = await find(admin, 'tax-codes', 'V12');
    const income = await find(admin, 'gl-accounts', '410100');
    const r = await admin('PATCH', `/api/data/partner-companies/${row.id}`, { version: row.version, withholdingTaxCodeId: vat.id, receivableAccountId: income.id });
    expect(Object.keys(r.body.fields).sort()).toEqual(['receivableAccountId', 'withholdingTaxCodeId']);
  });

  it('refuses blocked entries for new use but leaves existing ones alone', async () => {
    const term = await find(admin, 'payment-terms', 'NET30');
    await admin('PATCH', `/api/data/payment-terms/${term.id}`, { version: term.version, isBlocked: true });
    const [row] = await list(admin, 'partner-companies');
    const r = await admin('PATCH', `/api/data/partner-companies/${row.id}`, { version: row.version, paymentTermId: term.id });
    expect(r.body.fields.paymentTermId).toMatch(/blocked/);
  });
});

describe('dated values', () => {
  it('ends the open period when a new one starts, and keeps history on the space', async () => {
    const [space] = await list(data1000, 'spaces');
    const post = (body) => data1000('POST', '/api/data/space-rates', { spaceId: space.id, basis: 'per_area', ...body });
    expect((await post({ amount: '1234.5', validFrom: '2027-03-01' })).body).toMatchObject({ amount: '1234.5000', validTo: null });
    const rates = await list(data1000, 'space-rates', `&spaceId=${space.id}`);
    expect(rates.map((r) => [r.validFrom, r.validTo])).toEqual([['2025-01-01', '2025-12-31'], ['2026-01-01', '2027-02-28'], ['2027-03-01', null]]);
    expect((await post({ amount: '1', validFrom: '2026-06-01', validTo: '2026-07-01' })).body).toMatchObject({ code: 'period_overlap', fields: { validFrom: expect.any(String) } });
    const { items } = (await data1000('GET', `/api/data/spaces/${space.id}/changes`)).body;
    expect(items.filter((i) => i.entityType === 'space_rate').map((i) => i.action).sort()).toEqual(['changed', 'created']);
  });

  it.each([
    [{ amount: '-1', validFrom: '2030-01-01' }, 'amount'], [{ amount: '1.23456', validFrom: '2030-01-01' }, 'amount'],
    [{ amount: '1e5', validFrom: '2030-01-01' }, 'amount'], [{ amount: '1', validFrom: '2030-02-30' }, 'validFrom'],
    [{ amount: '1', validFrom: '2030-02-01', validTo: '2030-01-01' }, 'validTo'], [{ amount: '1', validFrom: '2030-01-01', basis: 'x' }, 'basis'],
  ])('refuses %j', async (body, field) => {
    const [space] = await list(data1000, 'spaces');
    const r = await data1000('POST', '/api/data/space-rates', { spaceId: space.id, basis: 'fixed', ...body });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.fields)).toEqual([field]);
  });

  it('shows the rent that applies today in the company currency', async () => {
    const [space] = (await data1000('GET', '/api/data/spaces?search=101')).body.items;
    const [rate] = await list(data1000, 'space-rates', `&spaceId=${space.id}`);
    const others = (await list(data1000, 'space-rates', `&spaceId=${space.id}`)).slice(1);
    for (const other of others) await data1000('DELETE', `/api/data/space-rates/${other.id}`);
    await data1000('PATCH', `/api/data/space-rates/${rate.id}`, { version: rate.version, amount: '1234567.125', validTo: null });
    expect((await data1000('GET', `/api/data/spaces/${space.id}`)).body.askingRent).toBe('PHP 1,234,567.125 / sqm');
  });

  it('refuses an end date before the stored start date', async () => {
    const [rate] = await list(data1000, 'space-rates');
    const r = await data1000('PATCH', `/api/data/space-rates/${rate.id}`, { version: rate.version, validTo: '2001-01-01' });
    expect(r.body.fields).toHaveProperty('validTo');
  });
});

describe('records', () => {
  it('counts only leasable area', async () => {
    const [building] = await list(admin, 'buildings');
    const type = (await admin('POST', '/api/data/measurement-types', { code: 'COMMON', name: 'Common area', unit: 'sqm' })).body;
    await admin('POST', `/api/data/measurement-types/${type.id}/extensions`, { companyCodeIds: [building.companyCodeId] });
    const [space] = await list(admin, 'spaces', `&buildingId=${building.id}`);
    expect((await admin('POST', '/api/data/space-measurements', { spaceId: space.id, measurementTypeId: type.id, value: 999, validFrom: '2020-01-01' })).status).toBe(201);
    expect((await admin('GET', `/api/data/buildings/${building.id}`)).body.totalArea).toBe(building.totalArea);
    expect((await admin('PATCH', `/api/data/measurement-types/${type.id}`, { version: 1, isLeasable: true })).body.fields).toHaveProperty('isLeasable');
  });

  it('numbers past codes typed by hand', async () => {
    const add = (body) => data1000('POST', '/api/data/partners', { name: 'Tenant', partnerType: 'person', acceptWarnings: true, ...body });
    expect((await add({ code: 'p00006' })).body.code).toBe('P00006');
    expect((await add({})).body.code).toBe('P00007');
  });

  it('lets a new company code be used straight away', async () => {
    const company = (await admin('POST', '/api/data/company-codes', { code: '9000', name: 'Third', countryCode: 'SG', currencyCode: 'SGD' })).body;
    expect((await admin('POST', '/api/data/buildings', { companyCodeId: company.id, name: 'First' })).body).toMatchObject({ code: 'B0001', countryCode: 'SG' });
    expect((await data1000('POST', '/api/data/company-codes', { code: '4000', name: 'X', countryCode: 'SG', currencyCode: 'SGD' })).status).toBe(403);
  });

  it('refuses clearing the country and changing a code', async () => {
    const [b] = await list(data1000, 'buildings');
    const r = await data1000('PATCH', `/api/data/buildings/${b.id}`, { version: b.version, countryCode: '', code: 'OTHER' });
    expect(Object.keys(r.body.fields).sort()).toEqual(['code', 'countryCode']);
  });

  it('deletes unused parts, keeps used ones, and never deletes main records', async () => {
    const [building] = await list(data1000, 'buildings');
    const [floor] = await list(data1000, 'floors', `&buildingId=${building.id}`);
    expect((await data1000('DELETE', `/api/data/floors/${floor.id}`)).body.code).toBe('in_use');
    expect((await data1000('DELETE', `/api/data/buildings/${building.id}`)).body.code).toBe('not_removable');
    const roof = (await data1000('POST', '/api/data/floors', { buildingId: building.id, code: 'ROOF', name: 'Roof', level: 99 })).body;
    expect((await data1000('DELETE', `/api/data/floors/${roof.id}`)).status).toBe(200);
    const [last] = (await data1000('GET', `/api/data/buildings/${building.id}/changes`)).body.items;
    expect(last).toMatchObject({ entityType: 'floor', action: 'deleted', changes: { code: { from: 'ROOF', to: null } } });
  });

  it('hides partner settings of other company codes, in history too', async () => {
    const shared = (await list(admin, 'partners', '&search=Luntian'))[0];
    const mine = await list(data1000, 'partner-companies', `&partnerId=${shared.id}`);
    expect(mine.map((r) => r.companyCodeId)).toEqual([c1000.id]);
    const other = (await list(admin, 'partner-companies', `&partnerId=${shared.id}`)).find((r) => r.companyCodeId === c2000.id);
    await admin('PATCH', `/api/data/partner-companies/${other.id}`, { version: other.version, erpCustomerNo: 'SECRET' });
    const seen = async (user) => JSON.stringify((await user('GET', `/api/data/partners/${shared.id}/changes`)).body);
    expect(await seen(admin)).toContain('SECRET');
    expect(await seen(data1000)).not.toContain('SECRET');
  });

  it('refuses unknown lists, filters and sorting', async () => {
    for (const path of ['/api/data/nothing', '/api/data/constructor', '/api/options/buildings/nothing', '/api/options/buildings/toString'])
      expect((await admin('GET', path)).status, path).toBe(404);
    for (const query of ['sort=passwordHash', 'sort=password', 'passwordHash=x', 'password=x'])
      expect((await admin('GET', `/api/data/users?${query}`)).status, query).toBe(400);
  });
});

it('has an interface text for every name the screens use', () => {
  const labels = loadLabels(config.uiDir);
  const missing = [];
  const need = (key) => { if (labels.get(key) === key) missing.push(key); };
  for (const [name, def] of Object.entries(RESOURCES)) {
    if (def.hidden) continue;
    need(`res_${name}`); need(`one_${name}`);
    if (def.parent) need(`entity_${def.entity}`);
    if (def.group) need(`navGroup_${def.group}`);
    for (const s of def.sections ?? []) if (s.title) need(s.title);
    for (const [field, f] of Object.entries({ ...def.fields, ...def.computed })) {
      need(`field_${field}`);
      for (const v of f.values ?? []) need(`enum_${field}_${v}`);
    }
  }
  expect(missing).toEqual([]);
});
