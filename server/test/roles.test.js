import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OBJECTS } from '../src/auth/objects.js';
import { role, roleAuthorization, userRole } from '../src/db/schema/index.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, startTestApp } from './helpers.js';

let t, admin, officer, ids;
const ALL = Object.fromEntries(Object.keys(OBJECTS).map((object) => [object, '*']));
const AMOUNTS = ['rent.read', 'deposit.read', 'rate.read'];
const LEASING = ['company.read', 'partner.read', 'building.read', 'setup.read', 'offer.read', 'offer.write', 'contract.read', 'contract.write', 'rent.read', 'deposit.read', 'rate.read', 'report.financial'];
const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const check = async (permissions, objects = {}, id = null) => (await ok(admin('POST', '/api/roles/check', { id, permissions, objects: { ...ALL, ...objects } }))).findings;
const errors = async (...input) => (await check(...input)).filter((f) => f.severity === 'error').map((f) => f.at);
let count = 0;
/** A role with one user who holds nothing else. */
async function person(permissions, objects = {}, companyCodeId = null) {
  count += 1;
  const made = await ok(admin('POST', '/api/roles', { code: `TEST_${count}`, name: `Test role ${count}`, permissions, objects: { ...ALL, ...objects }, acceptWarnings: true }));
  const email = `test${count}@example.test`;
  await saveUser(t.db, { email, displayName: `Tester ${count}`, password: PASSWORD, roles: [{ code: made.code, companyCodeId }] });
  return Object.assign(await t.signIn(email), { role: made });
}
const names = async (user, resource, field = 'code') => (await ok(user('GET', `/api/data/${resource}?top=200`))).items.map((i) => i[field]);

beforeAll(async () => {
  t = await startTestApp();
  [admin, officer] = [await t.signIn('admin@example.test'), await t.signIn('leasing@example.test')];
  // The sample data has one contract type.
  const [{ id: _id, version: _v, code: _c, name: _n, canEdit: _e, canDelete: _d, ...type }] = (await ok(admin('GET', '/api/data/contract-types'))).items;
  const other = await ok(admin('POST', '/api/data/contract-types', { ...Object.fromEntries(Object.entries(type).filter(([key, v]) => !key.endsWith('Text') && v !== null)), code: 'OTHER', name: 'Other lease' }));
  await ok(admin('POST', `/api/data/contract-types/${other.id}/extensions`, { companyCodeIds: (await ok(admin('GET', '/api/data/company-codes'))).items.map((c) => c.id) }));
  const all = async (resource) => (await ok(admin('GET', `/api/data/${resource}?top=200`))).items;
  const [companies, buildings, spaces, types, permitTypes, contracts, permits] = [await all('company-codes'), await all('buildings'), await all('spaces'), await all('contract-types'), await all('permit-types'), await all('contracts'), await all('permits')];
  ids = { companies, buildings, spaces, types, permitTypes, contracts, permits, c1000: companies.find((c) => c.code === '1000').id, c2000: companies.find((c) => c.code === '2000').id };
});
afterAll(() => t?.close());

describe('consistency check', () => {
  it('finds nothing wrong with the roles that come with the application', async () => {
    for (const { id, code } of (await ok(admin('GET', '/api/data/roles'))).items) {
      const { permissions, objects } = await ok(admin('GET', `/api/roles/${id}`));
      expect(objects, code).toEqual(ALL);
      // Journals show rents, which the check points out for the role of an ERP too.
      expect((await check(permissions, objects, id)).map((f) => `${f.severity} ${f.at}`), code).toEqual(code === 'ERP' ? ['warning posting'] : []);
    }
  });

  it('checks that activities have what they need', async () => {
    expect(await errors([])).toEqual(['activities']);
    expect(await errors(['company.read', 'partner.write'])).toEqual(['partner']);
    expect(await errors(['partner.read'])).toEqual(['company']);
    expect(await errors(['company.read', 'offer.read', 'offer.write', 'building.read', ...AMOUNTS])).toEqual(['offer']);
    expect(await errors(['company.read', 'report.manage'])).toEqual(['report']);
    // Types are offered to whoever changes buildings, without the pages of the setup.
    expect(await check(['company.read', 'building.read', 'building.write', 'rate.read'])).toEqual([]);
    const keeper = await person(['company.read', 'building.read', 'building.write', 'rate.read']);
    const type = (await ok(keeper('GET', '/api/options/spaces/spaceTypeId'))).items[0].key;
    await ok(keeper('POST', '/api/data/spaces', { buildingId: ids.buildings.find((b) => !b.isBlocked).id, code: 'KEEPER', name: 'Made without setup', spaceTypeId: type }));
    expect(await check(['company.read', 'building.read', 'contract.read', 'contract.write', ...AMOUNTS])).toMatchObject([{ severity: 'warning', at: 'contract' }]);
  });

  it('checks that amounts are seen where they are needed', async () => {
    const base = ['company.read', 'partner.read', 'building.read', 'offer.read', 'contract.read'];
    for (const missing of AMOUNTS) {
      expect(await errors([...base, 'offer.write', ...AMOUNTS.filter((p) => p !== missing)]), missing).toEqual(['offer']);
      expect(await errors([...base, 'contract.write', ...AMOUNTS.filter((p) => p !== missing)]), missing).toEqual(['contract']);
    }
    expect(await errors([...base, 'building.write'])).toEqual(['building']);
    expect(await errors(['company.read', 'building.read', 'rent.read'])).toEqual(['rent']);
    expect(await errors(['company.read', 'building.read', 'deposit.read', 'rent.read'])).toEqual(['rent', 'deposit']);
    expect(await errors(['company.read', 'offer.read', 'rate.read'])).toEqual(['rate']);
    // Choosing a space for an offer shows its asking rent, also without the buildings themselves.
    expect(await errors(['company.read', 'partner.read', 'offer.read', 'offer.write', ...AMOUNTS])).toEqual([]);
    const warnings = async (permissions) => (await check(permissions)).map((f) => `${f.severity} ${f.at}`);
    expect(await warnings([...base, 'deposit.read'])).toEqual(['warning deposit']);
    expect(await warnings([...base, 'posting.read'])).toEqual(['warning posting']);
    expect(await warnings([...base, 'report.financial'])).toEqual(['warning amounts']);
    expect(await warnings(base)).toEqual([]);
    const manager = (await ok(admin('GET', '/api/data/roles?search=LEASING_MANAGER'))).items[0];
    const { permissions } = await ok(admin('GET', `/api/roles/${manager.id}`));
    expect(await errors(permissions.filter((p) => p !== 'deposit.read' && !p.endsWith('.write')), {}, manager.id)).toEqual(['deposit']);
    const blind = await person(base);
    expect(await inWorkflow(blind.role.id, ids.c1000)).toMatch(/does not see rents, deposits/);
  });

  it('needs a value or * for every object', async () => {
    expect(await errors(LEASING, { building: [], contract_type: [] })).toEqual(['building', 'contract_type']);
    expect(await errors(LEASING, { building: [999999] })).toEqual(['building']);
    // The area and the object have the same name.
    expect((await check(['company.read', 'building.write', 'rate.read'], { building: [] })).map((f) => `${f.part} ${f.at}`)).toEqual(expect.arrayContaining(['activity building', 'object building']));
    expect((await admin('POST', '/api/roles/check', { permissions: LEASING, objects: { ...ALL, floor: '*' } })).status).toBe(400);
    expect((await admin('POST', '/api/roles/check', { permissions: ['everything.read'], objects: ALL })).status).toBe(400);
  });

  it('checks that company codes, buildings and spaces belong together', async () => {
    const [mine, other] = [ids.buildings.find((b) => b.companyCodeId === ids.c1000), ids.buildings.find((b) => b.companyCodeId === ids.c2000)];
    const spaceIn = (b) => ids.spaces.find((s) => s.buildingId === b.id).id;
    expect(await errors(LEASING, { company_code: [ids.c1000], building: [other.id] })).toEqual(['building']);
    expect(await errors(LEASING, { company_code: [ids.c1000], space: [spaceIn(other)] })).toEqual(['space']);
    expect(await errors(LEASING, { building: [mine.id], space: [spaceIn(other)] })).toEqual(['space']);
    expect(await errors(LEASING, { company_code: [ids.c1000], building: [mine.id], space: [spaceIn(mine)] })).toEqual([]);
    expect(await check(LEASING, { company_code: [ids.c1000, ids.c2000], building: [mine.id] })).toMatchObject([{ severity: 'warning', at: 'building', message: expect.stringContaining('2000') }]);
  });

  it('checks that activities and values fit together', async () => {
    const some = { contract_type: [ids.types[0].id] };
    expect(await errors([...LEASING, 'posting.read'], some)).toEqual(['contract_type']);
    expect(await errors(['company.read', 'user.manage'], { company_code: [ids.c1000] })).toEqual(['company_code']);
    expect(await check(['company.read', 'finance.read'], some)).toMatchObject([{ severity: 'warning', at: 'contract_type' }]);
    expect(await check(['company.read', 'building.read', 'building.write', 'rate.read'], { building: [ids.buildings[0].id] })).toMatchObject([{ severity: 'warning', at: 'building' }]);
  });

  it('is run again when saving, and warnings need a yes', async () => {
    const input = { code: 'half', name: 'Half', permissions: ['company.read', 'partner.write'], objects: ALL };
    expect(await admin('POST', '/api/roles', input)).toMatchObject({ status: 400, body: { code: 'inconsistent', findings: [{ at: 'partner', severity: 'error' }] } });
    expect((await admin('POST', '/api/roles', { ...input, acceptWarnings: true })).status).toBe(400);
    const odd = { ...input, permissions: ['company.read', 'building.read', 'contract.read', 'contract.write', ...AMOUNTS] };
    expect(await admin('POST', '/api/roles', odd)).toMatchObject({ status: 409, body: { code: 'warnings', findings: [{ severity: 'warning' }] } });
    const made = await ok(admin('POST', '/api/roles', { ...odd, acceptWarnings: true }));
    expect(made).toMatchObject({ code: 'HALF', canEdit: true, canDelete: true, isStandard: false, holders: [] });
    await ok(admin('DELETE', `/api/roles/${made.id}`));
    expect((await admin('GET', `/api/roles/${made.id}`)).status).toBe(404);
  });

  it('looks at where a role is used', async () => {
    const manager = (await ok(admin('GET', '/api/data/roles?search=LEASING_MANAGER'))).items[0];
    const { permissions } = await ok(admin('GET', `/api/roles/${manager.id}`));
    expect(await errors(permissions.filter((p) => !p.startsWith('offer')), {}, manager.id)).toEqual(['offer']);
    // Approves in both company codes, and is given to people for them.
    expect(await errors(permissions, { company_code: [ids.c1000] }, manager.id)).toContain('company_code');
    const only1000 = await person(LEASING, { company_code: [ids.c1000] });
    expect(await inWorkflow(only1000.role.id, ids.c2000)).toMatch(/^error .*does not see contracts/);
    const limited = await person(LEASING, { contract_type: [ids.types[0].id] });
    expect(await inWorkflow(limited.role.id, ids.c1000)).toMatch(/^warning .*limited/);
    const user = (await ok(admin('GET', '/api/data/users?search=viewer'))).items[0];
    expect((await admin('POST', '/api/data/user-roles', { userId: user.id, roleId: only1000.role.id, companyCodeId: ids.c2000 })).body.fields.companyCodeId).toMatch(/does not cover/);
    await ok(admin('POST', '/api/data/user-roles', { userId: user.id, roleId: only1000.role.id, companyCodeId: ids.c1000 }));
    const saved = await ok(admin('GET', `/api/roles/${only1000.role.id}`));
    expect(await errors(saved.permissions, { company_code: [ids.c2000] }, saved.id)).toEqual(['company_code']);
    expect((await admin('DELETE', `/api/roles/${saved.id}`)).body.code).toBe('in_use');
  });
});

/** What the check of a workflow says about a step for this role. */
async function inWorkflow(roleId, companyCodeId) {
  const made = await ok(admin('POST', '/api/workflows', { companyCodeId, name: 'Trial', subjectKind: 'renewal' }));
  await ok(admin('PATCH', `/api/workflows/${made.id}`, { version: made.version, name: 'Trial', subjectKind: 'renewal', steps: [{ name: 'Step', stageNo: 1, roleId }] }));
  const { findings } = await ok(admin('GET', `/api/workflows/${made.id}/check`));
  await ok(admin('DELETE', `/api/workflows/${made.id}`));
  return findings.map((f) => `${f.severity} ${f.message}`).join('\n');
}

describe('authorization objects', () => {
  it('limit buildings, spaces and what belongs to them', async () => {
    const mine = ids.buildings.find((b) => b.companyCodeId === ids.c1000 && ids.spaces.filter((s) => s.buildingId === b.id).length > 2);
    const own = ids.spaces.filter((s) => s.buildingId === mine.id);
    const user = await person(['company.read', 'building.read', 'building.write', 'rate.read', 'setup.read'], { building: [mine.id], space: [own[0].id] });
    expect(await names(user, 'buildings')).toEqual([mine.code]);
    expect(await names(user, 'spaces', 'id')).toEqual([own[0].id]);
    for (const path of [`/api/data/spaces/${own[1].id}`, `/api/data/buildings/${ids.buildings.find((b) => b.id !== mine.id).id}`, `/api/data/spaces/${own[1].id}/documents`]) expect((await user('GET', path)).status, path).toBe(404);
    expect((await user('PATCH', `/api/data/spaces/${own[1].id}`, { version: own[1].version, name: 'Mine now' })).status).toBe(404);
    await ok(user('PATCH', `/api/data/spaces/${own[0].id}`, { version: own[0].version, name: 'Renamed' }));
    // A list of chosen entries cannot contain one that does not exist yet.
    expect((await user('POST', '/api/data/spaces', { buildingId: mine.id, code: 'NEW', name: 'New', spaceTypeId: own[0].spaceTypeId })).status).toBe(403);
    expect((await user('GET', '/api/resources')).body.resources.spaces.canCreate).toBe(false);
    for (const { spaceId } of (await ok(user('GET', '/api/data/space-rates?top=200'))).items) expect(spaceId).toBe(own[0].id);
    expect((await ok(user('GET', '/api/occupancy'))).spaces).toBeLessThanOrEqual(1);
    const report = await ok(user('POST', '/api/reports/run', { definition: { source: 'spaces', rows: [{ field: 'space' }], values: [] } }));
    expect(report.rowCount).toBe(1);
    // The history of the building does not tell about its other spaces.
    await ok(admin('PATCH', `/api/data/spaces/${own[1].id}`, { version: own[1].version, name: 'Secret' }));
    const seen = JSON.stringify((await ok(user('GET', `/api/data/buildings/${mine.id}/changes`))).items);
    expect(seen).toContain('Renamed');
    expect(seen).not.toContain('Secret');
  });

  it('limit permits by type', async () => {
    const [{ permitTypeId }] = ids.permits;
    const user = await person(['company.read', 'building.read'], { permit_type: [permitTypeId] });
    const seen = await names(user, 'permits', 'permitTypeId');
    expect(new Set(seen)).toEqual(new Set([permitTypeId]));
    expect(seen).toHaveLength(ids.permits.filter((p) => p.permitTypeId === permitTypeId).length);
    expect(await names(user, 'permit-types', 'id')).toEqual([permitTypeId]);
  });

  it('limit offers and contracts by type, everywhere they show', async () => {
    const [{ contractTypeId }] = ids.contracts;
    const other = ids.types.find((x) => x.id !== contractTypeId).id;
    const none = await person(LEASING, { contract_type: [other] });
    expect(await names(none, 'contracts', 'id')).toEqual([]);
    const hidden = ids.contracts.find((c) => c.contractTypeId === contractTypeId);
    for (const path of ['', '/print', '/schedule']) expect((await none('GET', `/api/contracts/${hidden.id}${path}`)).status).toBe(404);
    expect((await none('GET', `/api/data/contracts/${hidden.id}/changes`)).status).toBe(404);
    const home = await ok(none('GET', '/api/home'));
    expect([...home.leases.items, ...home.rent.items]).toEqual([]);
    for (const s of (await ok(none('GET', `/api/occupancy/${ids.buildings[0].id}`))).items) expect([s.contractId, s.tenant]).toEqual([null, null]);
    const report = await ok(none('POST', '/api/reports/run', { definition: { source: 'payments', rows: [{ field: 'contract' }], values: [{ field: 'net' }] } }));
    expect(report.rowCount).toBe(0);
    expect((await ok(admin('POST', '/api/reports/run', { definition: { source: 'payments', rows: [{ field: 'contract' }], values: [{ field: 'net' }] } }))).rowCount).toBeGreaterThan(0);
    const choices = await ok(none('GET', `/api/offers/choices?companyCodeId=${ids.c1000}`));
    expect(choices.contractTypes.map((c) => c.key)).toEqual([other]);
    const lease = ids.contracts.find((c) => c.contractStatus === 'active');
    const { terms } = await ok(admin('GET', `/api/contracts/${lease.id}`));
    const taken = async (who) => (await ok(who('POST', '/api/offers/preview', { companyCodeId: lease.companyCodeId, contractTypeId: other, terms: { startDate: terms.startDate, endDate: terms.endDate, spaces: [{ spaceId: terms.spaces[0].spaceId, area: '10' }], conditions: [] } }))).taken.map((x) => x.holder);
    expect(await taken(admin)).toContain(lease.code);
    expect(await taken(none)).toEqual((await taken(admin)).map(() => null));
  });

  it('keep an offer inside the values of the role', async () => {
    const choices = await offerChoices(officer, ids.c1000);
    const [a, b] = choices.spaces;
    const type = choices.contractTypes[0].key;
    const user = await person(LEASING, { space: [a.key], contract_type: [type] });
    const offer = (spaceIds, contractTypeId = type) => ({
      companyCodeId: ids.c1000, partnerId: choices.partners[0].key, contractTypeId, validUntil: '2099-01-01', notes: null,
      terms: { startDate: '2031-01-01', endDate: '2031-12-31', paymentTermId: null, spaces: spaceIds.map((spaceId) => ({ spaceId, area: '10' })), conditions: [{ conditionTypeId: choices.conditionTypes[0].key, calculation: 'fixed', amount: '100', frequency: 'monthly' }] },
    });
    expect((await ok(user('GET', `/api/offers/choices?companyCodeId=${ids.c1000}`))).spaces.map((s) => s.key)).toEqual([a.key]);
    expect((await user('POST', '/api/offers', offer([a.key, b.key]))).body.code).toBe('outside_role');
    expect((await user('POST', '/api/offers', offer([a.key], choices.contractTypes[1].key))).body.code).toBe('outside_role');
    // A calculation does not tell about other spaces either, nor who holds one when that is hidden.
    const preview = (spaceIds, start = '2031-01-01') => user('POST', '/api/offers/preview', { companyCodeId: ids.c1000, contractTypeId: type, terms: { ...offer(spaceIds).terms, startDate: start } });
    expect((await preview([b.key])).body.code).toBe('outside_role');
    expect((await preview([a.key])).status).toBe(200);
    const made = await ok(user('POST', '/api/offers', offer([a.key])));
    expect(made.canEdit).toBe(true);
    expect((await user('PATCH', `/api/offers/${made.id}`, { version: made.version, ...offer([b.key]) })).body.code).toBe('outside_role');
    // Someone else adds a space the role does not cover. Then the offer is no longer theirs to see.
    await ok(officer('PATCH', `/api/offers/${made.id}`, { version: made.version, ...offer([a.key, b.key]) }));
    expect((await user('GET', `/api/offers/${made.id}`)).status).toBe(404);
  });

  it('of one role never widen another', async () => {
    const [{ contractTypeId }] = ids.contracts;
    const user = await person(LEASING.filter((p) => p !== 'contract.write'), {});
    const writer = await person(LEASING, { contract_type: [ids.types.find((x) => x.id !== contractTypeId).id] });
    await t.db.insert(userRole).values({ userId: user.me.user.id ?? sql`(select id from app_user where email = ${user.me.user.email})`, roleId: writer.role.id });
    const hidden = ids.contracts.find((c) => c.contractTypeId === contractTypeId && c.contractStatus === 'active');
    const seen = await ok(user('GET', `/api/contracts/${hidden.id}`));
    expect(seen).toMatchObject({ canAmend: false, canUpload: false });
    expect((await user('POST', `/api/contracts/${hidden.id}/changes`, { version: seen.version, kind: 'amendment', effectiveFrom: '2027-06-01', reason: 'No' })).status).toBe(403);
  });

  it('work together with the company code a role is given for', async () => {
    const user = await person(['company.read', 'building.read'], { company_code: [ids.c1000, ids.c2000] }, ids.c2000);
    expect(new Set(await names(user, 'buildings', 'companyCodeId'))).toEqual(new Set([ids.c2000]));
    // A role without any value for an object allows nothing.
    await t.db.delete(roleAuthorization).where(eq(roleAuthorization.roleId, user.role.id));
    expect(await names(user, 'buildings')).toEqual([]);
  });
});

describe('roles', () => {
  it('are for administrators only', async () => {
    for (const [method, path, body] of [['GET', '/api/data/roles'], ['GET', '/api/roles/1'], ['GET', '/api/roles/parts'], ['GET', '/api/roles/values/building'], ['POST', '/api/roles/check', {}], ['POST', '/api/roles', {}]])
      expect((await officer(method, path, body)).status, path).toBe(403);
  });

  it('keep the administrator and the standard roles', async () => {
    const rows = await t.db.select().from(role);
    const find = (code) => rows.find((r) => r.code === code);
    const change = { version: 1, name: 'Weaker', permissions: ['company.read'], objects: ALL };
    expect((await admin('PATCH', `/api/roles/${find('ADMIN').id}`, change)).body.code).toBe('fixed_role');
    expect((await admin('DELETE', `/api/roles/${find('VIEWER').id}`)).body.code).toBe('standard_role');
  });

  it('change at once, and the history says what', async () => {
    const user = await person(['company.read', 'building.read']);
    const before = (await names(user, 'buildings')).length;
    const building = ids.buildings[0];
    const { version, code, name } = user.role;
    const next = { version, name, permissions: ['company.read', 'building.read'], objects: { ...ALL, building: [building.id] } };
    const changed = await ok(admin('PATCH', `/api/roles/${user.role.id}`, next));
    expect(changed.objects.building).toMatchObject([{ key: building.id }]);
    expect(await names(user, 'buildings')).toEqual([building.code]);
    expect(before).toBeGreaterThan(1);
    expect((await admin('PATCH', `/api/roles/${user.role.id}`, next)).body.code).toBe('changed_elsewhere');
    const [last] = (await ok(admin('GET', `/api/data/roles/${user.role.id}/changes`))).items;
    expect(last).toMatchObject({ action: 'changed', changes: { building: { from: '*', to: expect.stringContaining(building.code) } } });
    expect(code).toMatch(/^TEST_/);
  });

  it('offer only entries within what is already chosen', async () => {
    const { items } = await ok(admin('GET', `/api/roles/values/building?companyCodes=${ids.c2000}`));
    expect(items.map((i) => i.key).sort()).toEqual(ids.buildings.filter((b) => b.companyCodeId === ids.c2000).map((b) => b.id).sort());
    expect((await ok(admin('GET', `/api/roles/values/space?buildings=${ids.buildings[0].id}&search=zzz`))).items).toEqual([]);
  });
});

it('keeps the pages of company codes for administrators, while everyone sees their names', async () => {
  for (const path of ['/api/data/company-codes', `/api/data/company-codes/${ids.c1000}`, `/api/data/company-codes/${ids.c1000}/changes`, '/api/files/company-codes'])
    expect([403, 404], path).toContain((await officer('GET', path)).status);
  expect((await officer('GET', '/api/resources')).body.resources).not.toHaveProperty('company-codes');
  expect((await officer('GET', '/api/data/buildings')).body.items[0].companyCodeIdText).toMatch(/^\d{4} – /);
  expect((await admin('GET', '/api/resources')).body.resources['company-codes']).toMatchObject({ group: 'configuration', area: 'enterprise' });
});
