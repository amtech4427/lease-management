import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUser, role, workflow } from '../src/db/schema/index.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, startTestApp } from './helpers.js';

/* Approval workflows: designing them, the plan of a draft, and deciding steps at the same time. */

let t, admin, officer, manager, manager2, finance, choices, c1000, c2000, roles, people;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const act = (user, offer, action, more = {}) => user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version, ...more });
const get = (user, offer) => ok(user('GET', `/api/offers/${offer.id}`));
const inbox = async (user) => (await ok(user('GET', '/api/approvals'))).items;

beforeAll(async () => {
  t = await startTestApp();
  await saveUser(t.db, { email: 'manager2@example.test', displayName: 'Second Manager', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER' }, { code: 'FINANCE' }] });
  [admin, officer, manager, manager2, finance] = await Promise.all(['admin', 'leasing', 'manager', 'manager2', 'finance'].map((name) => t.signIn(`${name}@example.test`)));
  const companies = (await ok(admin('GET', '/api/data/company-codes'))).items;
  [c1000, c2000] = ['1000', '2000'].map((code) => companies.find((c) => c.code === code).id);
  // A second type, so that a workflow can be for one of them.
  const { id } = await ok(admin('POST', '/api/data/contract-types', { code: 'KIOSK', name: 'Kiosk', proration: 'actual' }));
  await ok(admin('POST', `/api/data/contract-types/${id}/extensions`, { companyCodeIds: [c1000] }));
  choices = await offerChoices(officer, c1000, '&on=2027-01-01');
  roles = Object.fromEntries((await t.db.select().from(role)).map((r) => [r.code, r.id]));
  people = Object.fromEntries((await t.db.select().from(appUser)).map((u) => [u.email.split('@')[0], u.id]));
});
afterAll(() => t?.close());

let nextSpace = 0;
async function draft({ amount = '1000', user = officer, type = 'Commercial' } = {}) {
  const spaceId = choices.spaces.filter((s) => /^(BGC-01|CEB-01)/.test(s.text))[(nextSpace += 1)].key;
  return ok(user('POST', '/api/offers', {
    companyCodeId: c1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', type), validUntil: '2099-01-31', notes: null,
    terms: { startDate: '2027-01-01', endDate: '2027-12-31', paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId, area: '100' }], conditions: [{ conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount, frequency: 'monthly' }] },
  }));
}
const step = (name, stageNo, more) => ({ name, stageNo, roleId: roles.LEASING_MANAGER, ...more });
const finStep = (name, stageNo, more) => step(name, stageNo, { roleId: roles.FINANCE, ...more });
const plain = (steps, own) => steps.map((s) => ({ [own]: s[own], name: s.name, stageNo: s.stageNo, roleId: s.roleId, userId: s.userId, minimumAmount: s.minimumAmount, isMandatory: s.isMandatory }));

/** Makes a workflow for one use active. Returns it as saved. */
async function activate(steps, head = { name: 'Special', subjectKind: 'offer', contractTypeId: pick('contractTypes', 'Commercial') }) {
  const [old] = (await t.db.select().from(workflow).where(and(eq(workflow.companyCodeId, c1000), eq(workflow.status, 'active')))).filter((w) => w.subjectKind === (head.subjectKind ?? null) && w.contractTypeId === (head.contractTypeId ?? null));
  const made = old ? await ok(admin('POST', `/api/workflows/${old.id}/change`)) : await ok(admin('POST', '/api/workflows', { companyCodeId: c1000, ...head }));
  const input = typeof steps === 'function' ? steps(plain(made.steps, 'key')) : steps;
  const saved = await ok(admin('PATCH', `/api/workflows/${made.id}`, { version: made.version, ...head, steps: input }));
  return ok(admin('POST', `/api/workflows/${made.id}/activate`, { version: saved.version, acceptWarnings: true }));
}
const plan = (user, offer, steps) => user('PUT', `/api/offers/${offer.id}/approval-plan`, { version: offer.version, steps });

describe('designing', () => {
  it('chooses the closest workflow, and keeps the one for everything', async () => {
    const attempt = async (more) => (await ok(admin('POST', '/api/workflows/try', { companyCodeId: c1000, subjectKind: 'offer', amount: '100', ...more })));
    const type = pick('contractTypes', 'Commercial');
    expect((await attempt({ contractTypeId: type })).workflow.name).toBe('Standard approval');
    const byKind = await activate([step('Kind', 1)], { name: 'All offers', subjectKind: 'offer' });
    const byType = await activate([step('Type', 1)], { name: 'This type', contractTypeId: type });
    const both = await activate([step('Both', 1), finStep('Money', 2, { minimumAmount: '500' })], { name: 'Offers of this type', subjectKind: 'offer', contractTypeId: type });
    expect(await attempt({ contractTypeId: type })).toMatchObject({ workflow: { name: 'Offers of this type' }, steps: [{ name: 'Both', people: ['Sample Leasing Manager', 'Second Manager'] }] });
    expect((await attempt({ contractTypeId: type, amount: '500' })).steps.map((s) => s.name)).toEqual(['Both', 'Money']);
    expect((await attempt({ contractTypeId: type, subjectKind: 'renewal' })).workflow.name).toBe('This type');
    expect((await attempt({})).workflow.name).toBe('All offers');
    expect((await attempt({ subjectKind: 'renewal' })).workflow.name).toBe('Standard approval');
    for (const w of [byKind, byType, both]) await ok(admin('POST', `/api/workflows/${w.id}/retire`, { version: w.version }));
    const standard = (await ok(admin('GET', `/api/data/workflows?companyCodeId=${c1000}&workflowStatus=active`))).items;
    expect(standard).toHaveLength(1);
    expect((await admin('POST', `/api/workflows/${standard[0].id}/retire`, { version: standard[0].version })).body.code).toBe('general_workflow');
  });

  it('activates only what works, and replaces the version before', async () => {
    const made = await ok(admin('POST', '/api/workflows', { companyCodeId: c1000, name: 'Early ends', subjectKind: 'termination' }));
    expect(made).toMatchObject({ status: 'draft', canEdit: true, steps: [{ name: 'Leasing manager' }, { name: 'Finance' }] });
    expect((await admin('POST', '/api/workflows', { companyCodeId: c1000, name: 'Again', subjectKind: 'termination' })).body.code).toBe('draft_exists');
    const save = async (steps) => ok(admin('PATCH', `/api/workflows/${made.id}`, { version: (await ok(admin('GET', `/api/workflows/${made.id}`))).version, name: 'Early ends', subjectKind: 'termination', steps }));
    const findings = async (steps) => { await save(steps); return (await ok(admin('GET', `/api/workflows/${made.id}/check`))).findings.map((f) => `${f.severity} ${f.at}`); };
    expect(await findings([])).toEqual(['error null']);
    expect(await findings([step('A', 1, { minimumAmount: '5' })])).toEqual(['error null']);
    expect(await findings([step('A', 1), step('ERP', 2, { roleId: roles.ERP })])).toEqual(['error 1']);
    expect(await findings([step('A', 1, { roleId: null, userId: people.manager }), step('B', 1, { roleId: null, userId: people.manager })])).toEqual(['warning null']);
    let now = await ok(admin('GET', `/api/workflows/${made.id}`));
    expect((await admin('POST', `/api/workflows/${made.id}/activate`, { version: now.version }))).toMatchObject({ status: 409, body: { code: 'warnings' } });
    expect((await admin('PATCH', `/api/workflows/${made.id}`, { version: now.version, name: '', steps: [{ stageNo: 1, name: 'A', roleId: 1, userId: 1 }] })).body.fields).toEqual({ name: expect.any(String), 'steps.0.roleId': expect.any(String) });
    // Stages are counted without gaps, whatever numbers come in.
    now = await save([step('Second', 7), step('First', 3), finStep('Beside', 7)]);
    expect(now.steps.map((s) => [s.name, s.stageNo, s.position])).toEqual([['First', 1, 1], ['Second', 2, 1], ['Beside', 2, 2]]);
    const first = await ok(admin('POST', `/api/workflows/${made.id}/activate`, { version: now.version }));
    expect((await admin('PATCH', `/api/workflows/${made.id}`, { version: first.version, name: 'x', steps: [] })).body.code).toBe('not_draft');
    const next = await ok(admin('POST', `/api/workflows/${made.id}/change`));
    expect(next.steps.map((s) => s.key)).toEqual(first.steps.map((s) => s.key));
    const second = await ok(admin('POST', `/api/workflows/${next.id}/activate`, { version: next.version }));
    expect(second.versions.map((v) => v.status)).toEqual(['active', 'retired']);
    const { items } = await ok(admin('GET', `/api/data/workflows/${made.id}/changes`));
    expect(items.map((i) => i.action)).toEqual(expect.arrayContaining(['created', 'changed', 'activated', 'retired']));
    await ok(admin('POST', `/api/workflows/${second.id}/retire`, { version: second.version }));
  });

  it('copies to another company code, and belongs to whoever manages workflows there', async () => {
    await ok(admin('POST', '/api/roles', { code: 'FLOW_2000', name: 'Workflows of 2000', permissions: ['company.read', 'setup.read', 'workflow.manage'], objects: { company_code: [c2000], building: '*', space: '*', contract_type: '*', permit_type: '*' }, acceptWarnings: true }));
    await saveUser(t.db, { email: 'flow@example.test', displayName: 'Flow', password: PASSWORD, roles: [{ code: 'FLOW_2000' }] });
    const flow = await t.signIn('flow@example.test');
    const own = (await ok(flow('GET', '/api/data/workflows'))).items;
    expect(new Set(own.map((w) => w.companyCodeId))).toEqual(new Set([c2000]));
    const [other] = (await ok(admin('GET', `/api/data/workflows?companyCodeId=${c1000}&workflowStatus=active`))).items;
    expect((await flow('GET', `/api/workflows/${other.id}`)).status).toBe(404);
    expect((await flow('POST', `/api/workflows/${own[0].id}/copy`, { companyCodeId: c1000 })).status).toBe(403);
    expect((await flow('GET', `/api/workflows/people?companyCodeId=${c1000}`)).status).toBe(403);
    const { roles: list, people: names } = await ok(flow('GET', `/api/workflows/people?companyCodeId=${c2000}`));
    expect(list.map((r) => r.text)).toEqual(expect.arrayContaining(['Leasing manager', 'Finance']));
    expect(list.map((r) => r.text)).not.toContain('ERP interface');
    expect(names.map((p) => p.text)).toContain('Second Manager');
    const copy = await ok(admin('POST', `/api/workflows/${other.id}/copy`, { companyCodeId: c2000 }));
    expect(copy).toMatchObject({ companyCodeId: c2000, status: 'draft', steps: [{ name: 'Leasing manager' }, { name: 'Finance' }] });
    await ok(flow('DELETE', `/api/workflows/${copy.id}`));
    expect((await admin('DELETE', `/api/workflows/${other.id}`)).body.code).toBe('not_draft');
  });
});

describe('drafts of workflows', () => {
  const type = () => pick('contractTypes', 'Kiosk');
  it('names no people from elsewhere', async () => {
    const flow = await t.signIn('flow@example.test');
    const [general] = (await ok(flow('GET', `/api/data/workflows?companyCodeId=${c2000}&workflowStatus=active`))).items;
    const made = await ok(flow('POST', `/api/workflows/${general.id}/change`));
    const save = (userId) => flow('PATCH', `/api/workflows/${made.id}`, { version: made.version, name: 'X', steps: [step('A', 1, { roleId: null, userId })] });
    for (const id of [people.leasing, 999999]) {
      const { status, body } = await save(id);
      expect([status, body.fields]).toEqual([400, { 'steps.0.roleId': 'Choose an entry from the list.' }]);
    }
    await ok(save(people.manager2));
    await ok(flow('DELETE', `/api/workflows/${made.id}`));
  });

  it('are one for each use, also after the use of a draft changed', async () => {
    const [general] = (await ok(admin('GET', `/api/data/workflows?companyCodeId=${c1000}&workflowStatus=active`))).items.filter((w) => !w.subjectKind && !w.contractTypeId);
    const first = await ok(admin('POST', '/api/workflows', { companyCodeId: c1000, name: 'Kiosks', contractTypeId: type() }));
    const second = await ok(admin('POST', `/api/workflows/${general.id}/change`));
    const save = (head) => admin('PATCH', `/api/workflows/${first.id}`, { version: first.version, name: 'Kiosks', ...head, steps: plain(first.steps, 'key') });
    expect((await save({ contractTypeId: null })).body.code).toBe('draft_exists');
    await ok(admin('DELETE', `/api/workflows/${second.id}`));
    expect(await ok(save({ contractTypeId: null }))).toMatchObject({ replacesId: general.id });
    const { items } = await ok(admin('GET', `/api/data/workflows/${first.id}/changes`));
    expect(items.map((i) => i.changes.contractTypeId)).toEqual([{ from: 'Kiosk', to: null }, { from: null, to: 'Kiosk' }]);
    await ok(admin('DELETE', `/api/workflows/${first.id}`));
  });

  it('offer the roles that can decide what the workflow is for', async () => {
    await ok(admin('POST', '/api/roles', { code: 'OFFERS_ONLY', name: 'Offers only', permissions: ['company.read', 'offer.read', 'rent.read', 'deposit.read'], objects: { company_code: '*', building: '*', space: '*', contract_type: '*', permit_type: '*' }, acceptWarnings: true }));
    const names = async (more) => (await ok(admin('GET', `/api/workflows/people?companyCodeId=${c1000}${more}`))).roles.map((r) => r.text);
    expect(await names('&subjectKind=offer')).toContain('Offers only');
    for (const more of ['', '&subjectKind=renewal']) expect(await names(more)).not.toContain('Offers only');
  });
});

describe('the plan of a draft', () => {
  it('follows the standard until someone authorized changes it', async () => {
    let offer = await draft();
    expect(offer.plan).toMatchObject({ workflowName: 'Standard approval', isOwn: false, isOutdated: false, canEdit: false, differences: [], steps: [{ name: 'Leasing manager', isNeeded: true }, { name: 'Finance', isNeeded: false }] });
    const steps = plain(offer.plan.steps, 'sourceKey');
    expect((await plan(officer, offer, steps)).status).toBe(403);
    expect((await get(manager, offer)).plan.canEdit).toBe(true);
    // Mandatory steps stay, whatever is sent.
    for (const wrong of [[steps[0]], [{ ...steps[0], roleId: roles.FINANCE }, steps[1]], [{ ...steps[0], stageNo: 3 }, steps[1]], [steps[0], { ...steps[1], minimumAmount: '1' }]])
      expect((await plan(manager, offer, wrong)).body.code).toBe('mandatory_step');
    expect((await plan(manager, offer, [...steps, { name: 'Blind', stageNo: 9, roleId: roles.ERP }])).body.fields).toHaveProperty(['steps.2.roleId']);
    offer = await ok(plan(manager, offer, [steps[0], { name: 'Legal', stageNo: 2, roleId: null, userId: people.admin, isMandatory: true }, { ...steps[1], stageNo: 3 }]));
    expect(offer.plan).toMatchObject({ isOwn: true, changedBy: 'Sample Leasing Manager', differences: [{ name: 'Legal', what: 'added' }], steps: [{}, { name: 'Legal', isAdded: true, isMandatory: false, decider: 'Admin' }, { stageNo: 3 }] });
    expect((await plan(manager, { ...offer, version: offer.version - 1 }, steps)).body.code).toBe('changed_elsewhere');
    // The history says who and what.
    expect((await ok(officer('GET', `/api/data/offers/${offer.id}/changes`))).items[0]).toMatchObject({ action: 'workflow_changed', changes: { workflow: { to: expect.stringContaining('Legal') } } });

    offer = await ok(act(officer, offer, 'submit'));
    expect(offer).toMatchObject({ plan: null, approval: { differences: [{ name: 'Legal', what: 'added' }], steps: [{ name: 'Leasing manager' }, { name: 'Legal', isAdded: true }] } });
    // Whoever changed the workflow of the draft cannot approve it.
    expect((await act(manager, offer, 'approve')).body.code).toBe('second_person');
    expect((await inbox(manager)).map((i) => i.code)).not.toContain(offer.code);
    expect((await inbox(manager2)).find((i) => i.code === offer.code)).toMatchObject({ hasOwnWorkflow: true, stepName: 'Leasing manager' });
    // A new revision keeps the plan, and the person stays excluded.
    offer = await ok(act(officer, await ok(act(manager2, offer, 'return', { comment: 'Dates' })), 'revise'));
    expect(offer.plan).toMatchObject({ isOwn: true, differences: [{ name: 'Legal', what: 'added' }] });
    offer = await ok(manager2('DELETE', `/api/offers/${offer.id}/approval-plan?version=${offer.version}`));
    expect(offer.plan).toMatchObject({ isOwn: false, differences: [] });
    expect((await act(officer, offer, 'submit')).body.code).toBe('no_approver');
  });

  it('must be updated when the workflow behind it was replaced', async () => {
    await activate([step('Lead', 1), finStep('Money', 2), finStep('Extra', 3, { isMandatory: false })]);
    let offer = await draft();
    const [lead, money] = plain(offer.plan.steps, 'sourceKey');
    offer = await ok(plan(manager, offer, [lead, { name: 'Own', stageNo: 2, roleId: roles.ADMIN }, { ...money, stageNo: 3 }]));
    expect(offer.plan.differences).toEqual([{ name: 'Extra', what: 'removed' }, { name: 'Own', what: 'added' }]);
    // The second version has no step for money, and another one that must be there.
    await activate((steps) => [steps[0], finStep('Audit', 2)]);
    offer = await get(officer, offer);
    expect(offer.plan).toMatchObject({ isOutdated: true, canUpdate: true });
    expect((await act(officer, offer, 'submit')).body.code).toBe('plan_outdated');
    offer = await ok(officer('POST', `/api/offers/${offer.id}/approval-plan`, { version: offer.version }));
    expect(offer.plan).toMatchObject({ isOutdated: false, isOwn: true });
    expect(offer.plan.steps.map((s) => s.name)).toEqual(['Lead', 'Own', 'Audit']);
    // Another contract type means another workflow.
    const type = choices.contractTypes.find((c) => c.key !== offer.contractTypeId).key;
    const { startDate, endDate, paymentTermId, spaces } = offer.terms;
    offer = await ok(officer('PATCH', `/api/offers/${offer.id}`, { version: offer.version, companyCodeId: c1000, partnerId: offer.partnerId, contractTypeId: type, validUntil: offer.validUntil, notes: null,
      terms: { startDate, endDate, paymentTermId, spaces: spaces.map(({ spaceId, area }) => ({ spaceId, area })), conditions: [{ conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount: '1000', frequency: 'monthly' }] } }));
    expect(offer.plan).toMatchObject({ workflowName: 'Standard approval', isOutdated: true });
  });

  it('keeps a step moved past a mandatory one, and a person replaced by a namesake', async () => {
    await saveUser(t.db, { email: 'twin1@example.test', displayName: 'Same Name', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER' }] });
    await saveUser(t.db, { email: 'twin2@example.test', displayName: 'Same Name', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER' }] });
    const id = async (email) => (await t.db.select().from(appUser).where(eq(appUser.email, email)))[0].id;
    const twins = [await id('twin1@example.test'), await id('twin2@example.test')];
    await activate([step('Lead', 1), finStep('Money', 2, { isMandatory: false })]);
    let offer = await draft();
    const [lead, money] = plain(offer.plan.steps, 'sourceKey');
    offer = await ok(plan(manager, offer, [{ ...money, stageNo: 1 }, { ...lead, stageNo: 2 }]));
    expect(offer.plan).toMatchObject({ isOwn: true, differences: [{ name: 'Money', what: 'moved' }], steps: [{ name: 'Money' }, { name: 'Lead' }] });
    const withTwin = (userId) => [{ ...money, stageNo: 1 }, { ...lead, stageNo: 2 }, { name: 'Twin', stageNo: 3, roleId: null, userId }];
    offer = await ok(plan(manager, offer, withTwin(twins[0])));
    offer = await ok(plan(manager, offer, withTwin(twins[1])));
    expect(offer.plan.steps[2].userId).toBe(twins[1]);
    // An update takes over the workflow; it does not make the officer the one who changed the plan.
    await activate((old) => [old[0], old[1], step('New', 3)]);
    offer = await get(officer, offer);
    expect((await plan(manager, offer, withTwin(twins[0]))).body.code).toBe('plan_outdated');
    offer = await ok(officer('POST', `/api/offers/${offer.id}/approval-plan`, { version: offer.version }));
    expect(offer.plan).toMatchObject({ isOwn: true, isOutdated: false, changedBy: 'Sample Leasing Manager' });
  });

  it('marks a step as added when the workflow of now does not have it', async () => {
    await activate([step('Lead', 1), finStep('Money', 2, { isMandatory: false })]);
    let offer = await draft();
    offer = await ok(plan(manager, offer, [...plain(offer.plan.steps, 'sourceKey'), { name: 'Own', stageNo: 3, roleId: roles.ADMIN }]));
    await activate((old) => [old[0]]);
    offer = await get(officer, offer);
    expect(offer.plan.differences).toEqual([{ name: 'Money', what: 'added' }, { name: 'Own', what: 'added' }]);
    expect(offer.plan.steps.map((s) => s.isAdded)).toEqual([false, true, true]);
    offer = await ok(act(officer, offer, 'submit'));
    expect(offer.approval.steps.map((s) => s.isAdded)).toEqual([false, true, true]);
  });

  it('works the same for changes of a contract', async () => {
    const { items } = await ok(officer('GET', `/api/data/contracts?companyCodeId=${c1000}&contractStatus=active&top=100`));
    let contract;
    for (const { id } of items) { contract = await ok(officer('GET', `/api/contracts/${id}`)); if (contract.canAmend) break; }
    const day = (await t.db.execute("select (date_trunc('month', current_date) + interval '2 months')::date::text as day")).rows[0].day;
    let change = await ok(officer('POST', `/api/contracts/${contract.id}/changes`, { version: contract.version, kind: 'amendment', effectiveFrom: day, reason: 'Test' }));
    expect(change.plan).toMatchObject({ workflowName: 'Standard approval', isOwn: false });
    change = await ok(manager('PUT', `/api/contracts/${contract.id}/change/approval-plan`, { version: change.version, steps: [...plain(change.plan.steps, 'sourceKey'), { name: 'Legal', stageNo: 8, roleId: roles.ADMIN }] }));
    expect(change.plan).toMatchObject({ isOwn: true, differences: [{ name: 'Legal', what: 'added' }] });
    expect((await ok(officer('GET', `/api/data/contracts/${contract.id}/changes`))).items[0]).toMatchObject({ action: 'workflow_changed', changes: { versionNo: { to: 2 } } });
  });
});

describe('deciding', () => {
  it('lets two people decide steps of one stage at the same moment', async () => {
    await activate([step('Lead', 1, { roleId: null, userId: people.manager }), finStep('Money', 1, { roleId: null, userId: people.finance }), step('Last', 2, { roleId: roles.ADMIN })]);
    let offer = await ok(act(officer, await draft(), 'submit'));
    const own = async (user) => (await get(user, offer)).approval.steps.find((s) => s.isMine);
    const [a, b] = [await own(manager), await own(finance)];
    expect([a.name, b.name]).toEqual(['Lead', 'Money']);
    expect((await inbox(admin)).map((i) => i.code)).not.toContain(offer.code);
    const results = await Promise.all([[manager, a], [finance, b]].map(([user, s]) => user('POST', `/api/offers/${offer.id}/approve`, { stepId: s.id })));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    offer = await get(admin, offer);
    expect(offer).toMatchObject({ status: 'submitted', canDecide: true, approval: { steps: [{ status: 'approved' }, { status: 'approved' }, { name: 'Last', isMine: true }] } });
    expect((await manager('POST', `/api/offers/${offer.id}/approve`, { stepId: a.id })).body.code).toBe('not_open');
    expect((await ok(act(admin, offer, 'approve'))).status).toBe('approved');
  });

  it('asks whoever could decide two steps which one, and closes the others on a return', async () => {
    await activate([step('Lead', 1), finStep('Money', 1)]);
    let offer = await ok(act(officer, await draft(), 'submit'));
    expect((await inbox(manager2)).filter((i) => i.code === offer.code)).toMatchObject([{ stepName: 'Lead, Money' }]);
    expect((await act(manager2, offer, 'approve')).body.code).toBe('choose_step');
    const money = (await get(manager2, offer)).approval.steps[1];
    offer = await ok(manager2('POST', `/api/offers/${offer.id}/approve`, { stepId: money.id }));
    expect(offer.approval.steps.map((s) => s.status)).toEqual(['open', 'approved']);
    expect((await act(manager2, offer, 'approve')).body.code).toBe('second_person');
    const other = await ok(act(officer, await draft(), 'submit'));
    expect((await ok(act(finance, other, 'return', { comment: 'No' }))).approval.steps.map((s) => s.status)).toEqual(['cancelled', 'returned']);
    expect((await inbox(manager)).map((i) => i.code)).not.toContain(other.code);
  });

  it('counts only people whose role covers this very offer', async () => {
    const [building] = (await ok(admin('GET', '/api/data/buildings?search=BGC-01'))).items;
    const [wrong] = (await ok(admin('GET', '/api/data/buildings?search=MKT-02'))).items;
    const make = async (code, buildingId) => {
      const made = await ok(admin('POST', '/api/roles', { code, name: code, permissions: ['company.read', 'offer.read', 'contract.read', 'rent.read', 'deposit.read'], objects: { company_code: '*', building: [buildingId], space: '*', contract_type: '*', permit_type: '*' }, acceptWarnings: true }));
      await saveUser(t.db, { email: `${code.toLowerCase()}@example.test`, displayName: code, password: PASSWORD, roles: [{ code }] });
      return made.id;
    };
    nextSpace = 9;
    const [here, elsewhere] = [await make('HERE', building.id), await make('ELSEWHERE', wrong.id)];
    await activate([step('Lead', 1, { roleId: elsewhere })]);
    const offer = await draft();
    expect(choices.spaces.find((s) => s.key === offer.terms.spaces[0].spaceId).text).toMatch(/^BGC-01/);
    expect((await act(officer, offer, 'submit')).body.code).toBe('no_approver');
    await activate([step('Lead', 1, { roleId: here })]);
    const waiting = await ok(act(officer, offer, 'submit'));
    const approver = await t.signIn('here@example.test');
    expect((await inbox(approver)).map((i) => i.code)).toEqual([offer.code]);
    expect((await ok(act(approver, waiting, 'approve'))).status).toBe('approved');
  });

  it('gives a stuck step to someone else, with a reason', async () => {
    await activate([step('Lead', 1, { roleId: null, userId: people.manager2 })]);
    const offer = await ok(act(officer, await draft(), 'submit'));
    const [{ id }] = offer.approval.steps;
    const assign = (user, input) => user('POST', `/api/approval-steps/${id}/assign`, input);
    expect((await get(admin, offer)).approval.canAssign).toBe(true);
    expect((await assign(manager, { userId: people.finance, reason: 'x' })).status).toBe(403);
    expect((await assign(admin, { userId: people.finance })).body.fields).toHaveProperty('reason');
    for (const userId of [people.leasing, people.admin]) expect((await assign(admin, { userId, reason: 'x' })).body.fields).toHaveProperty('roleId');
    await ok(assign(admin, { userId: people.finance, reason: 'On leave' }));
    expect((await inbox(manager2)).map((i) => i.code)).not.toContain(offer.code);
    expect((await ok(officer('GET', `/api/data/offers/${offer.id}/changes`))).items[0]).toMatchObject({ action: 'step_assigned', changes: { decider: { from: 'Second Manager', to: 'Sample Finance Officer' }, comment: { to: 'On leave' } } });
    // Whoever assigned it takes part, and cannot decide it by another way.
    expect((await act(admin, offer, 'approve')).status).toBe(403);
    expect((await ok(act(finance, offer, 'approve'))).status).toBe('approved');
    expect((await assign(admin, { userId: people.manager, reason: 'x' })).body.code).toBe('not_open');
  });

  it('does not take the only person away from another step', async () => {
    await activate([step('Lead', 1, { roleId: null, userId: people.manager2 }), step('Money', 2, { roleId: null, userId: people.finance }), step('Boss', 3, { roleId: roles.ADMIN })]);
    const offer = await ok(act(officer, await draft(), 'submit'));
    const [lead, money, boss] = offer.approval.steps;
    const assign = (s, input) => admin('POST', `/api/approval-steps/${s.id}/assign`, { ...input, reason: 'On leave' });
    // Only this administrator could decide the last step.
    const refused = await assign(lead, { userId: people.manager });
    expect([refused.status, refused.body.code]).toEqual([409, 'needed_elsewhere']);
    expect(refused.body.message).toContain('Boss');
    await ok(assign(boss, { userId: people.manager }));
    // The only person for the second step cannot take the first as well.
    expect((await assign(lead, { userId: people.finance })).body.code).toBe('needed_elsewhere');
    expect((await get(admin, offer)).approval.steps.map((s) => s.decider)).toEqual(['Second Manager', 'Sample Finance Officer', 'Sample Leasing Manager']);
    expect(money.status).toBe('open');
  });
});

it('hides amounts of steps from those who do not see rents', async () => {
  await ok(admin('POST', '/api/roles', { code: 'NO_AMOUNTS', name: 'No amounts', permissions: ['company.read', 'offer.read'], objects: { company_code: '*', building: '*', space: '*', contract_type: '*', permit_type: '*' }, acceptWarnings: true }));
  await saveUser(t.db, { email: 'noamounts@example.test', displayName: 'None', password: PASSWORD, roles: [{ code: 'NO_AMOUNTS' }] });
  const offer = await draft({ type: choices.contractTypes.find((c) => !c.text.includes('Commercial')).text });
  const blind = await t.signIn('noamounts@example.test');
  const seen = await get(blind, offer);
  expect(seen.plan.steps.length).toBe(2);
  expect(JSON.stringify(seen.plan)).not.toMatch(/minimumAmount|isNeeded|10000000/);
  await ok(plan(manager, offer, [...plain(offer.plan.steps, 'sourceKey'), { name: 'Big', stageNo: 9, roleId: roles.FINANCE, minimumAmount: '7654321' }]));
  const { items } = await ok(blind('GET', `/api/data/offers/${offer.id}/changes`));
  expect(items[0].action).toBe('workflow_changed');
  expect(JSON.stringify(items)).not.toMatch(/7654321/);
});
