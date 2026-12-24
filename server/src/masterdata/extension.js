import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { chartOfAccounts, companyCode, glAccount, masterExtension, partnerCompany } from '../db/schema/index.js';

/*
 * Records of the client and the company codes they are extended to, as conditions for queries.
 * `extension` in resources.js is the column of master_extension, or 'partner': partners are extended by their row in partner_company.
 * Changing extensions is in services/extension.js.
 */

export const MANAGE = 'client.manage';
/** Stands for "no company code" in Access.within(): only grants for all of them match. */
const EVERY = sql`null::bigint`;

export const extensionTable = (def) => (def.extension === 'partner' ? partnerCompany : masterExtension);
const ownColumn = (def) => (def.extension === 'partner' ? partnerCompany.partnerId : masterExtension[def.extension]);

/** Client administrators see and keep all records of the client, unless their role is limited to some types. */
export const manages = (access, scope = {}) => access.within(MANAGE, { ...scope, company_code: EVERY });

/** SQL: this record is extended to a company code for which `test` holds. */
export function extendedWhere(def, id, test) {
  const table = extensionTable(def);
  return sql`exists (select 1 from ${table} where ${ownColumn(def)} = ${id} and ${test(table.companyCodeId, table)})`;
}

/** SQL: this record can be chosen in one company code. A partner can be blocked there. */
export const extendedTo = (def, id, companyCodeId, { includeBlocked = false } = {}) => extendedWhere(def, id,
  (company) => and(eq(company, companyCodeId), def.extension === 'partner' && !includeBlocked ? eq(partnerCompany.isBlocked, false) : undefined));

/** What people see of the client's records: those extended to a company code where they may read this kind. */
export const visibleRecord = (def, id, access) => sql`(${manages(access, def.scope)} or ${extendedWhere(def, id, (company) => access.within(def.read, { ...def.scope, company_code: company }))})`;

/** A chart of accounts is seen where a company code uses it. */
export const visibleChart = (def, access) => sql`(${manages(access)} or exists (select 1 from ${companyCode} where ${companyCode.chartOfAccountsId} = ${chartOfAccounts.id} and ${access.filter(def.read, companyCode.id)}))`;

/** What belongs to all company codes of a partner is changed only by someone who may do so in each of them. */
export const coversPartner = (id, access, permission) => sql`(${manages(access)} or (exists (select 1 from ${partnerCompany} where ${partnerCompany.partnerId} = ${id})
  and not exists (select 1 from ${partnerCompany} where ${partnerCompany.partnerId} = ${id} and not ${access.filter(permission, partnerCompany.companyCodeId)})))`;

/** Holds the extension until the transaction ends, so that it cannot be withdrawn in between. */
export const holdExtension = (tx, def, id, companyCodeId) => tx.select({ id: extensionTable(def).id }).from(extensionTable(def))
  .where(and(eq(ownColumn(def), id), eq(extensionTable(def).companyCodeId, companyCodeId))).for('share');

/** Adds the missing extensions of some records. GL accounts go only where their chart is used. Returns what was added. */
export async function addExtensions(tx, def, ids, companyCodeIds) {
  if (!ids.length || !companyCodeIds.length) return [];
  const list = (values) => sql.join(values.map((v) => sql`${v}`), sql`, `);
  const table = extensionTable(def);
  const names = getTableColumns(table);
  const column = ownColumn(def);
  const key = Object.keys(names).find((name) => names[name] === column);
  const fits = def.extension === 'glAccountId' ? sql` and exists (select 1 from ${glAccount} where ${glAccount.id} = r.id and ${glAccount.chartOfAccountsId} = ${companyCode.chartOfAccountsId})` : sql``;
  const { rows } = await tx.execute(sql`select r.id::int8 as id, ${companyCode.id} as company from unnest(array[${list(ids)}]::bigint[]) as r(id), ${companyCode} where ${companyCode.id} in (${list(companyCodeIds)})${fits}`);
  if (!rows.length) return [];
  const added = [];
  for (let at = 0; at < rows.length; at += 1000) {
    added.push(...await tx.insert(table).values(rows.slice(at, at + 1000).map((r) => ({ [key]: Number(r.id), companyCodeId: Number(r.company) }))).onConflictDoNothing()
      .returning({ id: column, companyCodeId: table.companyCodeId }));
  }
  return added;
}

const idsWhere = async (tx, def, where) => (await tx.select({ id: def.table.id }).from(def.table).where(where)).map((r) => r.id);
const kindsOf = (resources) => Object.values(resources).filter((def) => def.extension && def.extension !== 'partner');

/** What a new company code starts with: `all` records, the same as another one (`copy`), or `none`. Some records are always extended. */
export async function startExtensions(tx, resources, companyCodeId, start, copyFromId) {
  for (const def of kindsOf(resources)) {
    const from = start === 'copy' ? extendedTo(def, def.table.id, copyFromId) : start === 'all' ? sql`true` : sql`false`;
    await addExtensions(tx, def, await idsWhere(tx, def, def.alwaysExtended ? sql`(${from} or ${def.alwaysExtended})` : from), [companyCodeId]);
  }
}

/** Extends the records that every company code needs, for example after another measurement became the leasable one. */
export async function extendAlways(tx, def) {
  const companies = (await tx.select({ id: companyCode.id }).from(companyCode)).map((c) => c.id);
  await addExtensions(tx, def, await idsWhere(tx, def, def.alwaysExtended), companies);
}

/** Accounts of a chart the company code no longer uses mean nothing there. */
export const dropOtherCharts = (tx, companyCodeId, chartId) => tx.delete(masterExtension).where(and(
  eq(masterExtension.companyCodeId, companyCodeId),
  sql`${masterExtension.glAccountId} in (select ${glAccount.id} from ${glAccount} where ${glAccount.chartOfAccountsId} is distinct from ${chartId})`,
));
