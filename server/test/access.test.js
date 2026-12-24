import { afterAll, beforeAll, expect, it } from 'vitest';
import { RESOURCES } from '../src/masterdata/resources.js';
import { saveUser } from '../src/services/setup.js';
import { PASSWORD, startTestApp } from './helpers.js';

let t, reader, nobody, api, real;
beforeAll(async () => {
  t = await startTestApp();
  await saveUser(t.db, { email: 'nobody@example.test', displayName: 'No role', password: PASSWORD, roles: [] });
  await saveUser(t.db, { email: 'reader@example.test', displayName: 'Reads everything', password: PASSWORD, roles: [{ code: 'VIEWER' }] });
  [reader, nobody] = await Promise.all(['reader', 'nobody'].map((name) => t.signIn(`${name}@example.test`)));
  // Real documents and a real export, so that "not found" cannot pass for a refusal.
  const [admin, finance] = await Promise.all(['admin', 'finance'].map((name) => t.signIn(`${name}@example.test`)));
  const pdf = Buffer.from('%PDF-1.7\nany');
  const offer = (await admin('POST', '/api/offers/1/documents?type=other&name=a.pdf', pdf)).body;
  const contract = (await admin('POST', '/api/contracts/1/documents?type=other&name=a.pdf', pdf)).body;
  const building = (await admin('POST', '/api/documents/buildings/1?type=other&name=a.pdf', pdf)).body;
  const made = await finance('POST', '/api/exports', { companyCodeId: (await finance('GET', '/api/me')).body.companyCodes[0].id });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  real = { offer: offer.documents[0].id, contract: contract.documents[0].id, building: building.items[0].id, export: made.body.id };
  await t.app.ready();
  api = t.app.routeList.filter(({ url }) => url.startsWith('/api'));
});
afterAll(() => t?.close());

const fill = (url, resource = 'buildings') => url.replace(':documentId', url.includes('/offers/') ? real.offer : url.includes('/contracts/') ? real.contract : real.building).replace('/exports/:id', `/exports/${real.export}`).replace(':resource', resource).replace(':field', 'companyCodeId').replace(/:\w+/g, '1');

it('opens nothing to a stranger except signing in and the description of the interface', async () => {
  expect(api.length).toBeGreaterThan(60);
  expect(api.filter((a) => a.isPublic).map((a) => `${a.method} ${a.url}`)).toEqual(['POST /api/login', 'GET /api/v1/openapi.json']);
  for (const { method, url } of api.filter((a) => !a.isPublic)) expect((await t.app.inject({ method, url: fill(url) })).statusCode, `${method} ${url}`).toBe(401);
});

it('lets someone who may only read change nothing', async () => {
  // Their own things, reports, which everyone builds for themselves, and the preview of a template, which only reads.
  const own = ['/api/logout', '/api/templates/preview', '/api/me/password', '/api/views', '/api/views/:id', '/api/reports/run', '/api/reports/file', '/api/notifications/read'];
  const terms = { startDate: '2027-01-01', endDate: '2027-12-31', spaces: [], conditions: [] };
  const report = { name: 'x', definition: { source: 'payments', rows: [{ field: 'partner' }], values: [] } };
  const file = Buffer.from('%PDF-1.7\nsigned copy');
  // Complete input, so that a refusal is about the permission and not about a missing field.
  const inputs = {
    'POST /api/users/:id/password': { password: 'a-long-test-password' }, 'PATCH /api/data/:resource/:id': { version: 1, name: 'Changed' },
    'POST /api/offers/preview': { companyCodeId: 1, terms }, 'POST /api/offers': { companyCodeId: 1, partnerId: 1, contractTypeId: 1, terms }, 'PATCH /api/offers/:id': { version: 1, terms },
    'POST /api/contracts/:id/changes': { version: 1, kind: 'amendment' }, 'POST /api/contracts/:id/change/preview': { terms }, 'PATCH /api/contracts/:id/change': { version: 1, terms },
    'POST /api/offers/:id/documents': file, 'POST /api/contracts/:id/documents': file, 'POST /api/documents/:resource/:id': file, 'POST /api/files/:resource': file,
    'POST /api/posting-runs/preview': { companyCodeId: 1 }, 'POST /api/posting-runs': { companyCodeId: 1, expected: { entryCount: 1, totalAmount: '1', fingerprint: 'x' } },
    'POST /api/posting-runs/:id/reverse': {}, 'POST /api/journals/:id/reverse': {}, 'POST /api/exports/preview': { companyCodeId: 1 }, 'POST /api/exports': { companyCodeId: 1 },
    'POST /api/exports/:id/answer': { accepted: true }, 'POST /api/exports/:id/cancel': {}, 'POST /api/api-clients/:id/token': {}, 'POST /api/data/:resource': { name: 'New' },
    'POST /api/data/:resource/:id/extensions': { companyCodeIds: [1] }, 'POST /api/data/:resource/extensions': { companyCodeIds: [1], ids: [1] },
    'POST /api/roles/check': { permissions: ['company.read'] }, 'POST /api/roles': { code: 'X', name: 'X', permissions: ['company.read'] },
    'POST /api/workflows': { companyCodeId: 1, name: 'New' }, 'POST /api/workflows/try': { companyCodeId: 1, subjectKind: 'offer', amount: '1' }, 'PATCH /api/workflows/:id': { version: 1, name: 'x', steps: [] },
    'POST /api/workflows/:id/copy': { companyCodeId: 1 }, 'POST /api/workflows/:id/activate': { version: 1 }, 'POST /api/workflows/:id/retire': { version: 1 }, 'POST /api/approval-steps/:id/assign': { roleId: 1, reason: 'x' },
    'PUT /api/offers/:id/approval-plan': { version: 1, steps: [] }, 'PUT /api/contracts/:id/approval-plan': { version: 1, steps: [] }, 'PUT /api/contracts/:id/change/approval-plan': { version: 1, steps: [] },
    'PATCH /api/reports/:id': { ...report, version: 1 }, 'PATCH /api/erp': { version: 1, erpEnabled: false },
  };
  const [offer, contract] = await Promise.all(['offers', 'contracts'].map(async (name) => (await reader('GET', `/api/${name}/1`)).body.version));
  const wrong = [];
  for (const { method, url } of api.filter((a) => a.method !== 'GET' && !a.isPublic && !a.url.startsWith('/api/v1/') && !own.includes(a.url) && `${a.method} ${a.url}` !== 'POST /api/reports')) {
    const query = url.includes('/documents') && method === 'POST' ? '?type=other&name=a.pdf' : method === 'DELETE' && url.endsWith('/approval-plan') ? '?version=1' : '';
    const { status, body } = await reader(method, fill(url) + query, method === 'DELETE' ? undefined : inputs[`${method} ${url}`] ?? { version: url.includes('/contracts') ? contract : offer, ...(/cancel|approve|return|reject/.test(url) ? { comment: 'No' } : {}) });
    // This person sees every company code, so "not found" would hide a missing check.
    // The first contract has no change to decide on, and does not wait for approval.
    if (status !== 403 && !['no_change', 'not_submitted'].includes(body.code)) wrong.push(`${method} ${url}: ${status} ${JSON.stringify(body)}`);
  }
  expect(wrong).toEqual([]);
});

it('refuses every list and every new record to someone without the permission', async () => {
  for (const [name, def] of Object.entries(RESOURCES)) {
    const created = await reader('POST', `/api/data/${name}`, {});
    expect([403, 404], `new ${name}: ${JSON.stringify(created.body)}`).toContain(created.status);
    if (def.hidden) continue;
    for (const path of [`/api/data/${name}`, `/api/data/${name}/1`, `/api/data/${name}/1/changes`, `/api/files/${name}`]) {
      const { status } = await nobody('GET', path);
      expect([403, 404], `${path}: ${status}`).toContain(status);
    }
  }
});

it('shows someone without a role nothing at all', async () => {
  const empty = [];
  for (const { url } of api.filter((a) => a.method === 'GET' && !a.url.startsWith('/api/v1/') && !['/api/me', '/api/views', '/api/reports/values', '/api/workflows/people'].includes(a.url))) {
    const { status, body } = await nobody('GET', fill(url));
    if (![403, 404].includes(status)) empty.push([url, status, JSON.stringify(body)]);
  }
  // These answer everyone, with nothing in them.
  expect(empty).toEqual([
    ['/api/resources', 200, JSON.stringify({ resources: {} })], ['/api/approvals', 200, JSON.stringify({ items: [], isApprover: false })],
    ['/api/home', 200, JSON.stringify({ approvals: null, occupancy: null, permits: null, leases: null, rent: null })], ['/api/action-items', 200, JSON.stringify({ items: [], total: 0 })],
    ['/api/notifications', 200, JSON.stringify({ items: [], unread: 0 })], ['/api/reminders', 200, JSON.stringify({ isApprover: false, approvals: 0, permits: 0, unread: 0 })],
  ]);
});

it('keeps the pages of company codes and the statements from programs', async () => {
  await saveUser(t.db, { email: 'erp-person@example.test', displayName: 'ERP role', password: PASSWORD, roles: [{ code: 'ERP' }] });
  const [erpPerson, finance] = await Promise.all(['erp-person', 'finance'].map((name) => t.signIn(`${name}@example.test`)));
  // The pages of company codes, with their history, are for administrators.
  expect((await erpPerson('GET', '/api/data/company-codes/1/changes')).status).toBe(404);

  const journal = (await finance('GET', '/api/data/journals')).body.items[0];
  const statement = (user) => user('GET', `/api/journals/${journal.id}/statement`);
  expect((await statement(finance)).status).toBe(200);
  expect((await statement(erpPerson)).status).toBe(404);
});

it('keeps the currency of a company code once it has offers', async () => {
  const admin = await t.signIn('admin@example.test');
  const { body } = await admin('GET', '/api/data/company-codes/1');
  const other = (await admin('GET', '/api/options/company-codes/currencyCode')).body.items.find((c) => c.key !== body.currencyCode).key;
  expect((await admin('PATCH', '/api/data/company-codes/1', { version: body.version, currencyCode: other })).body.code).toBe('currency_in_use');
});
