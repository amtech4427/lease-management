import { sql } from 'drizzle-orm';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { report } from '../src/db/schema/index.js';
import { loadLabels } from '../src/masterdata/labels.js';
import { SOURCE_READ } from '../src/reports/access.js';
import { readDefinition } from '../src/reports/definition.js';
import { FUNCTIONS, GRAINS, PERIODS, SOURCES } from '../src/reports/sources.js';
import { startTestApp } from './helpers.js';

let t, admin, finance, manager, viewer, leasing, companies;
beforeAll(async () => {
  t = await startTestApp();
  [admin, finance, manager, viewer, leasing] = await Promise.all(['admin', 'finance', 'manager', 'viewer', 'leasing'].map((name) => t.signIn(`${name}@example.test`)));
  companies = Object.fromEntries((await t.db.execute(sql`select code, id from company_code`)).rows.map((r) => [r.code, Number(r.id)]));
});
afterAll(() => t?.close());

const run = async (definition, user = admin, more = {}) => {
  const { status, body } = await user('POST', '/api/reports/run', { definition, ...more });
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};
const units = (value) => Math.round(Number(value) * 10_000);
const sumOf = (rows, at) => rows.reduce((sum, r) => sum + units(r.cells[at] ?? 0), 0);
const one = async (query) => Object.values((await t.db.execute(query)).rows[0])[0];

describe('running a report', () => {
  it('adds up exactly what the schedule holds, in rows, columns, subtotals and total', async () => {
    const result = await run({
      source: 'payments', rows: [{ field: 'partner' }, { field: 'contract' }], across: { field: 'billingDate', grain: 'year' },
      values: [{ field: 'net' }, { field: 'records' }], filters: [], subtotals: true,
    });
    const expected = await one(sql`select sum(i.net)::text from cash_flow_item i join lease_contract_version v on v.term_set_id = i.term_set_id and v.status = 'active'
      where not exists (select 1 from lease_contract_version l where l.term_set_id = i.replaced_by_id and l.status = 'active')`);
    const totalAt = result.columns.findIndex((c) => c.isTotal && c.field === 'net');
    expect(units(result.total.cells[totalAt])).toBe(units(expected));
    const [detail, subtotal] = ['row', 'subtotal'].map((kind) => result.rows.filter((r) => r.kind === kind));
    expect(detail.length).toBe(result.rowCount);
    for (const rows of [detail, subtotal]) expect(sumOf(rows, totalAt)).toBe(units(expected));
    for (const row of [...result.rows, result.total]) {
      const parts = result.columns.flatMap((c, i) => (c.field === 'net' && !c.isTotal && c.kind === 'value' ? [units(row.cells[i] ?? 0)] : []));
      expect(parts.reduce((a, b) => a + b, 0)).toBe(units(row.cells[totalAt]));
    }
    const years = result.columns.filter((c) => c.field === 'net' && !c.isTotal).map((c) => c.across);
    expect(years).toEqual([...years].sort());
    expect(years[0]).toMatch(/^\d{4}-01-01$/);
    expect(result).toMatchObject({ currencyCode: 'PHP', decimals: 2, isMixed: false });
  });

  it('matches the journals', async () => {
    const result = await run({ source: 'journalLines', rows: [{ field: 'accountType' }, { field: 'account' }], values: [{ field: 'debit' }, { field: 'credit' }, { field: 'balance' }], subtotals: true });
    expect(units(result.total.cells[2])).toBe(units(await one(sql`select sum(debit)::text from journal_line`)));
    expect(result.total.cells[2]).toBe(result.total.cells[3]);
    expect(Number(result.total.cells[4])).toBe(0);
    // Choices keep their own order: assets come first.
    expect(result.rows[0].cells[0]).toBe('asset');
  });

  it('filters by entries, text, dates and moving periods', async () => {
    const base = { source: 'payments', rows: [{ field: 'billingDate' }], values: [{ field: 'records' }] };
    const count = async (filters) => Number((await run({ ...base, filters })).total?.cells[1] ?? 0);
    const all = await count([]);
    const today = await one(sql`select current_date::text`);
    const past = await count([{ field: 'billingDate', op: 'period', period: 'past' }]);
    expect(past).toBeGreaterThan(0);
    expect(past + await count([{ field: 'billingDate', op: 'range', from: today, to: '' }])).toBe(all);
    const month = await run({ ...base, filters: [{ field: 'billingDate', op: 'period', period: 'this_month' }] });
    expect(month.rows.length).toBeGreaterThan(0);
    for (const { cells: [day] } of month.rows) expect(day.slice(0, 7)).toBe(today.slice(0, 7));
    const quarters = await Promise.all(['this_quarter', 'last_quarter'].map((period) => run({ ...base, filters: [{ field: 'billingDate', op: 'period', period }] })));
    expect(quarters.every((q) => q.rows.length <= 3 * 31)).toBe(true);

    const { items } = (await admin('GET', '/api/reports/values?source=payments&field=partner')).body;
    expect(items.length).toBeGreaterThan(1);
    const split = await Promise.all(items.map(({ key }) => count([{ field: 'partner', op: 'in', values: [key] }])));
    expect(split.reduce((a, b) => a + b, 0)).toBe(all);
    const query = '/api/reports/values?source=payments&field=partner';
    expect((await admin('GET', `${query}&keys=${items[1].key}`)).body.items).toEqual([items[1]]);
    expect((await admin('GET', `${query}&search=${encodeURIComponent(items[1].text.slice(-6))}`)).body.items).toContainEqual(items[1]);
    expect((await admin('GET', `${query}&search=${encodeURIComponent("%'; drop table x")}`)).body.items).toEqual([]);
    expect(await count([{ field: 'net', op: 'range', from: '1000000000000' }])).toBe(0);
    expect((await run({ ...base, filters: [{ field: 'net', op: 'range', from: '1000000000000' }] })).total).toBe(null);
  });

  it('never adds up different currencies', async () => {
    const code = await t.db.execute(sql`update term_set set currency_code = 'USD' where id in (
      select v.term_set_id from lease_contract_version v join lease_contract c on c.id = v.contract_id join company_code k on k.id = c.company_code_id where k.code = '2000') returning id`);
    expect(code.rows.length).toBeGreaterThan(0);
    const values = [{ field: 'totalRent' }];
    const mixed = await run({ source: 'contracts', rows: [{ field: 'contractType' }], values });
    expect(mixed).toMatchObject({ isMixed: true, currencyCode: null });
    expect(mixed.total.cells[1]).toBe(null);
    const apart = await run({ source: 'contracts', rows: [{ field: 'currencyCode' }], values });
    expect(apart.rows.map((r) => r.cells[0])).toEqual(['PHP', 'USD']);
    expect(apart.rows.every((r) => Number(r.cells[1]) > 0)).toBe(true);
  });

  it('sorts by a value and lists records without one', async () => {
    const { rows } = await run({ source: 'spaces', rows: [{ field: 'building' }], values: [{ field: 'area' }], sort: { value: 0, descending: true } });
    const areas = rows.map((r) => Number(r.cells[1]));
    expect(areas).toEqual([...areas].sort((a, b) => b - a));
    const list = await run({ source: 'permits', rows: [{ field: 'permitType' }, { field: 'validTo' }], values: [] });
    expect(list.total).toBe(null);
    expect(list.rows.length).toBeGreaterThan(2);
  });

  it('runs with every field, period and function', async () => {
    for (const [source, { fields }] of Object.entries(SOURCES)) {
      const names = Object.keys(fields);
      const groups = names.filter((n) => !['money', 'area', 'int'].includes(fields[n].type));
      for (let i = 0; i < groups.length; i += 8) await run({ source, rows: groups.slice(i, i + 8).map((field) => ({ field })), values: [] });
      const values = names.flatMap((field) => FUNCTIONS[fields[field].type].map((fn) => ({ field, fn })));
      for (let i = 0; i < values.length; i += 8) await run({ source, rows: [], values: values.slice(i, i + 8) });
    }
    for (const period of Object.keys(PERIODS)) await run({ source: 'payments', rows: [{ field: 'dueDate', grain: 'quarter' }], values: [], filters: [{ field: 'dueDate', op: 'period', period }] });
  });
});

describe('layouts', () => {
  const good = { source: 'payments', rows: [{ field: 'partner' }], values: [{ field: 'net', fn: 'sum' }] };
  it('are refused when they make no sense', async () => {
    const bad = [
      {}, { source: 'constructor' }, { source: 'app_user' }, { ...good, rows: [{ field: 'toString' }] }, { ...good, rows: [{ field: 'net' }] }, { ...good, rows: [{ field: 'partner' }, { field: 'partner' }] },
      { ...good, rows: [{ field: 'dueDate', grain: "day'); drop table x --" }] }, { ...good, values: [{ field: 'net', fn: 'pg_sleep' }] }, { ...good, values: [{ field: 'partner', fn: 'sum' }] },
      { ...good, values: [{ field: 'net' }, { field: 'net', fn: 'sum' }] }, { source: 'payments', rows: [], values: [] }, { ...good, values: [], across: { field: 'contract' } },
      { ...good, filters: [{ field: 'dueDate', op: 'range', from: '2026-02-31' }] }, { ...good, filters: [{ field: 'dueDate', op: 'range', from: '2026-02-01', to: '2026-01-01' }] },
      { ...good, filters: [{ field: 'partner', op: 'in', values: ['x'] }] }, { ...good, filters: [{ field: 'dueDate', op: 'period', period: 'valueOf' }] }, { ...good, filters: [{ field: 'net', op: 'in', values: ['1'] }] },
      { ...good, sort: { value: 3 } }, { ...good, rows: 'partner' }, { ...good, rows: Array(9).fill({ field: 'partner' }) },
    ];
    for (const definition of bad) expect((await admin('POST', '/api/reports/run', { definition })).status, JSON.stringify(definition)).toBe(400);
    expect((await admin('POST', '/api/reports/run', { definition: { ...good, across: { field: 'dueDate', grain: 'day' } } })).body.message).toContain('columns');
  });

  it('of the reports that come with the application all work', async () => {
    const reports = await t.db.select().from(report);
    expect(reports.length).toBe(7);
    for (const { name, source, definition } of reports) {
      expect(readDefinition(definition), name).toEqual(definition);
      expect(definition.source).toBe(source);
      expect((await run(definition)).rows.length, name).toBeGreaterThan(name === 'Area by building' ? 3 : 0);
    }
  });
});

describe('access', () => {
  const definition = { source: 'contracts', rows: [{ field: 'companyCode' }], values: [{ field: 'records' }] };
  it('shows everyone only their company codes', async () => {
    const codes = async (user, more) => (await run(definition, user, more)).rows.map((r) => r.cells[0].slice(0, 4));
    expect(await codes(admin)).toEqual(['1000', '2000']);
    expect(await codes(viewer)).toEqual(['2000']);
    expect(await codes(viewer, { companyCodeIds: [companies['1000']] })).toEqual([]);
    expect(await codes(admin, { companyCodeIds: [companies['1000']] })).toEqual(['1000']);
    const names = (await viewer('GET', '/api/reports/values?source=contracts&field=companyCode')).body.items;
    expect(names.map((i) => i.text.slice(0, 4))).toEqual(['2000']);
  });

  it('lets everyone build reports, private until shared, and managers change those of others', async () => {
    const input = { name: 'My report', definition };
    const { body: own } = await viewer('POST', '/api/reports', { ...input, isShared: true });
    expect(own).toMatchObject({ isOwn: true, isShared: true, canEdit: true });
    const renamed = await viewer('PATCH', `/api/reports/${own.id}`, { ...input, name: 'Renamed', isShared: false, version: own.version });
    expect(renamed.body).toMatchObject({ name: 'Renamed', isShared: false });
    expect((await viewer('DELETE', `/api/reports/${own.id}`)).status).toBe(200);
    // The reports that come with the application are for managers of reports to change; anyone may save a copy.
    const [standard] = await t.db.select().from(report).limit(1);
    expect((await leasing('GET', `/api/reports/${standard.id}`)).body.canEdit).toBe(false);
    expect((await leasing('PATCH', `/api/reports/${standard.id}`, { ...input, isShared: true, version: standard.version })).status).toBe(403);
    expect((await leasing('POST', '/api/reports', { ...input, name: 'My copy' })).status).toBe(201);
    const { status, body: mine } = await finance('POST', '/api/reports', input);
    expect(status).toBe(201);
    expect(mine).toMatchObject({ isShared: false, isOwn: true, canEdit: true });
    const inList = async (user) => (await user('GET', '/api/data/reports?top=100')).body.items.some((i) => i.id === mine.id);
    expect(await Promise.all([finance, manager, viewer].map(inList))).toEqual([true, false, false]);
    expect((await manager('GET', `/api/reports/${mine.id}`)).status).toBe(404);
    expect((await manager('GET', `/api/data/reports/${mine.id}/changes`)).status).toBe(404);

    const shared = await finance('PATCH', `/api/reports/${mine.id}`, { ...input, isShared: true, version: mine.version });
    expect(shared.status).toBe(200);
    expect(await Promise.all([finance, manager, viewer].map(inList))).toEqual([true, true, true]);
    expect((await viewer('GET', `/api/reports/${mine.id}`)).body).toMatchObject({ canEdit: false, ownerName: expect.any(String) });
    expect((await viewer('PATCH', `/api/reports/${mine.id}`, { ...input, version: 2 })).status).toBe(403);
    expect((await viewer('DELETE', `/api/reports/${mine.id}`)).status).toBe(403);
    expect((await manager('PATCH', `/api/reports/${mine.id}`, { ...input, isShared: true, version: 1 })).body.code).toBe('changed_elsewhere');
    expect((await manager('PATCH', `/api/reports/${mine.id}`, { ...input, isShared: false, version: 2 })).body.code).toBe('not_owner');
    expect((await manager('POST', '/api/reports', { ...input, isShared: true })).body.fields).toHaveProperty('name');
    expect((await finance('GET', `/api/data/reports/${mine.id}/changes`)).body.items.map((c) => c.action)).toEqual(['changed', 'created']);
    expect((await manager('DELETE', `/api/reports/${mine.id}`)).status).toBe(200);
    expect(await inList(finance)).toBe(false);
  });

  it('needs the permission for what the report is about', async () => {
    await t.db.execute(sql`delete from role_permission where permission = 'posting.read' and role_id = (select id from role where code = 'VIEWER')`);
    const { items } = (await viewer('GET', '/api/data/reports?top=100')).body;
    expect(items.map((i) => i.reportSource)).not.toContain('journalLines');
    expect(Object.keys((await viewer('GET', '/api/reports/sources')).body.sources)).not.toContain('journalLines');
    expect((await viewer('POST', '/api/reports/run', { definition: { source: 'journalLines', rows: [{ field: 'account' }], values: [] } })).status).toBe(403);
  });
});

it('gives the same figures as an Excel file', async () => {
  const definition = { source: 'payments', rows: [{ field: 'conditionKind' }, { field: 'dueDate', grain: 'year' }], values: [{ field: 'net' }, { field: 'net', fn: 'avg' }], subtotals: true };
  const result = await run(definition, finance);
  const { status, body } = await finance('POST', '/api/reports/file', { name: 'Rent: by/kind', definition });
  expect(status).toBe(200);
  const [head, ...rows] = await readSheet(body);
  expect(head).toEqual(['Purpose', 'Due', 'Net', 'Net (Average)']);
  expect(rows.length).toBe(result.rows.length + 1);
  expect(units(rows.at(-1)[2])).toBe(units(result.total.cells[2]));
  expect(rows.at(-1)[0]).toBe('Total');
  const pivot = await finance('POST', '/api/reports/file', { name: 'x', definition: { ...definition, subtotals: false, rows: [{ field: 'conditionKind' }], across: { field: 'dueDate', grain: 'quarter' }, values: [{ field: 'net' }] } });
  const heads = (await readSheet(pivot.body))[0];
  expect(heads[1]).toMatch(/^Q[1-4] \d{4} · Net$/);
  expect(heads.at(-1)).toBe('Total · Net');
});

it('has a text for everything the report builder shows', () => {
  const labels = loadLabels(config.uiDir);
  const missing = [];
  const need = (key) => { if (labels.get(key) === key) missing.push(key); };
  expect(Object.keys(SOURCES)).toEqual(Object.keys(SOURCE_READ));
  for (const [name, { fields }] of Object.entries(SOURCES)) {
    need(`source_${name}`);
    for (const [field, { values }] of Object.entries(fields)) {
      if (labels.report(field) === `field_${field}`) missing.push(`report_${field}`);
      for (const v of values ?? []) need(`enum_${field}_${v}`);
    }
  }
  for (const fn of new Set(Object.values(FUNCTIONS).flat())) need(`fn_${fn}`);
  for (const grain of GRAINS) need(`grain_${grain}`);
  for (const period of Object.keys(PERIODS)) need(`period_${period}`);
  expect(missing).toEqual([]);
});
