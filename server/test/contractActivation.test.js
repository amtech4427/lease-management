import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeLog, issuedDocument, leaseContractVersion, role } from '../src/db/schema/index.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, signLetter, startTestApp } from './helpers.js';

/* Approval before a contract is put into force. It is off until an administrator activates a workflow for it. */

const PDF = Buffer.from('%PDF-1.7\nsigned copy');
let t, admin, officer, officer2, manager, choices, c1000, roles;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
const ok = async (promise) => { const { status, body } = await promise; expect(status, JSON.stringify(body)).toBeLessThan(300); return body; };
const get = (user, c) => ok(user('GET', `/api/contracts/${c.id}`));
/** A step with the newest version, so that tests say only what matters. */
const act = async (user, c, action, more = {}) => user('POST', `/api/contracts/${c.id}/${action}`, { version: (await get(officer, c)).version, ...more });
const sign = (user, c) => user('POST', `/api/contracts/${c.id}/documents?type=signed_contract&name=signed.pdf`, PDF);
const activate = (user, c) => act(user, c, 'activate', { signedOn: '2026-01-05' });
const inbox = async (user) => (await ok(user('GET', '/api/approvals'))).items.filter((i) => i.changeKind === 'activation');

let nextSpace = 0;
async function draft() {
  const spaceId = choices.spaces.filter((s) => /^(BGC-01|CEB-01)/.test(s.text))[(nextSpace += 1)].key;
  let offer = await ok(officer('POST', '/api/offers', {
    companyCodeId: c1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: '2099-01-31', notes: null,
    terms: { startDate: '2027-01-01', endDate: '2027-12-31', paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId, area: '100' }], conditions: [{ conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount: '1000', frequency: 'monthly' }] },
  }));
  for (const [user, action] of [[officer, 'submit'], [manager, 'approve'], [officer, 'accept'], [officer, 'convert']]) {
    if (action === 'accept') offer = await signLetter(officer, offer);
    offer = await ok(user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version }));
  }
  return offer;
}
async function useWorkflow(head) {
  const made = await ok(admin('POST', '/api/workflows', { companyCodeId: c1000, name: 'Test', subjectKind: null, contractTypeId: null, ...head }));
  const steps = [{ name: 'Check of the signed contract', stageNo: 1, roleId: roles.LEASING_MANAGER, userId: null, minimumAmount: null, isMandatory: true }];
  const saved = await ok(admin('PATCH', `/api/workflows/${made.id}`, { version: made.version, name: 'Test', subjectKind: null, contractTypeId: null, ...head, steps }));
  return ok(admin('POST', `/api/workflows/${made.id}/activate`, { version: saved.version, acceptWarnings: true }));
}

beforeAll(async () => {
  t = await startTestApp();
  await saveUser(t.db, { email: 'officer2@example.test', displayName: 'Second Officer', password: PASSWORD, roles: [{ code: 'LEASING_OFFICER' }, { code: 'LEASING_MANAGER' }] });
  [admin, officer, officer2, manager] = await Promise.all(['admin', 'leasing', 'officer2', 'manager'].map((name) => t.signIn(`${name}@example.test`)));
  c1000 = (await ok(admin('GET', '/api/data/company-codes'))).items.find((c) => c.code === '1000').id;
  choices = await offerChoices(officer, c1000, '&on=2027-01-01');
  roles = Object.fromEntries((await t.db.select().from(role)).map((r) => [r.code, r.id]));
});
afterAll(() => t?.close());

describe('without a workflow for activation', () => {
  it('activates as before, also when other workflows exist', async () => {
    // One for all kinds of this contract type must not suddenly count for activation.
    const general = await useWorkflow({ name: 'All kinds', contractTypeId: pick('contractTypes', 'Commercial') });
    const c = await draft();
    expect(await get(officer, c)).toMatchObject({ needsApproval: false, plan: null, approval: null, canActivate: true, canSubmit: false });
    await ok(sign(officer, c));
    expect((await act(officer, c, 'submit')).body.code).toBe('no_approval_needed');
    expect((await ok(activate(officer, c))).status).toBe('active');
    await ok(admin('POST', `/api/workflows/${general.id}/retire`, { version: general.version }));
    const tried = await ok(admin('POST', '/api/workflows/try', { companyCodeId: c1000, subjectKind: 'activation', amount: '1' }));
    expect(tried.workflow).toBeNull();
  });
});

describe('with a workflow for activation', () => {
  let flow;
  beforeAll(async () => { flow = await useWorkflow({ name: 'Before activation', subjectKind: 'activation' }); });

  it('is chosen by the administrator, and only for activation', async () => {
    expect(flow).toMatchObject({ status: 'active', subjectKind: 'activation', canRetire: true });
    const offer = await ok(admin('POST', '/api/workflows/try', { companyCodeId: c1000, subjectKind: 'offer', amount: '1' }));
    expect(offer.workflow.id).not.toBe(flow.id);
  });

  it('needs the signed copy, someone else, and then activates', async () => {
    const c = await draft();
    expect(await get(officer, c)).toMatchObject({ needsApproval: true, canActivate: false, canSubmit: true, plan: { workflowName: 'Before activation' } });
    expect((await act(officer, c, 'submit')).body.code).toBe('no_signed_copy');
    await ok(sign(officer, c));
    expect((await activate(officer, c)).body.code).toBe('needs_approval');
    const sent = await ok(act(officer, c, 'submit'));
    expect(sent).toMatchObject({ status: 'draft', versionStatus: 'submitted', canSubmit: false, canActivate: false, canTakeBack: true, canDecide: false });
    expect((await act(officer, c, 'approve')).status).toBe(403);
    expect((await activate(officer, c)).body.code).toBe('needs_approval');
    expect(await inbox(manager)).toMatchObject([{ contractId: c.id, versionNo: 1, code: sent.code, stepName: 'Check of the signed contract' }]);
    const [row] = (await ok(officer('GET', '/api/data/contracts?contractStatus=submitted'))).items;
    expect(row).toMatchObject({ id: c.id, contractStatus: 'submitted' });
    expect(await get(manager, c)).toMatchObject({ canDecide: true, canApprove: true });
    // Only approving and returning: a contract is ended by cancelling it.
    expect((await act(manager, c, 'reject', { comment: 'No' })).status).toBe(404);
    expect(await ok(act(manager, c, 'approve'))).toMatchObject({ versionStatus: 'approved', status: 'draft' });
    expect(await inbox(manager)).toEqual([]);
    expect(await ok(activate(officer, c))).toMatchObject({ status: 'active' });
  });

  it('keeps the signed copy and the printed page as they were submitted', async () => {
    const c = await draft();
    const pages = () => t.db.select({ html: issuedDocument.html, issuedAt: issuedDocument.issuedAt }).from(issuedDocument)
      .innerJoin(leaseContractVersion, eq(leaseContractVersion.id, issuedDocument.contractVersionId)).where(eq(leaseContractVersion.contractId, c.id));
    await ok(officer('GET', `/api/contracts/${c.id}/print`));
    await ok(sign(officer, c));
    const sent = await ok(act(officer, c, 'submit'));
    const [before] = await pages();
    const [file] = sent.documents;
    expect(file.canRemove).toBe(false);
    for (const step of ['submitted', 'approved']) {
      expect((await sign(officer, c)).body.code, step).toBe('locked');
      expect((await officer('DELETE', `/api/contracts/${c.id}/documents/${file.id}`)).body.code, step).toBe('locked');
      await ok(officer('GET', `/api/contracts/${c.id}/print`));
      expect(await pages(), step).toEqual([before]);
      if (step === 'submitted') await ok(act(manager, c, 'approve'));
    }
    // Something was wrong with the scan: back to the draft, and through approval again.
    const back = await ok(act(officer, c, 'take-back'));
    expect(back).toMatchObject({ versionStatus: 'draft', canSubmit: true, canActivate: false, canTakeBack: false });
    await ok(officer('DELETE', `/api/contracts/${c.id}/documents/${file.id}`));
    expect((await act(officer, c, 'submit')).body.code).toBe('no_signed_copy');
    await ok(sign(officer, c));
    await ok(act(officer, c, 'submit'));
    await ok(act(manager, c, 'approve'));
    expect(await ok(activate(officer, c))).toMatchObject({ status: 'active' });
  });

  it('comes back with a reason, and whoever submitted once never approves it', async () => {
    const c = await draft();
    await ok(sign(officer2, c));
    await ok(act(officer2, c, 'submit'));
    expect((await act(manager, c, 'return')).body.fields).toHaveProperty('comment');
    expect(await ok(act(manager, c, 'return', { comment: 'Page 3 is missing' }))).toMatchObject({ versionStatus: 'returned' });
    expect(await get(officer, c)).toMatchObject({ canSubmit: true, approval: { status: 'returned' } });
    await ok(act(officer, c, 'submit'));
    expect((await inbox(officer2)).filter((i) => i.contractId === c.id)).toEqual([]);
    expect((await act(officer2, c, 'approve')).body.code).toBe('second_person');
    const actions = (await t.db.select().from(changeLog).where(and(eq(changeLog.entityType, 'lease_contract'), eq(changeLog.entityId, c.id)))).map((e) => e.action);
    expect(actions).toEqual(['created', 'signed_copy', 'submitted', 'returned', 'submitted']);
  });

  it('leaves nothing waiting when the contract is cancelled or taken back', async () => {
    for (const [action, more] of [['cancel', { comment: 'Tenant left' }], ['take-back', {}]]) {
      const c = await draft();
      await ok(sign(officer, c));
      await ok(act(officer, c, 'submit'));
      expect((await inbox(manager)).map((i) => i.contractId)).toContain(c.id);
      await ok(act(officer, c, action, more));
      expect((await inbox(manager)).map((i) => i.contractId), action).not.toContain(c.id);
      expect((await act(manager, c, 'approve')).body.code).toBe('not_submitted');
    }
  });

  it('lets the draft have its own steps', async () => {
    const c = await draft();
    const { plan, version } = await get(officer, c);
    const steps = plan.steps.map(({ name, stageNo, roleId, userId, isMandatory, sourceKey, minimumAmount }) => ({ name, stageNo, roleId, userId, isMandatory, sourceKey, minimumAmount }));
    steps.push({ name: 'Second look', stageNo: 2, roleId: roles.FINANCE, userId: null, isMandatory: false, sourceKey: null, minimumAmount: null });
    await ok(admin('PUT', `/api/contracts/${c.id}/approval-plan`, { version, steps }));
    await ok(sign(officer, c));
    const sent = await ok(act(officer, c, 'submit'));
    expect(sent.approval.steps.map((s) => s.name)).toEqual(['Check of the signed contract', 'Second look']);
    expect(await ok(act(manager, c, 'approve'))).toMatchObject({ versionStatus: 'submitted' });
  });

  it('is off again once the workflow is retired', async () => {
    const c = await draft();
    await ok(sign(officer, c));
    const now = await ok(admin('GET', `/api/workflows/${flow.id}`));
    await ok(admin('POST', `/api/workflows/${flow.id}/retire`, { version: now.version }));
    expect(await get(officer, c)).toMatchObject({ needsApproval: false, canActivate: true });
    expect((await ok(activate(officer, c))).status).toBe('active');
  });
});
