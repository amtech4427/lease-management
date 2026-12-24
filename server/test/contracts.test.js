import { readdir } from 'node:fs/promises';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUser, cashFlowItem, changeLog, leaseOfferRevision, spaceAllocation, taxRate, workflow, workflowStep } from '../src/db/schema/index.js';
import { expireOffers } from '../src/services/offer.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, signLetter, startTestApp } from './helpers.js';

const PDF = Buffer.from('%PDF-1.7\nsigned copy');
let t, admin, officer, manager, manager2, finance, viewer, choices, c1000, c2000, standard;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;

beforeAll(async () => {
  t = await startTestApp();
  await saveUser(t.db, { email: 'manager2@example.test', displayName: 'Second Manager', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER' }, { code: 'FINANCE' }] });
  [admin, officer, manager, manager2, finance, viewer] = await Promise.all(['admin', 'leasing', 'manager', 'manager2', 'finance', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
  const companies = (await admin('GET', '/api/data/company-codes')).body.items;
  [c1000, c2000] = ['1000', '2000'].map((code) => companies.find((c) => c.code === code).id);
  [standard] = await t.db.select().from(workflow).where(and(eq(workflow.companyCodeId, c1000), eq(workflow.status, 'active')));
  choices = await offerChoices(officer, c1000, '&on=2027-01-01');
});
afterAll(() => t?.close());

const act = (user, offer, action, more = {}) => user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version, ...more });
const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const get = async (user, offer) => (await user('GET', `/api/offers/${offer.id}`)).body;
let nextSpace = 0;
/** An offer for a space of its own, unless one is given. */
async function draft({ space, amount = '1000', user = officer, start = '2027-01-01', end = '2027-12-31', validUntil = '2099-01-31' } = {}) {
  const free = choices.spaces.filter((s) => /^(BGC-01|CEB-01)/.test(s.text));
  const spaceId = space ?? free[(nextSpace += 1) + 4].key;
  return ok(user('POST', '/api/offers', {
    companyCodeId: c1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil, notes: 'Two parking slots',
    terms: { startDate: start, endDate: end, paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId, area: '100' }], conditions: [
      { conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount, frequency: 'monthly', outputTaxCodeId: pick('taxCodes', 'V12'), withholdingTaxCodeId: pick('taxCodes', 'W5') },
      { conditionTypeId: pick('conditionTypes', 'deposit'), calculation: 'rent_months', amount: '2', frequency: 'one_time' },
    ] },
  }));
}
const submitted = async (more) => { const o = await draft(more); return ok(act(more?.user ?? officer, o, 'submit')); };
const approved = async (more) => ok(act(manager, await submitted(more), 'approve'));
const accepted = async (more) => ok(act(officer, await signLetter(officer, await approved(more)), 'accept'));
const contract = async (more) => ok(act(officer, await accepted(more), 'convert'));
const upload = (user, c, { type = 'signed_contract', name = 'signed.pdf', content = PDF } = {}) =>
  user('POST', `/api/contracts/${c.id}/documents?type=${type}&name=${encodeURIComponent(name)}`, content);
const held = (where) => t.db.select().from(spaceAllocation).where(where);
const inbox = async (user) => (await user('GET', '/api/approvals')).body.items.map((i) => i.code);

describe('approval', () => {
  it('needs a different person for each step', async () => {
    const second = and(eq(workflowStep.workflowId, standard.id), eq(workflowStep.stageNo, 2));
    await t.db.update(workflowStep).set({ minimumAmount: null }).where(second);
    const active = (name, isActive) => t.db.update(appUser).set({ isActive }).where(eq(appUser.email, `${name}@example.test`));
    try {
      // Only one person is left, who holds the roles of both steps.
      for (const name of ['manager', 'finance']) await active(name, false);
      const offer = await draft();
      expect((await act(officer, offer, 'submit')).body).toMatchObject({ code: 'no_approver', message: expect.stringContaining('different') });
      await active('manager', true);
      const waiting = await ok(act(officer, offer, 'submit'));
      // The page says so before anyone tries.
      expect(await get(manager2, waiting)).toMatchObject({ canDecide: true, canApprove: false, approval: { isNeededLater: true } });
      expect(await get(manager, waiting)).toMatchObject({ canDecide: true, canApprove: true, approval: { isNeededLater: false } });
      expect((await act(manager2, waiting, 'approve')).body.code).toBe('needed_later');
      const next = await ok(act(manager, waiting, 'approve'));
      expect(await ok(act(manager2, next, 'approve'))).toMatchObject({ status: 'approved' });
    } finally {
      for (const name of ['manager', 'finance']) await active(name, true);
      await t.db.update(workflowStep).set({ minimumAmount: '10000000' }).where(second);
    }
    [manager, finance] = await Promise.all(['manager', 'finance'].map((name) => t.signIn(`${name}@example.test`)));
  });

  it('goes to the people who hold the role, never to the one who submitted', async () => {
    const offer = await submitted();
    expect(offer).toMatchObject({ status: 'submitted', canDecide: false, approval: { status: 'open', steps: [{ stageNo: 1, name: 'Leasing manager', decider: 'Leasing manager', status: 'open' }] } });
    expect(await inbox(manager)).toContain(offer.code);
    for (const user of [officer, finance, viewer]) expect(await inbox(user)).not.toContain(offer.code);
    expect((await act(officer, offer, 'approve')).status).toBe(403);
    expect((await act(viewer, offer, 'approve')).status).toBe(404);
    expect((await get(manager, offer)).canDecide).toBe(true);
    const done = await ok(act(manager, offer, 'approve', { comment: 'Good tenant' }));
    expect(done).toMatchObject({ status: 'approved', canAccept: true, approval: { status: 'approved', isMyTurn: false, steps: [{ status: 'approved', decidedBy: 'Sample Leasing Manager', comment: 'Good tenant' }] } });
    expect(await inbox(manager)).not.toContain(offer.code);
    expect((await act(manager, done, 'approve')).body.code).toBe('not_submitted');

    const own = await submitted({ user: manager });
    expect(await inbox(manager)).not.toContain(own.code);
    expect((await act(manager, own, 'approve')).body.code).toBe('second_person');
    expect(await inbox(manager2)).toContain(own.code);

    // Also not when a colleague submits it again after it was returned.
    const returned = await ok(act(manager2, own, 'return', { comment: 'Check the dates' }));
    const again = await ok(act(officer, await ok(act(officer, returned, 'revise')), 'submit'));
    expect(await inbox(manager)).not.toContain(own.code);
    expect((await act(manager, again, 'approve')).body.code).toBe('second_person');
    expect(await inbox(manager2)).toContain(own.code);
  });

  it('asks the second step only above its minimum, in order, and from another person', async () => {
    expect((await submitted({ amount: '8333.33' })).approval.steps).toHaveLength(1);
    // Twelve months at 100 sqm × 8,333.3334 is exactly above ten million.
    let offer = await submitted({ amount: '8333.3334' });
    expect(offer.approval.steps.map((s) => s.name)).toEqual(['Leasing manager', 'Finance']);
    expect(await inbox(finance)).not.toContain(offer.code);
    expect((await act(finance, offer, 'approve')).status).toBe(403);
    offer = await ok(act(manager2, offer, 'approve'));
    expect(offer).toMatchObject({ status: 'submitted', canDecide: false });
    expect(await held(eq(spaceAllocation.offerId, offer.id))).toEqual([]);
    // The second manager also holds the finance role, but already decided the first step.
    expect((await act(manager2, offer, 'approve')).body.code).toBe('second_person');
    expect(await inbox(manager2)).not.toContain(offer.code);
    expect(await inbox(finance)).toContain(offer.code);
    expect((await ok(act(finance, offer, 'approve'))).status).toBe('approved');
    expect(await held(eq(spaceAllocation.offerId, offer.id))).toMatchObject([{ kind: 'reserved', validFrom: '2027-01-01', validTo: '2027-12-31' }]);
  });

  it('returns for a new revision or rejects for good, always with a reason', async () => {
    const offer = await submitted();
    expect((await act(manager, offer, 'return')).body.fields).toHaveProperty('comment');
    expect((await act(manager, offer, 'reject', { comment: '  ' })).status).toBe(400);
    const returned = await ok(act(manager, offer, 'return', { comment: 'Rent is too low' }));
    expect(returned).toMatchObject({ status: 'returned', approval: { status: 'returned', steps: [{ status: 'returned', comment: 'Rent is too low' }] } });
    const again = await ok(act(officer, returned, 'revise'));
    expect(again).toMatchObject({ status: 'draft', revisionNo: 2, approval: null });
    const second = await ok(act(officer, again, 'submit'));
    const rejected = await ok(act(manager, second, 'reject', { comment: 'No' }));
    expect(rejected.status).toBe('rejected');
    for (const action of ['revise', 'withdraw', 'accept', 'submit']) expect((await act(officer, rejected, action)).status, action).toBe(409);
    const { items } = (await officer('GET', `/api/data/offers/${offer.id}/changes`)).body;
    expect(items.map((i) => i.action)).toEqual(['rejected', 'submitted', 'revised', 'returned', 'submitted', 'created']);
    expect(items[3].changes.comment.to).toBe('Rent is too low');
  });

  it('refuses a stale decision and an offer without anyone to approve it', async () => {
    const offer = await submitted();
    await ok(act(manager, offer, 'approve'));
    expect((await act(manager2, offer, 'approve')).body.code).toBe('changed_elsewhere');
    const next = await draft();
    const steps = await t.db.select().from(workflowStep).where(eq(workflowStep.workflowId, standard.id));
    await t.db.update(workflowStep).set({ minimumAmount: '99999999' }).where(eq(workflowStep.workflowId, standard.id));
    expect((await act(officer, next, 'submit')).body.code).toBe('no_approval_step');
    await t.db.update(workflowStep).set({ minimumAmount: null }).where(eq(workflowStep.id, steps.find((s) => s.stageNo === 1).id));
    await t.db.update(workflowStep).set({ minimumAmount: '10000000' }).where(eq(workflowStep.id, steps.find((s) => s.stageNo === 2).id));
    const managers = ['manager@example.test', 'manager2@example.test'];
    for (const email of managers) await t.db.update(appUser).set({ isActive: false }).where(eq(appUser.email, email));
    expect((await act(officer, next, 'submit')).body.code).toBe('no_approver');
    for (const email of managers) await t.db.update(appUser).set({ isActive: true }).where(eq(appUser.email, email));
  });

  it('keeps the steps of a running request when the setup changes', async () => {
    const offer = await submitted();
    const roles = (await admin('GET', '/api/data/roles?top=100')).body.items;
    const changed = await ok(admin('POST', `/api/workflows/${standard.id}/change`));
    const steps = changed.steps.map((s) => ({ ...s, roleId: roles.find((r) => r.code === 'FINANCE').id })).map(({ key, name, stageNo, roleId, userId, minimumAmount, isMandatory }) => ({ key, name, stageNo, roleId, userId, minimumAmount, isMandatory }));
    const saved = await ok(admin('PATCH', `/api/workflows/${changed.id}`, { version: changed.version, name: 'Finance only', steps }));
    await ok(admin('POST', `/api/workflows/${changed.id}/activate`, { version: saved.version, acceptWarnings: true }));
    expect((await get(manager, offer)).canDecide).toBe(true);
    expect((await ok(act(officer, await draft(), 'submit'))).approval.steps[0].decider).toBe('Finance');
    await t.db.update(workflow).set({ status: 'retired' }).where(eq(workflow.id, changed.id));
    await t.db.update(workflow).set({ status: 'active' }).where(eq(workflow.id, standard.id));
  });

  it('gives a new company code its first step', async () => {
    const company = await ok(admin('POST', '/api/data/company-codes', { code: '9000', name: 'Third', countryCode: 'SG', currencyCode: 'SGD' }));
    const [own] = (await admin('GET', `/api/data/workflows?companyCodeId=${company.id}`)).body.items;
    expect(own).toMatchObject({ workflowStatus: 'active', workflowKind: 'all', contractTypeId: null });
    expect((await admin('GET', `/api/workflows/${own.id}`)).body.steps).toMatchObject([{ stageNo: 1, decider: 'Leasing manager', isMandatory: true }]);
  });
});

describe('reservation', () => {
  it('lets only one of two simultaneous approvals have the space', async () => {
    const space = pick('spaces', 'MKT-02/201');
    const [a, b] = [await submitted({ space }), await submitted({ space, start: '2027-12-31', end: '2028-12-30' })];
    const results = await Promise.all([act(manager, a, 'approve'), act(manager2, b, 'approve')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = results.find((r) => r.status === 409);
    expect(lost.body.code).toBe('space_taken');
    expect(await held(eq(spaceAllocation.spaceId, space))).toHaveLength(1);
    const loser = results[0].status === 409 ? a : b;
    const now = await get(manager, loser);
    // The refused approval left nothing behind.
    expect(now).toMatchObject({ status: 'submitted', version: loser.version, approval: { status: 'open', steps: [{ status: 'open' }] } });
    expect(now.taken).toEqual([{ spaceText: 'MKT-02/201', holder: (loser === a ? b : a).code }]);
    expect((await act(manager, now, 'approve')).body.message).toContain('MKT-02/201');
  });

  it('refuses overlapping rows in the database itself', async () => {
    const [row] = await held(eq(spaceAllocation.spaceId, pick('spaces', 'MKT-02/201')));
    const { id, ...copy } = row;
    await expect(t.db.insert(spaceAllocation).values(copy)).rejects.toMatchObject({ cause: { constraint: 'space_allocation_no_overlap' } });
    await t.db.insert(spaceAllocation).values({ ...copy, validFrom: '2035-01-01', validTo: '2035-12-31' });
  });

  it('allows the next lease to start the day after', async () => {
    const space = pick('spaces', 'MKT-02/102');
    await approved({ space });
    expect((await approved({ space, start: '2028-01-01', end: '2028-12-31' })).status).toBe('approved');
  });

  it('frees the space when the offer is revised, withdrawn or runs out', async () => {
    const space = pick('spaces', 'MKT-02/103');
    const free = async () => expect(await held(eq(spaceAllocation.spaceId, space))).toEqual([]);
    const first = await approved({ space });
    expect(await held(eq(spaceAllocation.spaceId, space))).toHaveLength(1);
    const revised = await ok(act(officer, first, 'revise'));
    await free();
    await ok(act(officer, revised, 'withdraw'));
    await ok(act(officer, await accepted({ space }), 'withdraw'));
    await free();

    const waiting = await approved({ space });
    const kept = await accepted();
    for (const o of [waiting, kept]) await t.db.update(leaseOfferRevision).set({ validUntil: '2020-01-01' }).where(eq(leaseOfferRevision.offerId, o.id));
    expect((await act(officer, waiting, 'accept')).body.code).toBe('expired');
    // Approving a competing offer clears offers that ran out first, even before the hourly job.
    expect((await approved({ space })).status).toBe('approved');
    expect(await get(officer, waiting)).toMatchObject({ status: 'expired', canRevise: true, canAccept: false });
    expect(await get(officer, kept)).toMatchObject({ status: 'accepted' });
    expect(await expireOffers(t.db)).toBe(0);
    const [entry] = await t.db.select().from(changeLog).where(and(eq(changeLog.entityType, 'lease_offer'), eq(changeLog.entityId, waiting.id), eq(changeLog.action, 'expired')));
    expect(entry.userId).toBeNull();
  });

  it('does not approve an offer that is no longer valid', async () => {
    const offer = await submitted();
    await t.db.update(leaseOfferRevision).set({ validUntil: '2020-01-01' }).where(eq(leaseOfferRevision.offerId, offer.id));
    expect((await act(manager, offer, 'approve')).body.code).toBe('expired');
    expect((await ok(act(manager, offer, 'return', { comment: 'Extend it' }))).status).toBe('returned');
  });
});

describe('contracts', () => {
  it('copies the approved terms and leaves them out of reach', async () => {
    const offer = await accepted();
    expect((await act(viewer, offer, 'convert')).status).toBe(404);
    expect((await act(finance, offer, 'convert')).status).toBe(403);
    const made = await ok(act(officer, offer, 'convert'));
    expect(made).toMatchObject({ status: 'draft', offerCode: offer.code, notes: 'Two parking slots', partnerName: 'Bayanihan Coffee Roasters, Inc.', canActivate: true });
    expect(made.code).toMatch(/^LC-\d{5}$/);
    expect(made.schedule.items).toEqual(offer.schedule.items);
    const strip = ({ terms }) => ({ ...terms, conditions: terms.conditions.map(({ id, ...c }) => c) });
    expect(strip(made)).toEqual(strip(offer));
    expect(made.terms.conditions[0].id).not.toBe(offer.terms.conditions[0].id);
    const after = await get(officer, offer);
    expect(after).toMatchObject({ status: 'converted', contract: { id: made.id, code: made.code }, canWithdraw: false, canRevise: false, canConvert: false });
    expect((await act(officer, after, 'convert')).body.code).toBe('not_accepted');
    expect((await officer('PATCH', `/api/data/contracts/${made.id}`, { version: 1, code: 'X' })).status).toBe(403);
    expect((await officer('GET', '/api/resources')).body.resources.contracts).toMatchObject({ canCreate: false, ownPage: 'contract' });
    const row = (await officer('GET', `/api/data/contracts?search=${made.code}`)).body.items[0];
    expect(row).toMatchObject({ contractStatus: 'draft', offerCode: offer.code, startDate: '2027-01-01', totalRent: '1200000.0000' });
  });

  it('needs a signing date and a signed copy, then keeps the final schedule', async () => {
    const made = await contract();
    const activate = (c, signedOn, user = officer) => user('POST', `/api/contracts/${c.id}/activate`, { version: c.version, signedOn });
    expect((await activate(made, null)).body.fields).toHaveProperty('signedOn');
    expect((await activate(made, '2999-01-01')).body.fields).toHaveProperty('signedOn');
    expect((await activate(made, '2026-01-05')).body.code).toBe('no_signed_copy');
    await ok(upload(officer, made, { type: 'other' }));
    expect((await activate(made, '2026-01-05')).body.code).toBe('no_signed_copy');
    const ready = await ok(upload(officer, made));
    expect((await activate(ready, '2026-01-05', finance)).status).toBe(403);
    const active = await ok(activate(ready, '2026-01-05'));
    expect(active).toMatchObject({ status: 'active', signedOn: '2026-01-05', canActivate: false, canCancel: false, canUpload: true });
    expect(active.schedule).toEqual(made.schedule);
    expect(await held(eq(spaceAllocation.contractId, made.id))).toMatchObject([{ kind: 'leased' }]);
    expect((await activate(active, '2026-01-05')).body.code).toBe('not_draft');
    expect((await officer('POST', `/api/contracts/${made.id}/cancel`, { version: active.version, comment: 'x' })).body.code).toBe('not_draft');
    expect((await officer('DELETE', `/api/contracts/${made.id}/documents/${active.documents[0].id}`)).body.code).toBe('not_draft');

    // A later tax rate no longer changes what is stored.
    const [rate] = await t.db.select().from(taxRate).where(eq(taxRate.rate, '12'));
    await t.db.update(taxRate).set({ rate: '15' }).where(eq(taxRate.id, rate.id));
    expect((await officer('GET', `/api/contracts/${made.id}`)).body.schedule).toEqual(made.schedule);
    await t.db.update(taxRate).set({ rate: '12' }).where(eq(taxRate.id, rate.id));
    const [{ count }] = await t.db.select({ count: sql`count(*)::int` }).from(cashFlowItem);
    expect(count).toBeGreaterThan(0);
  });

  it('cancels a draft with a reason and frees its space', async () => {
    const made = await contract();
    const cancel = (comment) => officer('POST', `/api/contracts/${made.id}/cancel`, { version: made.version, comment });
    expect((await cancel('')).body.fields).toHaveProperty('comment');
    const done = await ok(cancel('Tenant left'));
    expect(done).toMatchObject({ status: 'cancelled', canUpload: false, canActivate: false });
    expect(await held(eq(spaceAllocation.contractId, made.id))).toEqual([]);
    expect((await upload(officer, made)).status).toBe(403);
  });
});

describe('documents', () => {
  it('accepts what is really a PDF, JPG or PNG and nothing else', async () => {
    const made = await contract();
    const before = (await readdir(t.filesDir)).length;
    for (const content of [Buffer.from('<html><script>'), Buffer.from('MZ program'), Buffer.from('%PDF')])
      expect((await upload(officer, made, { content })).status).toBe(400);
    expect((await officer('POST', `/api/contracts/${made.id}/documents?type=other&name=a.pdf`, { a: 1 })).status).toBe(400);
    expect((await upload(officer, made, { type: 'secret' })).status).toBe(400);
    expect((await upload(officer, made, { content: Buffer.concat([PDF, Buffer.alloc(20 * 1024 * 1024)]) })).status).toBe(413);
    expect((await upload(finance, made)).status).toBe(403);
    expect((await upload(viewer, made)).status).toBe(404);
    expect((await readdir(t.filesDir)).length).toBe(before);

    // Named after what it is, without any folder.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const { documents } = await ok(upload(officer, made, { name: '../../etc/Señas "1".exe', content: png, type: 'other' }));
    expect(documents).toMatchObject([{ fileName: 'Señas 1.exe.png', size: 10, uploadedBy: 'Sample Leasing Officer', canRemove: true }]);
    const file = await finance('GET', `/api/contracts/${made.id}/documents/${documents[0].id}`);
    expect(file.body.equals(png)).toBe(true);
    expect(file.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    expect(file.headers['content-disposition']).toMatch(/^attachment; .*filename\*=UTF-8''Se%C3%B1as%201\.exe\.png$/);
    expect((await viewer('GET', `/api/contracts/${made.id}/documents/${documents[0].id}`)).status).toBe(404);
    // A document is only found under its own contract.
    const other = await contract();
    expect((await officer('GET', `/api/contracts/${other.id}/documents/${documents[0].id}`)).status).toBe(404);
    expect((await ok(officer('DELETE', `/api/contracts/${made.id}/documents/${documents[0].id}`))).documents).toEqual([]);
    // The second contract came with the signed letter of its offer.
    expect((await readdir(t.filesDir)).length).toBe(before + 1);
  });
});

describe('access', () => {
  it('hides offers, contracts and approvals of other company codes', async () => {
    const mine = (await viewer('GET', '/api/data/contracts')).body.items;
    expect([...new Set(mine.map((c) => c.companyCodeId))]).toEqual([c2000]);
    const [theirs] = (await admin('GET', `/api/data/contracts?companyCodeId=${c1000}`)).body.items;
    for (const path of ['', '/print', '/schedule']) expect((await viewer('GET', `/api/contracts/${theirs.id}${path}`)).status).toBe(404);
    expect((await officer('GET', `/api/contracts/${mine[0].id}`)).status).toBe(404);
    expect((await viewer('POST', `/api/contracts/${mine[0].id}/cancel`, { version: mine[0].version, comment: 'x' })).status).toBe(403);
    expect(await inbox(viewer)).toEqual([]);
  });
});

describe('printouts', () => {
  const text = async (user, path) => { const r = await user('GET', path); expect(r.status, r.body.toString()).toBe(200); return r.body.toString(); };

  it('saves the letter of an approved offer', async () => {
    const offer = await submitted();
    const path = `/api/offers/${offer.id}/letter`;
    expect(await text(officer, path)).toContain('FOR APPROVAL');
    const done = await ok(act(manager, offer, 'approve'));
    const first = await text(officer, path);
    expect(first).not.toContain('class="notice"');
    const template = (await admin('GET', '/api/data/document-templates?search=OFFER')).body.items[0];
    await ok(admin('PATCH', `/api/data/document-templates/${template.id}`, { version: template.version, body: 'Something else' }));
    expect(await text(officer, path)).toBe(first);
    await ok(act(officer, done, 'revise'));
    const old = await text(officer, `${path}?revision=1`);
    expect(old).toContain('REPLACED');
    expect(old).toContain('We are pleased');
    expect(await text(officer, path)).toContain('Something else');
  });

  it('prints the contract to sign and its schedule', async () => {
    const made = await contract();
    const html = await text(officer, `/api/contracts/${made.id}/print`);
    for (const part of [made.code, 'Two parking slots', 'PHP 1,200,000.00', '____', 'Annex: payment schedule']) expect(html).toContain(part);
    expect(html).not.toMatch(/\{\{|<!--notice-->|class="notice"/);
    // Someone who only reads sees today's wording, but does not replace what was printed.
    const contractTemplate = (await admin('GET', '/api/data/document-templates?search=CONTRACT')).body.items[0];
    await ok(admin('PATCH', `/api/data/document-templates/${contractTemplate.id}`, { version: contractTemplate.version, body: 'Another wording' }));
    expect(await text(finance, `/api/contracts/${made.id}/print`)).toContain('Another wording');
    const schedule = await text(viewer, `/api/contracts/${(await viewer('GET', '/api/data/contracts')).body.items[0].id}/schedule`);
    expect(schedule).toContain('not in force yet');
    const ready = await ok(upload(officer, made));
    await ok(officer('POST', `/api/contracts/${made.id}/activate`, { version: ready.version, signedOn: '2026-01-05' }));
    // What was printed for signing stays as it was.
    const template = (await admin('GET', '/api/data/document-templates?search=CONTRACT')).body.items[0];
    await ok(admin('PATCH', `/api/data/document-templates/${template.id}`, { version: template.version, name: 'Renamed', body: 'Something else' }));
    expect(await text(officer, `/api/contracts/${made.id}/print`)).toBe(html);
    expect(await text(officer, `/api/contracts/${made.id}/schedule`)).not.toContain('class="notice"');
    const wrong = await admin('PATCH', `/api/data/document-templates/${template.id}`, { version: template.version + 1, body: '{{offer.validUntil}}' });
    expect(wrong.body.fields.body).toContain('{{offer.validUntil}}');
  });
});
