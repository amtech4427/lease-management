import { eq } from 'drizzle-orm';
import readExcel from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partnerCompany } from '../src/db/schema/index.js';
import { startTestApp } from './helpers.js';

let t, admin, multi, one, ids;
const ok = async (request) => { const { status, body } = await request; expect(status, JSON.stringify(body)?.slice(0, 300)).toBeLessThan(300); return body; };
const query = (...codes) => `companyCodeIds=${codes.map((c) => ids[c]).join(',')}`;
const all = async (user, name, more = '') => (await ok(user('GET', `/api/data/${name}?top=200${more && `&${more}`}`))).items;
const used = (rows) => [...new Set(rows.map((r) => r.companyCode))].sort();

beforeAll(async () => {
  t = await startTestApp({ userSets: true });
  [admin, multi, one] = await Promise.all(['admin@example.test', 'manager.multi@example.test', 'manager.1000@example.test'].map((e) => t.signIn(e)));
  ids = Object.fromEntries((await all(admin, 'company-codes')).map((c) => [c.code, c.id]));
});
afterAll(() => t?.close());

describe('several company codes at once', () => {
  it('narrow lists of records that belong to a company code', async () => {
    const buildings = await all(admin, 'buildings');
    expect(used(buildings)).toEqual(['1000', '2000', '3000']);
    expect(used(await all(admin, 'buildings', query('1000', '3000')))).toEqual(['1000', '3000']);
    expect((await all(admin, 'buildings', query('1000', '2000', '3000'))).length).toBe(buildings.length);
    // Spaces have no company code of their own.
    const own = new Set(buildings.filter((b) => b.companyCode === '3000').map((b) => b.id));
    const spaces = await all(admin, 'spaces', query('3000'));
    expect(spaces.length).toBeGreaterThan(0);
    expect(spaces.every((s) => own.has(s.buildingId))).toBe(true);
  });

  it('find extended records in any of them, once', async () => {
    const term = await ok(admin('POST', '/api/data/payment-terms', { code: 'NET77', name: 'Net 77', netDays: 77 }));
    const found = async (user, more) => (await all(user, 'payment-terms', more)).filter((r) => r.id === term.id).length;
    expect(await found(admin, query('1000', '2000', '3000'))).toBe(0);
    expect(await found(admin, '')).toBe(1);
    await ok(admin('POST', `/api/data/payment-terms/${term.id}/extensions`, { companyCodeIds: [ids['1000'], ids['3000']] }));
    expect(await found(admin, query('1000', '3000'))).toBe(1);
    expect(await found(admin, query('2000', '3000'))).toBe(1);
    expect(await found(admin, query('2000'))).toBe(0);
    // Someone without 3000 is not told that the record is used there.
    expect(await found(multi, query('2000', '3000'))).toBe(0);
  });

  it('show partners without a company code only when nothing is chosen', async () => {
    const partner = await ok(admin('POST', '/api/data/partners', { name: 'Nowhere yet', partnerType: 'organization', extendTo: ids['1000'] }));
    await t.db.delete(partnerCompany).where(eq(partnerCompany.partnerId, partner.id));
    const has = async (more) => (await all(admin, 'partners', more)).some((p) => p.id === partner.id);
    expect(await has('')).toBe(true);
    expect(await has(query('1000', '2000', '3000'))).toBe(false);
  });

  it('give nothing, and say nothing, for a company code without a right', async () => {
    expect(used(await all(multi, 'buildings', query('1000', '3000')))).toEqual(['1000']);
    expect(await all(one, 'buildings', query('2000', '3000'))).toEqual([]);
    expect(await all(one, 'buildings', 'companyCodeIds=999999')).toEqual([]);
    for (const path of ['/api/occupancy', '/api/vacancy']) {
      const answer = await ok(one('GET', `${path}?${query('2000', '3000')}`));
      expect(answer.buildings ?? answer.items).toEqual([]);
    }
  });

  it('work for occupancy, vacancy and their files', async () => {
    expect(used((await ok(admin('GET', `/api/occupancy?${query('1000', '3000')}`))).buildings)).toEqual(['1000', '3000']);
    expect(used((await ok(admin('GET', `/api/vacancy?${query('2000', '3000')}`))).items)).toEqual(['2000', '3000']);
    const [{ data }] = await readExcel(await ok(admin('GET', `/api/occupancy/file?vacantOnly=true&${query('2000', '3000')}`)));
    expect([...new Set(data.slice(1).map((r) => String(r[0])))].sort()).toEqual(['2000', '3000']);
    const [list] = await readExcel(await ok(admin('GET', `/api/files/buildings?${query('3000')}`)));
    expect(list.data.length - 1).toBe((await all(admin, 'buildings', query('3000'))).length);
  });

  it('work for reports, their files and the suggestions of their filters', async () => {
    const definition = { source: 'spaces', rows: [{ field: 'companyCode' }], across: null, values: [{ field: 'records', fn: 'count' }], filters: [], subtotals: false, sort: null };
    const run = async (user, more) => (await ok(user('POST', '/api/reports/run', { definition, ...more }))).rows.map((r) => String(r.cells[0]).slice(0, 4)).sort();
    expect(await run(admin, {})).toEqual(['1000', '2000', '3000']);
    expect(await run(admin, { companyCodeIds: [ids['1000'], ids['3000']] })).toEqual(['1000', '3000']);
    expect(await run(multi, { companyCodeIds: [ids['2000'], ids['3000']] })).toEqual(['2000']);
    const values = async (more) => (await ok(admin('GET', `/api/reports/values?source=spaces&field=companyCode&${more}`))).items.length;
    expect(await values(query('1000', '3000'))).toBe(2);
    const [{ data }] = await readExcel(await ok(admin('POST', '/api/reports/file', { name: 'Spaces', definition, companyCodeIds: [ids['2000']] })));
    expect(data.flat().some((v) => String(v).startsWith('2000'))).toBe(true);
    expect(data.flat().some((v) => String(v).startsWith('1000'))).toBe(false);
  });

  it('narrow what the filters of a list offer', async () => {
    const offered = async (path, more) => (await ok(admin('GET', `/api/options/${path}?includeBlocked=true&${more}`))).items.map((i) => i.key).sort((a, b) => a - b);
    const idsOf = (rows) => rows.map((r) => r.id).sort((a, b) => a - b);
    expect(await offered('spaces/buildingId', query('2000'))).toEqual(idsOf(await all(admin, 'buildings', query('2000'))));
    expect(await offered('offers/partnerId', query('3000'))).toEqual(idsOf(await all(admin, 'partners', query('3000'))).slice(0, 50));
    expect((await multi('GET', `/api/options/spaces/buildingId?${query('3000')}`)).body.items).toEqual([]);
  });

  it('take up to 500, and refuse anything else', async () => {
    const many = (n) => `companyCodeIds=${Array.from({ length: n }, (_, i) => 100_000_000 + i).join(',')}`;
    for (const path of ['/api/data/buildings', '/api/occupancy', '/api/files/buildings', '/api/options/spaces/buildingId', '/api/reports/values']) {
      const more = path.endsWith('values') ? 'source=spaces&field=companyCode&' : '';
      expect((await admin('GET', `${path}?${more}${many(500)}`)).status, path).toBe(200);
      for (const wrong of [many(501), 'companyCodeIds=', 'companyCodeIds=1,', 'companyCodeIds=abc']) expect((await admin('GET', `${path}?${more}${wrong}`)).status, `${path} ${wrong.slice(0, 30)}`).toBe(400);
    }
  });
});

describe('Home, bell, reminders and approvals', () => {
  it('count all company codes of the person and take none', async () => {
    for (const path of ['home', 'action-items', 'reminders', 'approvals']) {
      expect((await multi('GET', `/api/${path}`)).status).toBe(200);
      expect((await multi('GET', `/api/${path}?companyCodeId=${ids['1000']}`)).status, path).toBe(400);
    }
    const { occupancy } = await ok(multi('GET', '/api/home'));
    expect(used(occupancy.buildings).every((c) => c !== '3000')).toBe(true);
  });
});
