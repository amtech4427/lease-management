import Big from 'big.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { appUser, cashFlowItem, leaseContract, leaseContractVersion, termSet } from '../db/schema/index.js';
import { hiddenAreas, hideConditions, hideSchedule } from '../auth/amounts.js';
import { CONTRACT } from '../auth/scopes.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { asOf, chainOf, isOver } from '../rules/contractTerms.js';
import { addDays, earlier, later } from '../rules/dates.js';
import { leaseChange, releaseChange, reserveChange, takenSpaces } from './allocation.js';
import { approvalOf, cancelApproval, decide, requestApproval } from './approval.js';
import { planView, refreshPlan, savePlan } from './workflow.js';
import { difference } from './changeLog.js';
import { closeEnded, contractHead, currentVersion, findContract, findToChange, hasSignedCopy, isOpen, log, readSigning, touch } from './contract.js';
import { SIGNED, typesOf } from './documentTypes.js';
import { checkSpaces, termChoices } from './offer.js';
import { evaluateTerms, holdTerms } from './offerTerms.js';
import { clearTerms, describeTerms, insertTerms, loadTerms, plainTerms, spacesDay, storedLines, storedSchedule, storeSchedule, termHead } from './termSets.js';

/*
 * Changes of a running contract: amendment, renewal and early termination.
 * draft → submitted → approved → active, and returned ones are corrected and submitted again. Each is a new version of the
 * contract with complete terms. The version before stays readable, and only schedule lines that really differ are replaced.
 */

const EDITABLE = ['draft', 'returned'];
const CANCELLABLE = ['draft', 'submitted', 'returned', 'approved'];
const TEXTS = { reason: { type: 'text', max: 1000 }, notes: { type: 'text', max: 2000 } };
const DATE = { type: 'date', required: true };
const today = async (db) => (await db.execute(sql`select current_date::text as today`)).rows[0].today;

const openVersion = async (db, contractId) =>
  (await db.select().from(leaseContractVersion).where(and(eq(leaseContractVersion.contractId, contractId), isOpen)))[0];

async function openChange(tx, contractId) {
  const change = await openVersion(tx, contractId);
  if (!change || change.kind === 'original') throw conflict('no_change', 'This contract has no change in preparation.');
  return change;
}

/** The versions in force so far with their terms, oldest first. */
async function agreedVersions(db, contractId, before = Infinity) {
  const rows = await db.select().from(leaseContractVersion).where(and(eq(leaseContractVersion.contractId, contractId), eq(leaseContractVersion.status, 'active'))).orderBy(leaseContractVersion.versionNo);
  const out = [];
  for (const row of rows.filter((v) => v.versionNo < before)) out.push({ ...row, ...(await loadTerms(db, row.termSetId)) });
  return out;
}

/**
 * Checks the terms of a change and calculates the whole schedule with it. `agreed` are the versions before it.
 * `posted` tells of posted lines in its way. They have to be reversed before it can take effect.
 */
async function evaluateChange(db, contract, change, terms, agreed) {
  const base = agreed.filter((v) => v.effectiveFrom <= change.effectiveFrom).at(-1) ?? agreed[0];
  const items = await storedLines(db, agreed.map((v) => v.termSetId));
  const result = await evaluateTerms(db, {
    ...contract, terms, proration: base.terms.proration,
    change: { effectiveFrom: change.effectiveFrom, endsEarly: change.kind === 'termination', versions: agreed, items },
  }, { ...plainTerms(base.terms), contractTypeId: contract.contractTypeId });
  return { ...result, posted: postedIn(result, items, change.effectiveFrom, base.terms.spaces) };
}

const spacesOf = (spaces) => spaces.map((s) => `${s.spaceId} ${s.area ? new Big(s.area).toFixed(4) : ''}`).sort().join('|');

/**
 * Posted lines the change would replace, and those of its time that were posted to other spaces, by billing date.
 * Which spaces a line is posted to depends on the day that `spacesDay` gives.
 */
function postedIn({ schedule, terms }, items, effectiveFrom, spacesBefore) {
  if (!schedule) return null;
  const replaced = new Set(schedule.replaced.map((i) => i.id));
  const hasMoved = spacesOf(terms.spaces) !== spacesOf(spacesBefore);
  const isInTheWay = (i) => replaced.has(i.id) || (hasMoved && !i.condition.spaceId && spacesDay(i) >= effectiveFrom);
  const dates = items.filter((i) => i.status !== 'planned' && isInTheWay(i)).map((i) => i.billingDate).sort();
  return dates.length ? { count: dates.length, from: dates[0], to: dates.at(-1) } : null;
}

const changeLog = (access, contract, change) => (tx, action, changes = {}) =>
  log(tx, access, contract, action, { versionNo: { from: null, to: change.versionNo }, changeKind: { from: null, to: change.kind }, ...changes });

/** One version of a contract, with what it changes. Changes in preparation are calculated whenever they are opened. */
export async function getChange(db, access, id, versionNo) {
  const contract = await findContract(db, access, id);
  const [version] = await db.select({ row: leaseContractVersion, submittedBy: appUser.displayName }).from(leaseContractVersion)
    .leftJoin(appUser, eq(appUser.id, leaseContractVersion.submittedBy)).where(and(eq(leaseContractVersion.contractId, id), eq(leaseContractVersion.versionNo, versionNo)));
  if (!version || version.row.kind === 'original') throw notFound('Contract change');
  const change = version.row;
  const hidden = await hiddenAreas(db, access, CONTRACT, leaseContract, id);
  const agreed = await agreedVersions(db, id, versionNo);
  const loaded = await loadTerms(db, change.termSetId);
  const { terms } = loaded;
  // What applied on the first day of the change. A later change that never started does not count.
  const base = chainOf([...agreed, change]).at(-2) ?? agreed[0];
  const { posted = null, ...schedule } = change.activatedAt ? await storedSchedule(db, [...agreed.map((v) => v.termSetId), change.termSetId], loaded.decimals)
    : await evaluateChange(db, contract, change, plainTerms(terms), agreed).then(({ errors, schedule: s, posted: found }) => ({ items: s?.items ?? [], totals: s?.totals ?? null, errors, posted: found }));
  const [head, approval, types, isSigned] = await Promise.all([
    contractHead(db, id), change.submittedAt ? approvalOf(db, access, { contractVersionId: change.id }) : null, typesOf(db, 'contractId', contract.companyCodeId),
    hasSignedCopy(db, change.id),
  ]);
  const mayWrite = await access.holds(db, 'contract.write', CONTRACT, leaseContract, id);
  const canEdit = mayWrite && EDITABLE.includes(change.status);
  const plan = EDITABLE.includes(change.status) ? await planView(db, access, { contractVersionId: change.id }, approvalAmount(schedule.totals?.rent ?? null, agreed), { showsAmounts: !hidden.includes('rent'), canWrite: mayWrite }) : null;
  const waits = ['draft', 'submitted', 'returned'].includes(change.status);
  const now = describeTerms(terms);
  const before = describeTerms(base.terms);
  return {
    id, code: contract.code, contractStatus: contract.status, version: contract.version, ...head,
    companyCodeId: contract.companyCodeId, partnerId: contract.partnerId, contractTypeId: contract.contractTypeId, versionId: change.id,
    versionNo: change.versionNo, kind: change.kind, status: change.status, isCurrent: change.isCurrent, effectiveFrom: change.effectiveFrom, reason: change.reason, notes: change.notes,
    submittedAt: change.submittedAt, submittedBy: version.submittedBy, signedOn: change.signedOn, activatedAt: change.activatedAt, isSigned,
    documentTypes: types.filter(({ key }) => key === SIGNED),
    decimals: loaded.decimals, hidden, schedule: hideSchedule(schedule, hidden), approval, plan, before: { endDate: base.terms.endDate, totalRent: hidden.includes('rent') ? null : agreed.at(-1).totalRent },
    terms: { ...terms, conditions: hideConditions(terms.conditions.map((c) => ({
      ...c, isOver: isOver(c, change.effectiveFrom, terms.startDate), current: !isOver(c, change.effectiveFrom, terms.startDate) ? asOf(c, change.effectiveFrom, terms.startDate) : null,
    })), hidden) },
    // The conditions are one text with amounts of every kind.
    comparison: Object.entries(difference(before, now, Object.keys(now))).map(([field, { from, to }]) => ({ field, ...(field === 'conditions' && hidden.length ? { isHidden: true } : onlyDifferent(from, to)) })),
    taken: waits ? await takenSpaces(db, { contractId: id }, { spaces: terms.spaces, startDate: change.effectiveFrom, endDate: terms.endDate }, access) : [],
    posted: CANCELLABLE.includes(change.status) ? posted : null,
    canEdit, canSubmit: canEdit, canDecide: change.status === 'submitted' && Boolean(approval?.isMyTurn), canApprove: change.status === 'submitted' && Boolean(approval?.isMyTurn && !approval.isNeededLater),
    canUpload: mayWrite && CANCELLABLE.includes(change.status), canActivate: mayWrite && change.status === 'approved', canCancel: mayWrite && CANCELLABLE.includes(change.status),
  };
}

/** Giving up rent needs the same approvers as agreeing to it did. */
const approvalAmount = (rent, agreed) => (rent === null || new Big(rent).gt(agreed.at(-1).totalRent) ? rent : agreed.at(-1).totalRent);

/** Of texts with several lines, only the lines that are not in both. */
function onlyDifferent(from, to) {
  const lines = (text) => (text ? String(text).split('\n') : []);
  const without = (text, other) => lines(text).filter((line) => !lines(other).includes(line)).join('\n') || null;
  return { from: without(from, to), to: without(to, from) };
}

// ---- Preparing ----------------------------------------------------------------------------

/** The first day of the new terms and the last day of the lease, or messages about what does not fit. */
async function readDates(db, kind, input, { contract, current, currentTerms }, errors) {
  const { startDate, endDate } = currentTerms;
  if (kind === 'amendment') {
    const { effectiveFrom } = readValues({ effectiveFrom: DATE }, { effectiveFrom: input.effectiveFrom }, { creating: true, errors });
    if (effectiveFrom && (effectiveFrom < current.effectiveFrom || effectiveFrom > endDate)) errors.effectiveFrom = `Choose a date from ${current.effectiveFrom} to ${endDate}.`;
    return { effectiveFrom, endDate };
  }
  const { endDate: lastDay } = readValues({ endDate: DATE }, { endDate: input.endDate }, { creating: true, errors });
  if (!lastDay) return {};
  if (kind === 'renewal') {
    if (lastDay <= endDate) errors.endDate = `Choose a date after ${endDate}.`;
    return { effectiveFrom: addDays(endDate, 1), endDate: lastDay };
  }
  if (lastDay < startDate || lastDay >= endDate) errors.endDate = `Choose a date from ${startDate} to ${addDays(endDate, -1)}.`;
  // Terms that start only after the last day never apply, so the ones before them are ended instead.
  const base = (await agreedVersions(db, contract.id)).filter((v) => v.effectiveFrom <= lastDay).at(-1);
  return { effectiveFrom: later(base?.effectiveFrom ?? startDate, earlier(await today(db), lastDay)), endDate: lastDay, base };
}

export async function startChange(db, access, id, { version, kind, reason, ...input }) {
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    if (contract.status !== 'active' && !(kind === 'renewal' && contract.status === 'expired')) throw conflict('not_active', 'Only a contract in force can be changed.');
    if (await openVersion(tx, id)) throw conflict('change_open', 'Another change of this contract is in preparation. Finish or cancel it first.');
    const current = await currentVersion(tx, id);
    const { terms: currentTerms } = await loadTerms(tx, current.termSetId);
    const errors = {};
    const texts = readValues({ reason: { ...TEXTS.reason, required: true } }, { reason }, { creating: true, errors });
    const { effectiveFrom, endDate, base = current } = await readDates(tx, kind, input, { contract, current, currentTerms }, errors);
    throwIfAny(errors);

    const { terms: source } = await loadTerms(tx, base.termSetId);
    const terms = { ...source, ...plainTerms(source), endDate };
    // Nothing starts or lasts beyond the last day.
    terms.conditions = terms.conditions.filter((c) => (c.validFrom ?? terms.startDate) <= endDate).map((c) => (c.validTo > endDate ? { ...c, validTo: null } : c));
    const [set] = await tx.insert(termSet).values(termHead(terms)).returning();
    await insertTerms(tx, set.id, terms);
    const [{ last }] = await tx.select({ last: sql`max(${leaseContractVersion.versionNo})` }).from(leaseContractVersion).where(eq(leaseContractVersion.contractId, id));
    const change = { versionNo: Number(last) + 1, kind, effectiveFrom };
    const { schedule } = await evaluateChange(tx, contract, change, plainTerms(terms), await agreedVersions(tx, id));
    await tx.insert(leaseContractVersion).values({
      contractId: id, ...change, isCurrent: false, termSetId: set.id, reason: texts.reason, notes: current.notes, totalRent: schedule?.totals?.rent ?? current.totalRent,
    });
    await touch(tx, id);
    await changeLog(access, contract, change)(tx, 'change_started', {
      effectiveFrom: { from: null, to: effectiveFrom }, ...(endDate === currentTerms.endDate ? {} : { endDate: { from: currentTerms.endDate, to: endDate } }), reason: { from: null, to: texts.reason },
    });
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

/** The terms as entered on the page. Dates that belong to the kind of change cannot be altered there. */
async function readTerms(db, { change, saved, agreed }, input = {}, errors = {}) {
  const terms = { ...input, startDate: saved.startDate, endDate: saved.endDate };
  if (change.kind === 'termination') terms.spaces = plainTerms(saved).spaces;
  if (change.kind === 'renewal') {
    terms.endDate = input.endDate;
    const before = agreed.at(-1).terms.endDate;
    if (input.endDate && input.endDate <= before) errors.endDate = `Choose a date after ${before}.`;
  }
  return terms;
}

/** The schedule for a change that is still being entered. Problems are part of the answer, not an error. */
export async function previewChange(db, access, id, { terms: input }) {
  const contract = await findContract(db, access, id);
  if (!(await access.holds(db, 'contract.write', CONTRACT, leaseContract, id))) throw forbidden();
  await checkSpaces(db, access, 'contract.write', input);
  const change = await openChange(db, id);
  const agreed = await agreedVersions(db, id);
  const own = {};
  const terms = await readTerms(db, { change, saved: (await loadTerms(db, change.termSetId)).terms, agreed }, input, own);
  const { errors: found, schedule, decimals, terms: checked, posted } = await evaluateChange(db, contract, change, terms, agreed);
  const errors = { ...found, ...own };
  const ok = Object.keys(errors).length === 0;
  const spaces = (checked?.spaces ?? []).filter((s) => s.spaceId);
  const taken = checked?.endDate >= change.effectiveFrom ? await takenSpaces(db, { contractId: id }, { spaces, startDate: change.effectiveFrom, endDate: checked.endDate }, access) : [];
  return { errors, decimals, items: ok ? schedule.items : [], totals: ok ? schedule.totals : null, taken, posted: ok ? posted : null };
}

export async function changeChoices(db, access, id) {
  const contract = await findContract(db, access, id);
  return termChoices(db, access, { companyCodeId: contract.companyCodeId, partnerId: contract.partnerId, on: (await openChange(db, id)).effectiveFrom }, 'contract.write');
}

export async function saveChange(db, access, id, { version, terms: input, reason, notes }) {
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    const change = await openChange(tx, id);
    if (!EDITABLE.includes(change.status)) throw conflict('not_draft', 'Only a draft can be edited. Ask the approver to return it, or cancel the change.');
    const errors = {};
    const texts = readValues({ ...TEXTS, reason: { ...TEXTS.reason, required: true } }, { reason, notes }, { creating: true, errors });
    const agreed = await agreedVersions(tx, id);
    const { terms: saved } = await loadTerms(tx, change.termSetId);
    const result = await evaluateChange(tx, contract, change, await readTerms(tx, { change, saved, agreed }, input, errors), agreed);
    throwIfAny({ ...result.errors, ...errors });
    await holdTerms(tx, { ...contract, terms: result.terms }, { ...plainTerms(saved), contractTypeId: contract.contractTypeId });

    await clearTerms(tx, change.termSetId);
    await tx.update(termSet).set(termHead(result.terms)).where(eq(termSet.id, change.termSetId));
    await insertTerms(tx, change.termSetId, result.terms);
    if (!(await access.holds(tx, 'contract.write', CONTRACT, leaseContract, id))) throw conflict('outside_role', 'Your role does not cover one of these spaces.');
    const values = { reason: texts.reason, notes: texts.notes ?? null, totalRent: result.schedule.totals.rent };
    await tx.update(leaseContractVersion).set(values).where(eq(leaseContractVersion.id, change.id));
    await touch(tx, id);
    const all = (terms, v) => ({ ...describeTerms(terms), reason: v.reason, notes: v.notes ?? null, totalRent: new Big(v.totalRent).toFixed(4) });
    const after = all((await loadTerms(tx, change.termSetId)).terms, values);
    const changes = difference(all(saved, change), after, Object.keys(after));
    if (Object.keys(changes).length) await changeLog(access, contract, change)(tx, 'change_saved', changes);
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

// ---- Approval -----------------------------------------------------------------------------

export async function submitChange(db, access, id, { version }) {
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    const change = await openChange(tx, id);
    if (!EDITABLE.includes(change.status)) throw conflict('not_draft', 'This change was already submitted.');
    const agreed = await agreedVersions(tx, id);
    const { terms } = await loadTerms(tx, change.termSetId);
    const { errors, schedule } = await evaluateChange(tx, contract, change, plainTerms(terms), agreed);
    if (!terms.spaces.length) errors.spaces = 'Add at least one space.';
    if (!terms.conditions.some((c) => c.kind === 'rent' && !isOver(c, change.effectiveFrom, terms.startDate))) errors.conditions ??= 'Add at least one rent.';
    if (Object.keys(errors).length) throw invalid('Complete the change before you submit it.', errors);
    const base = chainOf([...agreed, change]).at(-2) ?? agreed[0];
    const now = describeTerms(terms);
    if (!Object.keys(difference(describeTerms(base.terms), now, Object.keys(now))).length && (change.notes ?? null) === (agreed.at(-1).notes ?? null))
      throw conflict('nothing_changed', 'The terms are still the same as before. Edit them first.');
    const { rent } = schedule.totals;
    await tx.update(leaseContractVersion).set({ status: 'submitted', submittedAt: sql`now()`, submittedBy: access.user.id, totalRent: rent }).where(eq(leaseContractVersion.id, change.id));
    await requestApproval(tx, access, { contractVersionId: change.id }, approvalAmount(rent, agreed));
    await touch(tx, id);
    await changeLog(access, contract, change)(tx, 'submitted', { totalRent: { from: null, to: rent } });
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

/** The same as for offers (`changeOfferPlan`). */
export async function changeChangePlan(db, access, id, { version, steps }) {
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    await findToChange(tx, access, id, version);
    const change = await openChange(tx, id);
    if (!EDITABLE.includes(change.status)) throw conflict('not_draft', 'The approval can only be changed while the change is a draft.');
    if (steps === undefined) await refreshPlan(tx, access, { contractVersionId: change.id });
    else await savePlan(tx, access, { contractVersionId: change.id }, steps);
    await touch(tx, id);
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

/** Records an approver's decision. The last approval reserves added spaces and days. */
export async function decideChange(db, access, id, action, { version, stepId, comment }) {
  const text = comment?.trim() || null;
  if (action !== 'approve' && !text) throw invalid('Some fields need correcting.', { comment: 'Say why, so the leasing team knows what to do.' });
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, stepId ? undefined : version, null);
    const change = await openChange(tx, id);
    if (change.status !== 'submitted') throw conflict('not_submitted', 'This change is not waiting for approval.');
    const { status, stepName } = await decide(tx, access, { contractVersionId: change.id }, action, text, stepId);
    if (status === 'approved') await reserveChange(tx, id, (await loadTerms(tx, change.termSetId)).terms, change.effectiveFrom);
    if (status !== 'open') await tx.update(leaseContractVersion).set({ status }).where(eq(leaseContractVersion.id, change.id));
    await touch(tx, id);
    await changeLog(access, contract, change)(tx, { approve: 'approved', return: 'returned', reject: 'rejected' }[action], {
      stepName: { from: null, to: stepName }, ...(text ? { comment: { from: null, to: text } } : {}),
    });
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

export async function cancelChange(db, access, id, { version, comment }) {
  const text = comment?.trim();
  if (!text) throw invalid('Some fields need correcting.', { comment: 'Say why the change is cancelled.' });
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    const change = await openChange(tx, id);
    await cancelApproval(tx, { contractVersionId: change.id });
    await releaseChange(tx, id);
    await tx.update(leaseContractVersion).set({ status: 'cancelled' }).where(eq(leaseContractVersion.id, change.id));
    await touch(tx, id);
    await changeLog(access, contract, change)(tx, 'change_cancelled', { comment: { from: null, to: text } });
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}

// ---- Putting it into force ----------------------------------------------------------------

/** Makes an approved and signed change the current version: its terms, schedule and spaces, all in one transaction. */
export async function activateChange(db, access, id, { version, signedOn }) {
  const versionNo = await inTransaction(db, 'contracts', async (tx) => {
    const contract = await findToChange(tx, access, id, version);
    const change = await openChange(tx, id);
    if (change.status !== 'approved') throw conflict('not_approved', 'Only an approved change can be put into force.');
    const signed = await readSigning(tx, change.id, signedOn, 'Upload the copy or notice that was signed after the approval first.');
    const agreed = await agreedVersions(tx, id);
    const loaded = await loadTerms(tx, change.termSetId);
    const { errors, schedule, posted } = await evaluateChange(tx, contract, change, plainTerms(loaded.terms), agreed);
    if (!schedule?.totals) throw conflict('incomplete', 'The payment schedule cannot be calculated. Check the tax rates of its tax codes.', errors);
    if (posted) throw conflict('already_posted', 'This change reaches into periods that are already posted. Reverse those postings first.');

    const replaced = schedule.replaced.map((i) => i.id);
    for (let i = 0; i < replaced.length; i += 1000) await tx.update(cashFlowItem).set({ replacedById: change.termSetId }).where(inArray(cashFlowItem.id, replaced.slice(i, i + 1000)));
    // A line belongs to the newest terms that contain its condition. A shortened period belongs to the terms that ended.
    const conditionIds = schedule.segments.map(({ links }) => {
      const { version: from, index } = links.at(-1);
      return (from.terms.conditions[index].id ?? loaded.terms.conditions[index].id);
    });
    await storeSchedule(tx, change.termSetId, conditionIds, schedule.added);
    await leaseChange(tx, id, loaded.terms, change.effectiveFrom);
    await tx.update(leaseContractVersion).set({ isCurrent: false }).where(and(eq(leaseContractVersion.contractId, id), eq(leaseContractVersion.isCurrent, true)));
    await tx.update(leaseContractVersion).set({ status: 'active', isCurrent: true, signedOn: signed, activatedAt: sql`now()`, activatedBy: access.user.id, totalRent: schedule.totals.rent })
      .where(eq(leaseContractVersion.id, change.id));
    await touch(tx, id, { status: 'active' });
    await changeLog(access, contract, change)(tx, 'change_activated', { signedOn: { from: null, to: signed } });
    await closeEnded(tx, id);
    return change.versionNo;
  });
  return getChange(db, access, id, versionNo);
}
