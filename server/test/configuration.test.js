import { readSheet } from 'read-excel-file/node';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { loadLabels } from '../src/masterdata/labels.js';
import { businessPartner, companyCode } from '../src/db/schema/index.js';
import { DOCUMENTS } from '../src/rules/template.js';
import { startTestApp } from './helpers.js';

const PDF = Buffer.from('%PDF-1.7\nfile');
let t, admin, data, leasing;
beforeAll(async () => {
  t = await startTestApp({ erp: false });
  [admin, data, leasing] = await Promise.all(['admin', 'data', 'leasing'].map((name) => t.signIn(`${name}@example.test`)));
});
afterAll(() => t?.close());

const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};

describe('searching in long lists', () => {
  const partners = (query = '', user = leasing) => ok(user('GET', `/api/options/offers/partnerId?${query}`));

  it('comes in pages with the columns of the dialog', async () => {
    await t.db.insert(businessPartner).values(Array.from({ length: 60 }, (_, i) => ({ code: `MANY${i}`, name: `Many Tenants ${String(i).padStart(2, '0')}`, partnerType: 'organization' })));
    await t.db.execute(sql`insert into partner_company (partner_id, company_code_id) select p.id, c.id from business_partner p, company_code c where p.code like 'MANY%' and c.code = '1000'`);
    const first = await partners('search=many tenants');
    expect(first).toMatchObject({ total: 60, items: { length: 50, 0: { text: expect.stringContaining('Many Tenants 00'), code: 'MANY0', name: 'Many Tenants 00' } } });
    const second = await partners('search=many tenants&skip=50');
    expect(second.items).toHaveLength(10);
    expect(new Set([...first.items, ...second.items].map((i) => i.key)).size).toBe(60);
    expect((await partners('search=100%25')).total).toBe(0);
  });

  it('finds the chosen entry by its id, also when it is blocked by now', async () => {
    const [{ key }] = (await partners('search=many tenants 07')).items;
    await t.db.execute(sql`update business_partner set is_blocked = true where id = ${key}`);
    expect((await partners('search=many tenants 07')).total).toBe(0);
    expect((await partners(`id=${key}`)).items).toMatchObject([{ key, name: 'Many Tenants 07' }]);
  });

  it('follows the rights, and refuses what is no number', async () => {
    expect((await ok(leasing('GET', '/api/options/contracts/paymentTermId?search=net5'))).items).toMatchObject([{ code: 'NET5', netDays: 5 }]);
    for (const query of ['id=x', 'skip=-1', 'skip=1e9']) expect((await leasing('GET', `/api/options/offers/partnerId?${query}`)).status, query).toBe(400);
    expect((await leasing('GET', '/api/options/offers/constructor')).status).toBe(404);
  });
});

describe('document types', () => {
  const upload = (path, type) => data('POST', `/api/documents/${path}?type=${type}&name=a.pdf`, PDF);

  it('are added by an administrator and offered where they are meant to be used', async () => {
    const type = await ok(admin('POST', '/api/data/document-types', { code: 'INSURANCE', name: 'Insurance policy', forBuildings: true, forContracts: true }));
    await ok(admin('POST', `/api/data/document-types/${type.id}/extensions`, { companyCodeIds: (await t.db.select().from(companyCode)).map((c) => c.id) }));
    const building = (await ok(data('GET', '/api/data/buildings'))).items.find((b) => b.canEdit !== false);
    const space = (await ok(data('GET', `/api/data/spaces?buildingId=${building.id}`))).items[0];
    expect((await ok(data('GET', `/api/documents/buildings/${building.id}`))).types).toContainEqual({ key: 'INSURANCE', text: 'Insurance policy' });
    expect((await ok(data('GET', `/api/documents/spaces/${space.id}`))).types.map((x) => x.key)).not.toContain('INSURANCE');
    expect((await upload(`spaces/${space.id}`, 'INSURANCE')).body.fields).toHaveProperty('type');
    expect((await ok(upload(`buildings/${building.id}`, 'INSURANCE'))).items[0]).toMatchObject({ documentType: 'INSURANCE', documentTypeText: 'Insurance policy' });

    // Blocked, it keeps its files but takes no new ones.
    await ok(admin('PATCH', `/api/data/document-types/${type.id}`, { version: type.version, isBlocked: true }));
    expect((await upload(`buildings/${building.id}`, 'INSURANCE')).status).toBe(400);
    expect((await ok(data('GET', `/api/documents/buildings/${building.id}`))).items[0].documentTypeText).toBe('Insurance policy');
    expect((await admin('DELETE', `/api/data/document-types/${type.id}`)).body.code).toBe('not_removable');
  });

  it('keep the signed copy working, and need a place where they are used', async () => {
    const [signed] = (await ok(admin('GET', '/api/data/document-types?search=signed'))).items;
    for (const change of [{ isBlocked: true }, { forContracts: false }, { forBuildings: true }])
      expect((await admin('PATCH', `/api/data/document-types/${signed.id}`, { version: signed.version, ...change })).body.fields, JSON.stringify(change)).toHaveProperty(Object.keys(change)[0]);
    await ok(admin('PATCH', `/api/data/document-types/${signed.id}`, { version: signed.version, name: 'Signed and notarized copy' }));
    expect((await admin('POST', '/api/data/document-types', { code: 'NOWHERE', name: 'Nowhere' })).body.fields).toHaveProperty('forContracts');
    expect((await data('POST', '/api/data/document-types', { code: 'MINE', name: 'Mine', forSpaces: true })).status).toBe(403);
  });
});

describe('template editor', () => {
  it('knows the fields of every document type, each with a name and a group', async () => {
    const { documents } = await ok(admin('GET', '/api/templates/fields'));
    const labels = loadLabels(config.uiDir);
    const missing = [];
    for (const [type, { fields, tables }] of Object.entries(documents)) for (const field of [...fields, ...tables]) {
      const key = `merge_${field}`;
      if (labels.get(key) === key) missing.push(`${type}: ${key}`);
    }
    expect(missing).toEqual([]);
    expect((await data('POST', '/api/templates/preview', { documentType: 'nothing', body: '' })).status).toBe(400);
  });

  it('previews every document with every field filled, and escapes what is typed', async () => {
    const { documents } = await ok(admin('GET', '/api/templates/fields'));
    for (const type of DOCUMENTS) {
      const { fields, tables } = documents[type];
      const body = ['# Title', '<script>alert(1)</script>', ...fields.map((f) => `[${f}={{${f}}}]`), ...tables.map((f) => `\n{{${f}}}\n`)].join('\n');
      const { html, unknown } = await ok(admin('POST', '/api/templates/preview', { documentType: type, body }));
      expect(unknown, type).toEqual([]);
      expect(html).not.toContain('<script>alert');
      // Withholding and notes may be empty in a real document, but an example shows them all.
      expect(html.match(/\[[\w.]+=\]/g), type).toBeNull();
      expect(html).not.toMatch(/undefined|NaN|\{\{/);
    }
    expect((await ok(admin('POST', '/api/templates/preview', { documentType: 'contract', body: '{{partner.nam}}' }))).unknown).toEqual(['{{partner.nam}}']);
  });
});

describe('working without an ERP', () => {
  const resources = async (user = admin) => (await ok(user('GET', '/api/resources'))).resources;
  const posted = async (finance, billedFrom, billedTo) => {
    const companyCodeId = (await t.db.select().from(companyCode)).find((c) => c.code === '1000').id;
    const input = { companyCodeId, billedFrom, billedTo };
    const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', input));
    return ok(finance('POST', '/api/posting-runs', { ...input, expected: { entryCount, totalAmount, fingerprint } }));
  };
  const statuses = async (runId) => (await t.db.execute(sql`select distinct erp_status from journal_entry where run_id = ${runId}`)).rows.map((r) => r.erp_status);

  it('is how a new installation starts: posting works, and nothing about an ERP is shown', async () => {
    expect((await t.db.execute(sql`select erp_enabled from installation_setting`)).rows).toEqual([{ erp_enabled: false }]);
    expect((await admin('GET', '/api/me')).body.hasErp).toBe(false);
    const { exports, journals, partners } = await resources();
    expect(exports).toBeUndefined();
    expect([...journals.columns, ...journals.filters, ...Object.keys(journals.fields)].filter((f) => /^erp/.test(f))).toEqual([]);
    expect(JSON.stringify(partners)).not.toContain('erp');
    const finance = await t.signIn('finance@example.test');
    const companyCodeId = (await t.db.select().from(companyCode)).find((c) => c.code === '1000').id;
    expect((await finance('POST', '/api/exports/preview', { companyCodeId })).body.code).toBe('erp_off');
    expect((await finance('POST', '/api/exports', { companyCodeId })).body.code).toBe('erp_off');
  });

  it('leaves ERP codes and status out of Excel files', async () => {
    for (const name of ['gl-accounts', 'company-codes', 'partner-companies', 'journals', 'cost-centers']) {
      for (const more of ['', '?template=true']) {
        const [head] = await readSheet((await admin('GET', `/api/files/${name}${more}`)).body);
        expect(head.filter((title) => /ERP/.test(title)), name).toEqual([]);
      }
    }
  });

  it('is switched on by an administrator, with the date from which journals go to the ERP', async () => {
    const finance = await t.signIn('finance@example.test');
    const { today } = (await t.db.execute(sql`select current_date::text as today`)).rows[0];
    // The first month with something to post, and the current one.
    const dates = (await t.db.execute(sql`
      select first::date::text as early, (first + interval '1 month' - interval '1 day')::date::text as early_end,
        date_trunc('month', current_date)::date::text as start, (date_trunc('month', current_date) + interval '1 month' - interval '1 day')::date::text as finish
      from (select date_trunc('month', min(c.billing_date)) as first from cash_flow_item c join lease_contract_version v on v.term_set_id = c.term_set_id
          join lease_contract l on l.id = v.contract_id join company_code o on o.id = l.company_code_id
        where c.status = 'planned' and l.status = 'active' and c.net <> 0 and o.code = '1000') as m`)).rows[0];
    expect(dates.early < dates.start).toBe(true);
    const before = await posted(finance, dates.early, dates.early_end);
    expect((await finance('GET', '/api/erp')).status).toBe(403);
    expect((await finance('PATCH', '/api/erp', { version: 1, erpEnabled: true })).status).toBe(403);
    const setting = await ok(admin('GET', '/api/erp'));
    expect(setting).toMatchObject({ erpEnabled: false, erpFrom: null });
    const on = await ok(admin('PATCH', '/api/erp', { version: setting.version, erpEnabled: true, erpFrom: dates.start }));
    expect((await admin('PATCH', '/api/erp', { version: setting.version, erpEnabled: false })).body.code).toBe('changed_elsewhere');
    expect(on.erpEnabled).toBe(true);
    expect(await statuses(before.id)).toEqual(['not_needed']);

    // From now on: what is posted for the new period waits for the ERP, what is posted for an older one does not.
    const now = await posted(finance, dates.start, dates.finish);
    expect(await statuses(now.id)).toEqual(['open']);
    expect((await resources(finance)).exports).toBeTruthy();
    // The ERP never knew the early journals, so their reversal stays here as well.
    const reversed = await ok(finance('POST', `/api/posting-runs/${before.id}/reverse`, { postingDate: today, reason: 'Wrong period' }));
    expect(reversed).toBeTruthy();
    expect((await t.db.execute(sql`select distinct r.erp_status from journal_entry r join journal_entry o on r.reverses_id = o.id where o.run_id = ${before.id}`)).rows).toEqual([{ erp_status: 'not_needed' }]);

    // An earlier start date brings back journals that never left, except those that were reversed.
    const wider = await ok(admin('PATCH', '/api/erp', { version: on.version, erpFrom: null }));
    expect(await statuses(now.id)).toEqual(['open']);
    expect(await statuses(before.id)).toEqual(['not_needed']);

    const [head] = await readSheet((await admin('GET', '/api/files/gl-accounts')).body);
    expect(head.some((title) => /ERP/.test(title))).toBe(true);

    // An export without an answer keeps the switch on.
    const companyCodeId = (await t.db.select().from(companyCode)).find((c) => c.code === '1000').id;
    const batch = await ok(finance('POST', '/api/exports', { companyCodeId }));
    expect((await admin('PATCH', '/api/erp', { version: wider.version, erpEnabled: false })).body.code).toBe('exports_waiting');
    await ok(finance('POST', `/api/exports/${batch.id}/cancel`, {}));
    await ok(admin('PATCH', '/api/erp', { version: wider.version, erpEnabled: false }));
    expect((await ok(admin('GET', '/api/data/company-codes/1/changes'))).items).toBeTruthy();
  });

  it('still sends the reversal of a journal the ERP has, when the start date moves later', async () => {
    const finance = await t.signIn('finance@example.test');
    const companyCodeId = (await t.db.select().from(companyCode)).find((c) => c.code === '1000').id;
    const { day } = (await t.db.execute(sql`select (date_trunc('month', current_date) + interval '1 month')::date::text as day`)).rows[0];
    const set = async (values) => ok(admin('PATCH', '/api/erp', { version: (await ok(admin('GET', '/api/erp'))).version, ...values }));
    await set({ erpEnabled: true, erpFrom: null });
    const { entries: [entry] } = await posted(finance, day, day);
    const batch = await ok(finance('POST', '/api/exports', { companyCodeId }));
    await ok(finance('POST', `/api/exports/${batch.id}/answer`, { accepted: true }));
    const back = await ok(finance('POST', `/api/journals/${entry.id}/reverse`, { postingDate: day, reason: 'Wrong period' }));
    expect(back.erpStatus).toBe('open');
    await set({ erpFrom: '2099-01-01' });
    expect((await ok(finance('GET', `/api/journals/${back.id}`))).erpStatus).toBe('open');
    await set({ erpEnabled: false, erpFrom: null });
  });

  it('closes the interface for programs, but keeps its description', async () => {
    expect((await t.app.inject({ url: '/api/v1/openapi.json' })).statusCode).toBe(200);
    const role = (await ok(admin('GET', '/api/data/roles?search=ERP'))).items[0];
    const client = await ok(admin('POST', '/api/data/api-clients', { name: 'Later', roleId: role.id }));
    const { token } = await ok(admin('POST', `/api/api-clients/${client.id}/token`));
    const { statusCode, body } = await t.app.inject({ url: '/api/v1/exports', headers: { authorization: `Bearer ${token}` } });
    expect([statusCode, JSON.parse(body).code]).toEqual([403, 'erp_off']);
  });
});
