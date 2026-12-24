import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repack } from '../src/masterdata/excel.js';
import { RESOURCES } from '../src/masterdata/resources.js';
import { startTestApp } from './helpers.js';

let t, admin, data1000, viewer2000;
beforeAll(async () => {
  t = await startTestApp();
  [admin, data1000, viewer2000] = await Promise.all(['admin@example.test', 'data@example.test', 'viewer@example.test'].map((e) => t.signIn(e)));
});
afterAll(() => t?.close());

const file = (rows) => writeExcelFile(rows.map((row) => row.map((value) => (value === null ? null : { value, type: value.constructor, ...(value instanceof Date ? { format: 'yyyy-mm-dd' } : {}) })))).toBuffer();
const upload = async (user, name, rows, check = false) => (await user('POST', `/api/files/${name}?check=${check}`, Buffer.isBuffer(rows) ? rows : await file(rows))).body;
const total = async (user, name, query = '') => (await user('GET', `/api/data/${name}?${query}`)).body.total;

describe('Excel files', () => {
  it('uploads its own download without changing anything, for every list', async () => {
    for (const name of Object.keys(RESOURCES).filter((n) => RESOURCES[n].upload)) {
      const { status, body } = await admin('GET', `/api/files/${name}`);
      expect(status, name).toBe(200);
      const result = await upload(admin, name, body);
      expect(result, name).toMatchObject({ errorCount: 0, created: 0, changed: 0, saved: true });
      expect(result.unchanged, name).toBeGreaterThan(0);
    }
    // Thousands of small queries, each a round trip from the test computer to the database container.
  }, 30_000);

  it('refuses files that unpack to far more than they say, whatever sizes they state', async () => {
    const content = await file([['Code', 'Name'], ...Array.from({ length: 2000 }, () => ['AAAA', 'Always the same name'])]);
    expect(repack(content, 10_000_000).length).toBeGreaterThan(100_000);
    expect(() => repack(content, 50_000)).toThrow();
    // Sizes stated in the index are not believed.
    const lying = Buffer.from(content);
    for (let at = lying.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0; at = lying.indexOf('PK\x01\x02', at + 4, 'latin1')) lying.writeUInt32LE(10, at + 24);
    expect(() => repack(lying, 50_000)).toThrow();
    expect(repack(Buffer.from('no zip'))).toBe(null);
    expect((await admin('POST', '/api/files/partners', Buffer.from('PK no zip'))).status).toBe(400);
  });

  it('downloads only what the user may see and filtered', async () => {
    const rows = await readSheet((await viewer2000('GET', '/api/files/buildings?search=Clark')).body);
    expect(rows).toHaveLength(2);
    expect(rows[1].slice(0, 3)).toEqual(['2000', 'PMP-01', 'Clark Distribution Center']);
    expect((await viewer2000('GET', '/api/files/users')).status).toBe(403);
    expect((await admin('GET', '/api/files/users')).status).toBe(200);
  });

  it('checks without saving, then saves the same result', async () => {
    const rows = [
      ['Company code', 'Code', 'Name', 'City', 'Year built'],
      ['1000', 'mkt-01', 'Salcedo Renamed', 'Makati', 2014],
      [1000, null, 'Numbered building', 'Pasig', 2020],
    ];
    const before = await total(data1000, 'buildings');
    expect(await upload(data1000, 'buildings', rows, true)).toMatchObject({ created: 1, changed: 1, errorCount: 0, saved: false });
    expect(await total(data1000, 'buildings')).toBe(before);
    expect(await total(data1000, 'buildings', 'search=Renamed')).toBe(0);
    expect(await upload(data1000, 'buildings', rows)).toMatchObject({ created: 1, changed: 1, saved: true });
    const [renamed] = (await data1000('GET', '/api/data/buildings?search=Renamed')).body.items;
    // Columns that were not in the file stay as they were.
    expect(renamed).toMatchObject({ code: 'MKT-01', postalCode: '1227' });
  });

  it('saves nothing when any row is wrong, and names each problem', async () => {
    const before = await total(data1000, 'spaces');
    const result = await upload(data1000, 'spaces', [
      ['Company code', 'Building', 'Code', 'Name', 'Floor', 'Space type'],
      ['1000', 'MKT-01', '901', 'Good', 'F1', 'OFFICE'],
      ['1000', 'MKT-01', '902', null, 'F1', 'OFFICE'],
      ['1000', 'MKT-01', '903', 'Bad floor', 'F99', 'OFFICE'],
      ['2000', 'LAG-01', '904', 'Not mine', 'F1', 'OFFICE'],
      ['1000', 'MKT-01', '901', 'Twice', 'F1', 'OFFICE'],
    ]);
    expect(result).toMatchObject({ saved: false, created: 1, errorCount: 4 });
    expect(result.errors.map((e) => [e.row, e.column])).toEqual([[3, 'Name'], [4, 'Floor'], [5, 'Building'], [6, null]]);
    expect(await total(data1000, 'spaces')).toBe(before);
  });

  it('reads codes, choices, decimals and dates as people see them', async () => {
    const result = await upload(data1000, 'space-rates', [
      ['Company code', 'Building', 'Space', 'Rent basis', 'Amount per month', 'Valid from'],
      ['1000', 'MKT-01', '101', 'Fixed amount', 98765.1, new Date('2028-01-01')],
    ]);
    expect(result).toMatchObject({ created: 1, saved: true });
    const { items } = (await data1000('GET', '/api/data/space-rates?basis=fixed')).body;
    expect(items).toMatchObject([{ amount: '98765.1000', validFrom: '2028-01-01' }]);
  });

  it('refuses viewers, wrong files and wrong headings', async () => {
    const rows = [['Company code', 'Code', 'Name'], ['2000', 'X', 'X']];
    expect((await viewer2000('POST', '/api/files/buildings', await file(rows))).status).toBe(403);
    expect((await admin('POST', '/api/files/users', await file(rows))).status).toBe(400);
    expect((await upload(admin, 'buildings', Buffer.from('not a file'))).message).toMatch(/could not be read/);
    expect((await upload(admin, 'buildings', [['Company code', 'Code', 'Nmae'], ['1000', 'A', 'B']])).message).toMatch(/Nmae/);
    expect((await upload(admin, 'buildings', [['Name'], ['B']])).message).toMatch(/Company code, Code/);
  });

  it('goes by what is in a file, not by the size it states', async () => {
    const real = await file([['Company code', 'Code', 'Name'], ['1000', 'A', 'B']]);
    const at = real.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    real.writeUInt32LE(900_000_000, at + 24);
    // What it states does not matter, only what is in it.
    expect((await upload(admin, 'buildings', real, true)).errorCount).toBeDefined();
  });

  it('gives a template with instructions', async () => {
    const { body } = await data1000('GET', '/api/files/spaces?template=true');
    expect(await readSheet(body)).toEqual([['Company code', 'Building', 'Code', 'Name', 'Floor', 'Space type', 'Blocked']]);
    expect(JSON.stringify(await readSheet(body, 2))).toContain('Company code + Building + Code');
  });

  it('handles a full-size upload in reasonable time', async () => {
    const rows = [['Code', 'Name', 'Partner type'], ...Array.from({ length: 2000 }, (_, i) => [null, `Bulk ${i}`, 'Person'])];
    const started = Date.now();
    expect(await upload(data1000, 'partners', rows, true)).toMatchObject({ created: 2000, errorCount: 0 });
    console.log(`2,000 rows checked in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  }, 60_000);
});
