import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUser, notification, role, userRole } from '../src/db/schema/index.js';
import { deleteOldNotifications } from '../src/services/notification.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, signLetter, startTestApp } from './helpers.js';

/* The bell: what happened and concerns one person, and the work that is open now. */

let t, admin, officer, manager, finance, viewer, choices, c1000;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
const ok = async (promise) => { const { status, body } = await promise; expect(status, JSON.stringify(body)).toBeLessThan(300); return body; };
const act = (user, offer, action, more = {}) => user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version, ...more });
const bell = (user) => ok(user('GET', '/api/notifications'));
const about = async (user, offer) => (await bell(user)).items.filter((n) => n.resource === 'offers' && n.recordId === offer.id);
const unread = async (user) => (await ok(user('GET', '/api/reminders'))).unread;
const todo = async (user, kind, query = '') => (await ok(user('GET', `/api/action-items${query}`))).items.find((i) => i.kind === kind) ?? { total: 0, items: [] };

let nextSpace = 0;
async function submitted({ amount = '1000' } = {}) {
  const spaceId = choices.spaces.filter((s) => /^(BGC-01|CEB-01)/.test(s.text))[(nextSpace += 1)].key;
  const offer = await ok(officer('POST', '/api/offers', {
    companyCodeId: c1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: '2099-01-31', notes: null,
    terms: { startDate: '2027-01-01', endDate: '2027-12-31', paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId, area: '100' }], conditions: [{ conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount, frequency: 'monthly' }] },
  }));
  return ok(act(officer, offer, 'submit'));
}

beforeAll(async () => {
  t = await startTestApp();
  await saveUser(t.db, { email: 'manager2@example.test', displayName: 'Second Manager', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER' }] });
  [admin, officer, manager, finance, viewer] = await Promise.all(['admin', 'leasing', 'manager', 'finance', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
  c1000 = (await ok(admin('GET', '/api/data/company-codes'))).items.find((c) => c.code === '1000').id;
  choices = await offerChoices(officer, c1000, '&on=2027-01-01');
});
afterAll(() => t?.close());

describe('notifications', () => {
  it('tell approvers of their step, and the person who submitted of the decision', async () => {
    const before = await unread(manager);
    const offer = await submitted();
    expect(await about(manager, offer)).toMatchObject([{ kind: 'to_approve', code: offer.code, versionNo: 1, name: 'Bayanihan Coffee Roasters, Inc.', actor: 'Sample Leasing Officer', isRead: false }]);
    expect(await unread(manager)).toBe(before + 1);
    // Nobody hears of what they did themselves, or of a step that is not theirs.
    expect(await about(officer, offer)).toEqual([]);
    expect(await about(finance, offer)).toEqual([]);

    const second = await t.signIn('manager2@example.test');
    expect(await about(second, offer)).toHaveLength(1);
    await ok(act(manager, offer, 'return', { comment: 'Lower the rent' }));
    // Decided: nothing is left to do for the other manager.
    expect(await about(second, offer)).toMatchObject([{ isRead: true }]);
    expect(await unread(manager)).toBe(before);
    expect(await about(officer, offer)).toMatchObject([{ kind: 'returned', comment: 'Lower the rent', actor: 'Sample Leasing Manager' }]);
  });

  it('come to the second approver once the first has decided', async () => {
    const offer = await submitted({ amount: '20000' });
    expect(await about(finance, offer)).toEqual([]);
    const next = await ok(act(manager, offer, 'approve'));
    expect(next.status).toBe('submitted');
    expect(await about(finance, offer)).toMatchObject([{ kind: 'to_approve' }]);
    expect(await about(officer, offer)).toEqual([]);
    await ok(act(finance, next, 'approve'));
    expect(await about(officer, offer)).toMatchObject([{ kind: 'approved' }]);
  });

  it('are withdrawn with the offer', async () => {
    const offer = await submitted();
    await ok(act(officer, offer, 'withdraw'));
    expect(await about(manager, offer)).toMatchObject([{ isRead: true }]);
  });

  it('are read one by one or all at once, and only one’s own', async () => {
    const offer = await submitted();
    const [mine] = await about(manager, offer);
    await ok(officer('POST', '/api/notifications/read', { ids: [mine.id] }));
    expect((await about(manager, offer))[0].isRead).toBe(false);
    await ok(manager('POST', '/api/notifications/read', { ids: [mine.id] }));
    expect((await about(manager, offer))[0].isRead).toBe(true);
    await submitted();
    expect(await unread(manager)).toBeGreaterThan(0);
    await ok(manager('POST', '/api/notifications/read', { all: true }));
    expect(await unread(manager)).toBe(0);
    expect((await manager('POST', '/api/notifications/read', {})).status).toBe(400);
  });

  it('show nothing of records the person may no longer see', async () => {
    const offer = await submitted();
    const second = await t.signIn('manager2@example.test');
    expect(await about(second, offer)).toHaveLength(1);
    const [person] = await t.db.select().from(appUser).where(eq(appUser.email, 'manager2@example.test'));
    const [erp] = await t.db.select().from(role).where(eq(role.code, 'ERP'));
    await t.db.update(userRole).set({ roleId: erp.id }).where(eq(userRole.userId, person.id));
    const again = await t.signIn('manager2@example.test');
    expect((await bell(again)).items).toEqual([]);
    expect(await unread(again)).toBe(0);
  });

  it('tell the person who is given a step', async () => {
    const offer = await submitted();
    const step = (await ok(manager('GET', `/api/offers/${offer.id}`))).approval.steps[0];
    const [person] = await t.db.select().from(appUser).where(eq(appUser.email, 'finance@example.test'));
    await ok(admin('POST', `/api/approval-steps/${step.id}/assign`, { userId: person.id, reason: 'On leave' }));
    expect(await about(finance, offer)).toMatchObject([{ kind: 'assigned', comment: 'On leave', isRead: false }]);
    expect((await about(manager, offer))[0].isRead).toBe(true);
  });

  it('are deleted after a while', async () => {
    await t.db.update(notification).set({ createdAt: sql`now() - interval '91 days'` });
    const [{ open }] = (await t.db.execute(sql`select count(*)::int as open from notification where read_at is null`)).rows;
    await deleteOldNotifications(t.db);
    expect((await t.db.select().from(notification)).length).toBe(open);
    await t.db.update(notification).set({ createdAt: sql`now() - interval '366 days'` });
    await deleteOldNotifications(t.db);
    expect(await t.db.select().from(notification)).toEqual([]);
  });
});

describe('people with several steps', () => {
  it('hear once, and nothing is left when they cannot decide any more', async () => {
    const { roles } = await ok(admin('GET', `/api/workflows/people?companyCodeId=${c1000}&subjectKind=activation`));
    const roleId = roles.find((r) => r.text === 'Leasing manager').key;
    // The test before took this role away from the second manager.
    await t.db.update(userRole).set({ roleId }).where(eq(userRole.userId, (await t.db.select().from(appUser).where(eq(appUser.email, 'manager2@example.test')))[0].id));
    const second = await t.signIn('manager2@example.test');
    const contract = (await ok(officer('GET', `/api/data/contracts?contractStatus=draft&companyCodeId=${c1000}`))).items[0];
    await ok(officer('POST', `/api/contracts/${contract.id}/documents?type=signed_contract&name=a.pdf`, Buffer.from('%PDF-1.7\nx')));
    const step = (name) => ({ name, stageNo: 1, roleId, userId: null, minimumAmount: null, isMandatory: true });
    const head = { name: 'Two together', subjectKind: 'activation', contractTypeId: null };
    const made = await ok(admin('POST', '/api/workflows', { companyCodeId: c1000, ...head }));
    const saved = await ok(admin('PATCH', `/api/workflows/${made.id}`, { version: made.version, ...head, steps: [step('First'), step('Second')] }));
    const active = await ok(admin('POST', `/api/workflows/${made.id}/activate`, { version: saved.version, acceptWarnings: true }));
    const { version } = await ok(officer('GET', `/api/contracts/${contract.id}`));
    let now = await ok(officer('POST', `/api/contracts/${contract.id}/submit`, { version }));
    const mine = async (user) => (await bell(user)).items.filter((n) => n.resource === 'contracts' && n.recordId === contract.id);
    expect(await mine(manager)).toMatchObject([{ isRead: false }]);
    expect(await mine(second)).toMatchObject([{ isRead: false }]);
    const [first, other] = (await ok(manager('GET', `/api/contracts/${contract.id}`))).approval.steps;
    now = await ok(manager('POST', `/api/contracts/${contract.id}/approve`, { version: now.version, stepId: first.id }));
    expect(await mine(manager)).toMatchObject([{ isRead: true }]);
    expect(await mine(second)).toMatchObject([{ isRead: false }]);
    now = await ok(second('POST', `/api/contracts/${contract.id}/approve`, { version: now.version, stepId: other.id }));
    expect(await mine(second)).toMatchObject([{ isRead: true }]);
    // Taken back, the old approval no longer counts and is not shown as if it did.
    now = await ok(officer('GET', `/api/contracts/${contract.id}`));
    expect(now.approval.status).toBe('approved');
    expect((await ok(officer('POST', `/api/contracts/${contract.id}/take-back`, { version: now.version }))).approval).toBe(null);
    await t.db.execute(sql`update workflow set status = 'retired' where id = ${active.id}`);
  });
});

describe('action items', () => {
  const has = async (user, kind, offer, field = 'recordId') => (await todo(user, kind, '?top=100')).items.some((i) => i[field] === offer.id);

  it('follow an offer until its contract is in force', async () => {
    let offer = await submitted();
    expect(await has(manager, 'approve', offer)).toBe(true);
    offer = await ok(act(manager, offer, 'return', { comment: 'Again' }));
    expect(await has(manager, 'approve', offer)).toBe(false);
    expect(await has(officer, 'returned', offer)).toBe(true);
    offer = await ok(act(officer, await ok(act(officer, offer, 'revise')), 'submit'));
    expect(await has(officer, 'returned', offer)).toBe(false);
    offer = await ok(act(manager, offer, 'approve'));
    expect((await todo(officer, 'accept', '?top=100')).items.find((i) => i.recordId === offer.id)).toMatchObject({ resource: 'offers', code: offer.code, name: 'Bayanihan Coffee Roasters, Inc.', dueOn: '2099-01-31' });
    offer = await ok(act(officer, await signLetter(officer, offer), 'accept'));
    expect(await has(officer, 'accept', offer)).toBe(false);
    expect(await has(officer, 'convert', offer)).toBe(true);
    const contract = await ok(act(officer, offer, 'convert'));
    expect(await has(officer, 'convert', offer)).toBe(false);
    expect(await has(officer, 'sign', contract)).toBe(true);
    await ok(officer('POST', `/api/contracts/${contract.id}/documents?type=signed_contract&name=a.pdf`, Buffer.from('%PDF-1.7\nx')));
    expect(await has(officer, 'sign', contract)).toBe(false);
    expect(await has(officer, 'activate', contract)).toBe(true);
    await ok(officer('POST', `/api/contracts/${contract.id}/activate`, { version: contract.version, signedOn: '2026-01-05' }));
    expect(await has(officer, 'activate', contract)).toBe(false);
  });

  it('ask for a submission where activation needs approval', async () => {
    const role1 = (await t.db.select().from(role).where(eq(role.code, 'LEASING_MANAGER')))[0].id;
    const [draft] = (await ok(officer('GET', '/api/data/contracts?contractStatus=draft'))).items;
    await ok(officer('POST', `/api/contracts/${draft.id}/documents?type=signed_contract&name=a.pdf`, Buffer.from('%PDF-1.7\nx')));
    expect(await has(officer, 'activate', draft)).toBe(true);
    const head = { name: 'Before activation', subjectKind: 'activation', contractTypeId: null };
    const made = await ok(admin('POST', '/api/workflows', { companyCodeId: draft.companyCodeId, ...head }));
    const saved = await ok(admin('PATCH', `/api/workflows/${made.id}`, { version: made.version, ...head, steps: [{ name: 'Check', stageNo: 1, roleId: role1, userId: null, minimumAmount: null, isMandatory: true }] }));
    await ok(admin('POST', `/api/workflows/${made.id}/activate`, { version: saved.version, acceptWarnings: true }));
    expect(await has(officer, 'activate', draft)).toBe(false);
    expect(await has(officer, 'submit', draft)).toBe(true);
    const contract = await ok(officer('GET', `/api/contracts/${draft.id}`));
    await ok(officer('POST', `/api/contracts/${draft.id}/submit`, { version: contract.version }));
    expect(await has(officer, 'submit', draft)).toBe(false);
    expect((await todo(manager, 'approve', '?top=100')).items.find((i) => i.resource === 'contracts' && i.recordId === draft.id)).toMatchObject({ code: draft.code, versionNo: 1, changeKind: 'activation' });
    expect((await bell(manager)).items[0]).toMatchObject({ kind: 'to_approve', resource: 'contracts', recordId: draft.id, changeKind: 'activation' });
  });

  it('ask only for permits the person may renew', async () => {
    const roles = await t.db.select().from(role);
    const id = (code) => roles.find((r) => r.code === code).id;
    await saveUser(t.db, { email: 'mixed@example.test', displayName: 'Mixed', password: PASSWORD, roles: [{ code: 'VIEWER' }] });
    const [person] = await t.db.select().from(appUser).where(eq(appUser.email, 'mixed@example.test'));
    const permits = (await ok(admin('GET', '/api/data/permits?top=100'))).items.filter((p) => ['expired', 'expiring'].includes(p.permitStatus));
    const companies = (await ok(admin('GET', '/api/data/company-codes'))).items;
    const due = async (c) => (await Promise.all(['expired', 'expiring'].map((s) => ok(admin('GET', `/api/data/permits?permitStatus=${s}&companyCodeIds=${c.id}`))))).reduce((sum, { total }) => sum + total, 0);
    const perCompany = await Promise.all(companies.map(async (c) => ({ id: c.id, total: await due(c) })));
    const chosen = perCompany.find((c) => c.total > 0 && c.total < permits.length) ?? perCompany.find((c) => c.total === 0);
    await t.db.insert(userRole).values({ userId: person.id, roleId: id('MASTER_DATA'), companyCodeId: chosen.id });
    const mixed = await t.signIn('mixed@example.test');
    expect((await ok(mixed('GET', '/api/data/permits?top=100'))).items.length).toBeGreaterThan(chosen.total);
    expect((await todo(mixed, 'permit')).total).toBe(chosen.total);
  });

  it('show only work the person may do, in all their company codes, without amounts', async () => {
    const { items } = await ok(viewer('GET', '/api/action-items'));
    expect(items).toEqual([]);
    const all = await ok(officer('GET', '/api/action-items'));
    expect(all.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toMatch(/amount|rent/i);
    expect(all.items.every((i) => i.total > 0 && i.items.length <= 3)).toBe(true);
    // The officer works in one company code, the administrator in all.
    expect((await ok(admin('GET', '/api/action-items'))).total).toBeGreaterThan(all.total);
  });
});
