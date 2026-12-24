import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  approvalRequest, businessPartner, companyCode, contractType, document, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, termSet,
} from '../db/schema/index.js';
import { hiddenAreas, hideConditions, hideSchedule, needAll } from '../auth/amounts.js';
import { CONTRACT } from '../auth/scopes.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { leaseSpaces, passToContract, releaseSpaces } from './allocation.js';
import { approvalOf, cancelApproval, decide, requestApproval } from './approval.js';
import { recordChange } from './changeLog.js';
import { attach, detach, documentsOf, readFileOf, readKind } from './document.js';
import { SIGNED, typesOf } from './documentTypes.js';
import { nextNumber } from './numberRange.js';
import { currentRevision, findToChange as findOfferToChange, logOffer, touch as touchOffer } from './offer.js';
import { evaluateTerms } from './offerTerms.js';
import { planView, refreshPlan, savePlan, stepsFrom, subjectOf } from './workflow.js';
import { codeAndName, copyTerms, loadTerms, plainTerms, storedSchedule, storeSchedule } from './termSets.js';

/*
 * Where a workflow is active for it, the signed draft is approved before it can be activated: its version goes draft → submitted → approved or returned.
 * Lease contracts: draft → active → expired or terminated, or cancelled before signing. Later changes are in contractChange.js. A contract is made from an accepted offer
 * with a copy of the approved terms, which nobody can edit. Activating it leases the spaces and keeps the final schedule.
 */

export async function findContract(db, access, id, lock = false) {
  let query = db.select().from(leaseContract).where(and(eq(leaseContract.id, id), access.within('contract.read', CONTRACT)));
  if (lock) query = query.for('update');
  const [contract] = await query;
  if (!contract) throw notFound('Contract');
  return contract;
}

export async function findToChange(tx, access, id, version, permission = 'contract.write') {
  const contract = await findContract(tx, access, id, true);
  if (permission && !(await access.holds(tx, permission, CONTRACT, leaseContract, id))) throw forbidden();
  if (version !== undefined && contract.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
  return contract;
}

export const currentVersion = async (db, contractId) =>
  (await db.select().from(leaseContractVersion).where(and(eq(leaseContractVersion.contractId, contractId), eq(leaseContractVersion.isCurrent, true))))[0];

/** A version that is still on its way: the draft contract itself, or a change in preparation. */
export const isOpen = inArray(leaseContractVersion.status, ['draft', 'submitted', 'returned', 'approved']);

export const touch = (tx, id, values = {}) =>
  tx.update(leaseContract).set({ ...values, version: sql`${leaseContract.version} + 1`, updatedAt: sql`now()` }).where(eq(leaseContract.id, id));
export const log = (tx, access, contract, action, changes) => recordChange(tx, {
  entityType: 'lease_contract', entityId: contract.id, companyCodeId: contract.companyCodeId, action, changes, userId: access.user.id,
});

/** Whether an administrator set up approval for putting this contract into force. */
const needsApproval = async (db, versionId) => Boolean((await stepsFrom(db, await subjectOf(db, { contractVersionId: versionId }))).workflow);
/** Drafts and returned contracts can still be changed. */
const isPrepared = (version) => ['draft', 'returned'].includes(version.status);

/** The schedule of a contract that is not active yet: agreed terms with today's tax rates. */
async function calculate(db, contract, loaded) {
  const terms = plainTerms(loaded.terms);
  // Entries blocked since approval stay valid here, because the terms are already agreed.
  const { errors, schedule } = await evaluateTerms(db, { ...contract, terms, proration: loaded.terms.proration }, 'any');
  return { items: schedule?.items ?? [], totals: schedule?.totals ?? null, errors };
}

/** The names of what a contract refers to. */
export async function contractHead(db, id) {
  const [head] = await db.select({
    companyCodeIdText: codeAndName(companyCode), partnerIdText: codeAndName(businessPartner), partnerName: businessPartner.name, contractTypeIdText: contractType.name,
    offerCode: leaseOffer.code, offerRevisionNo: leaseOfferRevision.revisionNo,
  }).from(leaseContract).innerJoin(companyCode, eq(companyCode.id, leaseContract.companyCodeId)).innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId))
    .innerJoin(contractType, eq(contractType.id, leaseContract.contractTypeId)).innerJoin(leaseOffer, eq(leaseOffer.id, leaseContract.offerId))
    .innerJoin(leaseOfferRevision, and(eq(leaseOfferRevision.offerId, leaseOffer.id), eq(leaseOfferRevision.isCurrent, true))).where(eq(leaseContract.id, id));
  return head;
}

export async function getContract(db, access, id) {
  const contract = await findContract(db, access, id);
  const [head, version, documents, documentTypes, versions] = await Promise.all([
    contractHead(db, id), currentVersion(db, id), documentsOf(db, 'contractId', id), typesOf(db, 'contractId', contract.companyCodeId),
    db.select({
      id: leaseContractVersion.id, versionNo: leaseContractVersion.versionNo, kind: leaseContractVersion.kind, status: leaseContractVersion.status, isCurrent: leaseContractVersion.isCurrent,
      effectiveFrom: leaseContractVersion.effectiveFrom, endDate: termSet.endDate, reason: leaseContractVersion.reason, signedOn: leaseContractVersion.signedOn,
      totalRent: leaseContractVersion.totalRent, termSetId: leaseContractVersion.termSetId,
    }).from(leaseContractVersion).innerJoin(termSet, eq(termSet.id, leaseContractVersion.termSetId)).where(eq(leaseContractVersion.contractId, id)).orderBy(desc(leaseContractVersion.versionNo)),
  ]);
  const hidden = await hiddenAreas(db, access, CONTRACT, leaseContract, id);
  const loaded = await loadTerms(db, version.termSetId);
  const schedule = version.activatedAt ? await storedSchedule(db, versions.filter((v) => v.status === 'active').map((v) => v.termSetId), loaded.decimals) : await calculate(db, contract, loaded);
  const mayWrite = await access.holds(db, 'contract.write', CONTRACT, leaseContract, id);
  const isDraft = contract.status === 'draft';
  const versionNo = new Map(versions.map((v) => [v.id, v.versionNo]));
  const open = versions.find((v) => v.kind !== 'original' && ['draft', 'submitted', 'returned', 'approved'].includes(v.status));
  const mayChange = mayWrite && !open;
  const ref = { contractVersionId: version.id };
  const isFirst = version.kind === 'original';
  const [isNeeded, latest] = await Promise.all([isDraft && needsApproval(db, version.id), isFirst && version.submittedAt ? approvalOf(db, access, ref) : null]);
  // After taking the contract back its old approval no longer counts; the history keeps it.
  const approval = version.status === 'draft' && latest?.status === 'approved' ? null : latest;
  const plan = isDraft && isPrepared(version) && isNeeded ? await planView(db, access, ref, version.totalRent, { showsAmounts: !hidden.includes('rent'), canWrite: mayWrite }) : null;
  const isMyTurn = isDraft && version.status === 'submitted' && Boolean(approval?.isMyTurn);
  return {
    id, code: contract.code, status: contract.status, versionStatus: version.status, version: contract.version, ...head, offerId: contract.offerId,
    companyCodeId: contract.companyCodeId, partnerId: contract.partnerId, contractTypeId: contract.contractTypeId,
    versionId: version.id, versionNo: version.versionNo, kind: version.kind, effectiveFrom: version.effectiveFrom, notes: version.notes, signedOn: version.signedOn, activatedAt: version.activatedAt, totalRent: hidden.includes('rent') ? null : version.totalRent,
    decimals: loaded.decimals, hidden, terms: { ...loaded.terms, conditions: hideConditions(loaded.terms.conditions, hidden) }, schedule: hideSchedule(schedule, hidden), documentTypes,
    // A signed contract names the rent.
    canOpenDocuments: !hidden.length,
    documents: documents.map(({ contractVersionId, offerRevisionId: _revision, ...d }) => ({ ...d, versionNo: versionNo.get(contractVersionId) ?? null, canRemove: mayWrite && mayRemove(contract, d, contractVersionId === open?.id) && !isLocked(contract, version, d.documentType) })),
    versions: versions.map(({ id: _id, termSetId: _set, ...v }) => ({ ...v, totalRent: hidden.includes('rent') ? null : v.totalRent })), change: open ? { versionNo: open.versionNo, kind: open.kind, status: open.status, effectiveFrom: open.effectiveFrom } : null,
    canAmend: mayChange && contract.status === 'active', canTerminate: mayChange && contract.status === 'active', canRenew: mayChange && ['active', 'expired'].includes(contract.status),
    needsApproval: Boolean(isNeeded), approval, plan, submittedAt: version.submittedAt, canDecide: isMyTurn, canApprove: isMyTurn && !approval.isNeededLater,
    canSubmit: mayWrite && isDraft && isPrepared(version) && isNeeded, canTakeBack: mayWrite && isDraft && !isPrepared(version),
    canActivate: mayWrite && isDraft && (version.status === 'approved' || (isPrepared(version) && !isNeeded)), canCancel: mayWrite && isDraft, canUpload: mayWrite && contract.status !== 'cancelled',
  };
}

/** Files of a contract in force are kept. Only the signed copy of a change that is not in force yet can still be exchanged. */
const mayRemove = (contract, { documentType }, isOfOpenChange) => contract.status === 'draft' || (documentType === SIGNED && isOfOpenChange);

/** The signed copy is what gets approved, so it stays the same from submission on. */
const isLocked = (contract, version, documentType) => contract.status === 'draft' && documentType === SIGNED && !isPrepared(version);
const LOCKED = 'The signed copy was submitted for approval. Take the contract back to change it.';

/** Turns an accepted offer into a draft contract. The spaces stay reserved for it. */
export async function convertOffer(db, access, offerId, { version }) {
  const id = await inTransaction(db, 'contracts', async (tx) => {
    const offer = await findOfferToChange(tx, access, offerId, version, 'contract.write');
    if (offer.status !== 'accepted') throw conflict('not_accepted', 'Only an accepted offer can become a contract.');
    const revision = await currentRevision(tx, offerId);
    const code = await nextNumber(tx, offer.companyCodeId, 'contract');
    const [contract] = await tx.insert(leaseContract).values({
      companyCodeId: offer.companyCodeId, code, partnerId: offer.partnerId, contractTypeId: offer.contractTypeId, offerId,
    }).returning();
    const termSetId = await copyTerms(tx, revision.termSetId);
    const { terms } = await loadTerms(tx, termSetId);
    await tx.insert(leaseContractVersion).values({ contractId: contract.id, versionNo: 1, effectiveFrom: terms.startDate, termSetId, totalRent: revision.totalRent, notes: revision.notes });
    await passToContract(tx, offerId, contract.id);
    await touchOffer(tx, offerId, { status: 'converted' });
    await logOffer(tx, access, offer, 'converted', { contractCode: { from: null, to: code } });
    await log(tx, access, contract, 'created', { offerCode: { from: null, to: offer.code }, totalRent: { from: null, to: revision.totalRent } });
    return contract.id;
  });
  return getContract(db, access, id);
}

/** Whether a signed copy of this version is here. For a change only one uploaded after the approval counts, because its terms could still differ before. A new contract is signed first and then approved. */
export async function hasSignedCopy(db, versionId) {
  const approvedAt = sql`(select max(${approvalRequest.decidedAt}) from ${approvalRequest} where ${approvalRequest.contractVersionId} = ${versionId} and ${approvalRequest.status} = 'approved'
    and not exists (select 1 from ${leaseContractVersion} where ${leaseContractVersion.id} = ${versionId} and ${leaseContractVersion.kind} = 'original'))`;
  const [signed] = await db.select({ id: document.id }).from(document)
    .where(and(eq(document.contractVersionId, versionId), sql`${document.uploadedAt} > coalesce(${approvedAt}, '-infinity')`)).limit(1);
  return Boolean(signed);
}

/** Checks the signing date and that a signed copy of this version was uploaded. */
export async function readSigning(tx, versionId, signedOn, message) {
  const errors = {};
  const values = readValues({ signedOn: { type: 'date', required: true } }, { signedOn }, { creating: true, errors });
  throwIfAny(errors);
  if ((await tx.execute(sql`select ${values.signedOn}::date > current_date as future`)).rows[0].future) throw invalid('Some fields need correcting.', { signedOn: 'Choose today or an earlier date.' });
  if (!(await hasSignedCopy(tx, versionId))) throw conflict('no_signed_copy', message);
  return values.signedOn;
}

/** Puts a signed contract into force, all in one transaction. */
export async function activateContract(db, access, id, { version, signedOn }) {
  await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    if (contract.status !== 'draft') throw conflict('not_draft', 'This contract is not a draft.');
    const current = await currentVersion(tx, id);
    if (current.status === 'submitted' || (isPrepared(current) && (await needsApproval(tx, current.id)))) throw conflict('needs_approval', 'This contract must be approved before it can be activated.');
    const signed = await readSigning(tx, current.id, signedOn, 'Upload the signed contract first.');
    const loaded = await loadTerms(tx, current.termSetId);
    const schedule = await calculate(tx, contract, loaded);
    if (!schedule.totals) throw conflict('incomplete', 'The payment schedule cannot be calculated. Check the tax rates of its tax codes.', schedule.errors);
    await storeSchedule(tx, current.termSetId, loaded.terms.conditions.map((c) => c.id), schedule.items);
    const leased = await leaseSpaces(tx, id);
    if (leased.length !== loaded.terms.spaces.length) throw conflict('not_reserved', 'The spaces of this contract are no longer reserved.');
    await tx.update(leaseContractVersion).set({ status: 'active', signedOn: signed, activatedAt: sql`now()`, activatedBy: access.user.id }).where(eq(leaseContractVersion.id, current.id));
    await touch(tx, id, { status: 'active' });
    await log(tx, access, contract, 'activated', { signedOn: { from: null, to: signed } });
    await closeEnded(tx, id);
  });
  return getContract(db, access, id);
}

const logVersion = (tx, access, contract, action, changes = {}) => log(tx, access, contract, action, { versionNo: { from: null, to: 1 }, ...changes });
async function findDraft(tx, access, id, version, permission) {
  const contract = await findToChange(tx, access, id, version, permission);
  if (contract.status !== 'draft') throw conflict('not_draft', 'This contract is not a draft.');
  return { contract, current: await currentVersion(tx, id) };
}
const setStatus = (tx, versionId, values) => tx.update(leaseContractVersion).set(values).where(eq(leaseContractVersion.id, versionId));

/** Sends the signed contract to the people who approve that it is put into force. */
export async function submitContract(db, access, id, { version }) {
  await inTransaction(db, 'contracts', async (tx) => {
    const { contract, current } = await findDraft(tx, access, id, version);
    if (!isPrepared(current)) throw conflict('not_draft', 'This contract was already submitted.');
    if (!(await needsApproval(tx, current.id))) throw conflict('no_approval_needed', 'This contract needs no approval. Activate it.');
    if (!(await hasSignedCopy(tx, current.id))) throw conflict('no_signed_copy', 'Upload the signed contract first.');
    await setStatus(tx, current.id, { status: 'submitted', submittedAt: sql`now()`, submittedBy: access.user.id });
    await requestApproval(tx, access, { contractVersionId: current.id }, current.totalRent);
    await touch(tx, id);
    await logVersion(tx, access, contract, 'submitted');
  });
  return getContract(db, access, id);
}

/** Changes the approval of this draft: `steps` as entered, null for the standard workflow, or undefined to take over a newer workflow. */
export async function changeContractPlan(db, access, id, { version, steps }) {
  await inTransaction(db, 'contracts', async (tx) => {
    const { current } = await findDraft(tx, access, id, version);
    if (!isPrepared(current) || !(await needsApproval(tx, current.id))) throw conflict('not_draft', 'The approval can only be changed while the contract is a draft that needs one.');
    if (steps === undefined) await refreshPlan(tx, access, { contractVersionId: current.id });
    else await savePlan(tx, access, { contractVersionId: current.id }, steps);
    await touch(tx, id);
  });
  return getContract(db, access, id);
}

/** Approves a step, or returns the contract. To end it, it is cancelled. */
export async function decideContract(db, access, id, action, { version, stepId, comment }) {
  const text = comment?.trim() || null;
  if (action !== 'approve' && !text) throw invalid('Some fields need correcting.', { comment: 'Say why, so the leasing team knows what to do.' });
  await inTransaction(db, 'contracts', async (tx) => {
    // Steps of one stage are decided at the same time, so a decision on a named step does not need the newest version.
    const contract = await findToChange(tx, access, id, stepId ? undefined : version, null);
    const current = await currentVersion(tx, id);
    if (contract.status !== 'draft' || current.status !== 'submitted') throw conflict('not_submitted', 'This contract is not waiting for approval.');
    const { status, stepName } = await decide(tx, access, { contractVersionId: current.id }, action, text, stepId);
    if (status !== 'open') await setStatus(tx, current.id, { status });
    await touch(tx, id);
    await logVersion(tx, access, contract, action === 'approve' ? 'approved' : 'returned', { stepName: { from: null, to: stepName }, ...(text ? { comment: { from: null, to: text } } : {}) });
  });
  return getContract(db, access, id);
}

/** Makes a submitted or approved contract a draft again, for example because the signed copy lacks a page. It then needs approval again. */
export async function takeBackContract(db, access, id, { version }) {
  await inTransaction(db, 'contracts', async (tx) => {
    const { contract, current } = await findDraft(tx, access, id, version);
    if (isPrepared(current)) throw conflict('not_submitted', 'This contract was not submitted.');
    await cancelApproval(tx, { contractVersionId: current.id });
    await setStatus(tx, current.id, { status: 'draft' });
    await touch(tx, id);
    await logVersion(tx, access, contract, 'taken_back');
  });
  return getContract(db, access, id);
}

/** Ends a contract that was never signed and frees its spaces. */
export async function cancelContract(db, access, id, { version, comment }) {
  const text = comment?.trim();
  if (!text) throw invalid('Some fields need correcting.', { comment: 'Say why the contract is cancelled.' });
  await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    if (contract.status !== 'draft') throw conflict('not_draft', 'Only a draft contract can be cancelled.');
    await cancelApproval(tx, { contractVersionId: (await currentVersion(tx, id)).id });
    await releaseSpaces(tx, contract.offerId);
    await tx.update(leaseContractVersion).set({ status: 'cancelled' }).where(eq(leaseContractVersion.contractId, id));
    await touch(tx, id, { status: 'cancelled' });
    await log(tx, access, contract, 'cancelled', { comment: { from: null, to: text } });
  });
  return getContract(db, access, id);
}

/** Closes contracts whose last day has passed. Returns how many. */
export async function closeEnded(db, id) {
  const due = await db.select({ id: leaseContract.id }).from(leaseContract)
    .innerJoin(leaseContractVersion, and(eq(leaseContractVersion.contractId, leaseContract.id), eq(leaseContractVersion.isCurrent, true)))
    .innerJoin(termSet, eq(termSet.id, leaseContractVersion.termSetId))
    .where(and(eq(leaseContract.status, 'active'), sql`${termSet.endDate} < current_date`, id ? eq(leaseContract.id, id) : undefined)).orderBy(asc(leaseContract.id));
  for (const found of due) await db.transaction(async (tx) => {
    // A renewal may have come first, so it is looked at again once nobody else can change it.
    const [contract] = await tx.select().from(leaseContract).where(eq(leaseContract.id, found.id)).for('update');
    const current = await currentVersion(tx, found.id);
    const [{ isPast }] = await tx.select({ isPast: sql`${termSet.endDate} < current_date` }).from(termSet).where(eq(termSet.id, current.termSetId));
    if (contract.status !== 'active' || !isPast) return;
    const status = current.kind === 'termination' ? 'terminated' : 'expired';
    await touch(tx, contract.id, { status });
    await log(tx, { user: { id: null } }, contract, status, {});
  });
  return due.length;
}

// ---- Documents ----------------------------------------------------------------------------

export async function addDocument(db, access, files, id, { type: typed, name }, content) {
  const type = typed.toUpperCase();
  const kind = readKind(content);
  // Checked before anything is written to disk, and again under a lock.
  const { canUpload } = await getContract(db, access, id);
  if (!canUpload) throw forbidden();
  let contract;
  let contractVersionId = null;
  await attach(db, access, files, {
    column: 'contractId', id, type, name, kind, content, more: () => ({ contractVersionId }),
    async lock(tx) {
      contract = await findToChange(tx, access, id);
      if (contract.status === 'cancelled') throw conflict('cancelled', 'This contract is cancelled.');
      if (type === SIGNED) {
        if (isLocked(contract, await currentVersion(tx, id), type)) throw conflict('locked', LOCKED);
        // A signed copy belongs to what is being signed now, or else to the version in force.
        const [open] = await tx.select({ id: leaseContractVersion.id }).from(leaseContractVersion).where(and(eq(leaseContractVersion.contractId, id), isOpen));
        contractVersionId = (open ?? (await currentVersion(tx, id))).id;
      }
      return contract.companyCodeId;
    },
    log: (tx, changes) => log(tx, access, contract, type === SIGNED ? 'signed_copy' : 'uploaded', changes),
  });
  return getContract(db, access, id);
}

export async function removeDocument(db, access, files, id, documentId) {
  const storageKey = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id);
    const [found] = await tx.select({ documentType: document.documentType, status: leaseContractVersion.status }).from(document)
      .leftJoin(leaseContractVersion, eq(leaseContractVersion.id, document.contractVersionId)).where(and(eq(document.id, documentId), eq(document.contractId, id)));
    if (found && isLocked(contract, await currentVersion(tx, id), found.documentType)) throw conflict('locked', LOCKED);
    if (found && !mayRemove(contract, found, ['draft', 'submitted', 'returned', 'approved'].includes(found.status))) throw conflict('not_draft', 'Documents of a signed contract are kept.');
    return detach(tx, 'contractId', id, documentId, (tx2, changes) => log(tx2, access, contract, 'file_removed', changes));
  });
  await files.remove(storageKey);
  return getContract(db, access, id);
}

export async function readDocument(db, access, files, id, documentId) {
  await findContract(db, access, id);
  needAll(await hiddenAreas(db, access, CONTRACT, leaseContract, id));
  return readFileOf(db, files, 'contractId', id, documentId);
}
