import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessPartner, companyCode, partnerCompany } from '../src/db/schema/index.js';
import { offerChoices, PASSWORD, startTestApp } from './helpers.js';

let t, admin, data, leasing, finance, dataMulti, dataAll, c1, c2, c3;
const ok = async (reply) => { const { status, body } = await reply; expect(status, JSON.stringify(body)).toBeLessThan(300); return body; };
const items = async (send, path) => (await ok(send('GET', path))).items;
const code = (extra) => `T${Math.random().toString(36).slice(2, 10).toUpperCase()}${extra ?? ''}`;
const extend = (resource, id, ...companyCodeIds) => ok(admin('POST', `/api/data/${resource}/${id}/extensions`, { companyCodeIds }));
const withdraw = (resource, id, company) => admin('DELETE', `/api/data/${resource}/${id}/extensions/${company}`);
const newPartner = (send, more = {}) => send('POST', '/api/data/partners', { name: `Tenant ${code()}`, partnerType: 'organization', ...more });
const term = (more = {}) => ok(admin('POST', '/api/data/payment-terms', { code: code(), name: 'Own term', netDays: 7, ...more }));
const seen = async (send, resource, id) => (await send('GET', `/api/data/${resource}/${id}`)).status;

/** A person with one role of their own, for all company codes or for one. */
async function person(permissions, companyCodeId = null) {
  const role = await ok(admin('POST', '/api/roles', {
    code: code(), name: 'Test role', permissions, objects: { company_code: companyCodeId ? [companyCodeId] : '*', building: '*', space: '*', contract_type: '*', permit_type: '*' },
  }));
  const email = `${code().toLowerCase()}@example.test`;
  const user = await ok(admin('POST', '/api/data/users', { email, displayName: 'Test person', password: PASSWORD }));
  await ok(admin('POST', '/api/data/user-roles', { userId: user.id, roleId: role.id }));
  await t.db.execute(sql`update app_user set must_change_password = false where id = ${user.id}`);
  return t.signIn(email);
}

async function program({ companyCodeId = null, extendsNew = false, role = 'ERP' } = {}) {
  const roles = await items(admin, '/api/data/roles?top=200');
  const client = await ok(admin('POST', '/api/data/api-clients', { name: code(), roleId: roles.find((r) => r.code === role).id, companyCodeId, extendsNew }));
  const { token } = await ok(admin('POST', `/api/api-clients/${client.id}/token`, {}));
  return async (method, path, payload) => {
    const r = await t.app.inject({ method, url: `/api/v1${path}`, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: r.statusCode, body: r.json() };
  };
}
const put = async (send, name, item) => (await ok(send('PUT', `/master-data/${name}`, { items: [item] }))).results[0];

beforeAll(async () => {
  t = await startTestApp({ userSets: true });
  [admin, data, leasing, finance, dataMulti, dataAll] = await Promise.all(['admin', 'data.1000', 'leasing.1000', 'finance.1000', 'data.multi', 'data.all'].map((name) => t.signIn(`${name}@example.test`)));
  [c1, c2, c3] = ['1000', '2000', '3000'].map((wanted) => admin.me.companyCodes.find((c) => c.code === wanted).id);
}, 120_000);
afterAll(() => t?.close());

describe('records of the client', () => {
  it('are kept by client administrators, and seen where they are extended to', async () => {
    const made = await term();
    expect(await seen(finance, 'payment-terms', made.id)).toBe(404);
    expect((await finance('POST', '/api/data/payment-terms', { code: code(), name: 'Mine', netDays: 1 })).status).toBe(403);
    await extend('payment-terms', made.id, c1);
    const own = await ok(finance('GET', `/api/data/payment-terms/${made.id}`));
    expect(own).toMatchObject({ canEdit: false, canDelete: false });
    expect((await finance('PATCH', `/api/data/payment-terms/${made.id}`, { version: own.version, name: 'Mine' })).status).toBe(403);
    expect((await finance('POST', `/api/data/payment-terms/${made.id}/extensions`, { companyCodeIds: [c1] })).status).toBe(403);
    expect((await finance('DELETE', `/api/data/payment-terms/${made.id}/extensions/${c1}`)).status).toBe(403);
    expect(await ok(finance('GET', `/api/data/payment-terms/${made.id}/extensions`))).toMatchObject({ items: [{ code: '1000' }], canExtend: false });
    expect((await items(admin, '/api/data/payment-terms?notExtended=true')).map((x) => x.id)).not.toContain(made.id);
    expect((await items(admin, `/api/data/payment-terms?companyCodeId=${c2}&top=200`)).map((x) => x.id)).not.toContain(made.id);
    expect((await items(admin, `/api/data/payment-terms?companyCodeId=${c1}&top=200`)).map((x) => x.id)).toContain(made.id);
  });

  it('are logged when extended or withdrawn, and extending twice changes nothing', async () => {
    const made = await term();
    expect(await extend('payment-terms', made.id, c1, c2)).toEqual({ added: 2 });
    expect(await extend('payment-terms', made.id, c1)).toEqual({ added: 0 });
    await ok(withdraw('payment-terms', made.id, c2));
    expect((await withdraw('payment-terms', made.id, c2)).status).toBe(404);
    const log = (await t.db.execute(sql`select action, company_code_id from change_log where entity_type = 'payment_term' and entity_id = ${made.id} order by id`)).rows;
    expect(log.map((l) => l.action)).toEqual(['created', 'extended', 'extended', 'withdrawn']);
    expect(Number(log[3].company_code_id)).toBe(c2);
  });

  it('can be extended several at a time, but only records that exist and have extensions', async () => {
    const made = [await term(), await term()];
    expect(await ok(admin('POST', '/api/data/payment-terms/extensions', { ids: made.map((m) => m.id), companyCodeIds: [c1, c2] }))).toEqual({ added: 4 });
    expect((await admin('POST', '/api/data/payment-terms/extensions', { ids: [made[0].id, 999999], companyCodeIds: [c1] })).status).toBe(404);
    expect((await admin('POST', '/api/data/payment-terms/extensions', { ids: [], companyCodeIds: [c1] })).status).toBe(400);
    expect((await admin('POST', `/api/data/payment-terms/${made[0].id}/extensions`, { companyCodeIds: [999999] })).status).toBe(404);
    expect((await admin('POST', '/api/data/buildings/1/extensions', { companyCodeIds: [c1] })).status).toBe(404);
  });

  it('that every company code needs cannot be withdrawn', async () => {
    const [signed] = await items(admin, '/api/data/document-types?search=signed');
    const [leasable] = (await items(admin, '/api/data/measurement-types')).filter((m) => m.isLeasable);
    for (const [name, { id }] of [['document-types', signed], ['measurement-types', leasable]]) {
      expect((await withdraw(name, id, c1)).body.code).toBe('always_extended');
      expect((await ok(admin('GET', `/api/data/${name}/${id}/extensions`))).isAlways).toBe(true);
    }
  });

  it('take their parts with them: tax rates are seen where the tax code is', async () => {
    const tax = await ok(admin('POST', '/api/data/tax-codes', { code: code(), name: 'Own tax', countryCode: 'PH', kind: 'output' }));
    const rate = await ok(admin('POST', '/api/data/tax-rates', { taxCodeId: tax.id, rate: '7', validFrom: '2026-01-01' }));
    expect(await seen(finance, 'tax-rates', rate.id)).toBe(404);
    await extend('tax-codes', tax.id, c1);
    expect(await seen(finance, 'tax-rates', rate.id)).toBe(200);
  });
});

describe('choosing', () => {
  const partnerRow = (partnerId) => t.db.select().from(partnerCompany).where(eq(partnerCompany.partnerId, partnerId)).then((r) => r[0]);

  it('offers only what is extended to the company code of the record, and keeps what was chosen before', async () => {
    const made = await term();
    await extend('payment-terms', made.id, c2);
    const partner = await ok(newPartner(finance));
    const row = await partnerRow(partner.id);
    const settings = `/api/data/partner-companies/${row.id}`;
    const options = async (company) => (await items(finance, `/api/options/partner-companies/paymentTermId?companyCodeId=${company}`)).map((o) => o.key);
    expect(await options(c1)).not.toContain(made.id);
    expect((await finance('PATCH', settings, { version: 1, paymentTermId: made.id })).body.fields).toHaveProperty('paymentTermId');
    await extend('payment-terms', made.id, c1);
    expect(await options(c1)).toContain(made.id);
    const saved = await ok(finance('PATCH', settings, { version: 1, paymentTermId: made.id }));
    await ok(withdraw('payment-terms', made.id, c1));
    await ok(finance('PATCH', settings, { version: saved.version, paymentTermId: made.id, erpCustomerNo: 'C1' }));
  });

  it('works without the right to open the list itself', async () => {
    const officer = await person(['company.read', 'partner.read', 'partner.write', 'offer.read', 'offer.write', 'building.read', 'rent.read', 'deposit.read', 'rate.read'], c1);
    expect((await officer('GET', '/api/data/payment-terms')).status).toBe(403);
    expect((await items(officer, `/api/options/offers/paymentTermId?companyCodeId=${c1}`)).length).toBeGreaterThan(2);
  });

  it('is refused for a company code the person may not write in', async () => {
    expect((await finance('GET', `/api/options/partner-companies/paymentTermId?companyCodeId=${c2}`)).body.items).toEqual([]);
    expect((await items(leasing, `/api/options/offers/partnerId?companyCodeId=${c2}`))).toEqual([]);
  });

  it('waits when the entry is being withdrawn at the same moment', async () => {
    const made = await term();
    await extend('payment-terms', made.id, c1);
    const partner = await ok(newPartner(finance));
    const row = await partnerRow(partner.id);
    let saving;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from master_extension where payment_term_id = ${made.id} for update`);
      saving = finance('PATCH', `/api/data/partner-companies/${row.id}`, { version: 1, paymentTermId: made.id });
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      await tx.execute(sql`delete from master_extension where payment_term_id = ${made.id}`);
    });
    const { status, body } = await saving;
    expect([status, Object.keys(body.fields ?? {})]).toEqual([400, ['paymentTermId']]);
  });
});

describe('offers', () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const input = (choices, partnerId, more = {}) => {
    const rent = choices.conditionTypes.find((c) => c.text === 'Rent');
    return {
      companyCodeId: c1, partnerId, contractTypeId: choices.contractTypes[0].key, validUntil: day(30),
      terms: { startDate: '2031-01-01', endDate: '2031-12-31', paymentTermId: null, spaces: [], conditions: [{ conditionTypeId: rent.key, calculation: 'fixed', amount: '1000', frequency: 'monthly' }], ...more },
    };
  };

  it('take only partners and terms of their company code', async () => {
    const choices = await offerChoices(leasing, c1);
    const own = await ok(newPartner(leasing));
    const foreign = await ok(newPartner(admin, { extendTo: c2 }));
    expect(choices.partners.map((p) => p.key)).not.toContain(foreign.id);
    // The number of a partner elsewhere tells nothing about them.
    expect((await ok(leasing('GET', `/api/offers/choices?companyCodeId=${c1}&partnerId=${foreign.id}`))).tenant ?? null).toBeNull();
    expect((await leasing('POST', '/api/offers', input(choices, foreign.id))).body.fields).toHaveProperty('partnerId');
    const other = await term();
    expect((await leasing('POST', '/api/offers', input(choices, own.id, { paymentTermId: other.id }))).body.fields).toEqual({ 'paymentTermId': expect.any(String) });
    await extend('payment-terms', other.id, c1);
    const offer = await ok(leasing('POST', '/api/offers', input(choices, own.id, { paymentTermId: other.id })));

    // Withdrawn, the entry stays in the offer that has it.
    await ok(withdraw('payment-terms', other.id, c1));
    const again = input(choices, own.id, { paymentTermId: other.id });
    delete again.companyCodeId;
    await ok(leasing('PATCH', `/api/offers/${offer.id}`, { ...again, version: offer.version }));
    expect((await withdraw('partners', own.id, c1)).body.code).toBe('in_use');
    expect((await admin('DELETE', `/api/data/partners/${own.id}`)).body.code).toBe('in_use');

    // Blocked here, the partner cannot get another offer here.
    const [row] = await t.db.select().from(partnerCompany).where(eq(partnerCompany.partnerId, own.id));
    await ok(finance('PATCH', `/api/data/partner-companies/${row.id}`, { version: row.version, isBlocked: true }));
    expect((await leasing('POST', '/api/offers', input(choices, own.id))).body.fields).toHaveProperty('partnerId');
  });
});

describe('partners', () => {
  it('are created for the one company code of the person, or the one they choose', async () => {
    const mine = await ok(newPartner(data));
    expect((await items(data, `/api/data/partner-companies?partnerId=${mine.id}`)).map((r) => r.companyCodeId)).toEqual([c1]);
    expect((await newPartner(data, { extendTo: c2 })).status).toBeGreaterThanOrEqual(400);
    expect((await newPartner(dataMulti)).body.fields).toHaveProperty('extendTo');
    await ok(newPartner(dataMulti, { extendTo: c2 }));
    expect((await newPartner(dataMulti, { extendTo: c3 })).status).toBeGreaterThanOrEqual(400);
    const { resources } = await ok(data('GET', '/api/resources'));
    expect(resources.partners).toMatchObject({ canCreate: true, canExtend: false, extended: true });
    expect(resources.partners.fields.extendTo).toMatchObject({ onlyNew: true });
  });

  it('are changed only by someone who may do so in every company code that has them', async () => {
    const both = await ok(newPartner(dataMulti, { extendTo: c1 }));
    expect(await ok(data('GET', `/api/data/partners/${both.id}`))).toMatchObject({ canEdit: true, canDelete: true });
    await extend('partners', both.id, c2);
    expect(await ok(data('GET', `/api/data/partners/${both.id}`))).toMatchObject({ canEdit: false, canDelete: false });
    expect((await data('PATCH', `/api/data/partners/${both.id}`, { version: 1, name: 'Mine' })).status).toBe(403);
    expect((await data('DELETE', `/api/data/partners/${both.id}`)).status).toBe(403);
    expect((await data('POST', '/api/data/partner-tax-numbers', { partnerId: both.id, countryCode: 'PH', taxNumberType: 'TIN', taxNumber: '1' })).status).toBe(403);
    await ok(dataMulti('PATCH', `/api/data/partners/${both.id}`, { version: 1, name: 'Ours' }));
    await extend('partners', both.id, c3);
    expect((await dataMulti('PATCH', `/api/data/partners/${both.id}`, { version: 2, name: 'Ours again' })).status).toBe(403);
    await ok(dataAll('PATCH', `/api/data/partners/${both.id}`, { version: 2, name: 'Everyone' }));
  });

  it('extended nowhere belong to client administrators', async () => {
    const [lost] = await t.db.insert(businessPartner).values({ code: code(), name: 'Lost', partnerType: 'person' }).returning();
    expect(await seen(dataAll, 'partners', lost.id)).toBe(404);
    expect((await items(admin, '/api/data/partners?notExtended=true')).map((p) => p.id)).toEqual([lost.id]);
    await ok(admin('PATCH', `/api/data/partners/${lost.id}`, { version: 1, name: 'Found' }));
  });

  it('of other company codes show nothing, on any way out', async () => {
    const secret = `Hidden ${code()}`;
    const foreign = await ok(newPartner(admin, { extendTo: c2, name: secret, code: code() }));
    const address = await ok(admin('POST', '/api/data/partner-addresses', { partnerId: foreign.id, addressType: 'registered', addressLine: `${secret} street`, city: 'Cebu', countryCode: 'PH' }));
    const taxNo = await ok(admin('POST', '/api/data/partner-tax-numbers', { partnerId: foreign.id, countryCode: 'PH', taxNumberType: 'TIN', taxNumber: secret.slice(7) }));
    for (const [resource, id] of [['partners', foreign.id], ['partner-addresses', address.id], ['partner-tax-numbers', taxNo.id]]) {
      expect(await seen(data, resource, id), resource).toBe(404);
      expect((await data('GET', `/api/data/${resource}/${id}/history`)).status, `${resource} history`).toBe(404);
      expect(JSON.stringify((await data('GET', `/api/data/${resource}?top=200`)).body), `${resource} list`).not.toContain(secret);
    }
    expect((await data('GET', `/api/data/partner-addresses?partnerId=${foreign.id}`)).body.items ?? []).toEqual([]);
    const erp = await program({ companyCodeId: c1 });
    for (const name of ['partners', 'partner-addresses', 'partner-tax-numbers']) expect(JSON.stringify((await erp('GET', `/master-data/${name}?top=500`)).body), name).not.toContain(secret);
    expect((await data('POST', '/api/data/partner-addresses', { partnerId: foreign.id, addressType: 'registered', addressLine: 'x', city: 'x', countryCode: 'PH' })).status).toBeGreaterThanOrEqual(400);
  });

  it('warn about a possible duplicate, naming only those the person may see', async () => {
    const name = `Twice ${code()}, Inc.`;
    const mine = await ok(newPartner(data, { name }));
    const again = await newPartner(data, { name: name.toUpperCase().replace(',', '') });
    expect([again.status, again.body.code]).toEqual([409, 'maybe_duplicate']);
    expect(again.body.message).toContain(mine.code);
    const other = await t.signIn('data.2000@example.test');
    const elsewhere = await newPartner(other, { name });
    expect(elsewhere.body.code).toBe('maybe_duplicate');
    expect(elsewhere.body.message).not.toContain(mine.code);
    await ok(newPartner(other, { name, acceptWarnings: true }));
  });

  it('are deleted with their addresses and settings while nothing uses them, by those who may', async () => {
    const made = await ok(newPartner(leasing));
    await ok(leasing('POST', '/api/data/partner-tax-numbers', { partnerId: made.id, countryCode: 'PH', taxNumberType: 'TIN', taxNumber: '1' }));
    expect((await leasing('DELETE', `/api/data/partners/${made.id}`)).status).toBe(403);
    await ok(data('DELETE', `/api/data/partners/${made.id}`));
    expect(await seen(admin, 'partners', made.id)).toBe(404);
  });

  it('can be added by someone who may not change them', async () => {
    const clerk = await person(['company.read', 'partner.read', 'partner.create'], c1);
    const made = await ok(newPartner(clerk));
    expect(made).toMatchObject({ canEdit: false, canDelete: false });
    expect((await clerk('PATCH', `/api/data/partners/${made.id}`, { version: 1, name: 'No' })).status).toBe(403);
  });

  it('are extended and withdrawn by client administrators only', async () => {
    const made = await ok(newPartner(dataMulti, { extendTo: c1 }));
    expect((await dataMulti('POST', '/api/data/partner-companies', { partnerId: made.id, companyCodeId: c2 })).status).toBe(403);
    const [row] = await items(dataMulti, `/api/data/partner-companies?partnerId=${made.id}`);
    expect(row).toMatchObject({ canEdit: true, canDelete: false });
    expect((await dataMulti('DELETE', `/api/data/partner-companies/${row.id}`)).status).toBe(403);
    await extend('partners', made.id, c2);
    await ok(withdraw('partners', made.id, c1));
    expect(await seen(data, 'partners', made.id)).toBe(404);
  });
});

describe('GL accounts', () => {
  it('go only to company codes with their chart, also all at once', async () => {
    const chart = await ok(admin('POST', '/api/data/charts-of-accounts', { code: code().slice(0, 8), name: 'Second chart' }));
    const account = await ok(admin('POST', '/api/data/gl-accounts', { chartOfAccountsId: chart.id, code: '1', name: 'One', accountType: 'asset' }));
    expect((await admin('POST', `/api/data/gl-accounts/${account.id}/extensions`, { companyCodeIds: [c1] })).body.code).toBe('other_chart');
    expect(await seen(finance, 'charts-of-accounts', chart.id)).toBe(404);
    const company = await ok(admin('POST', '/api/data/company-codes', { code: '9100', name: 'Fourth', countryCode: 'PH', currencyCode: 'PHP', chartOfAccountsId: chart.id }));
    expect((await ok(admin('GET', `/api/data/gl-accounts/${account.id}/extensions`))).items).toEqual([]);
    expect(await ok(admin('POST', '/api/data/gl-accounts/extensions', { chartOfAccountsId: chart.id, companyCodeIds: [company.id] }))).toEqual({ added: 1 });
  });

  it('stay while the account assignment needs them, and stop posting when they are missing', async () => {
    const rent = (await items(admin, '/api/data/gl-accounts?search=410200'))[0];
    expect((await withdraw('gl-accounts', rent.id, c1)).body.code).toBe('in_use');
    await t.db.execute(sql`delete from master_extension where gl_account_id = ${rent.id} and company_code_id = ${c1}`);
    const today = new Date();
    const run = { companyCodeId: c1, billedFrom: `${today.getFullYear()}-01-01`, billedTo: today.toISOString().slice(0, 10) };
    const { problems } = await ok(finance('POST', '/api/posting-runs/preview', run));
    expect(problems.map((p) => p.kind)).toContain('not_extended');
    await extend('gl-accounts', rent.id, c1);
    expect((await ok(finance('POST', '/api/posting-runs/preview', run))).problems).toEqual([]);
  });
});

describe('a new company code', () => {
  const count = async (id) => Number((await t.db.execute(sql`select count(*) from master_extension where company_code_id = ${id}`)).rows[0].count);
  const add = (more) => ok(admin('POST', '/api/data/company-codes', { code: code().slice(0, 4), name: `Start ${code()}`, countryCode: 'PH', currencyCode: 'PHP', ...more }));

  it('starts with nothing but what every company code needs, everything, or a copy', async () => {
    expect(await count((await add()).id)).toBe(3);
    const all = await count((await add({ startWith: 'all' })).id);
    expect(all).toBeGreaterThan(15);
    const chartOfAccountsId = (await t.db.select().from(companyCode).where(eq(companyCode.id, c3)))[0].chartOfAccountsId;
    expect(await count((await add({ startWith: 'copy', copyFromId: c3, chartOfAccountsId })).id)).toBe(await count(c3));
    expect((await admin('POST', '/api/data/company-codes', { code: 'ZZ', name: 'Z', countryCode: 'PH', currencyCode: 'PHP', startWith: 'copy' })).body.fields).toHaveProperty('copyFromId');
  });

  it('loses the accounts of its old chart with another chart', async () => {
    const chartOfAccountsId = (await t.db.select().from(companyCode).where(eq(companyCode.id, c3)))[0].chartOfAccountsId;
    const made = await add({ startWith: 'all', chartOfAccountsId });
    const before = await count(made.id);
    const other = await ok(admin('POST', '/api/data/charts-of-accounts', { code: code().slice(0, 8), name: 'Other chart' }));
    await ok(admin('PATCH', `/api/data/company-codes/${made.id}`, { version: made.version, chartOfAccountsId: other.id }));
    expect(await count(made.id)).toBeLessThan(before);
  });
});

describe('programs', () => {
  it('extend what they add as their administrator has set', async () => {
    const item = () => ({ code: code(), name: 'From the ERP', netDays: 3 });
    const extensionsOf = async (wanted) => (await items(admin, `/api/data/payment-terms?search=${wanted}`)).map(({ id }) => ok(admin('GET', `/api/data/payment-terms/${id}/extensions`)))[0];
    const [plain, reaching] = [await program(), await program({ extendsNew: true })];
    const [a, b, c] = [item(), item(), item()];
    expect((await put(plain, 'payment-terms', a)).result).toBe('created');
    expect((await extensionsOf(a.code)).items).toEqual([]);
    await put(reaching, 'payment-terms', b);
    expect((await extensionsOf(b.code)).items.length).toBeGreaterThanOrEqual(3);
    expect((await put(plain, 'payment-terms', { ...c, companyCodes: ['1000'] })).result).toBe('created');
    expect((await extensionsOf(c.code)).items.map((x) => x.code)).toEqual(['1000']);
    expect((await put(plain, 'payment-terms', { ...c, companyCodes: ['2000'] })).result).toBe('changed');
    expect((await put(plain, 'payment-terms', { ...c, companyCodes: [] })).result).toBe('unchanged');
    expect((await extensionsOf(c.code)).items.map((x) => x.code)).toEqual(['1000', '2000']);
    expect((await put(plain, 'payment-terms', { ...c, companyCodes: ['NOPE'] })).fields).toHaveProperty('companyCodes');
    expect((await ok(plain('GET', '/master-data/payment-terms?top=500'))).items.find((x) => x.code === c.code).companyCodes).toEqual(['1000', '2000']);
  });

  it('limited to one company code add partners there and learn nothing about others', async () => {
    const erp = await program({ companyCodeId: c1 });
    const mine = { code: code(), name: `ERP tenant ${code()}`, partnerType: 'organization' };
    expect((await put(erp, 'partners', mine)).result).toBe('created');
    expect((await ok(erp('GET', '/master-data/partners?top=500'))).items.find((p) => p.code === mine.code).companyCodes).toEqual(['1000']);
    const foreign = await ok(newPartner(admin, { extendTo: c2, code: code() }));
    const { result, ...told } = await put(erp, 'partners', { ...mine, code: foreign.code });
    expect(result).toBe('error');
    expect(JSON.stringify(told)).toContain('exists_elsewhere');
    expect(JSON.stringify(told)).not.toContain(foreign.name);
    expect((await put(erp, 'partners', { ...mine, companyCodes: ['2000'] })).fields).toHaveProperty('companyCodes');
    expect((await put(erp, 'payment-terms', { code: code(), name: 'x', netDays: 1 })).result).toBe('error');
  });
});

it('sample users see one, several or all company codes', async () => {
  const codes = async (send) => (await items(send, '/api/data/buildings?top=200')).map((b) => b.companyCodeId);
  expect(new Set(await codes(data))).toEqual(new Set([c1]));
  expect(new Set(await codes(dataMulti))).toEqual(new Set([c1, c2]));
  expect(new Set(await codes(dataAll))).toEqual(new Set([c1, c2, c3]));
});

describe('found by the review of phase A', () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const own = (more = {}) => person(['company.read', 'client.manage', 'setup.read', 'partner.read', ...(more.permissions ?? [])]);
  const upload = async (send, name, rows, check = true) => ok(send('POST', `/api/files/${name}?check=${check}`, await writeExcelFile(rows.map((row) => row.map((value) => ({ value: value ?? undefined, ...(typeof value === 'number' ? { format: '0.00' } : {}) })))).toBuffer()));
  const download = async (send, name) => readSheet((await send('GET', `/api/files/${name}`)).body);

  it('the history of a chart keeps accounts of others to itself', async () => {
    const [chart] = await items(admin, '/api/data/charts-of-accounts');
    const account = await ok(admin('POST', '/api/data/gl-accounts', { chartOfAccountsId: chart.id, code: code(), name: 'Hidden account', accountType: 'income' }));
    const changes = async (send) => (await items(send, `/api/data/charts-of-accounts/${chart.id}/changes`)).map((c) => c.entityId);
    expect(await changes(finance)).not.toContain(account.id);
    await extend('gl-accounts', account.id, c1);
    expect(await changes(finance)).toContain(account.id);
  });

  it('a client administrator limited to some types extends only those', async () => {
    const [mine] = await items(admin, '/api/data/contract-types');
    const other = await ok(admin('POST', '/api/data/contract-types', { code: code(), name: 'Other lease', proration: mine.proration }));
    await extend('contract-types', other.id, c3);
    const role = await ok(admin('POST', '/api/roles', {
      code: code(), name: 'Some types', permissions: ['company.read', 'client.manage', 'setup.read', 'contract.read', 'partner.read', 'building.read'],
      acceptWarnings: true, objects: { company_code: '*', building: '*', space: '*', contract_type: [mine.id], permit_type: '*' },
    }));
    const email = `${code().toLowerCase()}@example.test`;
    const user = await ok(admin('POST', '/api/data/users', { email, displayName: 'Limited', password: PASSWORD }));
    await ok(admin('POST', '/api/data/user-roles', { userId: user.id, roleId: role.id }));
    await t.db.execute(sql`update app_user set must_change_password = false where id = ${user.id}`);
    const limited = await t.signIn(email);
    expect((await limited('POST', `/api/data/contract-types/${other.id}/extensions`, { companyCodeIds: [c1] })).status).toBe(404);
    expect((await limited('DELETE', `/api/data/contract-types/${other.id}/extensions/${c3}`)).status).toBe(404);
    expect((await limited('POST', `/api/data/contract-types/${mine.id}/extensions`, { companyCodeIds: [c1] })).status).toBe(200);
  });

  it('creating and deleting partners needs these activities, also for client administrators', async () => {
    const keeper = await own();
    const partner = await ok(newPartner(data));
    expect((await newPartner(keeper, { extendTo: c1 })).status).toBe(403);
    expect((await keeper('DELETE', `/api/data/partners/${partner.id}`)).status).toBe(403);
    await ok(keeper('PATCH', `/api/data/partners/${partner.id}`, { version: partner.version, phone: '1' }));
  });

  it('an unchanged row stays valid when its entry was withdrawn, in files and from programs', async () => {
    const type = await ok(admin('POST', '/api/data/space-types', { code: code(), name: 'Kiosk' }));
    await extend('space-types', type.id, c1);
    const [space] = await items(data, '/api/data/spaces?top=1');
    await ok(data('PATCH', `/api/data/spaces/${space.id}`, { version: space.version, spaceTypeId: type.id }));
    const partner = await ok(newPartner(finance));
    const terms = await term();
    await extend('payment-terms', terms.id, c1);
    const send = await program({ companyCodeId: c1 });
    const row = { partner: partner.code, companyCode: '1000', paymentTerm: terms.code };
    expect((await put(send, 'partner-companies', row)).result).toBe('changed');
    await ok(withdraw('space-types', type.id, c1));
    await ok(withdraw('payment-terms', terms.id, c1));
    expect(await upload(data, 'spaces', await download(data, 'spaces'))).toMatchObject({ errorCount: 0, changed: 0 });
    expect((await put(send, 'partner-companies', row)).result).toBe('unchanged');
  });

  it('an unchanged partner of several company codes does not stop the others', async () => {
    const partner = await ok(newPartner(data));
    await extend('partners', partner.id, c2);
    const rows = await download(data, 'partners');
    expect(await upload(data, 'partners', rows)).toMatchObject({ errorCount: 0, changed: 0 });
    const line = rows.find((r) => r.includes(partner.code));
    line[line.indexOf(partner.name)] = 'Another name';
    const { errorCount, errors } = await upload(data, 'partners', rows);
    expect(errorCount).toBe(1);
    expect(errors[0].message).toMatch(/other company codes/i);
    const send = await program({ companyCodeId: c1 });
    const same = { code: partner.code, name: partner.name, partnerType: 'organization' };
    expect((await put(send, 'partners', same)).result).toBe('unchanged');
    expect(await put(send, 'partners', { ...same, name: 'No' })).toMatchObject({ result: 'error', code: 'forbidden' });
    expect((await data('PATCH', `/api/data/partners/${partner.id}`, { version: partner.version, name: partner.name })).status).toBe(403);
  });

  it('people who may only change records can upload changes', async () => {
    expect((await ok(finance('GET', '/api/resources'))).resources['partner-companies'].upload).toBe(true);
    expect(await upload(finance, 'partner-companies', await download(finance, 'partner-companies'))).toMatchObject({ errorCount: 0, changed: 0 });
    const viewer = await t.signIn('viewer.1000@example.test');
    expect((await ok(viewer('GET', '/api/resources'))).resources.partners.upload).toBe(false);
  });

  it('new records of a program pass by blocked company codes', async () => {
    const send = await program({ extendsNew: true });
    await t.db.update(companyCode).set({ isBlocked: true }).where(eq(companyCode.id, c1));
    try {
      const name = code();
      expect(await put(send, 'partners', { code: name, name, partnerType: 'organization' })).toEqual({ result: 'created' });
      const [made] = await items(admin, `/api/data/partners?search=${name}`);
      expect((await ok(admin('GET', `/api/data/partners/${made.id}/extensions`))).items.map((e) => e.companyCodeId)).not.toContain(c1);
    } finally {
      await t.db.update(companyCode).set({ isBlocked: false }).where(eq(companyCode.id, c1));
    }
  });

  it('an offer waits for a withdrawal under way, and a preview tells nothing about entries of others', async () => {
    const choices = await offerChoices(leasing, c1);
    const partner = await ok(newPartner(leasing));
    const made = await term();
    await extend('payment-terms', made.id, c1);
    const rent = choices.conditionTypes.find((c) => c.text === 'Rent');
    const body = {
      companyCodeId: c1, partnerId: partner.id, contractTypeId: choices.contractTypes[0].key, validUntil: day(30),
      terms: { startDate: '2031-01-01', endDate: '2031-12-31', paymentTermId: made.id, spaces: [], conditions: [{ conditionTypeId: rent.key, calculation: 'fixed', amount: '1000', frequency: 'monthly' }] },
    };
    const saved = await ok(leasing('POST', '/api/offers', body));
    let saving;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`delete from master_extension where payment_term_id = ${made.id}`);
      saving = leasing('POST', '/api/offers', body);
      await new Promise((resolve) => { setTimeout(resolve, 300); });
    });
    expect((await saving).status).toBe(409);
    const preview = async (more) => Object.keys((await ok(leasing('POST', '/api/offers/preview', { companyCodeId: c1, contractTypeId: body.contractTypeId, terms: body.terms, ...more }))).errors);
    expect(await preview()).toEqual(['paymentTermId']);
    expect(await preview({ offerId: saved.id })).toEqual([]);
  });

  it('the company code filter and wrong numbers in the address tell nothing', async () => {
    const partner = await ok(newPartner(data));
    await extend('partners', partner.id, c2);
    expect((await items(data, `/api/data/partners?companyCodeId=${c2}&top=200`)).map((p) => p.id)).not.toContain(partner.id);
    expect((await items(admin, `/api/data/partners?companyCodeId=${c2}&top=200`)).map((p) => p.id)).toContain(partner.id);
    for (const path of ['data/partners?companyCodeId=abc', 'options/offers/partnerId?companyCodeId=1.5', 'options/spaces/spaceTypeId?buildingId=abc', 'options/spaces/floorId?buildingId=abc'])
      expect((await admin('GET', `/api/${path}`)).status, path).toBe(400);
  });

  it('an upload warns about possible duplicates', async () => {
    const [head] = await download(data, 'partners');
    const partner = await ok(newPartner(data));
    const texts = (await items(data, `/api/data/partners?search=${partner.code}`))[0];
    const row = head.map((title) => ({ Name: texts.name, 'Partner type': 'Organization' })[title] ?? null);
    expect(await upload(data, 'partners', [head, row])).toMatchObject({ created: 1, errorCount: 0, warnings: [{ row: 2, message: expect.stringContaining(partner.code) }] });
  });

  it('a tenant brings only tax codes that can still be chosen', async () => {
    const tax = await ok(admin('POST', '/api/data/tax-codes', { code: code(), name: 'Old tax', countryCode: 'PH', kind: 'output' }));
    await extend('tax-codes', tax.id, c1);
    const partner = await ok(newPartner(finance));
    const [row] = await items(finance, `/api/data/partner-companies?partnerId=${partner.id}`);
    await ok(finance('PATCH', `/api/data/partner-companies/${row.id}`, { version: row.version, outputTaxCodeId: tax.id }));
    const tenant = async () => (await ok(leasing('GET', `/api/offers/choices?companyCodeId=${c1}&partnerId=${partner.id}`))).tenant.outputTaxCodeId;
    expect(await tenant()).toBe(tax.id);
    await ok(withdraw('tax-codes', tax.id, c1));
    expect(await tenant()).toBeNull();
  });

  it('a program asking for changes hears about partners newly extended to it', async () => {
    const partner = await ok(newPartner(admin, { extendTo: c2 }));
    const send = await program({ companyCodeId: c1 });
    const since = new Date().toISOString();
    await extend('partners', partner.id, c1);
    expect((await ok(send('GET', `/master-data/partners?changedSince=${since}`))).items.map((p) => p.code)).toContain(partner.code);
  });
});
