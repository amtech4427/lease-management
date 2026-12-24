import { afterAll, beforeAll, expect, it } from 'vitest';
import { offerChoices, PASSWORD, startTestApp } from './helpers.js';

/*
 * One lease from an empty building to the ERP, the way a client works, through the same interface the screens use.
 * It also checks a real installation with sample data; it adds a building and a lease there:
 *   WALKTHROUGH_URL=https://localhost WALKTHROUGH_ADMIN=... WALKTHROUGH_PASSWORD=... WALKTHROUGH_ADMIN_PASSWORD=... npx vitest run test/walkthrough.test.js
 */
const { WALKTHROUGH_URL: base, WALKTHROUGH_PASSWORD: samplePassword = PASSWORD, WALKTHROUGH_ADMIN: adminEmail = 'admin@example.test', WALKTHROUGH_ADMIN_PASSWORD: adminPassword = PASSWORD } = process.env;
const PDF = Buffer.from('%PDF-1.7\nsigned copy');
const mark = Date.now().toString(36).toUpperCase();

let t;
const users = {};
/** Signs in to an installation over the network. */
async function remote(email, password) {
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!login.ok) throw new Error(`${email}: ${await login.text()}`);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const { csrfToken } = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
  return async (method, path, payload) => {
    const isFile = Buffer.isBuffer(payload);
    const r = await fetch(base + path, {
      method, headers: { cookie, 'x-csrf-token': csrfToken, ...(payload ? { 'content-type': isFile ? 'application/octet-stream' : 'application/json' } : {}) }, body: payload && (isFile ? payload : JSON.stringify(payload)),
    });
    return { status: r.status, body: r.headers.get('content-type')?.startsWith('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
}
/** The same for a program with a token. */
const program = (token) => async (method, path, payload) => {
  const headers = { authorization: `Bearer ${token}` };
  if (!base) { const r = await t.app.inject({ method, url: `/api/v1${path}`, payload, headers }); return { status: r.statusCode, body: r.json() }; }
  const r = await fetch(`${base}/api/v1${path}`, { method, headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) }, body: payload && JSON.stringify(payload) });
  return { status: r.status, body: await r.json() };
};

beforeAll(async () => {
  if (!base) t = await startTestApp();
  const signIn = base ? remote : (email, password) => t.signIn(email, password);
  users.admin = await signIn(adminEmail, adminPassword);
  for (const name of ['data', 'leasing', 'manager', 'finance']) users[name] = await signIn(`${name}@example.test`, samplePassword);
});
afterAll(() => t?.close());

const ok = async (user, ...call) => {
  const { status, body } = await (typeof user === 'string' ? users[user] : user)(...call);
  expect(status, `${call[0]} ${call[1]}: ${Buffer.isBuffer(body) ? '' : JSON.stringify(body)}`).toBeLessThan(300);
  return body;
};
const cents = (value) => Math.round(Number(value) * 100);
const total = (rows, ...names) => rows.reduce((sum, row) => sum + names.reduce((s, name) => s + cents(row[name]), 0), 0);
const option = async (user, resource, field, text) => (await ok(user, 'GET', `/api/options/${resource}/${field}`)).items.find((i) => i.text.includes(text)).key;

it('takes a lease from an empty building to the ERP, and changes it without touching what was posted', async () => {
  // ---- Property: the master data officer adds a building with a measured space ------------------
  const companyCodeId = await option('data', 'buildings', 'companyCodeId', '1000');
  const building = await ok('data', 'POST', '/api/data/buildings', { companyCodeId, name: `Walkthrough Tower ${mark}` });
  const space = await ok('data', 'POST', '/api/data/spaces', { buildingId: building.id, code: '1001', name: 'Whole tenth floor', spaceTypeId: await option('data', 'spaces', 'spaceTypeId', 'Office') });
  await ok('data', 'POST', '/api/data/space-measurements', { spaceId: space.id, measurementTypeId: (await ok('data', 'GET', '/api/options/space-measurements/measurementTypeId')).items[0].key, value: '1000', validFrom: '2020-01-01' });
  await ok('data', 'POST', '/api/data/space-rates', { spaceId: space.id, basis: 'per_area', amount: '1000', validFrom: '2020-01-01' });

  // ---- Offer: a leasing officer picks the vacant space ------------------------------------------
  const now = new Date();
  const first = (shift) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + shift, 1)).toISOString().slice(0, 10);
  const last = (shift) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + shift + 1, 0)).toISOString().slice(0, 10);
  const choices = await offerChoices(users.leasing, companyCodeId, `&on=${first(0)}`);
  const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
  const offered = choices.spaces.find((s) => s.key === space.id);
  expect(offered).toMatchObject({ area: '1000.0000', rate: '1000.0000' });
  let offer = await ok('leasing', 'POST', '/api/offers', {
    companyCodeId, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: last(1), notes: null,
    terms: {
      startDate: first(0), endDate: last(35), paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId: space.id, area: offered.area }],
      conditions: [{
        conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount: offered.rate, frequency: 'monthly', escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, escalationCompounds: true,
        outputTaxCodeId: pick('taxCodes', 'V12'), withholdingTaxCodeId: pick('taxCodes', 'W5'),
      }],
    },
  });
  // 1,000 sqm at 1,000, plus 5% each year: 12.0 + 12.6 + 13.23 million.
  expect(cents(offer.schedule.totals.rent)).toBe(3_783_000_000);
  expect(offer.schedule.items[0]).toMatchObject({ net: '1000000.00', tax: '120000.00', withholding: '50000.00', toCollect: '1070000.00' });

  // ---- Approval: two people, because the rent is above 10 million --------------------------------
  const step = async (user, action) => { offer = await ok(user, 'POST', `/api/offers/${offer.id}/${action}`, { version: offer.version }); };
  await step('leasing', 'submit');
  expect((await users.leasing('POST', `/api/offers/${offer.id}/approve`, { version: offer.version })).status).toBe(403);
  await step('manager', 'approve');
  expect(offer.status).toBe('submitted');
  await step('finance', 'approve');
  expect(offer.status).toBe('approved');
  offer = await ok('leasing', 'POST', `/api/offers/${offer.id}/documents?type=signed_offer&name=signed-letter.pdf`, Buffer.from('%PDF-1.7\nsigned letter'));
  await step('leasing', 'accept');
  const converted = await ok('leasing', 'POST', `/api/offers/${offer.id}/convert`, { version: offer.version });

  // ---- Contract: signed copy, activation, printed schedule --------------------------------------
  const contractId = converted.contractId ?? converted.contract?.id ?? converted.id;
  let contract = await ok('leasing', 'GET', `/api/contracts/${contractId}`);
  expect(contract.schedule.items).toEqual(offer.schedule.items.map((item, i) => ({ ...contract.schedule.items[i], ...item })));
  expect((await users.leasing('POST', `/api/contracts/${contract.id}/activate`, { version: contract.version, signedOn: first(0) })).status).toBeGreaterThanOrEqual(400);
  await ok('leasing', 'POST', `/api/contracts/${contract.id}/documents?type=signed_contract&name=signed.pdf`, PDF);
  contract = await ok('leasing', 'GET', `/api/contracts/${contract.id}`);
  contract = await ok('leasing', 'POST', `/api/contracts/${contract.id}/activate`, { version: contract.version, signedOn: first(0) });
  expect(contract.status).toBe('active');
  const { id: documentId } = contract.documents[0];
  expect((await ok('leasing', 'GET', `/api/contracts/${contract.id}/documents/${documentId}`)).equals(PDF)).toBe(true);
  expect((await ok('leasing', 'GET', `/api/contracts/${contract.id}/schedule`)).toString()).toContain('1,000,000.00');
  expect((await ok('data', 'GET', `/api/data/spaces/${space.id}`)).spaceStatus).toBe('leased');

  // ---- Posting: finance posts this month --------------------------------------------------------
  const period = { companyCodeId, billedFrom: first(0), billedTo: last(0) };
  const preview = await ok('finance', 'POST', '/api/posting-runs/preview', period);
  expect(preview.problems).toEqual([]);
  const run = await ok('finance', 'POST', '/api/posting-runs', { ...period, expected: { entryCount: preview.entryCount, totalAmount: preview.totalAmount, fingerprint: preview.fingerprint } });
  const entry = run.entries.find((e) => e.contractId === contract.id);
  const journal = await ok('finance', 'GET', `/api/journals/${entry.id}`);
  expect(total(journal.lines, 'debit')).toBe(112_000_000);
  expect(total(journal.lines, 'credit')).toBe(112_000_000);

  // ---- ERP: a program collects the export and answers -------------------------------------------
  const roleId = await option('admin', 'api-clients', 'roleId', 'ERP');
  const client = await ok('admin', 'POST', '/api/data/api-clients', { name: `Walkthrough ${mark}`, roleId, companyCodeId });
  const erp = program((await ok('admin', 'POST', `/api/api-clients/${client.id}/token`)).token);
  const problems = (await ok('finance', 'POST', '/api/exports/preview', { companyCodeId })).problems;
  expect(problems).toEqual([]);
  const made = await ok('finance', 'POST', '/api/exports', { companyCodeId });
  const sent = await ok(erp, 'GET', `/exports/${made.id}`);
  const mine = sent.journals.find((j) => j.journal === entry.code);
  // Schedule, journal and export say the same amount.
  const billed = contract.schedule.items.filter((i) => i.billingDate >= period.billedFrom && i.billingDate <= period.billedTo);
  expect([total(billed, 'net', 'tax'), total(journal.lines, 'debit'), total(mine.lines, 'debit')]).toEqual([112_000_000, 112_000_000, 112_000_000]);
  await ok(erp, 'POST', `/exports/${made.id}/answers`, { answers: sent.journals.map((j) => ({ journal: j.journal, accepted: true, documentNo: `ERP-${j.journal}` })) });
  expect(await ok('finance', 'GET', `/api/journals/${entry.id}`)).toMatchObject({ erpStatus: 'accepted', erpDocumentNo: `ERP-${entry.code}` });

  // ---- Amendment: a lower rent from the third month; what was posted stays ------------------------
  contract = await ok('leasing', 'GET', `/api/contracts/${contract.id}`);
  const before = contract.schedule.items.filter((i) => i.status === 'posted');
  let change = await ok('leasing', 'POST', `/api/contracts/${contract.id}/changes`, { version: contract.version, kind: 'amendment', effectiveFrom: first(2), reason: 'Agreed with the tenant' });
  const act = async (user, action, more) => { change = await ok(user, 'POST', `/api/contracts/${contract.id}/change/${action}`, { version: change.version, ...more }); };
  const FIELDS = ['conditionTypeId', 'spaceId', 'calculation', 'amount', 'frequency', 'timing', 'billingDay', 'validFrom', 'validTo', 'freeMonths', 'escalationKind', 'escalationValue', 'escalationEveryMonths', 'escalationCompounds', 'firstIncreaseOn', 'applyTo', 'applyMonths', 'outputTaxCodeId', 'withholdingTaxCodeId'];
  const { startDate, endDate, paymentTermId, spaces, conditions } = change.terms;
  const terms = {
    startDate, endDate, paymentTermId, spaces: spaces.map(({ spaceId, area }) => ({ spaceId, area })),
    conditions: conditions.map((c) => ({ ...Object.fromEntries(FIELDS.filter((f) => f in c).map((f) => [f, c[f]])), amount: '900', validFrom: first(2) })),
  };
  change = await ok('leasing', 'PATCH', `/api/contracts/${contract.id}/change`, { version: change.version, reason: change.reason, notes: change.notes, terms });
  await act('leasing', 'submit');
  await act('manager', 'approve');
  if (change.status === 'submitted') await act('finance', 'approve');
  await ok('leasing', 'POST', `/api/contracts/${contract.id}/documents?type=signed_contract&name=amendment.pdf`, PDF);
  change = await ok('leasing', 'GET', `/api/contracts/${contract.id}/changes/${change.versionNo}`);
  await act('leasing', 'activate', { signedOn: first(0) });
  const after = await ok('leasing', 'GET', `/api/contracts/${contract.id}`);
  expect(after.schedule.items.filter((i) => i.status === 'posted')).toEqual(before);
  expect(after.schedule.items.find((i) => i.billingDate === first(2)).net).toBe('900000.00');

  // ---- Report: the same figures again ------------------------------------------------------------
  const report = await ok('finance', 'POST', '/api/reports/run', { definition: { source: 'payments', rows: [{ field: 'contract' }], values: [{ field: 'net' }], filters: [{ field: 'contract', op: 'in', values: [String(contract.id)] }] } });
  expect(cents(report.total.cells[1])).toBe(total(after.schedule.items, 'net'));
}, 60_000);
