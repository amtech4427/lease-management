import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgError } from '../src/db/client.js';
import { startTestApp } from './helpers.js';

let t, admin, officer1000, viewer2000, b1000, b2000;
beforeAll(async () => {
  t = await startTestApp();
  [admin, officer1000, viewer2000] = await Promise.all(
    ['admin@example.test', 'data@example.test', 'viewer@example.test'].map((e) => t.signIn(e)),
  );
  const { body } = await admin('GET', '/api/data/buildings');
  b1000 = body.items.find((b) => b.companyCode === '1000');
  b2000 = body.items.find((b) => b.companyCode === '2000');
});
afterAll(() => t?.close());

const company = (user, code) => user.me.companyCodes.find((c) => c.code === code)?.id;

describe('company code separation', () => {
  it('lists only buildings of permitted company codes', async () => {
    const codes = async (user) => new Set((await user('GET', '/api/data/buildings')).body.items.map((b) => b.companyCode));
    expect(await codes(admin)).toEqual(new Set(['1000', '2000', '3000']));
    expect(await codes(officer1000)).toEqual(new Set(['1000']));
    expect(await codes(viewer2000)).toEqual(new Set(['2000']));
  });

  it('returns nothing when filtering by a company code without access', async () => {
    const { body } = await officer1000('GET', `/api/data/buildings?companyCodeId=${b2000.companyCodeId}`);
    expect(body).toEqual({ items: [], total: 0 });
  });

  it('hides another company code completely', async () => {
    expect(company(officer1000, '2000')).toBeUndefined();
    for (const path of ['', '/changes']) expect((await officer1000('GET', `/api/data/buildings/${b2000.id}${path}`)).status).toBe(404);
    expect((await officer1000('PATCH', `/api/data/buildings/${b2000.id}`, { version: 1, name: 'X' })).status).toBe(404);
    expect((await officer1000('POST', '/api/data/buildings', { companyCodeId: b2000.companyCodeId, name: 'X' })).status).toBe(403);
  });

  it('stops a viewer from changing what they can see', async () => {
    expect((await viewer2000('GET', `/api/data/buildings/${b2000.id}`)).body.canEdit).toBe(false);
    expect((await viewer2000('PATCH', `/api/data/buildings/${b2000.id}`, { version: 1, name: 'X' })).status).toBe(403);
    expect((await viewer2000('POST', '/api/data/buildings', { companyCodeId: b2000.companyCodeId, name: 'X' })).status).toBe(403);
  });
});

describe('buildings', () => {
  it('sums areas valid today', async () => {
    const { body } = await admin('GET', '/api/data/buildings?search=Calamba');
    // 8 warehouses of 1200, 1350 ... 2250 sqm
    expect(body.items[0]).toMatchObject({ code: 'LAG-01', spaceCount: 8 });
    expect(Number(body.items[0].totalArea)).toBe(13800);
  });

  it('treats search wildcards as plain text', async () => {
    expect((await admin('GET', '/api/data/buildings?search=%25')).body.total).toBe(0);
  });

  it('pages without repeating or losing rows', async () => {
    const pages = await Promise.all([0, 3, 6].map((skip) => admin('GET', `/api/data/buildings?sort=city&top=3&skip=${skip}`)));
    const ids = pages.flatMap((p) => p.body.items.map((b) => b.id));
    expect(new Set(ids).size).toBe(8);
    expect(pages[0].body.total).toBe(8);
  });

  it('numbers new buildings in order, even when created together', async () => {
    const made = await Promise.all(
      Array.from({ length: 5 }, (_, i) => officer1000('POST', '/api/data/buildings', { companyCodeId: b1000.companyCodeId, name: `New ${i}` })),
    );
    expect(made.map((m) => m.status)).toEqual([201, 201, 201, 201, 201]);
    expect(made.map((m) => m.body.code).sort()).toEqual(['B0001', 'B0002', 'B0003', 'B0004', 'B0005']);
    expect(made[0].body.countryCode).toBe('PH');
  });

  it('refuses a code already used, in any letter case', async () => {
    const r = await officer1000('POST', '/api/data/buildings', { companyCodeId: b1000.companyCodeId, name: 'Copy', code: b1000.code.toLowerCase() });
    expect(r).toMatchObject({ status: 409, body: { code: 'duplicate_code', fields: { code: expect.any(String) } } });
  });

  it('refuses blank names and unknown fields', async () => {
    const companyCodeId = b1000.companyCodeId;
    expect((await officer1000('POST', '/api/data/buildings', { companyCodeId, name: '   ' })).body.fields).toHaveProperty('name');
    expect((await officer1000('POST', '/api/data/buildings', { companyCodeId, name: 'A', nmae: 'B' })).status).toBe(400);
    expect((await officer1000('POST', '/api/data/buildings', { companyCodeId, name: 'A', countryCode: 'ZZ' })).body.fields).toHaveProperty('countryCode');
  });

  it('records who changed what', async () => {
    const before = (await officer1000('GET', `/api/data/buildings/${b1000.id}`)).body;
    const r = await officer1000('PATCH', `/api/data/buildings/${b1000.id}`, { version: before.version, name: 'Renamed', city: '' });
    expect(r.body).toMatchObject({ name: 'Renamed', city: null, version: before.version + 1 });
    const { items } = (await officer1000('GET', `/api/data/buildings/${b1000.id}/changes`)).body;
    expect(items[0]).toMatchObject({
      action: 'changed',
      changedBy: 'Sample Data Officer',
      changes: { name: { from: before.name, to: 'Renamed' }, city: { from: before.city, to: null } },
    });
  });

  it('lets only one of two simultaneous edits win', async () => {
    const { version } = (await admin('GET', `/api/data/buildings/${b2000.id}`)).body;
    const results = await Promise.all(['A', 'B'].map((name) => admin('PATCH', `/api/data/buildings/${b2000.id}`, { version, name })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('database guards', () => {
  const failure = (query) => t.db.execute(query).then(() => null, (e) => pgError(e));

  it('refuses overlapping measurements', async () => {
    const e = await failure(sql`insert into space_measurement (space_id, measurement_type_id, value, valid_from)
      select space_id, measurement_type_id, 1, '2025-01-01' from space_measurement limit 1`);
    expect(e.constraint).toBe('space_measurement_no_overlap');
  });

  it('refuses a floor from another building', async () => {
    const e = await failure(sql`update space set floor_id = (select id from floor f where f.building_id <> space.building_id limit 1)
      where id = (select min(id) from space)`);
    expect(e.constraint).toBe('space_floor_fk');
  });

  it('keeps the change log permanent', async () => {
    expect((await failure(sql`delete from change_log`)).message).toMatch(/cannot be changed/);
    expect((await failure(sql`update change_log set action = 'x'`)).message).toMatch(/cannot be changed/);
  });
});
