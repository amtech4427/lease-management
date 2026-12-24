import { and, asc, eq, gte, or, sql } from 'drizzle-orm';
import { AppError, conflict, forbidden, invalid, notFound } from '../errors.js';
import { businessPartner, companyCode, glAccount } from '../db/schema/index.js';
import { column, createIn, explain, idColumn, nested, updateIn, visible, withinConditions } from '../masterdata/engine.js';
import { extendedWhere, MANAGE, manages } from '../masterdata/extension.js';
import { RESOURCES } from '../masterdata/resources.js';
import { extendIn } from './extension.js';

/*
 * Master data for programs. The rules are those of the screens, but records are named by their codes, never by our internal
 * numbers: a cost center is {"companyCode": "1000", "code": "CC-01"}. Sending a record again changes it, and never adds it twice.
 */

export const ERP_RESOURCES = [
  'company-codes', 'charts-of-accounts', 'gl-accounts', 'profit-centers', 'cost-centers', 'payment-terms', 'tax-codes',
  'partners', 'partner-addresses', 'partner-tax-numbers', 'partner-companies',
];
/** Company codes come with settings only people should make. */
export const WRITABLE = ERP_RESOURCES.filter((name) => name !== 'company-codes');

const isCode = (field) => field.type === 'ref' && !field.textKey;
export const erpName = (name, field) => (isCode(field) ? name.replace(/Id$/, '') : name);

function definition(name) {
  if (!ERP_RESOURCES.includes(name)) throw notFound('This list');
  return RESOURCES[name];
}

/** SQL for a field as programs see it. */
const value = (def, name) => {
  const field = def.fields[name];
  if (!isCode(field)) return sql`${column(def, name)}`;
  const target = RESOURCES[field.to];
  return sql`(select ${target.table.code} from ${target.table} where ${idColumn(target)} = ${column(def, name)})`;
};

/** Company codes this program reaches with a kind of record. Those of all are for client administrators. */
const reached = (def, access) => sql`(${access.canAll(MANAGE)} or ${access.filter(def.create ?? def.read, companyCode.id)})`;
const extendedCodes = (def, access) => sql`(select coalesce(json_agg(${companyCode.code} order by ${companyCode.code}), '[]') from ${companyCode} where (${access.canAll(MANAGE)} or ${access.filter(def.read, companyCode.id)})
  and ${extendedWhere(def, idColumn(def), (company) => sql`${company} = ${companyCode.id}`)})`;

export async function listForErp(db, access, name, { changedSince, top, skip }) {
  const def = definition(name);
  if (!access.canAnywhere(def.read)) throw forbidden();
  const since = changedSince ? new Date(changedSince) : null;
  if (since && Number.isNaN(since.getTime())) throw invalid('Some fields need correcting.', { changedSince: 'Enter a date and time such as 2026-01-31T08:00:00Z.' });
  const where = and(visible(def, access), since ? or(gte(def.table.updatedAt, since), def.extension && extendedWhere(def, idColumn(def), (company, table) => and(gte(table.createdAt, since), or(manages(access, def.scope), access.within(def.read, { ...def.scope, company_code: company }))))) : undefined);
  const [items, [{ total }]] = await Promise.all([
    db.select({
      ...Object.fromEntries(Object.entries(def.fields).filter(([, f]) => !f.onlyNew).map(([field, f]) => [erpName(field, f), nested(value(def, field))])),
      ...(def.extension ? { companyCodes: nested(extendedCodes(def, access)) } : {}), updatedAt: def.table.updatedAt,
    }).from(def.table).where(where).orderBy(asc(idColumn(def))).limit(top).offset(skip),
    db.select({ total: sql`count(*)::int` }).from(def.table).where(where),
  ]);
  return { items, total };
}

/**
 * Turns codes into the records they name, and finds the record that has the key. The key is read first, then the other fields in the order of the
 * definition, because some depend on earlier ones. What the record has already stays valid, so that sending it again is safe.
 */
async function readItem(tx, access, def, item) {
  const values = {};
  const errors = {};
  const known = new Map(Object.entries(def.fields).filter(([, field]) => !field.onlyNew).map(([name, field]) => [erpName(name, field), name]));
  // Reading gives the time of the last change. It may come back, and is not saved.
  for (const name of Object.keys(item)) if (!known.has(name) && name !== 'updatedAt') errors[name] = 'This field does not exist.';
  const references = Object.fromEntries([...known.values()].filter((name) => def.fields[name].type === 'ref').map((name) => [name, column(def, name)]));
  let existing;
  let isFound = false;
  const find = async () => {
    isFound = true;
    if (def.key.some((key) => (values[key] ?? null) === null)) return;
    const own = (key) => (def.fields[key].type === 'enum' ? String(values[key]).toLowerCase() : values[key]);
    [existing] = await tx.select({ ...references, recordId: idColumn(def) }).from(def.table).where(and(visible(def, access), ...def.key.map((key) => eq(column(def, key), own(key)))));
  };
  const isKey = ([, name]) => def.key.includes(name);
  for (const [sent, name] of [...[...known].filter(isKey), ...[...known].filter((entry) => !isKey(entry))]) {
    if (!isFound && !def.key.includes(name)) await find();
    if (item[sent] === undefined) continue;
    const field = def.fields[name];
    const blank = item[sent] === null || item[sent] === '';
    if (!isCode(field)) values[name] = !blank && ['code', 'ref'].includes(field.type) ? String(item[sent]).trim().toUpperCase() : blank ? null : item[sent];
    else if (blank) values[name] = null;
    else {
      const target = RESOURCES[field.to];
      const [row] = await tx.select({ id: idColumn(target) }).from(target.table)
        .where(and(eq(target.table.code, String(item[sent]).trim().toUpperCase()), existing?.[name] ? or(visible(target, access), eq(idColumn(target), existing[name])) : visible(target, access), ...(await withinConditions(tx, field, values))));
      if (row) values[name] = row.id;
      else errors[sent] = 'No matching entry was found.';
    }
  }
  for (const key of def.key) if ((values[key] ?? null) === null) errors[erpName(key, def.fields[key])] ??= 'This field is required.';
  if (Object.keys(errors).length) throw invalid('Some fields need correcting.', errors);
  if (!isFound) await find();
  return { values, existing };
}

/** The company codes to extend a record to, as named in the item. */
async function readCompanies(tx, access, def, codes, chartId) {
  if (codes === undefined || codes === null) return [];
  const wrong = () => invalid('Some fields need correcting.', { companyCodes: 'Send a list of company codes that this access covers.' });
  if (!def.extension || !Array.isArray(codes) || codes.length > 500 || codes.some((code) => typeof code !== 'string')) throw wrong();
  const wanted = new Set(codes.map((code) => code.trim().toUpperCase()));
  const found = await tx.select({ id: companyCode.id, code: companyCode.code, chart: companyCode.chartOfAccountsId }).from(companyCode).where(reached(def, access));
  const own = found.filter((c) => wanted.has(c.code) && (def.extension !== 'glAccountId' || c.chart === chartId));
  if (own.length < wanted.size) throw wrong();
  return own.map((c) => c.id);
}

async function saveItem(tx, access, name, def, { companyCodes, ...item }) {
  const { values, existing } = await readItem(tx, access, def, item);
  const chartId = name !== 'gl-accounts' ? undefined : values.chartOfAccountsId ?? (await tx.select({ id: glAccount.chartOfAccountsId }).from(glAccount).where(eq(glAccount.id, existing?.recordId ?? 0)))[0]?.id;
  let companies = await readCompanies(tx, access, def, def.extension ? companyCodes : companyCodes && [], chartId);
  if (!existing) {
    if (name === 'partners' && (await tx.select({ id: businessPartner.id }).from(businessPartner).where(eq(businessPartner.code, values.code))).length)
      throw conflict('exists_elsewhere', 'This code belongs to a partner of another company code.');
    // Its administrator has set whether new records of this program are extended wherever it reaches.
    if (def.extension && !companies.length && access.user.extendsNew) companies = (await tx.select({ id: companyCode.id }).from(companyCode).where(and(reached(def, access), eq(companyCode.isBlocked, false))).orderBy(asc(companyCode.code))).map((c) => c.id);
    const id = await createIn(tx, access, name, name === 'partners' && companies.length ? { ...values, extendTo: companies[0] } : values);
    if (def.extension) await extendIn(tx, access, def, [id], companies);
    return 'created';
  }
  const changes = Object.fromEntries(Object.entries(values).filter(([key]) => !def.key.includes(key)));
  const isChanged = await updateIn(tx, access, name, existing.recordId, changes, { skipSame: true });
  const added = companies.length ? await extendIn(tx, access, def, [existing.recordId], companies) : 0;
  return isChanged || added ? 'changed' : 'unchanged';
}

/** Saves each record on its own, so one mistake does not hold up the rest. The results are in the order of the records. */
export async function saveFromErp(db, access, name, items) {
  const def = definition(name);
  if (!WRITABLE.includes(name) || !access.canAnywhere(def.write)) throw forbidden();
  const results = [];
  for (const item of items) {
    try {
      results.push({ result: await db.transaction((tx) => saveItem(tx, access, name, def, item)) });
    } catch (error) {
      const known = error instanceof AppError ? error : explain(def, error);
      if (!(known instanceof AppError)) throw error;
      const fields = known.fields && Object.fromEntries(Object.entries(known.fields).map(([field, message]) => [field === 'extendTo' ? 'companyCodes' : def.fields[field] ? erpName(field, def.fields[field]) : field, message]));
      results.push({ result: 'error', code: known.code, message: known.message, ...(fields ? { fields } : {}) });
    }
  }
  return { results };
}
