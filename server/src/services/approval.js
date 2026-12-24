import { and, asc, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import {
  appUser, approvalRequest, approvalRequestStep, businessPartner, changeLog, companyCode, currency, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, role, termSet, userRole, workflow, workflowStep,
} from '../db/schema/index.js';
import { guarded } from '../auth/amounts.js';
import { CONTRACT, OFFER } from '../auth/scopes.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { canStaff, differences, stepsFor } from '../rules/workflow.js';
import { recordChange } from './changeLog.js';
import { notify, settlePerson, settleRequests, settleStep } from './notification.js';
import { stepsFrom, subjectOf } from './workflow.js';
import { accessCache, candidatesFor } from './workflowSteps.js';

/*
 * Approval of offer revisions and contract changes that were submitted. Which steps there are comes from workflow.js.
 * A subject is { offerRevisionId } or { contractVersionId }. Stages run one after another, the steps of one stage at the same time.
 * A step is decided by the named person, or by anyone who holds its role in the company code. They must see this offer or
 * contract with its amounts, must not have submitted it or changed its workflow in any round, and decide only one step.
 */

const isFor = ({ offerRevisionId, contractVersionId }) =>
  (offerRevisionId ? eq(approvalRequest.offerRevisionId, offerRevisionId) : eq(approvalRequest.contractVersionId, contractVersionId));
const submitter = sql`coalesce(${leaseOfferRevision.submittedBy}, ${leaseContractVersion.submittedBy})`;
/** Joins whatever is being approved to a query on requests. */
const withSubject = (query) => query.leftJoin(leaseOfferRevision, eq(leaseOfferRevision.id, approvalRequest.offerRevisionId))
  .leftJoin(leaseContractVersion, eq(leaseContractVersion.id, approvalRequest.contractVersionId));

/** True for the named person of a step, or a user who holds its role where the request belongs. Expects both tables in the query. */
const isChosen = (userId) => sql`(${approvalRequestStep.userId} = ${userId} or exists (select 1 from ${userRole} where ${userRole.userId} = ${userId} and ${userRole.roleId} = ${approvalRequestStep.roleId}
  and (${userRole.companyCodeId} is null or ${userRole.companyCodeId} = ${approvalRequest.companyCodeId})))`;
/** What makes someone part of a request, so that they cannot decide it. A later submission by someone else does not undo that. */
const TAKES_PART = sql`('submitted', 'workflow_changed', 'step_assigned')`;
const tookPart = (userId, { offerId, contractId, versionNo }) => sql`exists (select 1 from ${changeLog} where ${changeLog.action} in ${TAKES_PART} and ${changeLog.userId} = ${userId}
  and ((${changeLog.entityType} = 'lease_offer' and ${changeLog.entityId} = ${offerId})
    or (${changeLog.entityType} = 'lease_contract' and ${changeLog.entityId} = ${contractId} and ${changeLog.changes} -> 'versionNo' ->> 'to' = ${versionNo}::text)))`;
const subjectColumns = { offerId: leaseOfferRevision.offerId, contractId: leaseContractVersion.contractId, versionNo: leaseContractVersion.versionNo };
const notInvolved = (userId) => sql`(${submitter} is distinct from ${userId} and not ${tookPart(userId, subjectColumns)} and not exists (
  select 1 from approval_request_step as earlier where earlier.request_id = ${approvalRequest.id} and earlier.decided_by = ${userId}))`;
/** Open, and in the first stage that still has open steps. */
const isNext = sql`(${approvalRequestStep.status} = 'open' and not exists (
  select 1 from approval_request_step as earlier
  where earlier.request_id = ${approvalRequest.id} and earlier.stage_no < ${approvalRequestStep.stageNo} and earlier.status = 'open'))`;

const seesAll = async (db, subject, access) => {
  for (const permission of subject.needs) if (!(await access.holds(db, permission, subject.scope, subject.table, subject.id))) return false;
  return true;
};

/** Everyone who took part in this subject, or decided a step of the request. */
async function involvedIn(db, subject, requestId) {
  const rows = await db.selectDistinct({ id: changeLog.userId }).from(changeLog).where(and(
    eq(changeLog.entityType, subject.entity), eq(changeLog.entityId, subject.id), sql`${changeLog.action} in ${TAKES_PART}`, isNotNull(changeLog.userId),
    subject.versionNo ? sql`${changeLog.changes} -> 'versionNo' ->> 'to' = ${subject.versionNo}::text` : undefined,
  ));
  const decided = requestId ? await db.select({ id: approvalRequestStep.decidedBy }).from(approvalRequestStep).where(and(eq(approvalRequestStep.requestId, requestId), isNotNull(approvalRequestStep.decidedBy))) : [];
  return new Set([...rows, ...decided].map((r) => r.id).concat(subject.submittedBy ?? []));
}

/** For each step, the people who could decide it for this very offer or contract. */
async function qualified(db, subject, steps, involved) {
  const accessOf = accessCache(db);
  const sees = new Map();
  const out = [];
  for (const step of steps) {
    const people = [];
    for (const { id } of await candidatesFor(db, step, subject.companyCodeId)) {
      if (involved.has(id)) continue;
      if (!sees.has(id)) sees.set(id, await seesAll(db, subject, await accessOf(id)));
      if (sees.get(id)) people.push(id);
    }
    out.push(people);
  }
  return out;
}

function needPeople(steps, people) {
  const empty = people.findIndex((own) => !own.length);
  if (empty >= 0) throw conflict('no_approver', `Nobody else can approve "${steps[empty].name}" (${steps[empty].decider}). Ask an administrator to give someone this role, or to change the workflow.`);
  if (!canStaff(people)) throw conflict('no_approver', 'Each approval step needs a different person, and too few people can decide them. Ask an administrator to give someone else one of these roles.');
}

/** Starts approval with the steps that apply to this amount. Without any, nothing can be submitted. */
export async function requestApproval(tx, access, ref, amount) {
  const subject = await subjectOf(tx, ref);
  const { workflow: found, standard, own, isOutdated } = await stepsFrom(tx, subject);
  if (isOutdated) throw conflict('plan_outdated', 'The approval workflow has changed since someone adapted it here. Update it in the section "Approval", then submit again.');
  const steps = stepsFor(own ?? standard, amount);
  if (!steps.length) throw conflict('no_approval_step', 'No approval step covers this amount. Ask an administrator to change the approval workflow.');
  const people = await qualified(tx, subject, steps, (await involvedIn(tx, subject)).add(access.user.id));
  needPeople(steps, people);
  const [request] = await tx.insert(approvalRequest).values({ companyCodeId: subject.companyCodeId, ...ref, amount, workflowId: found.id, differences: own ? differences(own, standard) : [] }).returning();
  const added = await tx.insert(approvalRequestStep).values(steps.map((s, i) => ({
    requestId: request.id, stepNo: i + 1, stageNo: s.stageNo, name: s.name, roleId: s.roleId, userId: s.userId, isMandatory: s.isMandatory, isAdded: Boolean(own) && s.isAdded,
  }))).returning({ id: approvalRequestStep.id, stageNo: approvalRequestStep.stageNo });
  await tellStage(tx, ref, request.id, added, people, access.user.id);
}

/** Tells the people of the first stage among these steps that it is their turn, each of them once. What they heard about earlier stages is settled. */
async function tellStage(tx, ref, requestId, steps, people, actorId) {
  await settleRequests(tx, [requestId]);
  const first = Math.min(...steps.map((s) => s.stageNo));
  const now = steps.map((step, i) => ({ id: step.id, stageNo: step.stageNo, people: people[i] })).filter((s) => s.stageNo === first);
  const several = now.flatMap((s) => s.people).filter((person, i, all) => all.indexOf(person) !== i);
  for (const step of now) await notify(tx, ref, step.people.filter((person) => !several.includes(person)), { kind: 'to_approve', actorId, requestId, stepId: step.id });
  // Without a step: it stays open until the person cannot decide any of them.
  await notify(tx, ref, several, { kind: 'to_approve', actorId, requestId });
}

const decidedBy = sql`(select ${appUser.displayName} from ${appUser} where ${appUser.id} = ${approvalRequestStep.decidedBy})`;
const decider = sql`coalesce((select ${appUser.displayName} from ${appUser} where ${appUser.id} = ${approvalRequestStep.userId}), (select ${role.name} from ${role} where ${role.id} = ${approvalRequestStep.roleId}))`;

/** How far the latest approval has come, and which steps this user can decide now. */
export async function approvalOf(db, access, ref) {
  const [latest] = await db.select().from(approvalRequest).where(isFor(ref)).orderBy(desc(approvalRequest.id)).limit(1);
  if (!latest) return null;
  const rows = await withSubject(db.select({
    step: {
      id: approvalRequestStep.id, stepNo: approvalRequestStep.stepNo, stageNo: approvalRequestStep.stageNo, name: approvalRequestStep.name, decider, status: approvalRequestStep.status,
      isMandatory: approvalRequestStep.isMandatory, isAdded: approvalRequestStep.isAdded, decidedBy, decidedAt: approvalRequestStep.decidedAt, comment: approvalRequestStep.comment,
    },
    isMine: sql`${approvalRequest.status} = 'open' and ${isNext} and ${isChosen(access.user.id)} and ${notInvolved(access.user.id)}`,
  }).from(approvalRequest).innerJoin(approvalRequestStep, eq(approvalRequestStep.requestId, approvalRequest.id)))
    .where(eq(approvalRequest.id, latest.id)).orderBy(asc(approvalRequestStep.stageNo), asc(approvalRequestStep.stepNo));
  const subject = await subjectOf(db, ref);
  const mayDecide = rows.some((r) => r.isMine) && (await seesAll(db, subject, access));
  const later = mayDecide ? await neededLater(db, subject, latest.id, access.user.id) : null;
  const steps = rows.map(({ step, isMine }) => ({ ...step, isMine: isMine && mayDecide, isNeededLater: isMine && mayDecide && later(step.id) }));
  const mine = steps.filter((s) => s.isMine);
  return {
    status: latest.status, decidedAt: latest.decidedAt, differences: latest.differences, steps, isMyTurn: mine.length > 0, isNeededLater: mine.length > 0 && mine.every((s) => s.isNeededLater),
    canAssign: latest.status === 'open' && access.can('workflow.manage', latest.companyCodeId),
  };
}

const STEP_STATUS = { approve: 'approved', return: 'returned', reject: 'rejected' };
const openSteps = (db, requestId) => db.select({ id: approvalRequestStep.id, stageNo: approvalRequestStep.stageNo, name: approvalRequestStep.name, roleId: approvalRequestStep.roleId, userId: approvalRequestStep.userId, decider }).from(approvalRequestStep)
  .where(and(eq(approvalRequestStep.requestId, requestId), eq(approvalRequestStep.status, 'open'))).orderBy(asc(approvalRequestStep.stepNo));

/** Tells whether a step should be left to someone else, because this user is needed for another one that is still open. */
async function neededLater(db, subject, requestId, userId) {
  const steps = await openSteps(db, requestId);
  const people = await qualified(db, subject, steps, await involvedIn(db, subject, requestId));
  const isPossible = canStaff(people);
  return (stepId) => isPossible && !canStaff(people.filter((_, i) => steps[i].id !== stepId).map((own) => own.filter((id) => id !== userId)));
}

/** Decides a step. Returns the status of the whole request: still open, approved, returned or rejected. */
export async function decide(tx, access, ref, action, comment, stepId) {
  const userId = access.user.id;
  if (access.user.isPlatform) throw forbidden('Product Support and Development do not approve for a client.');
  // Decisions on steps of the same stage wait for each other here.
  const [request] = await tx.select().from(approvalRequest).where(and(isFor(ref), eq(approvalRequest.status, 'open'))).for('update');
  if (!request) throw conflict('not_open', 'This is not waiting for approval.');
  const next = await withSubject(tx.select({ id: approvalRequestStep.id, stepNo: approvalRequestStep.stepNo, stageNo: approvalRequestStep.stageNo, name: approvalRequestStep.name, isChosen: isChosen(userId), notInvolved: notInvolved(userId) })
    .from(approvalRequest).innerJoin(approvalRequestStep, eq(approvalRequestStep.requestId, approvalRequest.id))).where(and(eq(approvalRequest.id, request.id), isNext)).orderBy(asc(approvalRequestStep.stepNo));
  const asked = stepId ? next.filter((s) => s.id === stepId) : next;
  if (!asked.length) throw conflict('not_open', 'Someone else has decided this step, or it is not its turn yet. Reload to see how far it is.');
  const chosen = asked.filter((s) => s.isChosen);
  const subject = await subjectOf(tx, ref);
  if (!chosen.length || !(await seesAll(tx, subject, access))) throw forbidden();
  if (!chosen[0].notInvolved) throw conflict('second_person', 'Someone else must decide this step, because you submitted it, changed its workflow or decided another step.');
  if (chosen.length > 1) throw conflict('choose_step', 'You could decide several steps. Choose one of them.');
  const [step] = chosen;
  if (action === 'approve' && (await neededLater(tx, subject, request.id, userId))(step.id))
    throw conflict('needed_later', 'Let someone else decide this step. Each step needs a different person, and only you can decide another one.');
  await tx.update(approvalRequestStep).set({ status: STEP_STATUS[action], decidedBy: userId, decidedAt: sql`now()`, comment }).where(eq(approvalRequestStep.id, step.id));
  await settleStep(tx, step.id);
  await settlePerson(tx, request.id, userId);
  const left = action === 'approve' ? await openSteps(tx, request.id) : [];
  if (left.length) {
    // The next stage begins with the last decision of this one.
    if (left.every((s) => s.stageNo > step.stageNo)) await tellStage(tx, ref, request.id, left, await qualified(tx, subject, left, await involvedIn(tx, subject, request.id)), subject.submittedBy);
    return { status: 'open', stepNo: step.stepNo, stepName: step.name };
  }
  await close(tx, [request.id], STEP_STATUS[action]);
  await notify(tx, ref, [subject.submittedBy], { kind: STEP_STATUS[action], actorId: userId, comment, requestId: request.id });
  return { status: STEP_STATUS[action], stepNo: step.stepNo, stepName: step.name };
}

/** Ends requests. Steps nobody decided are cancelled with them. */
async function close(tx, ids, status) {
  await tx.update(approvalRequestStep).set({ status: 'cancelled', decidedAt: sql`now()` }).where(and(inArray(approvalRequestStep.requestId, ids), eq(approvalRequestStep.status, 'open')));
  await tx.update(approvalRequest).set({ status, decidedAt: sql`now()` }).where(inArray(approvalRequest.id, ids));
  await settleRequests(tx, ids);
}

/** Stops a request that is still open. Decided ones stay as they are. */
export async function cancelApproval(tx, ref) {
  const open = await tx.select({ id: approvalRequest.id }).from(approvalRequest).where(and(isFor(ref), eq(approvalRequest.status, 'open'))).for('update');
  if (open.length) await close(tx, open.map((r) => r.id), 'cancelled');
}

/** Gives an open step to another role or person, when nobody can decide it any more. Whoever does this cannot decide it. */
export async function assignStep(db, access, stepId, { roleId = null, userId = null, reason }) {
  if (!access.canAnywhere('workflow.manage')) throw forbidden();
  const text = reason?.trim();
  const errors = {};
  if (!text) errors.reason = 'Say why someone else decides this step.';
  if ((roleId ? 1 : 0) + (userId ? 1 : 0) !== 1) errors.roleId = 'Choose a role or a person.';
  await inTransaction(db, 'workflows', async (tx) => {
    const [found] = await tx.select({ requestId: approvalRequestStep.requestId, companyCodeId: approvalRequest.companyCodeId, offerRevisionId: approvalRequest.offerRevisionId, contractVersionId: approvalRequest.contractVersionId })
      .from(approvalRequestStep).innerJoin(approvalRequest, eq(approvalRequest.id, approvalRequestStep.requestId)).where(eq(approvalRequestStep.id, stepId));
    if (!found || !access.can('workflow.manage', found.companyCodeId)) throw notFound('Approval step');
    if (Object.keys(errors).length) throw invalid('Some fields need correcting.', errors);
    // The offer or contract first, in the same order as a decision, so that the two never wait for each other.
    if (found.offerRevisionId) await tx.select({ id: leaseOffer.id }).from(leaseOffer).where(sql`${leaseOffer.id} = (select offer_id from lease_offer_revision where id = ${found.offerRevisionId})`).for('update');
    else await tx.select({ id: leaseContract.id }).from(leaseContract).where(sql`${leaseContract.id} = (select contract_id from lease_contract_version where id = ${found.contractVersionId})`).for('update');
    await tx.select({ id: approvalRequest.id }).from(approvalRequest).where(eq(approvalRequest.id, found.requestId)).for('update');
    const steps = await openSteps(tx, found.requestId);
    const step = steps.find((s) => s.id === stepId);
    if (!step) throw conflict('not_open', 'This step is already decided.');
    const subject = await subjectOf(tx, found.offerRevisionId ? { offerRevisionId: found.offerRevisionId } : { contractVersionId: found.contractVersionId });
    const [next] = await tx.select({ name: roleId ? role.name : appUser.displayName }).from(roleId ? role : appUser).where(eq(roleId ? role.id : appUser.id, roleId ?? userId));
    if (!next) throw invalid('Some fields need correcting.', { roleId: 'Choose an entry from the list.' });
    const involved = await involvedIn(tx, subject, found.requestId);
    // The other steps that someone can decide today. Neither this person nor the new decider may be the last one for them.
    const others = steps.filter((s) => s.id !== stepId);
    const today = await qualified(tx, subject, others, involved);
    const staffed = others.filter((_, i) => today[i].length);
    involved.add(access.user.id);
    const [people] = await qualified(tx, subject, [{ roleId, userId }], involved);
    if (!people.length) throw invalid('Some fields need correcting.', { roleId: 'Nobody here could decide it. They must see this record with its amounts, and must not have submitted it, changed its workflow or decided another step.' });
    if (canStaff(today.filter((own) => own.length))) {
      const left = await qualified(tx, subject, staffed, involved);
      if (!canStaff([...left, people])) {
        const at = left.findIndex((own) => !own.length || own.every((person) => people.length === 1 && person === people[0]));
        throw conflict('needed_elsewhere', `After this nobody could decide "${(staffed[at] ?? staffed[0]).name}": each step needs a different person, and whoever gives a step away cannot decide either. Give that step to someone else first, or choose another person here.`);
      }
    }
    await tx.update(approvalRequestStep).set({ roleId, userId }).where(eq(approvalRequestStep.id, stepId));
    await settleStep(tx, stepId);
    await settlePerson(tx, found.requestId, access.user.id);
    // A person is told at once. A role is told when the turn of the step comes.
    if (userId || steps.every((s) => s.stageNo >= step.stageNo))
      await notify(tx, subject.ref, people, { kind: userId ? 'assigned' : 'to_approve', actorId: access.user.id, comment: text, requestId: found.requestId, stepId });
    await recordChange(tx, {
      entityType: subject.entity, entityId: subject.id, companyCodeId: subject.companyCodeId, action: 'step_assigned', userId: access.user.id,
      changes: { ...(subject.versionNo ? { versionNo: { from: null, to: subject.versionNo } } : {}), stepName: { from: null, to: step.name }, decider: { from: step.decider, to: next.name }, comment: { from: null, to: text } },
    });
  });
  return { ok: true };
}

const submittedAt = sql`coalesce(${leaseOfferRevision.submittedAt}, ${leaseContractVersion.submittedAt})`;

/** Offers and contract changes waiting for a decision by this user, oldest first. */
export async function listApprovals(db, access) {
  const sees = (permissions, scope) => and(...permissions.map((permission) => access.within(permission, scope)));
  const rows = await withSubject(db.select({
    requestId: approvalRequest.id, offerId: leaseOffer.id, contractId: leaseContract.id, code: sql`coalesce(${leaseOffer.code}, ${leaseContract.code})`, name: businessPartner.name, companyCode: companyCode.code,
    revisionNo: leaseOfferRevision.revisionNo, versionNo: leaseContractVersion.versionNo, changeKind: sql`case ${leaseContractVersion.kind} when 'original' then 'activation' else ${leaseContractVersion.kind} end`,
    amount: sql`case when ${approvalRequest.offerRevisionId} is not null then ${guarded(access, 'rent.read', OFFER, approvalRequest.amount)} else ${guarded(access, 'rent.read', CONTRACT, approvalRequest.amount)} end`,
    currencyCode: termSet.currencyCode, decimals: currency.decimals, submittedAt: submittedAt.mapWith(leaseOfferRevision.submittedAt), submittedBy: appUser.displayName, partnerId: businessPartner.id,
    validUntil: leaseOfferRevision.validUntil, stepNo: approvalRequestStep.stepNo, stepName: approvalRequestStep.name, decider, differences: approvalRequest.differences,
  }).from(approvalRequest).innerJoin(approvalRequestStep, eq(approvalRequestStep.requestId, approvalRequest.id)))
    .leftJoin(leaseOffer, eq(leaseOffer.id, leaseOfferRevision.offerId)).leftJoin(leaseContract, eq(leaseContract.id, leaseContractVersion.contractId))
    .innerJoin(termSet, sql`${termSet.id} = coalesce(${leaseOfferRevision.termSetId}, ${leaseContractVersion.termSetId})`).innerJoin(currency, eq(currency.code, termSet.currencyCode))
    .innerJoin(businessPartner, sql`${businessPartner.id} = coalesce(${leaseOffer.partnerId}, ${leaseContract.partnerId})`)
    .innerJoin(companyCode, eq(companyCode.id, approvalRequest.companyCodeId)).leftJoin(appUser, sql`${appUser.id} = ${submitter}`)
    .where(and(
      eq(approvalRequest.status, 'open'), isNext, isChosen(access.user.id), notInvolved(access.user.id),
      or(and(isNotNull(approvalRequest.offerRevisionId), sees(['offer.read', 'rent.read', 'deposit.read'], OFFER)), and(isNotNull(approvalRequest.contractVersionId), sees(['contract.read', 'rent.read', 'deposit.read'], CONTRACT))),
    )).orderBy(asc(submittedAt), asc(approvalRequest.id), asc(approvalRequestStep.stepNo)).limit(500);
  // Someone who could decide two steps of a stage sees the record once.
  const items = [...Map.groupBy(rows, (r) => r.requestId).values()].map((own) => {
    const { requestId, differences: changed, ...first } = own[0];
    return { ...first, stepName: own.map((r) => r.stepName).join(', '), hasOwnWorkflow: changed.length > 0 };
  });
  const [holds] = await db.select({ id: workflowStep.id }).from(workflowStep).innerJoin(workflow, and(eq(workflow.id, workflowStep.workflowId), eq(workflow.status, 'active')))
    .leftJoin(userRole, and(eq(userRole.roleId, workflowStep.roleId), eq(userRole.userId, access.user.id), or(sql`${userRole.companyCodeId} is null`, eq(userRole.companyCodeId, workflow.companyCodeId))))
    .where(or(isNotNull(userRole.id), eq(workflowStep.userId, access.user.id))).limit(1);
  return { items, isApprover: Boolean(holds) || items.length > 0 };
}
