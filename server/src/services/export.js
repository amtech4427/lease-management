import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  businessPartner, companyCode, costCenter, exportBatch, glAccount, journalEntry, journalLine, leaseContract, partnerCompany, profitCenter, taxCode,
} from '../db/schema/index.js';
import { conflict, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { reportExcel } from '../masterdata/excel.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { sum } from '../rules/journal.js';
import { needsErp, settleUnsent } from './erpSetting.js';
import { nextNumber } from './numberRange.js';
import { companyToPost, headOf, journalRows, lockCompany, log, withKind } from './posting.js';

/*
 * Hands journals to the ERP with the ERP's own codes, and records what it answered.
 * A journal is in one export at a time. When the ERP rejects it, the next export takes it again.
 */

/** Everything the ERP needs to know about these journals, and records without an ERP code. */
async function contentOf(db, company, entryIds) {
  if (!entryIds.length) return { journals: [], problems: [] };
  const original = alias(journalEntry, 'original');
  const entries = [];
  const lines = [];
  for (let i = 0; i < entryIds.length; i += 1000) {
    const ids = entryIds.slice(i, i + 1000);
    entries.push(...await db.select({
      id: journalEntry.id, journal: journalEntry.code, documentDate: journalEntry.documentDate, postingDate: journalEntry.postingDate, currency: journalEntry.currencyCode, total: journalEntry.totalAmount,
      contract: leaseContract.code, partnerId: journalEntry.partnerId, partnerCode: businessPartner.code, customerName: businessPartner.name, customer: partnerCompany.erpCustomerNo,
      reverses: original.code, reversesDocumentNo: original.erpDocumentNo,
    }).from(journalEntry).innerJoin(leaseContract, eq(leaseContract.id, journalEntry.contractId)).innerJoin(businessPartner, eq(businessPartner.id, journalEntry.partnerId))
      .leftJoin(partnerCompany, and(eq(partnerCompany.partnerId, journalEntry.partnerId), eq(partnerCompany.companyCodeId, journalEntry.companyCodeId)))
      .leftJoin(original, eq(original.id, journalEntry.reversesId)).where(inArray(journalEntry.id, ids)).orderBy(asc(journalEntry.id)));
    lines.push(...await db.select().from(journalLine).where(inArray(journalLine.entryId, ids)).orderBy(asc(journalLine.entryId), asc(journalLine.lineNo)));
  }
  const problems = new Map();
  const missing = (resource, id, name) => { problems.set(`${resource} ${id}`, { kind: 'no_erp_code', resource, id, names: [name] }); return null; };
  const codes = {};
  for (const [resource, table, fields] of [
    ['gl-accounts', glAccount, ['glAccountId']], ['tax-codes', taxCode, ['taxCodeId', 'withholdingTaxCodeId']], ['cost-centers', costCenter, ['costCenterId']], ['profit-centers', profitCenter, ['profitCenterId']],
  ]) {
    const used = [...new Set(lines.flatMap((l) => fields.map((f) => l[f])).filter(Boolean))];
    const rows = used.length ? await db.select({ id: table.id, code: table.code, name: table.name, erpCode: table.erpCode }).from(table).where(inArray(table.id, used)) : [];
    const known = new Map(rows.map((r) => [r.id, r]));
    codes[resource] = (id) => {
      if (!id) return null;
      const row = known.get(id);
      return row.erpCode ?? (company.erpSameCodes ? row.code : missing(resource, id, `${row.code} – ${row.name}`));
    };
  }
  const own = company.erpCode ?? (company.erpSameCodes ? company.code : missing('company-codes', company.id, `${company.code} – ${company.name}`));
  const linesOf = Map.groupBy(lines, (l) => l.entryId);
  // Only as many decimals as the currency has, because ERPs refuse more.
  const amount = (value) => (company.decimals === 4 ? value : value.slice(0, company.decimals ? company.decimals - 4 : -5));
  const journals = entries.map(({ id, partnerId, partnerCode, customer, reverses, reversesDocumentNo, ...entry }) => ({
    ...entry, companyCode: own, total: amount(entry.total), reverses, reversesDocumentNo,
    customer: customer ?? (company.erpSameCodes ? partnerCode : missing('partners', partnerId, `${partnerCode} – ${entry.customerName}`)),
    lines: linesOf.get(id).map((l) => ({
      line: l.lineNo, kind: l.lineKind, account: codes['gl-accounts'](l.glAccountId), debit: amount(l.debit), credit: amount(l.credit), text: l.text,
      dueDate: l.dueDate, taxCode: codes['tax-codes'](l.taxCodeId), taxBase: l.taxBase && amount(l.taxBase),
      withholdingTaxCode: codes['tax-codes'](l.withholdingTaxCodeId), withholding: l.withholding && amount(l.withholding),
      costCenter: codes['cost-centers'](l.costCenterId), profitCenter: codes['profit-centers'](l.profitCenterId),
    })),
  }));
  return { journals, problems: [...problems.values()] };
}

/**
 * Journals the ERP does not have yet, up to a posting date. A reversal is never dated before its original, so both are found.
 * One whose original still waits for an answer is held back: when the ERP rejects the original, it must not hear of the reversal.
 */
async function toExport(db, companyCodeId, { postedUpTo }) {
  const errors = {};
  const { postedUpTo: until } = readValues({ postedUpTo: { type: 'date' } }, { postedUpTo }, { creating: true, errors });
  throwIfAny(errors);
  const original = alias(journalEntry, 'original');
  const found = await db.select({ id: journalEntry.id, totalAmount: journalEntry.totalAmount, originalStatus: original.erpStatus }).from(journalEntry).leftJoin(original, eq(original.id, journalEntry.reversesId))
    .where(and(eq(journalEntry.companyCodeId, companyCodeId), inArray(journalEntry.erpStatus, ['open', 'rejected']), until ? lte(journalEntry.postingDate, until) : undefined)).orderBy(asc(journalEntry.id));
  const rows = found.filter((r) => r.originalStatus !== 'sent');
  return { ids: rows.map((r) => r.id), isHeld: rows.length < found.length, entryCount: rows.length, totalAmount: sum(rows, 'totalAmount') };
}

/** What an export would contain, and which ERP codes are missing. */
export async function previewExport(db, access, { companyCodeId, postedUpTo }) {
  const company = await companyToPost(db, access, companyCodeId);
  await needsErp(db);
  const { ids, isHeld, entryCount, totalAmount } = await toExport(db, company.id, { postedUpTo });
  const [entries, { problems }] = await Promise.all([ids.length ? journalRows(db, inArray(journalEntry.id, ids)) : [], contentOf(db, company, ids)]);
  return { entryCount, totalAmount, isHeld, currencyCode: company.currencyCode, decimals: company.decimals, problems, entries: withKind(entries) };
}

export async function createExport(db, access, { companyCodeId, postedUpTo }) {
  const id = await inTransaction(db, 'exports', async (tx) => {
    const company = await companyToPost(tx, access, companyCodeId);
    await lockCompany(tx, access, company.id);
    await needsErp(tx);
    const { ids, isHeld, entryCount, totalAmount } = await toExport(tx, company.id, { postedUpTo });
    if (!ids.length) throw conflict('nothing_to_export', isHeld ? 'What is left are reversals of journals in an earlier export. They follow once the ERP has answered it.' : 'The ERP already has every journal.');
    const { journals, problems } = await contentOf(tx, company, ids);
    if (problems.length) throw conflict('codes_missing', `ERP codes are missing for: ${problems.slice(0, 10).map((p) => p.names[0]).join(', ')}${problems.length > 10 ? ` and ${problems.length - 10} more` : ''}.`);
    const code = await nextNumber(tx, company.id, 'export');
    const [batch] = await tx.insert(exportBatch).values({
      companyCodeId: company.id, code, currencyCode: company.currencyCode, entryCount, totalAmount, content: journals, createdBy: access.user.id,
    }).returning({ id: exportBatch.id, companyCodeId: exportBatch.companyCodeId });
    for (let i = 0; i < ids.length; i += 1000)
      await tx.update(journalEntry).set({ erpStatus: 'sent', exportBatchId: batch.id, erpMessage: null, erpAnsweredAt: null }).where(inArray(journalEntry.id, ids.slice(i, i + 1000)));
    await log(tx, access, 'export_batch', batch, 'exported', { entryCount: { from: null, to: entryCount }, totalAmount: { from: null, to: totalAmount } });
    return batch.id;
  });
  return getExport(db, access, id);
}

async function findBatch(db, access, id, columns) {
  const [batch] = await db.select(columns).from(exportBatch).where(and(eq(exportBatch.id, id), access.filter('posting.read', exportBatch.companyCodeId)));
  if (!batch) throw notFound('Export');
  return batch;
}
/** Everything except the content, which can be large. */
const HEAD = {
  id: exportBatch.id, code: exportBatch.code, companyCodeId: exportBatch.companyCodeId, status: exportBatch.status, currencyCode: exportBatch.currencyCode, entryCount: exportBatch.entryCount,
  totalAmount: exportBatch.totalAmount, createdAt: exportBatch.createdAt, createdBy: exportBatch.createdBy,
};

export async function getExport(db, access, id) {
  const batch = await findBatch(db, access, id, HEAD);
  const sent = db.select({ code: sql`j->>'journal'` }).from(sql`${exportBatch}, json_array_elements(${exportBatch.content}) as j`).where(eq(exportBatch.id, id));
  const [head, rows, held] = await Promise.all([
    headOf(db, batch.companyCodeId, batch.createdBy), journalRows(db, and(eq(journalEntry.companyCodeId, batch.companyCodeId), inArray(journalEntry.code, sent))),
    db.select({ id: journalEntry.id }).from(journalEntry).where(eq(journalEntry.exportBatchId, id)),
  ]);
  const here = new Set(held.map((h) => h.id));
  const mayWrite = access.can('posting.write', batch.companyCodeId);
  return {
    ...batch, ...head, canAnswer: mayWrite && batch.status === 'sent', canCancel: mayWrite && batch.status === 'sent' && here.size === batch.entryCount && rows.every((r) => r.erpStatus === 'sent'),
    // A journal that went out again is answered in its later export.
    entries: withKind(rows).map((r) => (here.has(r.id) ? r : { ...r, isElsewhere: true, erpStatus: null, erpDocumentNo: null, erpMessage: null })),
  };
}

// ---- Answers of the ERP -------------------------------------------------------------------

async function lockBatch(tx, access, id) {
  const batch = await findBatch(tx, access, id, HEAD);
  await lockCompany(tx, access, batch.companyCodeId);
  // Read again: it may have changed while this waited.
  const fresh = await findBatch(tx, access, id, HEAD);
  if (fresh.status === 'cancelled') throw conflict('is_cancelled', 'This export was cancelled.');
  return fresh;
}

async function finishAnswers(tx, access, batch, counts) {
  // A repeated answer must not look at the export again: some of its journals may be in a later one by now.
  if (!counts.accepted && !counts.rejected) return;
  await settleUnsent(tx, batch.companyCodeId);
  const rows = await tx.select({ status: journalEntry.erpStatus }).from(journalEntry).where(eq(journalEntry.exportBatchId, batch.id));
  const status = rows.some((r) => r.status === 'sent') ? 'sent' : rows.length === batch.entryCount && rows.every((r) => r.status === 'accepted') ? 'accepted' : 'rejected';
  if (status !== batch.status) await tx.update(exportBatch).set({ status }).where(eq(exportBatch.id, batch.id));
  await log(tx, access, 'export_batch', batch, 'answered', Object.fromEntries(Object.entries(counts).filter(([, n]) => n).map(([k, n]) => [k, { from: null, to: n }])));
}

/**
 * Records the ERP's answer for each journal. The same answer again changes nothing, so a program may repeat a call.
 * @param {{ journal: string, accepted: boolean, documentNo?: string, message?: string }[]} answers
 */
export async function answerExport(db, access, id, answers) {
  await inTransaction(db, 'exports', async (tx) => {
    const batch = await lockBatch(tx, access, id);
    const codes = [...new Set(answers.map((a) => a.journal))];
    if (codes.length !== answers.length) throw invalid('Some fields need correcting.', { answers: 'Answer each journal once.' });
    const entries = new Map((await tx.select().from(journalEntry).where(and(eq(journalEntry.exportBatchId, id), inArray(journalEntry.code, codes)))).map((e) => [e.code, e]));
    // A journal that was sent with this export but is no longer in it was rejected, and went out again.
    const sent = new Set((await tx.execute(sql`select j->>'journal' as code from export_batch, json_array_elements(content) as j where id = ${id}`)).rows.map((r) => r.code));
    const errors = {};
    const counts = { accepted: 0, rejected: 0 };
    const changes = [];
    for (const [i, { journal, accepted, documentNo = null, message = null }] of answers.entries()) {
      const entry = entries.get(journal);
      const status = accepted ? 'accepted' : 'rejected';
      if (!entry && sent.has(journal) && !accepted) continue;
      else if (!entry) errors[`answers.${i}`] = sent.has(journal) ? `${journal} was rejected and sent again. Answer it in the later export.` : `${journal} is not in this export.`;
      else if (entry.erpStatus === 'not_needed' && !accepted && entry.erpMessage === message) continue;
      else if (entry.erpStatus === status && entry.erpDocumentNo === documentNo && entry.erpMessage === message) continue;
      else if (entry.erpStatus === 'accepted') errors[`answers.${i}`] = `${journal} was already accepted${entry.erpDocumentNo ? ` as ${entry.erpDocumentNo}` : ''}.`;
      else if (entry.erpStatus === 'not_needed') errors[`answers.${i}`] = `${journal} was reversed after it was rejected.`;
      else if (!accepted && !message) errors[`answers.${i}`] = `Say why ${journal} was rejected.`;
      else {
        changes.push([entry.id, { erpStatus: status, erpDocumentNo: documentNo, erpMessage: message, erpAnsweredAt: sql`now()` }]);
        counts[status] += 1;
      }
    }
    throwIfAny(errors);
    for (const [entryId, values] of changes) await tx.update(journalEntry).set(values).where(eq(journalEntry.id, entryId));
    await finishAnswers(tx, access, batch, counts);
  });
  return getExport(db, access, id);
}

/** For clients that load a file by hand: one answer for everything that still waits. */
export async function answerAll(db, access, id, { accepted, message = null }) {
  if (!accepted && !message?.trim()) throw invalid('Some fields need correcting.', { message: 'This field is required.' });
  await inTransaction(db, 'exports', async (tx) => {
    const batch = await lockBatch(tx, access, id);
    const done = await tx.update(journalEntry).set({ erpStatus: accepted ? 'accepted' : 'rejected', erpMessage: accepted ? null : message.trim(), erpAnsweredAt: sql`now()` })
      .where(and(eq(journalEntry.exportBatchId, id), eq(journalEntry.erpStatus, 'sent'))).returning({ id: journalEntry.id });
    if (!done.length) throw conflict('already_answered', 'Every journal in this export already has an answer.');
    await finishAnswers(tx, access, batch, { accepted: accepted ? done.length : 0, rejected: accepted ? 0 : done.length });
  });
  return getExport(db, access, id);
}

/** Takes back an export the ERP never got. Its journals go into the next one. */
export async function cancelExport(db, access, id) {
  await inTransaction(db, 'exports', async (tx) => {
    const batch = await lockBatch(tx, access, id);
    const rows = await tx.select({ status: journalEntry.erpStatus }).from(journalEntry).where(eq(journalEntry.exportBatchId, id));
    // One that is no longer here was rejected and went out again, so the ERP has this export.
    if (batch.status !== 'sent' || rows.length < batch.entryCount || rows.some((r) => r.status !== 'sent')) throw conflict('already_answered', 'The ERP already answered this export.');
    await tx.update(journalEntry).set({ erpStatus: 'open', exportBatchId: null }).where(eq(journalEntry.exportBatchId, id));
    await tx.update(exportBatch).set({ status: 'cancelled' }).where(eq(exportBatch.id, id));
    await settleUnsent(tx, batch.companyCodeId);
    await log(tx, access, 'export_batch', batch, 'cancelled', {});
  });
  return getExport(db, access, id);
}

// ---- Files and the interface --------------------------------------------------------------

const JOURNAL_COLUMNS = ['companyCode', 'journal', 'documentDate', 'postingDate', 'currency', 'contract', 'customer', 'customerName', 'reverses', 'reversesDocumentNo'];
const LINE_COLUMNS = ['line', 'kind', 'account', 'debit', 'credit', 'text', 'dueDate', 'taxCode', 'taxBase', 'withholdingTaxCode', 'withholding', 'costCenter', 'profitCenter'];
const TYPES = {
  documentDate: 'date', postingDate: 'date', dueDate: 'date', line: 'int', debit: 'decimal', credit: 'decimal', taxBase: 'decimal', withholding: 'decimal', kind: 'enum',
};

/** Spreadsheets run text that starts like a formula, so names that do get an apostrophe. */
const csvCell = (name, value) => {
  if (value === null || value === undefined) return '';
  const text = !TYPES[name] && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** The export as sent, with one row for each journal line. The headings of the CSV never change, so an ERP can rely on them. */
export async function exportFile(db, access, labels, id, format) {
  const { code, content } = await findBatch(db, access, id, { code: exportBatch.code, companyCodeId: exportBatch.companyCodeId, content: exportBatch.content });
  const columns = [...JOURNAL_COLUMNS, ...LINE_COLUMNS];
  const rows = content.flatMap(({ lines, ...journal }) => lines.map((line) => ({ ...journal, ...line })));
  if (format === 'csv') {
    // The mark at the start makes Excel read accents correctly.
    return { code, file: `\ufeff${[columns, ...rows.map((row) => columns.map((c) => csvCell(c, row[c])))].map((cells) => cells.join(',')).join('\r\n')}\r\n` };
  }
  const file = await reportExcel(labels, 'res_exports', columns.map((c) => ({
    name: `export_${c}`, type: TYPES[c] ?? 'text', ...(TYPES[c] === 'enum' ? { optionOf: 'lineKind' } : {}), value: (row) => row[c], width: ['customerName', 'text'].includes(c) ? 40 : 0,
  })), rows);
  return { code, file };
}

/** An export for a program: the journals as they were sent, with what was answered so far. */
export async function exportForErp(db, access, id) {
  const [{ content }, batch] = await Promise.all([findBatch(db, access, id, { content: exportBatch.content }), getExport(db, access, id)]);
  const answers = new Map(batch.entries.map((e) => [e.code, e]));
  return {
    ...outline(batch), companyCode: batch.companyCodeIdText.split(' – ')[0],
    journals: content.map((j) => { const e = answers.get(j.journal); return { ...j, status: e.isElsewhere ? 'moved' : e.erpStatus, documentNo: e.erpDocumentNo, message: e.erpMessage }; }),
  };
}

const outline = ({ id, code, status, currencyCode, entryCount, totalAmount, createdAt }) => ({ id, code, status, currency: currencyCode, journalCount: entryCount, total: totalAmount, createdAt });

export async function listForErp(db, access, { companyCode: code, status, top, skip }) {
  const rows = await db.select({ ...HEAD, companyCode: companyCode.code }).from(exportBatch).innerJoin(companyCode, eq(companyCode.id, exportBatch.companyCodeId))
    .where(and(access.filter('posting.read', exportBatch.companyCodeId), status ? eq(exportBatch.status, status) : undefined, code ? eq(companyCode.code, code) : undefined))
    .orderBy(asc(exportBatch.id)).limit(top).offset(skip);
  return { items: rows.map((row) => ({ ...outline(row), companyCode: row.companyCode })) };
}

export async function createForErp(db, access, { companyCode: code, postedUpTo }) {
  const [company] = await db.select({ id: companyCode.id }).from(companyCode).where(and(eq(companyCode.code, code), access.filter('posting.read', companyCode.id)));
  if (!company) throw notFound('Company code');
  return exportForErp(db, access, (await createExport(db, access, { companyCodeId: company.id, postedUpTo })).id);
}
