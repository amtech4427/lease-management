import { createHash } from 'node:crypto';
import Big from 'big.js';
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  accountDetermination, appUser, building, businessPartner, cashFlowItem, companyCode, conditionType, costCenter, currency, exportBatch, glAccount, journalEntry, journalLine,
  leaseContract, leaseContractVersion, masterExtension, partnerCompany, postingRun, profitCenter, space, spaceType, taxCode, termCondition, termSet, termSpace,
} from '../db/schema/index.js';
import { hiddenAreas } from '../auth/amounts.js';
import { CONTRACT } from '../auth/scopes.js';
import { conflict, forbidden, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { chainOf } from '../rules/contractTerms.js';
import { addMonths } from '../rules/dates.js';
import { buildJournals, reverseLines, sum } from '../rules/journal.js';
import { recordChange } from './changeLog.js';
import { settleUnsent } from './erpSetting.js';
import { nextNumber, nextNumbers } from './numberRange.js';
import { inOrder } from './offerTerms.js';
import { spacesDay } from './termSets.js';

/*
 * Posting (SAP: periodic posting). A run turns the schedule lines billed in a period into journals, which nobody can edit.
 * A mistake is corrected by reversing the journal: its schedule lines are planned again and can be changed or posted once more.
 */

const MAX_MONTHS = 12;
const IN_FORCE = ['active', 'expired', 'terminated'];
const codeName = (table) => sql`${table.code} || ' – ' || ${table.name}`;
const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const chunks = function* (rows, size = 1000) { for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size); };

export const log = (tx, access, entity, record, action, changes) => recordChange(tx, {
  entityType: entity, entityId: record.id, companyCodeId: record.companyCodeId, action, changes, userId: access.user.id, apiClientId: access.user.apiClientId,
});

/** A company code the user may post in. */
export async function companyToPost(db, access, id) {
  const [company] = await db.select({
    id: companyCode.id, code: companyCode.code, name: companyCode.name, chartOfAccountsId: companyCode.chartOfAccountsId, currencyCode: companyCode.currencyCode, decimals: currency.decimals,
    erpCode: companyCode.erpCode, erpSameCodes: companyCode.erpSameCodes,
  }).from(companyCode).innerJoin(currency, eq(currency.code, companyCode.currencyCode)).where(and(eq(companyCode.id, id), access.filter('posting.read', companyCode.id)));
  if (!company) throw notFound('Company code');
  if (!access.can('posting.write', id)) throw forbidden();
  return company;
}

// ---- What a run would post ----------------------------------------------------------------

function readPeriod(input) {
  const errors = {};
  const date = { type: 'date' };
  const values = readValues({ billedFrom: { ...date, required: true }, billedTo: { ...date, required: true }, postingDate: date }, input, { creating: true, errors });
  if (values.billedFrom && values.billedTo) {
    if (values.billedTo < values.billedFrom) errors.billedTo = 'The end date cannot be before the start date.';
    else if (values.billedTo >= addMonths(values.billedFrom, MAX_MONTHS)) errors.billedTo = `Choose a period of at most ${MAX_MONTHS} months.`;
  }
  throwIfAny(errors);
  return { ...values, postingDate: values.postingDate ?? null };
}

/** Schedule lines in force that no journal holds yet. */
const waiting = (companyCodeId) => and(
  eq(leaseContract.companyCodeId, companyCodeId), inArray(leaseContract.status, IN_FORCE), eq(leaseContractVersion.status, 'active'), eq(cashFlowItem.status, 'planned'), isNull(cashFlowItem.replacedById),
  ne(cashFlowItem.net, '0'),
);
const fromWaiting = (query) => query.from(cashFlowItem).innerJoin(leaseContractVersion, eq(leaseContractVersion.termSetId, cashFlowItem.termSetId))
  .innerJoin(leaseContract, eq(leaseContract.id, leaseContractVersion.contractId));

/**
 * Adds the spaces each line is for. A line that a contract change left alone still belongs to the terms from before it,
 * so the spaces are those of the version in force on the first day of the line's period.
 */
async function withSpaces(db, rows) {
  const versions = [];
  for (const ids of chunks([...new Set(rows.map((r) => r.contract.id))])) {
    versions.push(...await db.select({ contractId: leaseContractVersion.contractId, termSetId: leaseContractVersion.termSetId, effectiveFrom: leaseContractVersion.effectiveFrom }).from(leaseContractVersion)
      .where(and(inArray(leaseContractVersion.contractId, ids), eq(leaseContractVersion.status, 'active'))).orderBy(asc(leaseContractVersion.versionNo)));
  }
  const spaces = new Map();
  for (const ids of chunks(versions.map((v) => v.termSetId))) {
    const found = await db.select({
      termSetId: termSpace.termSetId, spaceId: termSpace.spaceId, area: termSpace.area, spaceTypeId: space.spaceTypeId, costCenterId: building.costCenterId, profitCenterId: building.profitCenterId,
    }).from(termSpace).innerJoin(space, eq(space.id, termSpace.spaceId)).innerJoin(building, eq(building.id, space.buildingId)).where(inArray(termSpace.termSetId, ids)).orderBy(asc(termSpace.id));
    for (const { termSetId, ...row } of found) spaces.set(termSetId, [...(spaces.get(termSetId) ?? []), row]);
  }
  const chains = new Map([...Map.groupBy(versions, (v) => v.contractId)].map(([id, own]) => [id, chainOf(own)]));
  return rows.map((row) => {
    const { condition, contract } = row;
    const day = spacesDay(row);
    const chain = chains.get(contract.id);
    const inForce = spaces.get((chain.findLast((v) => v.effectiveFrom <= day) ?? chain[0]).termSetId) ?? [];
    const fits = condition.spaceId ? inForce.some((s) => s.spaceId === condition.spaceId) : inForce.length;
    return { ...row, spaces: fits ? inForce : spaces.get(condition.termSetId) };
  });
}

async function itemsOf(db, companyCodeId, { billedFrom, billedTo }) {
  const rows = await fromWaiting(db.select({
    id: cashFlowItem.id, itemKind: cashFlowItem.itemKind, periodFrom: cashFlowItem.periodFrom, periodTo: cashFlowItem.periodTo, billingDate: cashFlowItem.billingDate, dueDate: cashFlowItem.dueDate,
    net: cashFlowItem.net, tax: cashFlowItem.tax, withholding: cashFlowItem.withholding,
    contract: { id: leaseContract.id, partnerId: leaseContract.partnerId, code: leaseContract.code },
    condition: {
      termSetId: termCondition.termSetId, conditionTypeId: termCondition.conditionTypeId, name: conditionType.name, spaceId: termCondition.spaceId, validFrom: termCondition.validFrom, startDate: termSet.startDate,
      outputTaxCodeId: termCondition.outputTaxCodeId, withholdingTaxCodeId: termCondition.withholdingTaxCodeId,
    },
  })).innerJoin(termCondition, eq(termCondition.id, cashFlowItem.conditionId)).innerJoin(conditionType, eq(conditionType.id, termCondition.conditionTypeId))
    .innerJoin(termSet, eq(termSet.id, cashFlowItem.termSetId)).where(and(waiting(companyCodeId), sql`${cashFlowItem.billingDate} between ${billedFrom} and ${billedTo}`))
    .orderBy(asc(cashFlowItem.billingDate), asc(leaseContract.code), asc(cashFlowItem.termSetId), asc(cashFlowItem.lineNo));
  return withSpaces(db, rows);
}

/** Finds accounts for one chart. A tenant's own receivables account goes first, and an entry for the space type goes before the general one. */
async function accountsFor(db, company) {
  const [rows, own, accounts] = await inOrder([
    db.select().from(accountDetermination).where(eq(accountDetermination.chartOfAccountsId, company.chartOfAccountsId)),
    db.select({ partnerId: partnerCompany.partnerId, accountId: partnerCompany.receivableAccountId }).from(partnerCompany).where(eq(partnerCompany.companyCodeId, company.id)),
    db.select().from(glAccount).where(eq(glAccount.chartOfAccountsId, company.chartOfAccountsId)),
  ]);
  const chart = byId(accounts);
  const extended = new Set((await db.select({ id: masterExtension.glAccountId }).from(masterExtension).where(and(eq(masterExtension.companyCodeId, company.id), isNotNull(masterExtension.glAccountId)))).map((e) => e.id));
  const ownAccount = new Map(own.map((o) => [o.partnerId, o.accountId]));
  const find = (accountKey, fits = {}) => rows.find((row) => row.accountKey === accountKey && Object.entries(fits).every(([name, value]) => row[name] === value))?.glAccountId ?? null;
  return {
    chart, isExtended: (id) => extended.has(id), isIncome: (id) => ['income', 'expense'].includes(chart.get(id).accountType),
    receivable: ({ contract }) => ownAccount.get(contract.partnerId) ?? find('receivable'),
    condition: (conditionTypeId, spaceTypeId) => find('condition', { conditionTypeId, spaceTypeId }) ?? find('condition', { conditionTypeId, spaceTypeId: null }),
    outputTax: (taxCodeId) => find('output_tax', { taxCodeId }),
  };
}

async function calculate(db, company, period) {
  if (!company.chartOfAccountsId) return { entries: [], problems: [{ kind: 'no_chart', resource: 'company-codes', id: company.id, names: [company.code] }] };
  const items = await itemsOf(db, company.id, period);
  const accounts = await accountsFor(db, company);
  const { entries, problems } = buildJournals({ items, accounts, decimals: company.decimals });
  const [conditions, types, taxes] = await inOrder([conditionType, spaceType, taxCode].map((table) => db.select({ id: table.id, name: table.name }).from(table)));
  const name = (rows, id) => rows.find((r) => r.id === id)?.name;
  const used = new Set(entries.flatMap((e) => e.lines.map((l) => l.glAccountId)));
  return {
    accounts,
    entries: entries.map((e) => ({ ...e, postingDate: period.postingDate ?? e.documentDate })),
    problems: [
      ...problems.map((p) => ({
        kind: `no_${p.accountKey}`, resource: 'account-determinations', id: null,
        names: [name(conditions, p.conditionTypeId), name(types, p.spaceTypeId), name(taxes, p.taxCodeId)].filter(Boolean),
      })),
      ...[...used].map((id) => accounts.chart.get(id)).filter((a) => a && !accounts.isExtended(a.id)).map((a) => ({ kind: 'not_extended', resource: 'gl-accounts', id: a.id, names: [`${a.code} – ${a.name}`, company.code] })),
      ...[...used].map((id) => accounts.chart.get(id)).filter((a) => a?.isBlocked).map((a) => ({ kind: 'blocked_account', resource: 'gl-accounts', id: a.id, names: [`${a.code} – ${a.name}`] })),
    ],
  };
}

/** Stands for every line of the journals: accounts, centers, dates and amounts. */
const fingerprintOf = (entries) => createHash('sha256').update(JSON.stringify(entries)).digest('hex');

/** The journals of a run as they would be posted, and what is missing. Nothing is saved. */
export async function previewRun(db, access, { companyCodeId, ...input }) {
  const company = await companyToPost(db, access, companyCodeId);
  const period = readPeriod(input);
  const { entries, problems, accounts } = await calculate(db, company, period);
  const [{ earlier }] = await fromWaiting(db.select({ earlier: sql`count(*)::int` })).where(and(waiting(company.id), sql`${cashFlowItem.billingDate} < ${period.billedFrom}`));
  const partners = byId(entries.length ? await db.select({ id: businessPartner.id, name: businessPartner.name }).from(businessPartner).where(inArray(businessPartner.id, [...new Set(entries.map((e) => e.partnerId))])) : []);
  const contracts = byId(entries.length ? await db.select({ id: leaseContract.id, code: leaseContract.code }).from(leaseContract).where(inArray(leaseContract.id, [...new Set(entries.map((e) => e.contractId))])) : []);
  const accountText = (id) => { const a = accounts.chart.get(id); return a ? `${a.code} – ${a.name}` : null; };
  return {
    ...period, currencyCode: company.currencyCode, decimals: company.decimals, problems, earlierCount: earlier, entryCount: entries.length, totalAmount: sum(entries, 'totalAmount'), fingerprint: fingerprintOf(entries),
    entries: entries.map(({ lines, ...e }) => ({ ...e, partnerName: partners.get(e.partnerId).name, contractCode: contracts.get(e.contractId).code })),
    accounts: totalsByAccount(entries.flatMap((e) => e.lines).map((l) => ({ ...l, account: accountText(l.glAccountId) }))),
  };
}

/** Debit and credit by account, so finance sees at a glance what a run does to the books. */
function totalsByAccount(lines) {
  return Object.values(Object.groupBy(lines, (l) => l.account ?? '')).map((own) => ({ account: own[0].account, debit: sum(own, 'debit'), credit: sum(own, 'credit') }))
    .sort((a, b) => ((a.account ?? '') < (b.account ?? '') ? -1 : 1));
}

// ---- Posting ------------------------------------------------------------------------------

async function insertEntries(tx, access, companyCodeId, currencyCode, entries) {
  const codes = await nextNumbers(tx, companyCodeId, 'journal', entries.length);
  const made = [];
  for (const part of chunks(entries.map((entry, i) => ({ ...entry, code: codes[i] })), 500)) {
    const ids = new Map((await tx.insert(journalEntry).values(part.map(({ lines, ...entry }) => ({ ...entry, companyCodeId, currencyCode, createdBy: access.user.id })))
      .returning({ id: journalEntry.id, code: journalEntry.code })).map((row) => [row.code, row.id]));
    for (const entry of part) made.push({ ...entry, id: ids.get(entry.code) });
  }
  for (const rows of chunks(made.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.id }))))) await tx.insert(journalLine).values(rows);
  return made;
}

/** Posts a period. `expected` is what the person saw before; anything else means the schedules, accounts or centers changed since. */
export async function postRun(db, access, { companyCodeId, expected, ...input }) {
  const id = await inTransaction(db, 'posting-runs', async (tx) => {
    const company = await companyToPost(tx, access, companyCodeId);
    const period = readPeriod(input);
    // The number range keeps two runs of a company code apart, and the lock on its contracts keeps changes out until this is done.
    const code = await nextNumber(tx, company.id, 'posting_run');
    await tx.select({ id: leaseContract.id }).from(leaseContract).where(eq(leaseContract.companyCodeId, company.id)).orderBy(asc(leaseContract.id)).for('share');
    const { entries, problems } = await calculate(tx, company, period);
    if (problems.length) throw conflict('setup_missing', 'Accounts are missing. Simulate again to see which ones.');
    if (!entries.length) throw conflict('nothing_to_post', 'Nothing is waiting to be posted in this period.');
    const totalAmount = sum(entries, 'totalAmount');
    if (expected.entryCount !== entries.length || !new Big(expected.totalAmount).eq(totalAmount) || expected.fingerprint !== fingerprintOf(entries))
      throw conflict('changed_elsewhere', 'The schedules or accounts changed since you simulated. Simulate again.');
    const [run] = await tx.insert(postingRun).values({
      companyCodeId: company.id, code, ...period, currencyCode: company.currencyCode, entryCount: entries.length, totalAmount, createdBy: access.user.id,
    }).returning();
    const made = await insertEntries(tx, access, company.id, company.currencyCode, entries.map((e) => ({ ...e, runId: run.id })));
    for (const entry of made) {
      const items = [...new Set(entry.lines.map((l) => l.cashFlowItemId))];
      const done = await tx.update(cashFlowItem).set({ status: 'posted', journalEntryId: entry.id }).where(and(inArray(cashFlowItem.id, items), eq(cashFlowItem.status, 'planned'))).returning({ id: cashFlowItem.id });
      if (done.length !== items.length) throw conflict('changed_elsewhere', 'The schedules changed since you simulated. Simulate again.');
    }
    await settleUnsent(tx, company.id);
    await log(tx, access, 'posting_run', run, 'posted', { entryCount: { from: null, to: entries.length }, totalAmount: { from: null, to: totalAmount } });
    return run.id;
  });
  return getRun(db, access, id);
}

// ---- Reversal -----------------------------------------------------------------------------

async function reverse(tx, access, entries, { postingDate, reason }) {
  const errors = {};
  const values = readValues({ postingDate: { type: 'date', required: true }, reason: { type: 'text', max: 1000, required: true } }, { postingDate, reason }, { creating: true, errors });
  if (values.postingDate && entries.some((e) => e.postingDate > values.postingDate)) errors.postingDate = 'Choose a date on or after the posting date of what you reverse.';
  throwIfAny(errors);
  const ids = entries.map((e) => e.id);
  const lines = [];
  for (const part of chunks(ids)) lines.push(...await tx.select().from(journalLine).where(inArray(journalLine.entryId, part)).orderBy(asc(journalLine.entryId), asc(journalLine.lineNo)));
  const linesOf = Map.groupBy(lines, (l) => l.entryId);
  const { companyCodeId, currencyCode } = entries[0];
  const made = await insertEntries(tx, access, companyCodeId, currencyCode, entries.map((e) => ({
    reversesId: e.id, contractId: e.contractId, partnerId: e.partnerId, documentDate: e.documentDate, postingDate: values.postingDate, totalAmount: e.totalAmount, reason: values.reason,
    lines: reverseLines(linesOf.get(e.id)).map(({ id: _id, entryId: _entry, ...line }) => line),
  })));
  for (const part of chunks(ids)) await tx.update(cashFlowItem).set({ status: 'planned', journalEntryId: null }).where(inArray(cashFlowItem.journalEntryId, part));
  await settleUnsent(tx, companyCodeId);
  for (const [i, entry] of entries.entries()) {
    await log(tx, access, 'journal_entry', entry, 'reversed', { reversalCode: { from: null, to: made[i].code }, reason: { from: null, to: values.reason } });
  }
  return made;
}

const reversal = alias(journalEntry, 'reversal');
const notReversed = sql`${journalEntry.reversesId} is null and not exists (select 1 from journal_entry as r where r.reverses_id = ${journalEntry.id})`;

const lockCompany = async (tx, access, companyCodeId) => {
  if (!access.can('posting.write', companyCodeId)) throw forbidden();
  // Taken in the same order as in a run and an export, so they wait for each other instead of colliding.
  await tx.execute(sql`select 1 from number_range where company_code_id = ${companyCodeId} and object_type = 'posting_run' for update`);
};
export { lockCompany };

export async function reverseJournal(db, access, id, input) {
  const reversalId = await inTransaction(db, 'journals', async (tx) => {
    const entry = await findJournal(tx, access, id);
    await lockCompany(tx, access, entry.companyCodeId);
    if (entry.reversesId) throw conflict('is_reversal', 'A reversal cannot be reversed. Post the period again instead.');
    if (!(await tx.select({ id: journalEntry.id }).from(journalEntry).where(and(eq(journalEntry.id, id), notReversed))).length) throw conflict('already_reversed', 'This journal is already reversed.');
    return (await reverse(tx, access, [entry], input))[0].id;
  });
  return getJournal(db, access, reversalId);
}

/** Reverses everything of a run that is not reversed yet. */
export async function reverseRun(db, access, id, input) {
  await inTransaction(db, 'posting-runs', async (tx) => {
    const run = await findRun(tx, access, id);
    await lockCompany(tx, access, run.companyCodeId);
    const entries = await tx.select().from(journalEntry).where(and(eq(journalEntry.runId, id), notReversed)).orderBy(asc(journalEntry.id));
    if (!entries.length) throw conflict('already_reversed', 'Everything in this run is already reversed.');
    await reverse(tx, access, entries, input);
    await log(tx, access, 'posting_run', run, 'reversed', { entryCount: { from: null, to: entries.length } });
  });
  return getRun(db, access, id);
}

// ---- Reading ------------------------------------------------------------------------------

async function findRun(db, access, id) {
  const [run] = await db.select().from(postingRun).where(and(eq(postingRun.id, id), access.filter('posting.read', postingRun.companyCodeId)));
  if (!run) throw notFound('Posting run');
  return run;
}

async function findJournal(db, access, id) {
  const [entry] = await db.select().from(journalEntry).where(and(eq(journalEntry.id, id), access.filter('posting.read', journalEntry.companyCodeId)));
  if (!entry) throw notFound('Journal');
  return entry;
}

/** Journals as rows of a list, by run or by export. */
export const journalRows = (db, where) => db.select({
  id: journalEntry.id, code: journalEntry.code, contractId: journalEntry.contractId, contractCode: leaseContract.code, partnerId: journalEntry.partnerId, partnerName: businessPartner.name, documentDate: journalEntry.documentDate,
  postingDate: journalEntry.postingDate, totalAmount: journalEntry.totalAmount, erpStatus: journalEntry.erpStatus, erpDocumentNo: journalEntry.erpDocumentNo, erpMessage: journalEntry.erpMessage,
  reversesId: journalEntry.reversesId, reversalId: reversal.id,
}).from(journalEntry).innerJoin(leaseContract, eq(leaseContract.id, journalEntry.contractId)).innerJoin(businessPartner, eq(businessPartner.id, journalEntry.partnerId))
  .leftJoin(reversal, eq(reversal.reversesId, journalEntry.id)).where(where).orderBy(asc(journalEntry.id));

const kindOf = ({ reversesId, reversalId }) => (reversesId ? 'reversal' : reversalId ? 'reversed' : 'posting');
export const withKind = (rows) => rows.map((row) => ({ ...row, journalKind: kindOf(row) }));

const accountLines = (db, where) => db.select({ account: codeName(glAccount), debit: journalLine.debit, credit: journalLine.credit }).from(journalLine)
  .innerJoin(journalEntry, eq(journalEntry.id, journalLine.entryId)).innerJoin(glAccount, eq(glAccount.id, journalLine.glAccountId)).where(where);

const headOf = async (db, companyCodeId, createdBy) => {
  const [[company], [user]] = await Promise.all([
    db.select({ companyCodeIdText: codeName(companyCode), decimals: currency.decimals }).from(companyCode).innerJoin(currency, eq(currency.code, companyCode.currencyCode)).where(eq(companyCode.id, companyCodeId)),
    createdBy ? db.select({ name: appUser.displayName }).from(appUser).where(eq(appUser.id, createdBy)) : [],
  ]);
  return { ...company, createdBy: user?.name ?? null };
};
export { headOf };

export async function getRun(db, access, id) {
  const run = await findRun(db, access, id);
  const [head, entries, lines] = await Promise.all([headOf(db, run.companyCodeId, run.createdBy), journalRows(db, eq(journalEntry.runId, id)), accountLines(db, eq(journalEntry.runId, id))]);
  return {
    ...run, ...head, entries: withKind(entries), accounts: totalsByAccount(lines),
    canReverse: access.can('posting.write', run.companyCodeId) && entries.some((e) => !e.reversalId),
  };
}

export async function getJournal(db, access, id) {
  const entry = await findJournal(db, access, id);
  const taxText = (column) => sql`(select ${taxCode.code} from ${taxCode} where ${taxCode.id} = ${column})`;
  const [head, [contract], [run], [original], [reversedBy], [batch], lines] = await Promise.all([
    headOf(db, entry.companyCodeId, entry.createdBy),
    db.select({ code: leaseContract.code, partnerName: businessPartner.name }).from(leaseContract).innerJoin(businessPartner, eq(businessPartner.id, leaseContract.partnerId)).where(eq(leaseContract.id, entry.contractId)),
    entry.runId ? db.select({ code: postingRun.code }).from(postingRun).where(eq(postingRun.id, entry.runId)) : [],
    entry.reversesId ? db.select({ id: journalEntry.id, code: journalEntry.code }).from(journalEntry).where(eq(journalEntry.id, entry.reversesId)) : [],
    db.select({ id: journalEntry.id, code: journalEntry.code }).from(journalEntry).where(eq(journalEntry.reversesId, id)),
    entry.exportBatchId ? db.select({ id: exportBatch.id, code: exportBatch.code }).from(exportBatch).where(eq(exportBatch.id, entry.exportBatchId)) : [],
    db.select({
      lineNo: journalLine.lineNo, lineKind: journalLine.lineKind, account: codeName(glAccount), text: journalLine.text, debit: journalLine.debit, credit: journalLine.credit, dueDate: journalLine.dueDate,
      taxCode: taxText(journalLine.taxCodeId), taxBase: journalLine.taxBase, withholding: journalLine.withholding, costCenter: costCenter.code, profitCenter: profitCenter.code,
    }).from(journalLine).innerJoin(glAccount, eq(glAccount.id, journalLine.glAccountId)).leftJoin(costCenter, eq(costCenter.id, journalLine.costCenterId))
      .leftJoin(profitCenter, eq(profitCenter.id, journalLine.profitCenterId)).where(eq(journalLine.entryId, id)).orderBy(asc(journalLine.lineNo)),
  ]);
  return {
    ...entry, ...head, contractCode: contract.code, partnerName: contract.partnerName, runCode: run?.code ?? null, reverses: original ?? null, reversedBy: reversedBy ?? null, export: batch ?? null, lines,
    journalKind: kindOf({ reversesId: entry.reversesId, reversalId: reversedBy?.id }),
    canReverse: access.can('posting.write', entry.companyCodeId) && !entry.reversesId && !reversedBy, canPrint: !entry.reversesId && (await access.holds(db, 'contract.read', CONTRACT, leaseContract, entry.contractId)) && !(await hiddenAreas(db, access, CONTRACT, leaseContract, entry.contractId)).length,
  };
}
