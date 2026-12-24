import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  appUser, approvalRequest, building, businessPartner, companyCode, conditionType, contractType, document, leaseContract, leaseOffer, leaseOfferRevision, measurementType,
  partnerCompany, paymentTerm, space, spaceMeasurement, spaceRate, spaceType, taxCode, termSet,
} from '../db/schema/index.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { hiddenAreas, hideConditions, hideSchedule } from '../auth/amounts.js';
import { CONTRACT_TYPE, OFFER, SPACE } from '../auth/scopes.js';
import { inTransaction } from '../masterdata/engine.js';
import { extendedTo } from '../masterdata/extension.js';
import { RESOURCES } from '../masterdata/resources.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { releaseSpaces, reserveSpaces, takenSpaces } from './allocation.js';
import { approvalOf, cancelApproval, decide, requestApproval } from './approval.js';
import { copyPlan, planView, refreshPlan, savePlan } from './workflow.js';
import { difference, recordChange } from './changeLog.js';
import { documentsOf } from './document.js';
import { SIGNED_LETTER, typesOf } from './documentTypes.js';
import { nextNumber } from './numberRange.js';
import { evaluateTerms, holdTerms } from './offerTerms.js';
import { codeAndName, clearTerms, copyTerms, describeTerms, insertTerms, loadTerms, plainTerms, storedSchedule, storeSchedule, termHead } from './termSets.js';

/*
 * Lease offers: draft → submitted → approved → accepted → converted into a contract. Approvers may also return an offer
 * for a new revision or reject it. Approval reserves the spaces until the offer expires, is revised or withdrawn.
 * A draft is calculated whenever it is opened. Submitting stores the schedule, which then never changes.
 */

const HEADER_FIELDS = {
  companyCodeId: { type: 'ref', required: true },
  partnerId: { type: 'ref', required: true },
  contractTypeId: { type: 'ref', required: true },
  validUntil: { type: 'date', required: true },
  notes: { type: 'text', max: 2000 },
};
const MAX_CHOICES = 2000;
const REVISABLE = ['submitted', 'returned', 'approved', 'expired'];
const WITHDRAWABLE = ['draft', 'submitted', 'returned', 'approved', 'accepted'];

const readHeader = (input, errors) => {
  const values = readValues(HEADER_FIELDS, input, { creating: true, errors });
  return { ...values, notes: values.notes ?? null };
};

export async function findOffer(db, access, id, lock = false) {
  let query = db.select().from(leaseOffer).where(and(eq(leaseOffer.id, id), access.within('offer.read', OFFER)));
  if (lock) query = query.for('update');
  const [offer] = await query;
  if (!offer) throw notFound('Offer');
  return offer;
}

/** Finds an offer to change it: the right must be held, and nobody else may have saved in between. */
export async function findToChange(tx, access, id, version, permission = 'offer.write') {
  const offer = await findOffer(tx, access, id, true);
  if (permission && !(await access.holds(tx, permission, OFFER, leaseOffer, id))) throw forbidden();
  if (version !== undefined && offer.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
  return offer;
}

export const currentRevision = async (db, offerId) =>
  (await db.select().from(leaseOfferRevision).where(and(eq(leaseOfferRevision.offerId, offerId), eq(leaseOfferRevision.isCurrent, true))))[0];

/** Whether the tenant's signed letter of this revision is here. One uploaded before the approval was not signed on what was approved. */
export async function hasSignedLetter(db, revisionId) {
  const approvedAt = sql`(select ${approvalRequest.decidedAt} from ${approvalRequest} where ${approvalRequest.offerRevisionId} = ${revisionId} and ${approvalRequest.status} = 'approved')`;
  const [signed] = await db.select({ id: document.id }).from(document)
    .where(and(eq(document.offerRevisionId, revisionId), sql`${document.uploadedAt} >= coalesce(${approvedAt}, '-infinity')`)).limit(1);
  return Boolean(signed);
}

/** Signed letters are exchanged until the offer is accepted, and kept as proof after that or once there is a new revision. */
export const mayRemove = (offer, { documentType, offerRevisionId }, currentId) =>
  (documentType === SIGNED_LETTER ? offer.status === 'approved' && offerRevisionId === currentId : !['accepted', 'converted', 'withdrawn'].includes(offer.status));

/** An offer with one of its revisions, the newest when `revisionNo` is left out. */
export async function getOffer(db, access, id, revisionNo) {
  const offer = await findOffer(db, access, id);
  const [revisions, [head]] = await Promise.all([
    db.select({
      id: leaseOfferRevision.id, revisionNo: leaseOfferRevision.revisionNo, isCurrent: leaseOfferRevision.isCurrent, termSetId: leaseOfferRevision.termSetId,
      validUntil: leaseOfferRevision.validUntil, notes: leaseOfferRevision.notes, totalRent: leaseOfferRevision.totalRent,
      isExpired: sql`${leaseOfferRevision.validUntil} < current_date`, submittedAt: leaseOfferRevision.submittedAt, submittedBy: appUser.displayName,
    }).from(leaseOfferRevision).leftJoin(appUser, eq(appUser.id, leaseOfferRevision.submittedBy))
      .where(eq(leaseOfferRevision.offerId, id)).orderBy(desc(leaseOfferRevision.revisionNo)),
    db.select({ companyCodeIdText: codeAndName(companyCode), partnerIdText: codeAndName(businessPartner), partnerName: businessPartner.name, contractTypeIdText: contractType.name })
      .from(leaseOffer).innerJoin(companyCode, eq(companyCode.id, leaseOffer.companyCodeId)).innerJoin(businessPartner, eq(businessPartner.id, leaseOffer.partnerId))
      .innerJoin(contractType, eq(contractType.id, leaseOffer.contractTypeId)).where(eq(leaseOffer.id, id)),
  ]);
  const revision = revisionNo === undefined ? revisions.find((r) => r.isCurrent) : revisions.find((r) => r.revisionNo === revisionNo);
  if (!revision) throw notFound('Revision');
  const hidden = await hiddenAreas(db, access, OFFER, leaseOffer, id);
  const loaded = await loadTerms(db, revision.termSetId);
  let schedule;
  if (revision.submittedAt) schedule = await storedSchedule(db, [revision.termSetId], loaded.decimals);
  else {
    const terms = plainTerms(loaded.terms);
    const result = await evaluateTerms(db, { ...offer, terms }, { ...terms, contractTypeId: offer.contractTypeId });
    schedule = { items: result.schedule?.items ?? [], totals: result.schedule?.totals ?? null, errors: result.errors };
  }
  const mayWrite = revision.isCurrent && (await access.holds(db, 'offer.write', OFFER, leaseOffer, id));
  const approval = revision.submittedAt ? await approvalOf(db, access, { offerRevisionId: revision.id }) : null;
  // Until it is submitted, the page shows which approval it will need.
  const plan = revision.isCurrent && offer.status === 'draft' ? await planView(db, access, { offerRevisionId: revision.id }, schedule.totals?.rent ?? null, { showsAmounts: !hidden.includes('rent'), canWrite: mayWrite }) : null;
  const taken = revision.isCurrent && ['draft', 'submitted', 'returned'].includes(offer.status) ? await takenSpaces(db, { offerId: id }, loaded.terms, access) : [];
  const [[contract], documents, types, isSigned] = await Promise.all([
    db.select({ id: leaseContract.id, code: leaseContract.code }).from(leaseContract).where(eq(leaseContract.offerId, id)),
    documentsOf(db, 'offerId', id), mayWrite ? typesOf(db, 'offerId', offer.companyCodeId) : [], hasSignedLetter(db, revision.id),
  ]);
  const revisionNos = new Map(revisions.map((r) => [r.id, r.revisionNo]));
  return {
    id: offer.id, code: offer.code, status: offer.status, version: offer.version, ...head,
    companyCodeId: offer.companyCodeId, partnerId: offer.partnerId, contractTypeId: offer.contractTypeId,
    revisionNo: revision.revisionNo, isCurrent: revision.isCurrent, validUntil: revision.validUntil, notes: revision.notes, submittedAt: revision.submittedAt,
    revisionId: revision.id, decimals: loaded.decimals, hidden,
    terms: { ...loaded.terms, conditions: hideConditions(loaded.terms.conditions, hidden) }, schedule: hideSchedule(schedule, hidden), approval, plan, taken, contract: contract ?? null,
    revisions: revisions.map(({ id: _id, termSetId: _set, notes: _notes, isExpired: _expired, ...r }) => ({ ...r, totalRent: hidden.includes('rent') ? null : r.totalRent })),
    // A signed letter names the rent.
    canOpenDocuments: !hidden.length, canUpload: mayWrite && offer.status !== 'withdrawn', hasSignedLetter: isSigned,
    documentTypes: types.filter(({ key }) => key !== SIGNED_LETTER || offer.status === 'approved'),
    documents: documents.map(({ contractVersionId: _version, offerRevisionId, ...d }) => ({ ...d, revisionNo: revisionNos.get(offerRevisionId) ?? null, canRemove: mayWrite && mayRemove(offer, { ...d, offerRevisionId }, revision.id) })),
    canEdit: mayWrite && offer.status === 'draft',
    // Earlier revisions name this tenant, so it is fixed once one has been submitted.
    canChangeParties: mayWrite && offer.status === 'draft' && revisions.length === 1,
    canRevise: mayWrite && REVISABLE.includes(offer.status),
    canWithdraw: mayWrite && WITHDRAWABLE.includes(offer.status),
    canDecide: revision.isCurrent && offer.status === 'submitted' && Boolean(approval?.isMyTurn),
    canApprove: revision.isCurrent && offer.status === 'submitted' && Boolean(approval?.isMyTurn && !approval.isNeededLater),
    canAccept: mayWrite && offer.status === 'approved' && !revision.isExpired,
    canConvert: revision.isCurrent && offer.status === 'accepted' && (await access.holds(db, 'contract.write', OFFER, leaseOffer, id)),
  };
}

/** A calculation must not tell about spaces the role does not cover. The screens offer only the others. */
export async function checkSpaces(db, access, permission, terms) {
  const ids = [...new Set((terms?.spaces ?? []).map((s) => Number(s?.spaceId)).filter(Number.isSafeInteger))];
  if (!ids.length || !access.isLimited(permission, { building: SPACE.building, space: SPACE.space })) return;
  const covered = await db.select({ id: space.id }).from(space).where(and(inArray(space.id, ids), access.within(permission, SPACE)));
  if (covered.length < ids.length) throw conflict('outside_role', 'Your role does not cover one of these spaces.');
}

/** The schedule for terms that are still being entered. Problems are part of the answer, not an error. */
export async function previewOffer(db, access, { offerId, companyCodeId, contractTypeId, terms }) {
  if (!access.can('offer.write', companyCodeId)) throw forbidden();
  await checkSpaces(db, access, 'offer.write', terms);
  // What the offer has already may be withdrawn by now. Anything else that is not extended to the company code is not told about.
  const offer = offerId ? await findOffer(db, access, offerId) : null;
  const saved = offer?.companyCodeId === companyCodeId ? { ...plainTerms((await loadTerms(db, (await currentRevision(db, offer.id)).termSetId)).terms), contractTypeId: offer.contractTypeId } : {};
  const { errors, schedule, decimals, terms: checked } = await evaluateTerms(db, { companyCodeId, contractTypeId, terms }, { ...saved, anyBlocked: true });
  const ok = Object.keys(errors).length === 0;
  const { startDate, endDate, spaces = [] } = checked ?? {};
  const taken = startDate && endDate && startDate <= endDate ? await takenSpaces(db, {}, { startDate, endDate, spaces: spaces.filter((s) => s.spaceId) }, access) : [];
  return { errors, decimals, items: ok ? schedule.items : [], totals: ok ? schedule.totals : null, taken };
}

// ---- Writing ------------------------------------------------------------------------------

/** A new tenant must be extended to the company code. The extension is held, so that it cannot be withdrawn before the offer is saved. */
async function checkPartner(tx, access, companyCodeId, partnerId, before, errors) {
  if (!partnerId || partnerId === before) return;
  const [partner] = access.can('partner.read', companyCodeId) ? await tx.select({ isBlocked: sql`(${businessPartner.isBlocked} or ${partnerCompany.isBlocked})` }).from(businessPartner)
    .innerJoin(partnerCompany, and(eq(partnerCompany.partnerId, businessPartner.id), eq(partnerCompany.companyCodeId, companyCodeId))).where(eq(businessPartner.id, partnerId)).for('share', { of: partnerCompany }) : [];
  if (!partner) errors.partnerId = 'Choose an entry from the list.';
  else if (partner.isBlocked) errors.partnerId = 'This entry is blocked for new use.';
}

/** Terms as short lines of text, so the change history shows what was agreed before and after. */
async function history(tx, offer) {
  const revision = await currentRevision(tx, offer.id);
  const { terms } = await loadTerms(tx, revision.termSetId);
  const [head] = await tx.select({ partnerId: codeAndName(businessPartner), contractTypeId: contractType.name }).from(leaseOffer)
    .innerJoin(businessPartner, eq(businessPartner.id, leaseOffer.partnerId)).innerJoin(contractType, eq(contractType.id, leaseOffer.contractTypeId))
    .where(eq(leaseOffer.id, offer.id));
  return { ...head, ...describeTerms(terms), validUntil: revision.validUntil, notes: revision.notes, totalRent: revision.totalRent };
}
const HISTORY_FIELDS = ['partnerId', 'contractTypeId', 'startDate', 'endDate', 'validUntil', 'paymentTermId', 'spaces', 'conditions', 'totalRent', 'notes'];

export const logOffer = (tx, access, offer, action, changes) => recordChange(tx, {
  entityType: 'lease_offer', entityId: offer.id, companyCodeId: offer.companyCodeId, action, changes, userId: access.user.id,
});
export const touch = (tx, id, values = {}) => tx.update(leaseOffer).set({ ...values, version: sql`${leaseOffer.version} + 1`, updatedAt: sql`now()` }).where(eq(leaseOffer.id, id));

/** Contract type and spaces are known once the offer is written, so this runs before the transaction ends. */
async function checkCovered(tx, access, id) {
  if (!(await access.holds(tx, 'offer.write', OFFER, leaseOffer, id))) throw conflict('outside_role', 'Your role does not cover this contract type or one of these spaces.');
}

export async function createOffer(db, access, { terms, ...input }) {
  if (!access.canAnywhere('offer.write')) throw forbidden();
  const id = await inTransaction(db, 'offers', async (tx) => {
    const errors = {};
    const header = readHeader(input, errors);
    if (errors.companyCodeId) throwIfAny(errors);
    if (!access.can('offer.write', header.companyCodeId)) throw forbidden();
    const [company] = await tx.select().from(companyCode).where(eq(companyCode.id, header.companyCodeId));
    if (!company) throw notFound('Company code');
    if (company.isBlocked) errors.companyCodeId = 'This entry is blocked for new use.';
    await checkPartner(tx, access, header.companyCodeId, header.partnerId, null, errors);
    const result = await evaluateTerms(tx, { ...header, terms });
    throwIfAny({ ...result.errors, ...errors });
    await holdTerms(tx, { ...header, terms: result.terms });

    const code = await nextNumber(tx, header.companyCodeId, 'offer');
    const [offer] = await tx.insert(leaseOffer).values({ ...header, code }).returning();
    const [set] = await tx.insert(termSet).values(termHead(result.terms)).returning();
    await insertTerms(tx, set.id, result.terms);
    await tx.insert(leaseOfferRevision).values({
      offerId: offer.id, revisionNo: 1, termSetId: set.id, validUntil: header.validUntil, notes: header.notes, totalRent: result.schedule.totals.rent,
    });
    await checkCovered(tx, access, offer.id);
    await logOffer(tx, access, offer, 'created', difference(null, await history(tx, offer), HISTORY_FIELDS));
    return offer.id;
  });
  return getOffer(db, access, id);
}

export async function updateOffer(db, access, id, { version, terms, ...input }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (offer.status !== 'draft') throw conflict('not_draft', 'Only drafts can be changed. Start a new revision first.');
    const revision = await currentRevision(tx, id);
    const errors = {};
    const header = readHeader({ ...input, companyCodeId: input.companyCodeId ?? offer.companyCodeId }, errors);
    if (header.companyCodeId !== offer.companyCodeId) errors.companyCodeId = 'This field cannot be changed after creation.';
    if (revision.revisionNo > 1) for (const field of ['partnerId', 'contractTypeId'])
      if (header[field] !== offer[field]) errors[field] = 'This was already submitted and can no longer be changed.';
    await checkPartner(tx, access, offer.companyCodeId, header.partnerId, offer.partnerId, errors);
    const saved = (await loadTerms(tx, revision.termSetId)).terms;
    const old = { ...plainTerms(saved), contractTypeId: offer.contractTypeId };
    const result = await evaluateTerms(tx, { ...header, companyCodeId: offer.companyCodeId, terms }, old);
    throwIfAny({ ...result.errors, ...errors });
    await holdTerms(tx, { ...header, companyCodeId: offer.companyCodeId, terms: result.terms }, old);

    const before = await history(tx, offer);
    await clearTerms(tx, revision.termSetId);
    await tx.update(termSet).set(termHead(result.terms)).where(eq(termSet.id, revision.termSetId));
    await insertTerms(tx, revision.termSetId, result.terms);
    await tx.update(leaseOfferRevision).set({ validUntil: header.validUntil, notes: header.notes, totalRent: result.schedule.totals.rent })
      .where(eq(leaseOfferRevision.id, revision.id));
    await touch(tx, id, { partnerId: header.partnerId, contractTypeId: header.contractTypeId });
    await checkCovered(tx, access, id);
    const changes = difference(before, await history(tx, offer), HISTORY_FIELDS);
    if (Object.keys(changes).length) await logOffer(tx, access, offer, 'changed', changes);
  });
  return getOffer(db, access, id);
}

/** Closes the draft and asks for approval: its terms and schedule are kept exactly as they are now. */
export async function submitOffer(db, access, id, { version }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (offer.status !== 'draft') throw conflict('not_draft', 'This offer is not a draft.');
    const revision = await currentRevision(tx, id);
    const loaded = await loadTerms(tx, revision.termSetId);
    const terms = plainTerms(loaded.terms);
    const result = await evaluateTerms(tx, { ...offer, terms }, { ...terms, contractTypeId: offer.contractTypeId });
    const errors = { ...result.errors };
    const [{ expired }] = await tx.select({ expired: sql`${leaseOfferRevision.validUntil} < current_date` }).from(leaseOfferRevision).where(eq(leaseOfferRevision.id, revision.id));
    if (expired) errors.validUntil = 'Choose today or a later date.';
    if (!terms.spaces.length) errors.spaces = 'Add at least one space.';
    if (!loaded.terms.conditions.some((c) => c.kind === 'rent')) errors.conditions ??= 'Add at least one rent.';
    if (Object.keys(errors).length) throw invalid('Complete the offer before you submit it.', errors);

    // Setup may have changed since the draft was saved, so the agreed copy is refreshed together with the schedule.
    await tx.update(termSet).set(termHead(result.terms)).where(eq(termSet.id, revision.termSetId));
    await storeSchedule(tx, revision.termSetId, loaded.terms.conditions.map((c) => c.id), result.schedule.items);
    await tx.update(leaseOfferRevision).set({ submittedAt: sql`now()`, submittedBy: access.user.id, totalRent: result.schedule.totals.rent }).where(eq(leaseOfferRevision.id, revision.id));
    await requestApproval(tx, access, { offerRevisionId: revision.id }, result.schedule.totals.rent);
    await touch(tx, id, { status: 'submitted' });
    await logOffer(tx, access, offer, 'submitted', { revisionNo: { from: null, to: revision.revisionNo }, totalRent: { from: null, to: result.schedule.totals.rent } });
  });
  return getOffer(db, access, id);
}

/** Starts a new draft from the last terms. The earlier revision stays readable, but its approval and reservation end. */
export async function reviseOffer(db, access, id, { version }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (!REVISABLE.includes(offer.status)) throw conflict('not_revisable', 'This offer cannot be revised in its current status.');
    const old = await currentRevision(tx, id);
    const termSetId = await copyTerms(tx, old.termSetId);
    await cancelApproval(tx, { offerRevisionId: old.id });
    await releaseSpaces(tx, id);
    await tx.update(leaseOfferRevision).set({ isCurrent: false }).where(eq(leaseOfferRevision.id, old.id));
    const [next] = await tx.insert(leaseOfferRevision).values({
      offerId: id, revisionNo: old.revisionNo + 1, termSetId, validUntil: old.validUntil, notes: old.notes, totalRent: old.totalRent,
    }).returning({ id: leaseOfferRevision.id });
    await copyPlan(tx, old.id, next.id);
    await touch(tx, id, { status: 'draft' });
    await logOffer(tx, access, offer, 'revised', { revisionNo: { from: old.revisionNo, to: old.revisionNo + 1 } });
  });
  return getOffer(db, access, id);
}

/** Changes the approval of a draft: `steps` of its own, null for the standard, or without `steps` brought up to the workflow of now. */
export async function changeOfferPlan(db, access, id, { version, steps }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (offer.status !== 'draft') throw conflict('not_draft', 'The approval can only be changed while the offer is a draft.');
    const ref = { offerRevisionId: (await currentRevision(tx, id)).id };
    if (steps === undefined) await refreshPlan(tx, access, ref);
    else await savePlan(tx, access, ref, steps);
    await touch(tx, id);
  });
  return getOffer(db, access, id);
}

export async function withdrawOffer(db, access, id, { version }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (!WITHDRAWABLE.includes(offer.status)) throw conflict('not_withdrawable', 'This offer can no longer be withdrawn.');
    await cancelApproval(tx, { offerRevisionId: (await currentRevision(tx, id)).id });
    await releaseSpaces(tx, id);
    await touch(tx, id, { status: 'withdrawn' });
    await logOffer(tx, access, offer, 'withdrawn', {});
  });
  return getOffer(db, access, id);
}

/**
 * Records an approver's decision. The last approval reserves the spaces; when another offer or
 * contract already holds one of them, nothing is saved and the approver is told which.
 */
export async function decideOffer(db, access, id, action, { version, stepId, comment }) {
  const text = comment?.trim() || null;
  if (action !== 'approve' && !text) throw invalid('Some fields need correcting.', { comment: 'Say why, so the leasing team knows what to do.' });
  // Offers that ran out but were not cleaned up yet must not block the spaces.
  await expireOffers(db, id);
  await inTransaction(db, 'offers', async (tx) => {
    // A decision names its step, so two people can decide steps of the same stage at the same moment.
    const offer = await findToChange(tx, access, id, stepId ? undefined : version, null);
    if (offer.status !== 'submitted') throw conflict('not_submitted', 'This offer is not waiting for approval.');
    const revision = await currentRevision(tx, id);
    if (action === 'approve' && (await isPast(tx, revision.validUntil)))
      throw conflict('expired', 'The offer is no longer valid. Return it, so the leasing team can choose a later date.');
    const { status, stepName } = await decide(tx, access, { offerRevisionId: revision.id }, action, text, stepId);
    if (status === 'approved') await reserveSpaces(tx, id, (await loadTerms(tx, revision.termSetId)).terms);
    // Every decision counts as a change, so two approvers never act on the same step.
    await touch(tx, id, status === 'open' ? {} : { status });
    await logOffer(tx, access, offer, { approve: 'approved', return: 'returned', reject: 'rejected' }[action], {
      stepName: { from: null, to: stepName }, ...(text ? { comment: { from: null, to: text } } : {}),
    });
  });
  return getOffer(db, access, id);
}

const isPast = async (db, day) => (await db.execute(sql`select ${day}::date < current_date as past`)).rows[0].past;

/** The tenant agreed. From here the reservation no longer runs out. */
export async function acceptOffer(db, access, id, { version }) {
  await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id, version);
    if (offer.status !== 'approved') throw conflict('not_approved', 'Only an approved offer can be accepted.');
    const revision = await currentRevision(tx, id);
    if (await isPast(tx, revision.validUntil)) throw conflict('expired', 'The offer is no longer valid. Start a new revision.');
    if (!(await hasSignedLetter(tx, revision.id))) throw conflict('no_signed_letter', 'Upload the offer letter the tenant signed first.');
    await touch(tx, id, { status: 'accepted' });
    await logOffer(tx, access, offer, 'accepted', {});
  });
  return getOffer(db, access, id);
}

/** Closes offers whose validity ended without an answer and frees their spaces. Returns how many. */
export async function expireOffers(db, exceptId = 0) {
  const isDue = and(
    inArray(leaseOffer.status, ['submitted', 'approved']), ne(leaseOffer.id, exceptId),
    sql`exists (select 1 from ${leaseOfferRevision} where ${leaseOfferRevision.offerId} = ${leaseOffer.id} and ${leaseOfferRevision.isCurrent} and ${leaseOfferRevision.validUntil} < current_date)`,
  );
  const due = await db.select({ id: leaseOffer.id }).from(leaseOffer).where(isDue);
  for (const { id } of due) await db.transaction(async (tx) => {
    const [offer] = await tx.select().from(leaseOffer).where(and(eq(leaseOffer.id, id), isDue)).for('update');
    if (!offer) return;
    await cancelApproval(tx, { offerRevisionId: (await currentRevision(tx, id)).id });
    await releaseSpaces(tx, id);
    await touch(tx, id, { status: 'expired' });
    await logOffer(tx, { user: { id: null } }, offer, 'expired', {});
  });
  return due.length;
}

// ---- Choices for the screen ---------------------------------------------------------------

/** What is set up for a tenant in one company code: the terms and tax codes new conditions start with. */
async function tenantOf(db, access, { companyCodeId, partnerId }) {
  if (!partnerId || !access.can('partner.read', companyCodeId)) return null;
  const isUsable = (name) => extendedTo(RESOURCES[name], RESOURCES[name].table.id, companyCodeId);
  // Only what can still be chosen, or saving would fail on something nobody entered.
  const tax = (id) => sql`(select ${taxCode.id} from ${taxCode} where ${taxCode.id} = ${id} and not ${taxCode.isBlocked} and ${isUsable('tax-codes')})`.mapWith(Number);
  const [found] = await db.select({
    key: businessPartner.id, text: codeAndName(businessPartner), paymentTermId: paymentTerm.id, paymentTermIdText: codeAndName(paymentTerm),
    outputTaxCodeId: tax(partnerCompany.outputTaxCodeId), withholdingTaxCodeId: tax(partnerCompany.withholdingTaxCodeId),
  }).from(businessPartner).innerJoin(partnerCompany, and(eq(partnerCompany.partnerId, businessPartner.id), eq(partnerCompany.companyCodeId, companyCodeId)))
    .leftJoin(paymentTerm, and(eq(paymentTerm.id, partnerCompany.paymentTermId), eq(paymentTerm.isBlocked, false), isUsable('payment-terms'))).where(eq(businessPartner.id, partnerId));
  return found ?? null;
}

/** Everything that can be chosen in terms of one company code, except partners and payment terms, which are searched for (`listOptions`). Areas and asking rents are those valid on a date. */
export async function termChoices(db, access, { companyCodeId, partnerId, on }, permission = 'offer.write') {
  if (!access.canAnywhere(permission)) throw forbidden();
  const companyCodes = await db.select({ key: companyCode.id, text: codeAndName(companyCode), currencyCode: companyCode.currencyCode }).from(companyCode)
    .where(and(access.filter(permission, companyCode.id), eq(companyCode.isBlocked, false))).orderBy(asc(companyCode.code));
  if (!companyCodeId) return { companyCodes };
  if (!access.can(permission, companyCodeId)) throw forbidden();
  const day = on ? sql`${on}::date` : sql`current_date`;
  const validOn = (table) => sql`${table.validFrom} <= ${day} and (${table.validTo} is null or ${table.validTo} >= ${day})`;
  const isUsable = (name) => extendedTo(RESOURCES[name], RESOURCES[name].table.id, companyCodeId);
  const [tenant, spaces, contractTypes, conditionTypes, taxCodes, [unit]] = await Promise.all([
    tenantOf(db, access, { companyCodeId, partnerId }),
    db.select({
      key: space.id, text: sql`${building.code} || '/' || ${space.code}`, spaceName: space.name, buildingName: building.name, spaceTypeText: spaceType.name,
      area: spaceMeasurement.value, basis: spaceRate.basis, rate: spaceRate.amount,
    }).from(space).innerJoin(building, eq(building.id, space.buildingId)).innerJoin(spaceType, eq(spaceType.id, space.spaceTypeId))
      .leftJoin(measurementType, eq(measurementType.isLeasable, true))
      .leftJoin(spaceMeasurement, and(eq(spaceMeasurement.spaceId, space.id), eq(spaceMeasurement.measurementTypeId, measurementType.id), validOn(spaceMeasurement)))
      .leftJoin(spaceRate, and(eq(spaceRate.spaceId, space.id), validOn(spaceRate)))
      .where(and(eq(building.companyCodeId, companyCodeId), access.within(permission, { ...SPACE, company_code: building.companyCodeId }), eq(building.isBlocked, false), eq(space.isBlocked, false)))
      .orderBy(asc(building.code), asc(space.code)).limit(MAX_CHOICES),
    db.select({ key: contractType.id, text: contractType.name }).from(contractType).where(and(eq(contractType.isBlocked, false), isUsable('contract-types'), access.within(permission, CONTRACT_TYPE))).orderBy(asc(contractType.name)),
    db.select({ key: conditionType.id, text: conditionType.name, kind: conditionType.kind, isTaxable: conditionType.isTaxable }).from(conditionType)
      .where(and(eq(conditionType.isBlocked, false), isUsable('condition-types'))).orderBy(sql`array_position(array['rent', 'charge', 'deposit', 'advance'], ${conditionType.kind}::text)`, asc(conditionType.id)),
    db.select({ key: taxCode.id, text: codeAndName(taxCode), kind: taxCode.kind }).from(taxCode).where(and(eq(taxCode.isBlocked, false), isUsable('tax-codes'))).orderBy(asc(taxCode.code)),
    db.select({ unit: measurementType.unit }).from(measurementType).where(eq(measurementType.isLeasable, true)),
  ]);
  return { companyCodes, tenant, spaces, contractTypes, conditionTypes, taxCodes, areaUnit: unit?.unit ?? '' };
}
