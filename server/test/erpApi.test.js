import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiClient, businessPartner, companyCode, role } from '../src/db/schema/index.js';
import { startTestApp } from './helpers.js';

let t, admin, finance, erp, erp2000, companies, erpRole;
beforeAll(async () => {
  t = await startTestApp();
  [admin, finance] = await Promise.all(['admin', 'finance'].map((name) => t.signIn(`${name}@example.test`)));
  companies = Object.fromEntries((await t.db.select().from(companyCode)).map((c) => [c.code, c.id]));
  [erpRole] = await t.db.select().from(role).where(eq(role.code, 'ERP'));
  [erp, erp2000] = [await client('Sample ERP', null), await client('Second ERP', companies['2000'])];
});
afterAll(() => t?.close());

const as = (token) => async (method, url, payload) => {
  const r = await t.app.inject({ method, url: `/api/v1${url}`, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
async function client(name, companyCodeId) {
  const { status, body } = await admin('POST', '/api/data/api-clients', { name, roleId: erpRole.id, companyCodeId });
  expect(status, JSON.stringify(body)).toBe(201);
  const reply = await admin('POST', `/api/api-clients/${body.id}/token`);
  expect(reply.status).toBe(200);
  return Object.assign(as(reply.body.token), { id: body.id, token: reply.body.token });
}

describe('tokens', () => {
  it('open only the interface, and only while they are valid', async () => {
    expect((await erp('GET', '/exports')).status).toBe(200);
    for (const send of [as(null), as('lm_unknown_token_that_is_long_enough')]) expect(await send('GET', '/exports')).toMatchObject({ status: 401, body: { code: 'bad_token' } });
    // A token does not open what the screens use, and signing in does not open the interface.
    expect((await t.app.inject({ url: '/api/data/partners', headers: { authorization: `Bearer ${erp.token}` } })).statusCode).toBe(401);
    expect((await finance('GET', '/api/v1/exports')).status).toBe(401);
    expect((await t.app.inject({ url: '/%61pi/v1/exports' })).statusCode).not.toBe(200);

    const third = await client('Old ERP', null);
    const { body: { token } } = await admin('POST', `/api/api-clients/${third.id}/token`);
    expect((await third('GET', '/exports')).status).toBe(401);
    expect((await as(token)('GET', '/exports')).status).toBe(200);
    expect((await admin('DELETE', `/api/api-clients/${third.id}/token`)).status).toBe(204);
    expect((await as(token)('GET', '/exports')).status).toBe(401);
  });

  it('are stored as a hash and never shown again', async () => {
    const [row] = await t.db.select().from(apiClient).where(eq(apiClient.id, erp.id));
    expect(row.tokenHash).not.toContain(erp.token);
    expect(JSON.stringify((await admin('GET', `/api/data/api-clients/${erp.id}`)).body)).not.toMatch(/hash|lm_/i);
    expect(row.lastUsedAt).toBeTruthy();
    expect((await finance('GET', '/api/data/api-clients')).status).toBe(403);
    expect((await finance('POST', `/api/api-clients/${erp.id}/token`)).status).toBe(403);
  });

  it('stop working when the program is blocked', async () => {
    const blocked = await client('Blocked ERP', null);
    await t.db.update(apiClient).set({ isBlocked: true }).where(eq(apiClient.id, blocked.id));
    expect((await blocked('GET', '/exports')).status).toBe(401);
  });
});

describe('master data', () => {
  const put = (resource, items, send = erp) => send('PUT', `/master-data/${resource}`, { items });

  it('adds, changes and repeats without duplicates', async () => {
    const partner = { code: 'erp-100', name: 'From the ERP', partnerType: 'organization' };
    expect((await put('partners', [partner])).body).toEqual({ results: [{ result: 'created' }] });
    expect((await put('partners', [partner])).body).toEqual({ results: [{ result: 'unchanged' }] });
    expect((await put('partners', [{ code: 'ERP-100', name: 'New name' }])).body).toEqual({ results: [{ result: 'changed' }] });
    const rows = await t.db.select().from(businessPartner).where(eq(businessPartner.code, 'ERP-100'));
    expect(rows).toMatchObject([{ name: 'New name', partnerType: 'organization' }]);
    expect((await admin('GET', `/api/data/partners/${rows[0].id}/changes`)).body.items[0]).toMatchObject({ action: 'changed', changedBy: 'Sample ERP' });

    const settings = { partner: 'ERP-100', companyCode: '1000', erpCustomerNo: 'K-77', receivableAccount: '110100', paymentTerm: 'NET30', outputTaxCode: 'V12' };
    expect((await put('partner-companies', [settings, settings])).body.results.map((r) => r.result)).toEqual(['created', 'unchanged']);
    const { items } = (await erp('GET', '/master-data/partner-companies?top=500')).body;
    expect(items.find((i) => i.partner === 'ERP-100')).toMatchObject(settings);
    expect((await put('partner-addresses', [{ partner: 'ERP-100', addressType: 'billing', addressLine: '1 Sample Street', countryCode: 'ph' }])).body.results).toEqual([{ result: 'created' }]);
  });

  it('answers each record on its own', async () => {
    const { status, body } = await put('cost-centers', [
      { companyCode: '1000', code: 'CC-NEW', name: 'New', profitCenter: 'PC-COMM', erpCode: '4711' }, { companyCode: '1000', code: 'CC-BAD', name: 'Bad', profitCenter: 'PC-INDL' },
      { companyCode: '9999', code: 'X', name: 'X' }, { code: 'X', nmae: 'X' },
    ]);
    expect(status).toBe(200);
    expect(body.results).toMatchObject([
      { result: 'created' }, { result: 'error', code: 'invalid', fields: { profitCenter: 'No matching entry was found.' } }, { result: 'error', fields: { companyCode: expect.any(String) } },
      { result: 'error', fields: { nmae: 'This field does not exist.', companyCode: 'This field is required.' } },
    ]);
  });

  it('survives the same record sent twice at once', async () => {
    const item = { code: 'ERP-200', name: 'Twice', partnerType: 'person' };
    const replies = await Promise.all([1, 2, 3, 4].map(() => put('partners', [item])));
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect((await put('partners', [item])).body.results).toEqual([{ result: 'unchanged' }]);
    expect((await t.db.select().from(businessPartner).where(eq(businessPartner.code, 'ERP-200')))).toHaveLength(1);
  });

  it('keeps to the company code and the lists of the interface', async () => {
    const { items } = (await erp2000('GET', '/master-data/cost-centers')).body;
    expect(items.map((i) => i.companyCode)).toEqual(['2000']);
    expect((await put('cost-centers', [{ companyCode: '1000', code: 'NO', name: 'No' }], erp2000)).body.results[0].result).toBe('error');
    // Accounts are shared by company codes, so a program for one of them cannot change them.
    expect((await put('gl-accounts', [{ chartOfAccounts: 'PH01', code: '110100', name: 'Mine' }], erp2000)).body.results[0]).toMatchObject({ result: 'error', code: 'forbidden' });
    expect((await erp('GET', '/master-data/users')).status).toBe(404);
    expect((await put('company-codes', [{ code: '1000', name: 'X' }])).status).toBe(403);
    expect((await erp('GET', '/master-data/constructor')).status).toBe(404);
  });

  it('finds what changed since a time', async () => {
    const [{ now }] = (await t.db.execute(sql`select now()::text as now`)).rows;
    await put('profit-centers', [{ companyCode: '1000', code: 'PC-NEW', name: 'New' }]);
    expect((await erp('GET', `/master-data/profit-centers?changedSince=${encodeURIComponent(new Date(now).toISOString())}`)).body).toMatchObject({ total: 1, items: [{ code: 'PC-NEW' }] });
    expect((await erp('GET', '/master-data/profit-centers?changedSince=yesterday')).status).toBe(400);
  });
});

describe('journals', () => {
  it('are collected and answered, and repeating an answer changes nothing', async () => {
    expect((await erp('POST', '/exports', { companyCode: '2000' })).body.code).toBe('nothing_to_export');
    const { status, body: batch } = await erp('POST', '/exports', { companyCode: '1000' });
    expect(status).toBe(201);
    expect(batch).toMatchObject({ code: 'EX-00001', status: 'sent', companyCode: '1000', journalCount: 2, journals: [{ status: 'sent', companyCode: '1000', customer: expect.stringMatching(/^C1000/) }, {}] });
    for (const { lines } of batch.journals) expect(lines.reduce((s, l) => s + Math.round((l.debit - l.credit) * 100), 0)).toBe(0);
    expect((await erp('POST', '/exports', { companyCode: '1000' })).body.code).toBe('nothing_to_export');
    expect((await erp('GET', '/exports?status=sent')).body.items).toMatchObject([{ id: batch.id, code: 'EX-00001', companyCode: '1000' }]);
    expect((await erp2000('GET', '/exports')).body.items).toEqual([]);
    expect((await erp2000('GET', `/exports/${batch.id}`)).status).toBe(404);
    expect((await erp2000('POST', '/exports', { companyCode: '1000' })).status).toBe(404);

    const [first, second] = batch.journals.map((j) => j.journal);
    const answer = (answers, send = erp) => send('POST', `/exports/${batch.id}/answers`, { answers });
    const accepted = { journal: first, accepted: true, documentNo: '1800000001' };
    expect((await answer([accepted], erp2000)).status).toBe(404);
    expect((await answer([accepted, { journal: 'JE-9', accepted: true }])).body.fields).toEqual({ 'answers.1': 'JE-9 is not in this export.' });
    expect((await answer([{ journal: second, accepted: false }])).body.fields).toHaveProperty(['answers.0']);
    const reply = (await answer([accepted])).body;
    expect(reply).toMatchObject({ status: 'sent', journals: [{ status: 'accepted', documentNo: '1800000001' }, { status: 'sent' }] });
    expect((await answer([accepted])).body).toEqual(reply);
    expect((await answer([{ ...accepted, documentNo: '2' }])).status).toBe(400);
    expect((await answer([{ journal: second, accepted: false, message: 'Period closed' }])).body).toMatchObject({ status: 'rejected' });

    const next = (await erp('POST', '/exports', { companyCode: '1000' })).body;
    expect(next.journals.map((j) => j.journal)).toEqual([second]);
    expect((await erp('GET', `/exports/${batch.id}`)).body.journals.map((j) => j.status)).toEqual(['accepted', 'moved']);
    const { body: { items } } = await finance('GET', '/api/data/journals?erpStatus=accepted');
    expect(items).toMatchObject([{ code: first, erpDocumentNo: '1800000001' }]);

    // The ERP has the journal, so its reversal names the ERP's document.
    const reversal = await finance('POST', `/api/journals/${items[0].id}/reverse`, { postingDate: '2099-01-01', reason: 'Test' });
    expect(reversal.status).toBe(200);
    const last = (await erp('POST', '/exports', { companyCode: '1000' })).body;
    expect(last.journals).toMatchObject([{ journal: reversal.body.code, reverses: first, reversesDocumentNo: '1800000001' }]);
  });

  it('hold a reversal back until the ERP answered for the original', async () => {
    const day = (shift) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + shift, 1)).toISOString().slice(0, 10); };
    const companyCodeId = companies['1000'];
    const post = async (shift) => {
      const period = { companyCodeId, billedFrom: day(shift), billedTo: day(shift) };
      const { entryCount, totalAmount, fingerprint } = (await finance('POST', '/api/posting-runs/preview', period)).body;
      return (await finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } })).body.entries;
    };
    const reverse = async (id) => (await finance('POST', `/api/journals/${id}/reverse`, { postingDate: '2099-01-01', reason: 'Test' })).body;
    const send = () => erp('POST', '/exports', { companyCode: '1000' });
    const status = async (id) => (await finance('GET', `/api/journals/${id}`)).body.erpStatus;
    const answer = (id, answers) => erp('POST', `/exports/${id}/answers`, { answers });
    const waiting = await send();
    if (waiting.status === 201) await answer(waiting.body.id, waiting.body.journals.map(({ journal }) => ({ journal, accepted: true })));

    const [one, two] = await post(1);
    const batch = (await send()).body;
    const back = [await reverse(one.id), await reverse(two.id)];
    // Neither is told to the ERP while it has not said whether it took the originals.
    expect((await finance('POST', '/api/exports/preview', { companyCodeId })).body).toMatchObject({ entryCount: 0, isHeld: true });
    expect((await send()).body).toMatchObject({ code: 'nothing_to_export', message: expect.stringContaining('answer') });
    const reject = { journal: one.code, accepted: false, message: 'Period closed' };
    const first = await answer(batch.id, [reject, { journal: two.code, accepted: true, documentNo: '77' }]);
    expect(first.status).toBe(200);
    expect([await status(one.id), await status(back[0].id)]).toEqual(['not_needed', 'not_needed']);
    const next = (await send()).body;
    expect(next.journals).toMatchObject([{ journal: back[1].code, reverses: two.code, reversesDocumentNo: '77' }]);
    await answer(next.id, [{ journal: back[1].code, accepted: true }]);
    // The same answers again change nothing, also when the rejected journal was reversed since.
    expect(await answer(batch.id, [reject, { journal: two.code, accepted: true, documentNo: '77' }])).toEqual({ status: 200, body: (await erp('GET', `/exports/${batch.id}`)).body });
    expect((await erp('GET', `/exports/${batch.id}`)).body.status).toBe(first.body.status);

    // An export that is taken back leaves nothing to tell either.
    const [three] = await post(2);
    const cancelled = (await send()).body;
    const undone = await reverse(three.id);
    expect((await finance('POST', `/api/exports/${cancelled.id}/cancel`)).status).toBe(200);
    expect([await status(three.id), await status(undone.id)]).toEqual(['not_needed', 'not_needed']);
  });

  it('accept a repeated rejection after the journal went out again', async () => {
    const send = () => erp('POST', '/exports', { companyCode: '1000' });
    const batch = (await send()).body;
    const answer = (id, answers) => erp('POST', `/exports/${id}/answers`, { answers });
    const [{ journal }] = batch.journals;
    const day = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 3, 1)).toISOString().slice(0, 10);
    const period = { companyCodeId: companies['1000'], billedFrom: day, billedTo: day };
    const { entryCount, totalAmount, fingerprint } = (await finance('POST', '/api/posting-runs/preview', period)).body;
    await finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } });
    const reject = { journal, accepted: false, message: 'Period closed' };
    const others = batch.journals.slice(1).map((j) => ({ journal: j.journal, accepted: true }));
    await answer(batch.id, [reject]);
    const next = (await send()).body;
    expect(next.journals.map((j) => j.journal)).toContain(journal);
    // The ERP has the first export, although its rejected journal is in the next one by now.
    expect((await finance('GET', `/api/exports/${batch.id}`)).body.canCancel).toBe(false);
    expect((await finance('POST', `/api/exports/${batch.id}/cancel`)).body.code).toBe('already_answered');
    expect(await answer(batch.id, [reject, ...others])).toMatchObject({ status: 200, body: { status: 'rejected' } });
    expect((await answer(batch.id, [{ journal, accepted: true }])).body.fields['answers.0']).toContain('sent again');
    expect((await erp('GET', `/exports/${next.id}`)).body.journals.every((j) => j.status === 'sent')).toBe(true);
  });

  it('can be read and sent back as they are described', async () => {
    const { schemas } = (await as(null)('GET', '/openapi.json')).body.components;
    for (const name of Object.keys(schemas).filter((n) => /^[a-z]/.test(n))) {
      const { items } = (await erp('GET', `/master-data/${name}?top=1`)).body;
      expect(Object.keys(items[0]).filter((field) => !schemas[name].properties[field]), name).toEqual([]);
      if (name !== 'company-codes') expect((await erp('PUT', `/master-data/${name}`, { items })).body.results, name).toEqual([{ result: 'unchanged' }]);
    }
    expect(schemas['partners'].properties.updatedAt).toMatchObject({ readOnly: true, format: 'date-time' });
  });

  it('come with a description of the interface', async () => {
    const { status, body } = await as(null)('GET', '/openapi.json');
    expect(status).toBe(200);
    expect(Object.keys(body.paths)).toEqual(expect.arrayContaining(['/api/v1/exports/{id}/answers', '/api/v1/master-data/partners']));
    expect(body.components.schemas['cost-centers']).toMatchObject({ required: ['companyCode', 'code'], properties: { profitCenter: { type: ['string', 'null'] } } });
    const refs = [...JSON.stringify(body).matchAll(/"#\/components\/(\w+)\/([\w-]+)"/g)];
    for (const [, part, name] of refs) expect(body.components[part]).toHaveProperty([name]);
  });
});
