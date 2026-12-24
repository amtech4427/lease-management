import Big from 'big.js';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { grantsFor } from '../auth/access.js';
import { CONTRACT, OFFER } from '../auth/scopes.js';
import {
  appUser, approvalPlan, approvalPlanStep, companyCode, contractType, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, role, userRole, workflow, workflowStep,
} from '../db/schema/index.js';
import { AppError, conflict, forbidden, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { extendedTo } from '../masterdata/extension.js';
import { RESOURCES } from '../masterdata/resources.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { canStaff, checkSteps, chooseWorkflow, comparePlan, differences, inStages, isNeeded, isSamePlan, isStandard, MOST_STEPS, numbered, stepsFor, SUBJECT_KINDS, updatePlan } from '../rules/workflow.js';
import { difference, recordChange } from './changeLog.js';
import { accessCache, insertSteps, loadSteps, neededFor, peopleFor, stepRow, stepsOf, whyNot } from './workflowSteps.js';

/*
 * Approval workflows: which steps an offer or a contract change needs. Administrators design them for each company code
 * (draft → active → retired). A draft offer or change follows the workflow that applies, unless someone allowed to
 * gave it a plan of its own. Requests that run and their decisions are in approval.js.
 */

const MANAGE = 'workflow.manage';
const MESSAGES = {
  empty: 'Add at least one step.', too_many: `Use at most ${MOST_STEPS} steps.`,
  only_minimum: 'Every step has a minimum amount, so smaller amounts would need no approval. Leave it empty in at least one step.',
};

// ---- Steps ----------------------------------------------------------------------------------

/** Steps as text, one line each, for the change history. */
const describeSteps = (steps) => inStages(steps).map((stage, i) => stage.map((s) =>
  `${i + 1}. ${s.name}: ${s.decider}${s.minimumAmount === null ? '' : `, from ${new Big(s.minimumAmount)}`}${s.isMandatory ? '' : ', optional'}`).join('\n')).join('\n') || null;

const STEP = { name: { type: 'text', max: 80, required: true }, minimumAmount: { type: 'decimal', digits: 19, scale: 4, min: 0.0001 } };

/**
 * Steps as they come from a screen, with messages at `steps.<n>.<field>`. People can be chosen only when they can decide here,
 * or when they were in the steps before: an answer must not name people from elsewhere.
 */
async function readSteps(db, input, errors, before, { companyCodeId, kind }) {
  const steps = input.map((raw, i) => {
    const own = {};
    const values = readValues(STEP, { name: raw.name, minimumAmount: raw.minimumAmount ?? null }, { creating: true, errors: own });
    if ((raw.roleId ? 1 : 0) + (raw.userId ? 1 : 0) !== 1) own.roleId = 'Choose a role or a person.';
    for (const [field, message] of Object.entries(own)) errors[`steps.${i}.${field}`] = message;
    return { ...values, minimumAmount: values.minimumAmount ?? null, roleId: raw.roleId ?? null, userId: raw.userId ?? null, stageNo: raw.stageNo, position: i, isMandatory: raw.isMandatory !== false };
  });
  const known = async (table, field, name) => {
    const ids = [...new Set(steps.map((s) => s[field]).filter(Boolean))];
    return new Map(ids.length ? (await db.select({ id: table.id, text: name }).from(table).where(inArray(table.id, ids))).map((r) => [r.id, r.text]) : []);
  };
  const [roles, users] = [await known(role, 'roleId', role.name), await known(appUser, 'userId', appUser.displayName)];
  const kept = new Set(before.map((s) => s.userId));
  for (const id of users.keys()) if (!kept.has(id) && (await whyNot(db, { userId: id }, companyCodeId, kind))) users.delete(id);
  steps.forEach((s, i) => {
    s.decider = s.roleId ? roles.get(s.roleId) : users.get(s.userId);
    if (!s.decider && !errors[`steps.${i}.roleId`]) errors[`steps.${i}.roleId`] = 'Choose an entry from the list.';
  });
  return steps;
}

/** Roles and people to choose from, for whoever designs a workflow or changes the plan of a draft there. */
export async function deciders(db, access, { companyCodeId, subjectKind = null }) {
  if (![MANAGE, 'workflow.edit'].some((permission) => access.can(permission, companyCodeId))) throw forbidden();
  const roles = [];
  for (const row of await db.select({ key: role.id, text: role.name, code: role.code }).from(role).orderBy(asc(role.name)))
    if (!(await whyNot(db, { roleId: row.key }, companyCodeId, subjectKind))) roles.push({ key: row.key, text: row.text });
  const people = [];
  const accessOf = accessCache(db);
  const holders = await db.selectDistinct({ key: appUser.id, text: appUser.displayName }).from(appUser).innerJoin(userRole, eq(userRole.userId, appUser.id))
    .where(and(eq(appUser.isActive, true), eq(appUser.isPlatform, false), or(isNull(userRole.companyCodeId), eq(userRole.companyCodeId, companyCodeId)))).orderBy(asc(appUser.displayName));
  for (const person of holders) {
    const own = await accessOf(person.key);
    if (neededFor(subjectKind).every((permission) => own.can(permission, companyCodeId))) people.push(person);
  }
  return { roles, people };
}

// ---- Designing ------------------------------------------------------------------------------

const mayManage = (access, companyCodeId) => access.can(MANAGE, companyCodeId);

async function find(db, access, id, { lock = false, version } = {}) {
  if (!access.canAnywhere(MANAGE)) throw forbidden();
  let query = db.select().from(workflow).where(eq(workflow.id, id));
  if (lock) query = query.for('update');
  const [row] = await query;
  if (!row || !mayManage(access, row.companyCodeId)) throw notFound('Workflow');
  if (version !== undefined && row.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
  return row;
}
/** Workflows for the same company code, kind and contract type. */
const sameUse = (row) => and(eq(workflow.companyCodeId, row.companyCodeId), sql`${workflow.subjectKind} is not distinct from ${row.subjectKind}`, sql`${workflow.contractTypeId} is not distinct from ${row.contractTypeId}`);
const isGeneral = (row) => row.subjectKind === null && row.contractTypeId === null;

export async function getWorkflow(db, access, id) {
  const row = await find(db, access, id);
  const [texts] = await db.select({ companyCodeIdText: sql`${companyCode.code} || ' – ' || ${companyCode.name}`, currencyCode: companyCode.currencyCode, contractTypeIdText: contractType.name }).from(workflow)
    .innerJoin(companyCode, eq(companyCode.id, workflow.companyCodeId)).leftJoin(contractType, eq(contractType.id, workflow.contractTypeId)).where(eq(workflow.id, id));
  const steps = await stepsOf(db, id);
  const versions = await db.select({ id: workflow.id, status: workflow.status, name: workflow.name, activatedAt: workflow.activatedAt }).from(workflow).where(sameUse(row)).orderBy(desc(workflow.id));
  const draft = versions.find((v) => v.status === 'draft');
  return {
    ...row, ...texts, steps: steps.map(({ owner, ...s }) => s), versions, draftId: draft?.id ?? null,
    canEdit: row.status === 'draft', canChange: row.status === 'active' && !draft, canRetire: row.status === 'active' && !isGeneral(row), canDelete: row.status === 'draft',
  };
}

const HEAD = {
  name: { type: 'text', max: 80, required: true }, subjectKind: { type: 'enum', values: SUBJECT_KINDS }, contractTypeId: { type: 'ref' },
};

async function readHead(tx, input, companyCodeId, before, errors) {
  const values = readValues(HEAD, { name: input.name, subjectKind: input.subjectKind ?? null, contractTypeId: input.contractTypeId ?? null }, { creating: true, errors });
  const head = { name: values.name, subjectKind: values.subjectKind ?? null, contractTypeId: values.contractTypeId ?? null };
  if (before?.replacesId && (head.subjectKind !== before.subjectKind || head.contractTypeId !== before.contractTypeId)) errors.subjectKind = 'This draft replaces an active workflow, so what it is for stays the same.';
  if (head.contractTypeId && head.contractTypeId !== before?.contractTypeId) {
    const def = RESOURCES['contract-types'];
    const [type] = await tx.select({ isBlocked: contractType.isBlocked }).from(contractType).where(and(eq(contractType.id, head.contractTypeId), extendedTo(def, contractType.id, companyCodeId)));
    if (!type) errors.contractTypeId = 'Choose an entry from the list.';
    else if (type.isBlocked) errors.contractTypeId = 'This entry is blocked for new use.';
  }
  return head;
}

const log = (tx, access, row, action, changes = {}) => recordChange(tx, { entityType: 'workflow', entityId: row.id, companyCodeId: row.companyCodeId, action, changes, userId: access.user.id });
/** A workflow in the words of the history. */
async function readable(tx, row, steps) {
  const [type] = row.contractTypeId ? await tx.select({ name: contractType.name }).from(contractType).where(eq(contractType.id, row.contractTypeId)) : [];
  return { name: row.name, subjectKind: row.subjectKind, contractTypeId: type?.name ?? null, steps: describeSteps(steps) };
}
const LOGGED = ['name', 'subjectKind', 'contractTypeId', 'steps'];

/** One draft at a time for the same use, or the second would silently undo the first. */
async function holdUse(tx, use, ownId = 0) {
  await tx.select({ id: companyCode.id }).from(companyCode).where(eq(companyCode.id, use.companyCodeId)).for('no key update');
  const [other] = await tx.select({ name: workflow.name }).from(workflow).where(and(sameUse(use), eq(workflow.status, 'draft'), ne(workflow.id, ownId)));
  if (other) throw conflict('draft_exists', `There is already a draft for this in the company code: ${other.name}. Edit or delete it.`);
}
/** The active workflow a draft for this use would replace. */
async function replacedBy(tx, use) {
  const [found] = await tx.select({ id: workflow.id }).from(workflow).where(and(sameUse(use), eq(workflow.status, 'active')));
  return found?.id ?? null;
}

async function insertDraft(tx, access, values, steps) {
  await holdUse(tx, values);
  const [row] = await tx.insert(workflow).values(values).returning();
  await insertSteps(tx, row.id, steps);
  await log(tx, access, row, 'created', difference(null, await readable(tx, row, steps), LOGGED));
  return row.id;
}

const activeIn = (db, companyCodeId) => db.select().from(workflow).where(and(eq(workflow.companyCodeId, companyCodeId), eq(workflow.status, 'active')));

/** A new workflow starts with the steps that apply today. */
export async function createWorkflow(db, access, { companyCodeId, ...input }) {
  if (!mayManage(access, companyCodeId)) throw forbidden();
  const id = await inTransaction(db, 'workflows', async (tx) => {
    const errors = {};
    const head = await readHead(tx, input, companyCodeId, null, errors);
    throwIfAny(errors);
    const today = chooseWorkflow(await activeIn(tx, companyCodeId), head);
    return insertDraft(tx, access, { companyCodeId, ...head, replacesId: await replacedBy(tx, { companyCodeId, ...head }) }, today ? await stepsOf(tx, today.id) : []);
  });
  return getWorkflow(db, access, id);
}

/** The next version of an active workflow. The active one goes on until this is activated. */
export async function changeWorkflow(db, access, id) {
  const draftId = await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id, { lock: true });
    if (row.status !== 'active') throw conflict('not_active', 'Only an active workflow can be changed.');
    return insertDraft(tx, access, { companyCodeId: row.companyCodeId, name: row.name, subjectKind: row.subjectKind, contractTypeId: row.contractTypeId, replacesId: row.id }, await stepsOf(tx, id));
  });
  return getWorkflow(db, access, draftId);
}

export async function copyWorkflow(db, access, id, { companyCodeId }) {
  const copyId = await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id);
    if (!mayManage(access, companyCodeId)) throw forbidden();
    const errors = {};
    const head = await readHead(tx, row, companyCodeId, null, errors);
    if (errors.contractTypeId) errors.companyCodeId = 'The contract type of this workflow cannot be used in this company code.';
    throwIfAny(errors);
    return insertDraft(tx, access, { companyCodeId, ...head, replacesId: await replacedBy(tx, { companyCodeId, ...head }) }, (await stepsOf(tx, id)).map(({ key, ...s }) => s));
  });
  return getWorkflow(db, access, copyId);
}

export async function updateWorkflow(db, access, id, { version, steps: input = [], ...head }) {
  await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id, { lock: true, version });
    if (row.status !== 'draft') throw conflict('not_draft', 'An active workflow is changed through a new draft.');
    const errors = {};
    const values = await readHead(tx, head, row.companyCodeId, row, errors);
    const before = await stepsOf(tx, id);
    const keys = new Set(before.map((s) => s.key));
    const steps = numbered(inStages((await readSteps(tx, input, errors, before, { companyCodeId: row.companyCodeId, kind: values.subjectKind })).map((s, i) => ({ ...s, key: keys.has(input[i].key) ? input[i].key : undefined }))));
    if (steps.length > MOST_STEPS) errors.steps = MESSAGES.too_many;
    throwIfAny(errors);
    if (values.subjectKind !== row.subjectKind || values.contractTypeId !== row.contractTypeId) {
      const use = { companyCodeId: row.companyCodeId, ...values };
      await holdUse(tx, use, id);
      values.replacesId = await replacedBy(tx, use);
    }
    await tx.update(workflow).set({ ...values, version: sql`${workflow.version} + 1`, updatedAt: sql`now()` }).where(eq(workflow.id, id));
    await tx.delete(workflowStep).where(eq(workflowStep.workflowId, id));
    await insertSteps(tx, id, steps);
    const changes = difference(await readable(tx, row, before), await readable(tx, { ...row, ...values }, await stepsOf(tx, id)), LOGGED);
    if (Object.keys(changes).length) await log(tx, access, row, 'changed', changes);
  });
  return getWorkflow(db, access, id);
}

/** What stops a workflow from working, and what is probably not meant. `at` is the number of a step, or null. */
async function findingsOf(db, row, steps) {
  const found = checkSteps(steps).map((name) => ({ severity: 'error', at: null, message: MESSAGES[name] }));
  for (const [at, step] of steps.entries()) {
    const reason = await whyNot(db, step, row.companyCodeId, row.subjectKind);
    if (reason) found.push({ severity: 'error', at, message: `${step.name}: ${reason}` });
  }
  if (found.length) return found;
  for (const [at, step] of steps.entries()) if (step.roleId) {
    const [grant] = await grantsFor(db, [{ roleId: step.roleId, companyCodeId: null }]);
    if (['building', 'space', 'contract_type'].some((object) => grant.limits[object])) found.push({ severity: 'warning', at, message: `${step.name}: this role is limited to some buildings, spaces or contract types. Someone else must be able to approve the rest.` });
  }
  const people = await peopleFor(db, steps, row.companyCodeId, row.subjectKind);
  people.forEach((own, at) => { if (!own.length) found.push({ severity: 'warning', at, message: `${steps[at].name}: nobody holds this role in this company code yet.` }); });
  if (people.every((own) => own.length) && !canStaff(people.map((own) => own.map((p) => p.id)))) found.push({ severity: 'warning', at: null, message: 'Each step needs a different person, and there are too few for all steps.' });
  return found;
}
export async function checkWorkflow(db, access, id) {
  const row = await find(db, access, id);
  return { findings: await findingsOf(db, row, await stepsOf(db, id)) };
}

export async function activateWorkflow(db, access, id, { version, acceptWarnings }) {
  await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id, { lock: true, version });
    if (row.status !== 'draft') throw conflict('not_draft', 'Only a draft can be activated.');
    // Two drafts for the same use activate one after the other.
    await tx.select({ id: companyCode.id }).from(companyCode).where(eq(companyCode.id, row.companyCodeId)).for('no key update');
    const steps = await stepsOf(tx, id);
    // The roles stay as they were checked until this is saved.
    const roles = [...new Set(steps.map((s) => s.roleId).filter(Boolean))].sort((a, b) => a - b);
    if (roles.length) await tx.select({ id: role.id }).from(role).where(inArray(role.id, roles)).orderBy(asc(role.id)).for('share');
    const findings = await findingsOf(tx, row, steps);
    const isWrong = findings.some((f) => f.severity === 'error');
    if (isWrong || (findings.length && !acceptWarnings))
      throw Object.assign(new AppError(isWrong ? 400 : 409, isWrong ? 'inconsistent' : 'warnings', isWrong ? 'This workflow would not work. Correct what the check found.' : 'The check found something you should know. Activate anyway?'), { findings });
    const [old] = await tx.update(workflow).set({ status: 'retired', version: sql`${workflow.version} + 1`, updatedAt: sql`now()` }).where(and(sameUse(row), eq(workflow.status, 'active'))).returning();
    if (old) await log(tx, access, old, 'retired');
    await tx.update(workflow).set({ status: 'active', activatedAt: sql`now()`, version: sql`${workflow.version} + 1`, updatedAt: sql`now()` }).where(eq(workflow.id, id));
    await log(tx, access, row, 'activated');
  });
  return getWorkflow(db, access, id);
}

export async function retireWorkflow(db, access, id, { version }) {
  await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id, { lock: true, version });
    if (row.status !== 'active') throw conflict('not_active', 'Only an active workflow can be retired.');
    if (isGeneral(row)) throw conflict('general_workflow', 'The workflow for everything can be replaced, but not retired. Without it some offers could not be approved.');
    await tx.update(workflow).set({ status: 'retired', version: sql`${workflow.version} + 1`, updatedAt: sql`now()` }).where(eq(workflow.id, id));
    await log(tx, access, row, 'retired');
  });
  return getWorkflow(db, access, id);
}

export async function removeWorkflow(db, access, id) {
  await inTransaction(db, 'workflows', async (tx) => {
    const row = await find(tx, access, id, { lock: true });
    if (row.status !== 'draft') throw conflict('not_draft', 'Only drafts can be deleted.');
    await tx.delete(workflowStep).where(eq(workflowStep.workflowId, id));
    await tx.delete(workflow).where(eq(workflow.id, id));
    await log(tx, access, row, 'deleted');
  });
}

/** Which steps would run for an amount, and who could decide each. With `workflowId`, as if that draft were active. */
export async function tryWorkflow(db, access, { companyCodeId, workflowId, subjectKind, contractTypeId = null, amount }) {
  if (!mayManage(access, companyCodeId)) throw forbidden();
  const own = workflowId ? await find(db, access, workflowId) : null;
  if (own && own.companyCodeId !== companyCodeId) throw notFound('Workflow');
  const others = (await activeIn(db, companyCodeId)).filter((w) => !own || w.subjectKind !== own.subjectKind || w.contractTypeId !== own.contractTypeId);
  const chosen = chooseWorkflow(own ? [own, ...others] : others, { subjectKind, contractTypeId });
  if (!chosen) return { workflow: null, steps: [] };
  const steps = stepsFor(await stepsOf(db, chosen.id), amount);
  const people = await peopleFor(db, steps, companyCodeId, subjectKind);
  return { workflow: { id: chosen.id, name: chosen.name }, steps: steps.map(({ name, stageNo, decider }, i) => ({ name, stageNo, decider, people: people[i].map((p) => p.name) })) };
}

// ---- The plan of a draft --------------------------------------------------------------------

/** What is approved, as everything here needs it. `ref` is { offerRevisionId } or { contractVersionId }. */
export async function subjectOf(db, { offerRevisionId, contractVersionId }) {
  if (offerRevisionId) {
    const [row] = await db.select({ id: leaseOffer.id, code: leaseOffer.code, companyCodeId: leaseOffer.companyCodeId, contractTypeId: leaseOffer.contractTypeId, submittedBy: leaseOfferRevision.submittedBy }).from(leaseOfferRevision)
      .innerJoin(leaseOffer, eq(leaseOffer.id, leaseOfferRevision.offerId)).where(eq(leaseOfferRevision.id, offerRevisionId));
    return { ...row, ref: { offerRevisionId }, kind: 'offer', versionNo: null, entity: 'lease_offer', scope: OFFER, table: leaseOffer, needs: neededFor('offer'), write: 'offer.write' };
  }
  const [row] = await db.select({
    id: leaseContract.id, code: leaseContract.code, companyCodeId: leaseContract.companyCodeId, contractTypeId: leaseContract.contractTypeId, submittedBy: leaseContractVersion.submittedBy,
    kind: leaseContractVersion.kind, versionNo: leaseContractVersion.versionNo,
  }).from(leaseContractVersion).innerJoin(leaseContract, eq(leaseContract.id, leaseContractVersion.contractId)).where(eq(leaseContractVersion.id, contractVersionId));
  return { ...row, kind: row.kind === 'original' ? 'activation' : row.kind, ref: { contractVersionId }, entity: 'lease_contract', scope: CONTRACT, table: leaseContract, needs: neededFor('amendment'), write: 'contract.write' };
}

const planFor = ({ offerRevisionId, contractVersionId }) => (offerRevisionId ? eq(approvalPlan.offerRevisionId, offerRevisionId) : eq(approvalPlan.contractVersionId, contractVersionId));

/** Marks the steps that the workflow of now does not have. */
const asAdded = (steps, standard) => steps.map((s) => ({ ...s, isAdded: !standard.some(({ key }) => key === s.sourceKey) }));

/** The workflow that applies now, and the draft's own plan when it has one. */
export async function stepsFrom(db, subject) {
  const found = chooseWorkflow(await activeIn(db, subject.companyCodeId), { subjectKind: subject.kind, contractTypeId: subject.contractTypeId });
  const standard = found ? await stepsOf(db, found.id) : [];
  const [plan] = await db.select({ id: approvalPlan.id, changedAt: approvalPlan.changedAt, changedById: approvalPlan.changedBy, changedBy: appUser.displayName }).from(approvalPlan).leftJoin(appUser, eq(appUser.id, approvalPlan.changedBy)).where(planFor(subject.ref));
  const own = plan ? asAdded(await loadSteps(db, approvalPlanStep, 'sourceKey', eq(approvalPlanStep.planId, plan.id)), standard) : null;
  return { workflow: found ?? null, standard, plan: plan ?? null, own, isOutdated: Boolean(own) && !comparePlan(own, standard) };
}

/** The approval of a draft as its page shows it. Amounts of steps show rents, so without them only the names are left. */
export async function planView(db, access, ref, amount, { showsAmounts, canWrite }) {
  const subject = await subjectOf(db, ref);
  const { workflow: found, standard, plan, own, isOutdated } = await stepsFrom(db, subject);
  const steps = own ?? standard.map(({ key, ...s }) => ({ ...s, sourceKey: key, isAdded: false }));
  const canEdit = canWrite && (await access.holds(db, 'workflow.edit', subject.scope, subject.table, subject.id));
  return {
    workflowName: found?.name ?? null, isOwn: Boolean(plan), changedBy: plan?.changedBy ?? null, changedAt: plan?.changedAt ?? null, isOutdated, canEdit, canUpdate: canWrite && isOutdated,
    differences: own ? differences(own, standard) : [],
    steps: steps.map(({ id, owner, minimumAmount, ...s }) => ({ ...s, ...(showsAmounts ? { minimumAmount, isNeeded: amount === null || isNeeded({ minimumAmount }, amount) } : {}) })),
  };
}

const planLog = (tx, access, subject, action, from, to) => recordChange(tx, {
  entityType: subject.entity, entityId: subject.id, companyCodeId: subject.companyCodeId, action, userId: access.user.id,
  changes: { ...(subject.versionNo ? { versionNo: { from: null, to: subject.versionNo } } : {}), workflow: { from: describeSteps(from), to: describeSteps(to) } },
});

async function writePlan(tx, subject, { workflow: found, plan }, steps, { changedBy, changedAt }) {
  if (plan) await tx.delete(approvalPlan).where(eq(approvalPlan.id, plan.id));
  if (!steps) return;
  const [row] = await tx.insert(approvalPlan).values({ ...subject.ref, workflowId: found.id, changedBy, changedAt }).returning();
  await tx.insert(approvalPlanStep).values(steps.map((s) => ({ ...stepRow(s), planId: row.id, sourceKey: s.sourceKey })));
}

/**
 * Changes the plan of a draft, inside the transaction that has locked and checked the offer or contract.
 * `steps` replaces it; `null` goes back to the standard.
 */
export async function savePlan(tx, access, ref, input) {
  const subject = await subjectOf(tx, ref);
  if (!(await access.holds(tx, 'workflow.edit', subject.scope, subject.table, subject.id))) throw forbidden();
  const now = await stepsFrom(tx, subject);
  const before = now.own ?? now.standard;
  if (input === null) {
    if (!now.plan) return;
    await writePlan(tx, subject, now, null, {});
    await planLog(tx, access, subject, 'workflow_changed', before, now.standard);
    return;
  }
  // Its mandatory steps are those of an earlier workflow.
  if (now.isOutdated) throw conflict('plan_outdated', 'The approval workflow has changed. Update it here first, then change it.');
  const errors = {};
  const byKey = new Map(now.standard.map((s) => [s.key, s]));
  const steps = numbered(inStages((await readSteps(tx, input, errors, before, subject)).map((s, i) => {
    const source = byKey.get(input[i].sourceKey);
    return { ...s, sourceKey: source ? source.key : null, isMandatory: Boolean(source?.isMandatory) };
  })));
  if (new Set(steps.map((s) => s.sourceKey).filter(Boolean)).size !== steps.filter((s) => s.sourceKey).length) throw invalid('A step of the workflow is in this plan twice.');
  throwIfAny(errors);
  const [problem] = checkSteps(steps);
  if (problem) throw invalid(MESSAGES[problem], { steps: MESSAGES[problem] });
  if (!comparePlan(steps, now.standard)) throw conflict('mandatory_step', 'Mandatory steps cannot be removed, changed or put in another order.');
  for (const [i, step] of steps.entries()) {
    const reason = step.isMandatory ? null : await whyNot(tx, step, subject.companyCodeId, subject.kind);
    if (reason) errors[`steps.${i}.roleId`] = reason;
  }
  throwIfAny(errors);
  const isOwn = !isStandard(steps, now.standard);
  if (now.own ? isOwn && isSamePlan(steps, now.own) : !isOwn) return;
  await writePlan(tx, subject, now, isOwn ? steps : null, { changedBy: access.user.id, changedAt: new Date() });
  await planLog(tx, access, subject, 'workflow_changed', before, steps);
}

/** Brings a plan up to the workflow of now. It only takes over what is mandatory, so whoever may change the draft may do it. */
export async function refreshPlan(tx, access, ref) {
  const subject = await subjectOf(tx, ref);
  const now = await stepsFrom(tx, subject);
  if (!now.isOutdated) return;
  const steps = updatePlan(now.own, now.standard);
  const [problem] = checkSteps(steps);
  if (problem) throw conflict('plan_outdated', `${MESSAGES[problem]} Go back to the standard workflow instead.`);
  // The plan stays that of whoever changed it.
  await writePlan(tx, subject, now, isStandard(steps, now.standard) ? null : steps, { changedBy: now.plan.changedById, changedAt: now.plan.changedAt });
  await planLog(tx, access, subject, 'workflow_updated', now.own, steps);
}

/** A new revision keeps the plan of the one before. */
export async function copyPlan(tx, fromRevisionId, toRevisionId) {
  const [plan] = await tx.select().from(approvalPlan).where(eq(approvalPlan.offerRevisionId, fromRevisionId));
  if (!plan) return;
  const [row] = await tx.insert(approvalPlan).values({ offerRevisionId: toRevisionId, workflowId: plan.workflowId, changedBy: plan.changedBy, changedAt: plan.changedAt }).returning();
  const steps = await tx.select().from(approvalPlanStep).where(eq(approvalPlanStep.planId, plan.id));
  await tx.insert(approvalPlanStep).values(steps.map(({ id, planId, ...s }) => ({ ...s, planId: row.id })));
}
