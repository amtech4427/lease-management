import { and, asc, eq, sql } from 'drizzle-orm';
import { accountDetermination, companyCode, glAccount, partnerCompany } from '../db/schema/index.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { addExtensions, extensionTable, MANAGE, manages } from '../masterdata/extension.js';
import { getRecord, idColumn, inTransaction, mayOpen, removeIn, resource } from '../masterdata/engine.js';
import { recordChange } from './changeLog.js';

/* Extends records of the client to company codes and withdraws them. Only client administrators do that. */

const MOST = 2000;

function extendable(access, name, { change = true } = {}) {
  // Whether someone may do this at all comes first, so that the answer does not depend on the kind of record.
  if (change && !access.canAll(MANAGE)) throw forbidden();
  const def = resource(name);
  if (!mayOpen(def, access)) throw forbidden();
  if (!def.extension) throw notFound('This page');
  return def;
}
const isOwn = (def, id) => { const table = extensionTable(def); return eq(def.extension === 'partner' ? table.partnerId : table[def.extension], id); };
const isAlways = async (db, def, id) => Boolean(def.alwaysExtended) && (await db.select({ id: idColumn(def) }).from(def.table).where(and(eq(idColumn(def), id), def.alwaysExtended))).length > 0;

/** The company codes a record is extended to, as far as the user may see them. */
export async function getExtensions(db, access, name, id) {
  const def = extendable(access, name, { change: false });
  await getRecord(db, access, name, id);
  const table = extensionTable(def);
  const items = await db.select({ companyCodeId: companyCode.id, code: companyCode.code, name: companyCode.name, extendedOn: sql`${table.createdAt}::date`.mapWith(String) }).from(table)
    .innerJoin(companyCode, eq(companyCode.id, table.companyCodeId))
    .where(and(isOwn(def, id), sql`(${access.filter(def.read, companyCode.id)} or ${access.canAll(MANAGE)})`)).orderBy(asc(companyCode.code));
  return { items, isAlways: await isAlways(db, def, id), canExtend: access.canAll(MANAGE) };
}

const logExtension = (tx, access, def, id, companyCodeId, code, action) => recordChange(tx, {
  entityType: def.entity, entityId: id, companyCodeId, action, changes: { companyCodeId: action === 'extended' ? { from: null, to: code } : { from: code, to: null } },
  userId: access.user.id, apiClientId: access.user.apiClientId,
});

/** Inside a transaction. `companyCodeIds` have been checked. */
export async function extendIn(tx, access, def, ids, companyCodeIds) {
  const added = await addExtensions(tx, def, ids, companyCodeIds);
  const codes = new Map((added.length ? await tx.select({ id: companyCode.id, code: companyCode.code }).from(companyCode) : []).map((c) => [c.id, c.code]));
  for (const { id, companyCodeId } of added) await logExtension(tx, access, def, id, companyCodeId, codes.get(companyCodeId), 'extended');
  return added.length;
}

/** Extends several records, or all accounts of a chart, to several company codes. What is extended already stays as it is. */
export async function extendRecords(db, access, name, { ids = [], chartOfAccountsId, companyCodeIds }) {
  const def = extendable(access, name);
  if (chartOfAccountsId && name !== 'gl-accounts') throw invalid('Only GL accounts belong to a chart of accounts.');
  const added = await inTransaction(db, name, async (tx) => {
    const own = chartOfAccountsId ? (await tx.select({ id: glAccount.id }).from(glAccount).where(eq(glAccount.chartOfAccountsId, chartOfAccountsId))).map((a) => a.id) : [...new Set(ids)];
    if (!chartOfAccountsId && own.length > MOST) throw invalid(`Extend at most ${MOST} entries at a time.`);
    if (!own.length) throw invalid(chartOfAccountsId ? 'This chart of accounts has no accounts yet.' : 'Choose at least one entry.');
    const list = sql.join(own.map((id) => sql`${id}`), sql`, `);
    const found = await tx.select({ id: idColumn(def) }).from(def.table).where(and(sql`${idColumn(def)} in (${list})`, manages(access, def.scope)));
    if (found.length < own.length) throw notFound(def.title);
    const companies = await tx.select({ id: companyCode.id, chart: companyCode.chartOfAccountsId, code: companyCode.code }).from(companyCode).where(sql`${companyCode.id} in (${sql.join(companyCodeIds.map((id) => sql`${id}`), sql`, `)})`);
    if (companies.length < new Set(companyCodeIds).size) throw notFound('Company code');
    if (def.extension === 'glAccountId') {
      const charts = await tx.selectDistinct({ id: glAccount.chartOfAccountsId }).from(glAccount).where(sql`${glAccount.id} in (${list})`);
      const other = companies.filter((c) => charts.some(({ id }) => id !== c.chart)).map((c) => c.code);
      if (other.length) throw conflict('other_chart', `Company code ${other.join(', ')} uses another chart of accounts.`);
    }
    return extendIn(tx, access, def, own, companies.map((c) => c.id));
  });
  return { added };
}

export async function withdrawRecord(db, access, name, id, companyCodeId) {
  const def = extendable(access, name);
  await inTransaction(db, name, async (tx) => {
    // A role can be limited to some types.
    if (!(await tx.select({ id: idColumn(def) }).from(def.table).where(and(eq(idColumn(def), id), manages(access, def.scope)))).length) throw notFound(def.title);
    const table = extensionTable(def);
    const [row] = await tx.select({ id: table.id }).from(table).where(and(isOwn(def, id), eq(table.companyCodeId, companyCodeId))).for('update');
    if (!row) throw notFound('This extension');
    if (def.extension === 'partner') return removeIn(tx, access, 'partner-companies', row.id);
    if (await isAlways(tx, def, id)) throw conflict('always_extended', 'Every company code needs this entry, so it cannot be withdrawn.');
    if (def.extension === 'glAccountId') {
      const [assigned] = await tx.select({ id: accountDetermination.id }).from(accountDetermination).where(eq(accountDetermination.glAccountId, id)).limit(1);
      const [chosen] = await tx.select({ id: partnerCompany.id }).from(partnerCompany).where(and(eq(partnerCompany.receivableAccountId, id), eq(partnerCompany.companyCodeId, companyCodeId))).limit(1);
      if (assigned || chosen) throw conflict('in_use', assigned ? 'An account assignment uses this account, so journals could no longer be posted.' : 'A partner of this company code uses this account.');
    }
    await tx.delete(table).where(eq(table.id, row.id));
    const [{ code }] = await tx.select({ code: companyCode.code }).from(companyCode).where(eq(companyCode.id, companyCodeId));
    return logExtension(tx, access, def, id, companyCodeId, code, 'withdrawn');
  });
}
