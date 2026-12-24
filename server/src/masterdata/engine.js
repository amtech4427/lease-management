import { and, asc, desc, eq, getTableColumns, ilike, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { pgError } from '../db/client.js';
import { apiClient, appUser, changeLog } from '../db/schema/index.js';
import { AppError, conflict, forbidden, invalid, notFound } from '../errors.js';
import { companiesOf, inCompanies } from '../auth/companies.js';
import { guarded, hiddenAreas, hideHistory } from '../auth/amounts.js';
import { difference, recordChange } from '../services/changeLog.js';
import { nextNumber } from '../services/numberRange.js';
import { extendedTo, extendedWhere, holdExtension, MANAGE, manages, visibleRecord } from './extension.js';
import { RESOURCES } from './resources.js';
import { readValues, throwIfAny } from './values.js';

/*
 * One implementation of list, read, create, change and remove for all master data.
 * What differs between record types is described in resources.js.
 */

const MAX_OPTIONS = 2000;
const LOOKUP_PAGE = 50;
const likeText = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
// Drizzle drops table names from top-level columns of a one-table query; nesting keeps them.
export const nested = (expression) => sql`${expression}`;

export function resource(name) {
  const def = Object.hasOwn(RESOURCES, name) ? RESOURCES[name] : null;
  if (!def) throw notFound('This page');
  return def;
}

export const idColumn = (def) => def.idColumn ?? def.table.id;
export const column = (def, name) => def.fields[name]?.expr ?? def.computed?.[name]?.expr ?? def.table[name];

/** The areas of amounts in a list: `amount` of its calculated values. See auth/amounts.js. */
const amountAreas = (def) => [...new Set(Object.values(def.computed ?? {}).map((f) => f.amount).filter(Boolean))];
/** A calculated value, or nothing where it is an amount the user may not see. */
export const computedValue = (def, name, access) => {
  const { expr, amount } = def.computed[name];
  return amount ? guarded(access, `${amount}.read`, def.scope, expr) : expr;
};

/** What a reference shows: "CODE – Name", or the name alone for things people know by name. */
const refText = (def, name) => {
  const target = RESOURCES[def.fields[name].to];
  return sql`(select ${target.text} from ${target.table} where ${idColumn(target)} = ${column(def, name)})`;
};

function selection(def, access) {
  const out = { id: idColumn(def) };
  for (const [name, field] of Object.entries(def.fields)) {
    if (field.type === 'password' || field.onlyNew) continue;
    out[name] = field.expr ? nested(field.expr) : def.table[name];
    if (field.type === 'ref') out[`${name}Text`] = nested(refText(def, name));
  }
  for (const name of Object.keys(def.computed ?? {})) out[name] = nested(computedValue(def, name, access));
  // The ids of links that are not fields of the record.
  for (const { key, expr } of Object.values(def.links ?? {}).flat()) if (expr) out[key] = nested(expr).mapWith((value) => (value === null ? null : Number(value)));
  for (const area of amountAreas(def)) out[`shows_${area}`] = nested(access.within(`${area}.read`, def.scope));
  if (def.table.version) out.version = def.table.version;
  if (def.company) out.scopeCompanyId = nested(def.company).mapWith(Number);
  if (def.covers) {
    out.isCovered = nested(def.covers(access, def.write));
    if (def.remove) out.isRemovable = nested(def.covers(access, def.remove));
  } else if (def.scope) out.isCovered = nested(def.write === MANAGE ? manages(access, def.scope) : def.write ? access.within(def.write, def.scope) : sql`false`);
  if (def.editable) out.isEditable = nested(def.editable);
  return out;
}

// ---- Access -------------------------------------------------------------------------------

/** Whether the user may open the pages of this list. Some lists are only used by others: company codes are named everywhere, but kept by administrators. */
export const mayOpen = (def, access) => (def.opensTo ? def.opensTo(access) : def.needsAll ? access.canAll(def.read) : access.canAnywhere(def.opens ?? def.read));

export const visible = (def, access) => {
  if (def.visible) return mayOpen(def, access) ? def.visible(access) : sql`false`;
  if (def.extension) return access.canAnywhere(def.read) ? visibleRecord(def, def.table.id, access) : sql`false`;
  if (def.follows) return partOfVisible(def, access);
  if (def.scope) return access.within(def.read, def.scope);
  if (def.company) return access.filter(def.read, def.company);
  if (def.needsAll) return access.canAll(def.read) ? sql`true` : sql`false`;
  return access.canAnywhere(def.read) ? sql`true` : sql`false`;
};

/** Parts such as the addresses of a partner are seen where the record they belong to is. */
const partOfVisible = (def, access) => {
  const owner = RESOURCES[def.fields[def.parent].to];
  return sql`exists (select 1 from ${owner.table} where ${idColumn(owner)} = ${column(def, def.parent)} and ${visible(owner, access)})`;
};

/**
 * Records of one company code need the permission there. Shared records affect every company code,
 * so changing them needs the permission everywhere. With `covers`, SQL decides that for each record.
 */
export function canWrite(def, access, companyCodeId, permission = def.write) {
  if (!permission) return false;
  if (permission === MANAGE) return access.canAll(MANAGE) && access.canAnywhere(def.read);
  // Client administrators change every partner, but creating and deleting are activities of their own.
  if (def.covers) return access.canAnywhere(permission) || (permission === def.write && access.canAll(MANAGE));
  if (def.company && companyCodeId !== undefined && companyCodeId !== null) return access.can(permission, companyCodeId);
  return access.canAll(permission);
}

const mayCreate = (def, access, companyCodeId) => (def.mayCreate ? def.mayCreate(access, companyCodeId) : canWrite(def, access, companyCodeId, def.create));

/** True when the user could create this kind of record somewhere. */
export function canCreateSomewhere(def, access) {
  if (def.managedBy) return !def.madeElsewhere && access.canAnywhere(def.managedBy);
  if (def.opensTo) return def.opensTo(access);
  if (def.mayCreate) return def.mayCreate(access);
  if (def.write && def.object && !access.canAdd(def.write, def.object)) return false;
  return Boolean(def.write) && (def.company && !def.createNeedsAll ? access.canAnywhere(def.write) : canWrite(def, access, undefined, def.create));
}

/** True when the user could change some of these records. */
const canWriteSomewhere = (def, access) => Boolean(def.write) && !def.managedBy && (def.company && def.write !== MANAGE ? access.canAnywhere(def.write) : canWrite(def, access));
export const canUpload = (def, access) => Boolean(def.upload) && (canCreateSomewhere(def, access) || canWriteSomewhere(def, access));

// ---- Reading ------------------------------------------------------------------------------

export function sortColumn(def, name, access) {
  if (def.computed?.[name]) return computedValue(def, name, access);
  if (!def.fields[name] || def.fields[name].type === 'password') throw invalid('The list cannot be sorted by this field.');
  return def.fields[name].type === 'ref' ? refText(def, name) : column(def, name);
}

export function conditions(def, access, query) {
  const where = [visible(def, access)];
  for (const [name, value] of Object.entries(query)) {
    if (value === '' || value === undefined) continue;
    if (name === 'search') {
      where.push(or(...def.search.map((field) => ilike(def.computed?.[field] ? computedValue(def, field, access) : column(def, field), likeText(value)))));
    } else if (name === 'status') {
      if (def.fields.isBlocked) where.push(eq(column(def, 'isBlocked'), value === 'blocked'));
    } else if (name === 'companyCodeIds' || (name === 'companyCodeId' && !def.fields.companyCodeId)) {
      const wanted = name === 'companyCodeIds' ? companiesOf(value) : [readId(value)];
      where.push(belongsTo(def, access, wanted));
    } else if (name === 'notExtended') {
      if (def.extension) where.push(sql`not ${extendedWhere(def, def.table.id, () => sql`true`)}`);
    } else {
      const field = def.fields[name] ?? (def.filters?.includes(name) ? def.computed?.[name] : undefined);
      if (!field || field.type === 'password' || field.amount) throw invalid('The list cannot be filtered by this field.');
      if (field.type === 'text' || field.type === 'code' || field.type === 'email') where.push(ilike(column(def, name), likeText(value)));
      else {
        const errors = {};
        const read = readValues({ [name]: field }, { [name]: value }, { creating: false, errors });
        throwIfAny(errors);
        where.push(eq(column(def, name), read[name]));
      }
    }
  }
  return and(...where);
}

/** @param {import('drizzle-orm').SQL} [more] a further condition of the caller, never from a request */
export async function listRecords(db, access, name, { sort, descending = false, top = 50, skip = 0, ...query }, more) {
  const def = resource(name);
  if (!mayOpen(def, access)) throw forbidden();
  const where = and(conditions(def, access, query), more);
  const order = [(descending ? desc : asc)(sortColumn(def, sort || def.sort, access))];
  if (!sort) for (const next of def.thenSort ?? []) order.push(asc(sortColumn(def, next, access)));
  const [items, [{ total }]] = await Promise.all([
    db.select(selection(def, access)).from(def.table).where(where).orderBy(...order, asc(idColumn(def))).limit(top).offset(skip),
    db.select({ total: sql`count(*)::int` }).from(def.table).where(where),
  ]);
  return { items: items.map((row) => finish(def, access, row)), total };
}

function finish(def, access, { scopeCompanyId, isCovered = true, isEditable = true, isRemovable = true, ...row }) {
  const areas = amountAreas(def);
  const hidden = areas.filter((area) => !row[`shows_${area}`]);
  for (const area of areas) delete row[`shows_${area}`];
  const canEdit = !def.hidden && isEditable && isCovered && canWrite(def, access, scopeCompanyId);
  return {
    ...row, ...def.redact?.(row, (permission) => access.canAllIn(permission, scopeCompanyId)), ...(areas.length ? { hidden } : {}), canEdit,
    canDelete: Boolean(def.removable) && (def.remove ? isRemovable && canWrite(def, access, scopeCompanyId, def.remove) : canEdit),
  };
}

/** Finds a record the user may see. Others look the same as ones that do not exist. */
async function findVisible(db, def, access, id, lock = false) {
  let query = db.select(selection(def, access)).from(def.table).where(and(eq(idColumn(def), id), mayOpen(def, access) ? visible(def, access) : sql`false`));
  if (lock) query = query.for('update');
  const [row] = await query;
  if (!row) throw notFound(def.title);
  return row;
}

export async function getRecord(db, access, name, id) {
  const def = resource(name);
  return finish(def, access, await findVisible(db, def, access, id));
}

/** Changes to the record and its parts, except parts of company codes the user cannot see. */
export async function getChanges(db, access, name, id) {
  const def = resource(name);
  await findVisible(db, def, access, id);
  // A part may need its own permission, as approval steps do.
  const parts = Object.values(RESOURCES).filter((part) => part.parent && part.read !== def.read)
    .map((part) => or(ne(changeLog.entityType, part.entity), and(isNotNull(changeLog.companyCodeId), access.filter(part.read, changeLog.companyCodeId)), access.canAll(part.read) ? sql`true` : sql`false`));
  // Someone limited to some spaces sees the building, but only the history of those spaces.
  // What limits the building itself has been checked already, so parts deleted since then still show.
  const finer = (scope) => Object.fromEntries(Object.entries(scope).filter(([object]) => !def.scope?.[object]));
  for (const part of Object.values(RESOURCES).filter((p) => p.parent && p.scope && access.isLimited(p.read, finer(p.scope))))
    parts.push(or(ne(changeLog.entityType, part.entity), sql`${changeLog.entityId} in (select ${idColumn(part)} from ${part.table} where ${visible(part, access)})`));
  // Asking rents need an activity of their own, which may not cover this record. Deleted ones are asked for through the record too.
  if (def.scope) for (const part of Object.values(RESOURCES).filter((p) => p.parent && p.scope && p.read !== def.read))
    if (!(await access.holds(db, part.read, def.scope, def.table, id))) parts.push(ne(changeLog.entityType, part.entity));
  // Accounts belong to a chart, but show only where they are extended to.
  for (const part of Object.values(RESOURCES).filter((p) => p.parent && p.extension))
    parts.push(or(ne(changeLog.entityType, part.entity), sql`${changeLog.entityId} in (select ${idColumn(part)} from ${part.table} where ${visible(part, access)})`));
  const entries = await db
    .select({
      id: changeLog.id,
      entityType: changeLog.entityType,
      entityId: changeLog.entityId,
      action: changeLog.action,
      changes: changeLog.changes,
      changedAt: changeLog.changedAt,
      changedBy: sql`coalesce(${appUser.displayName}, ${apiClient.name})`,
    })
    .from(changeLog)
    .leftJoin(appUser, eq(appUser.id, changeLog.userId))
    .leftJoin(apiClient, eq(apiClient.id, changeLog.apiClientId))
    .where(and(
      or(
        and(eq(changeLog.entityType, def.entity), eq(changeLog.entityId, id)),
        and(eq(changeLog.parentType, def.entity), eq(changeLog.parentId, id)),
      ),
      or(isNull(changeLog.companyCodeId), access.filter(def.read, changeLog.companyCodeId)),
      or(eq(changeLog.entityType, def.entity), and(...parts)),
    ))
    .orderBy(desc(changeLog.changedAt), desc(changeLog.id))
    .limit(200);
  return amountAreas(def).includes('rent') ? hideHistory(entries, await hiddenAreas(db, access, def.scope, def.table, id)) : entries;
}

// ---- References ---------------------------------------------------------------------------

/** Conditions a reference must meet given the other values, such as "same company code". */
export async function withinConditions(db, field, values) {
  const target = RESOURCES[field.to];
  const out = [];
  for (const [name, rule] of Object.entries(field.within ?? {})) {
    let wanted;
    if (typeof rule === 'string') wanted = values[rule];
    else if ('value' in rule) wanted = rule.value;
    else {
      const via = RESOURCES[rule.of];
      const from = values[rule.field];
      const [row] = from ? await db.select({ value: via.table[rule.take] }).from(via.table).where(eq(idColumn(via), from)) : [];
      wanted = row?.value;
    }
    out.push(wanted === undefined || wanted === null ? sql`false` : eq(column(target, name), wanted));
  }
  return out;
}

/**
 * Entries that may be chosen for a reference field, given what is already entered.
 * Lists that grow long (`lookup` in resources.js) come in pages, with a search and more columns; `id` finds the one entry already chosen.
 */
export async function listOptions(db, access, name, fieldName, { includeBlocked, search, skip = 0, id, companyCodeIds, ...values }) {
  const def = resource(name);
  if (!mayOpen(def, access)) throw forbidden();
  const field = [def.fields, def.choices ?? {}].find((fields) => Object.hasOwn(fields, fieldName))?.[fieldName];
  if (field?.type !== 'ref') throw notFound('This list');
  // Numbers in the address may be anything.
  for (const [other, value] of Object.entries(values)) if (value && def.fields[other]?.type === 'ref' && idColumn(RESOURCES[def.fields[other].to]).dataType === 'number') readId(value);
  const target = RESOURCES[field.to];
  const where = [await choosable(db, def, field, access, values, { includeBlocked: includeBlocked === 'true' }), ...(await withinConditions(db, field, values))];
  if (companyCodeIds !== undefined) where.push(belongsTo(target, access, companiesOf(companyCodeIds)));
  if (target.fields.isBlocked && includeBlocked !== 'true' && !id) where.push(eq(column(target, 'isBlocked'), false));
  // Offer only company codes where the user can actually save this record.
  const needed = field.needs ?? def.write ?? (includeBlocked === 'true' ? null : def.managedBy);
  if (field.to === 'company-codes' && needed && (def.company || field.needs)) where.push(access.filter(needed, idColumn(target)));
  if (target.lookup) {
    if (id) where.push(eq(idColumn(target), readId(id)));
    if (search?.trim()) where.push(or(...target.search.map((column_) => ilike(column(target, column_), likeText(search.trim())))));
    const [items, [{ total }]] = await Promise.all([
      db.select({ key: idColumn(target), text: nested(target.text), ...Object.fromEntries(target.lookup.map((column_) => [column_, nested(column(target, column_))])) })
        .from(target.table).where(and(...where)).orderBy(asc(sortColumn(target, target.sort)), asc(idColumn(target))).limit(LOOKUP_PAGE).offset(readSkip(skip)),
      db.select({ total: sql`count(*)::int` }).from(target.table).where(and(...where)),
    ]);
    return { items, total };
  }
  const rows = await db
    .select({ key: idColumn(target), text: nested(target.text) })
    .from(target.table)
    .where(and(...where))
    .orderBy(asc(sortColumn(target, target.sort)))
    .limit(MAX_OPTIONS);
  return { items: rows };
}

/** Condition: the record belongs to one of these company codes, or is extended to one. Records that do neither always match. */
function belongsTo(def, access, wanted) {
  if (def.company) return inCompanies(def.company, wanted);
  if (!def.extension) return undefined;
  // Only where the user may look: the filter must not tell which other company codes have a record.
  return extendedWhere(def, def.table.id, (company) => inCompanies(company, wanted, or(manages(access, def.scope), access.within(def.read, { ...def.scope, company_code: company }))));
}

const wholeNumber = (value, most) => {
  if (!/^\d{1,15}$/.test(String(value)) || Number(value) > most) throw invalid('The list could not be read.');
  return Number(value);
};
const readId = (id) => wholeNumber(id, Number.MAX_SAFE_INTEGER);
const readSkip = (skip) => wholeNumber(skip, 1_000_000);

/** The company code of a record that is being entered: its own, or that of the building or space it belongs to. */
async function companyOf(db, def, values) {
  if (def.fields.companyCodeId) return values.companyCodeId ? Number(values.companyCodeId) : null;
  const parent = def.parent && RESOURCES[def.fields[def.parent].to];
  if (!parent?.company || !values[def.parent]) return null;
  const [row] = await db.select({ id: nested(parent.company).mapWith(Number) }).from(parent.table).where(eq(idColumn(parent), values[def.parent]));
  return row?.id ?? null;
}

/**
 * What may be chosen. Hidden lists such as countries, and roles, are open to whoever may see the record that uses them. Records of the client
 * must be extended to the company code of the record; whoever may change that record may choose them, also without the right to open their list.
 */
async function choosable(db, def, field, access, values, { includeBlocked = false } = {}) {
  const target = RESOURCES[field.to];
  if (target.hidden || target.isOpenChoice) return target.isOpenChoice === true || !target.isOpenChoice ? sql`true` : target.isOpenChoice;
  const company = target.extension && field !== def.fields[def.parent] && (await companyOf(db, def, values));
  if (!company) return visible(target, access);
  const permission = def.write ?? def.managedBy;
  const may = access.within(permission, { ...target.scope, company_code: sql`${company}::bigint` });
  return and(or(may, manages(access, target.scope)), extendedTo(target, idColumn(target), company, { includeBlocked }));
}

async function checkReferences(tx, def, access, values, before, errors) {
  for (const [name, field] of Object.entries(def.fields)) {
    const value = values[name];
    if (field.type !== 'ref' || value === undefined || value === null || value === before?.[name] || errors[name]) continue;
    const target = RESOURCES[field.to];
    const [row] = await tx
      .select({ blocked: target.fields.isBlocked ? nested(sql`${column(target, 'isBlocked')}`) : sql`false` })
      .from(target.table)
      .where(and(
        eq(idColumn(target), value),
        await choosable(tx, def, field, access, { ...before, ...values }),
        ...(await withinConditions(tx, field, { ...before, ...values })),
      ));
    if (!row) errors[name] = 'Choose an entry from the list.';
    else if (row.blocked) errors[name] = 'This entry is blocked for new use.';
    else if (target.extension && name !== def.parent) {
      const company = await companyOf(tx, def, { ...before, ...values });
      // Someone may have withdrawn it since it was read above.
      if (company && !(await holdExtension(tx, target, value, company)).length) errors[name] = 'Choose an entry from the list.';
    }
  }
}

// ---- Writing ------------------------------------------------------------------------------

/** Turns database rule violations into messages for the person saving. */
export function explain(def, error) {
  const cause = pgError(error);
  if (!cause) return error;
  if (cause.constraint === 'space_allocation_no_overlap' && !def.editable)
    return conflict('space_taken', 'Another offer or contract has just taken one of the spaces for these dates.');
  if (cause.code === '23P01')
    return conflict('period_overlap', 'These dates overlap another period.', { validFrom: 'These dates overlap another period.' });
  if (cause.code === '23505') {
    const field = def.uniqueErrors?.[cause.constraint] ?? def.key?.at(-1);
    return conflict('duplicate_code', 'An entry with the same key already exists.', field ? { [field]: 'Already used.' } : undefined);
  }
  if (cause.code === '23503') return conflict('in_use', 'This entry is used by other records.');
  if (cause.code === '40P01' || cause.code === '55P03') return conflict('busy', 'Someone else is saving related data. Try again.');
  return error;
}

/** Values as people read them, for the change history. Passwords never reach it. */
const forHistory = (def, row) =>
  Object.fromEntries(Object.entries(def.fields)
    .filter(([, field]) => field.type !== 'password' && !field.onlyNew)
    .map(([name, field]) => [name, row ? (field.type === 'ref' ? row[`${name}Text`] : row[name]) : null]));

async function log(tx, def, access, action, before, after) {
  const row = after ?? before;
  const names = Object.keys(def.fields).filter((name) => name !== def.parent && def.fields[name].type !== 'password' && !def.fields[name].onlyNew);
  const changes = difference(forHistory(def, before), forHistory(def, after), names);
  if (action === 'changed' && !Object.keys(changes).length) return;
  await recordChange(tx, {
    entityType: def.entity,
    entityId: row.id,
    parentType: def.parent ? RESOURCES[def.fields[def.parent].to].entity : null,
    parentId: def.parent ? row[def.parent] : null,
    companyCodeId: def.company ? row.scopeCompanyId : null,
    action,
    changes,
    userId: access.user.id,
    apiClientId: access.user.apiClientId,
  });
}

const reread = async (tx, def, access, id) => (await tx.select(selection(def, access)).from(def.table).where(eq(idColumn(def), id)))[0];
const toRow = (def, values) => (def.toRow ? def.toRow(values) : values);

/** The company code a new record will belong to, checked before anything else is revealed. */
async function companyOfNew(tx, def, access, values) {
  if (def.newIn) return def.newIn(tx, access, values);
  if (!def.company || def.createNeedsAll) return undefined;
  if (def.fields.companyCodeId) return values.companyCodeId;
  const parentField = def.fields[def.parent];
  const parent = values[def.parent] && (await findVisible(tx, RESOURCES[parentField.to], access, values[def.parent]).catch(() => null));
  if (!parent) throw invalid('Some fields need correcting.', { [def.parent]: 'Choose an entry from the list.' });
  return parent.scopeCompanyId;
}

/** Ends the open period before a new one starts, as people expect when they enter a new rate. */
async function endPreviousPeriod(tx, def, access, values) {
  const [open] = await tx
    .select({ id: def.table.id })
    .from(def.table)
    .where(and(...def.dated.map((name) => eq(def.table[name], values[name])), isNull(def.table.validTo), lt(def.table.validFrom, values.validFrom)))
    .for('update');
  if (!open) return;
  const before = await reread(tx, def, access, open.id);
  await tx
    .update(def.table)
    .set({ validTo: sql`${values.validFrom}::date - 1`, version: sql`${def.table.version} + 1`, updatedAt: sql`now()` })
    .where(eq(def.table.id, open.id));
  await log(tx, def, access, 'changed', before, await reread(tx, def, access, open.id));
}

export async function createIn(tx, access, name, input) {
  const def = resource(name);
  if (def.managedBy || !canCreateSomewhere(def, access)) throw forbidden();
  const errors = {};
  const values = readValues(def.fields, input, { creating: true, errors });
  if (def.fields.companyCodeId && def.company && errors.companyCodeId) throwIfAny(errors);
  const companyCodeId = await companyOfNew(tx, def, access, values);
  if (!mayCreate(def, access, companyCodeId)) throw forbidden();
  await def.defaults?.(tx, values, errors);
  await checkReferences(tx, def, access, values, null, errors);
  if (!Object.keys(errors).length) await def.check?.(tx, values, errors);
  throwIfAny(errors);

  for (const [field, { numbered }] of Object.entries(def.fields)) {
    if (!numbered || values[field]) continue;
    // Skips numbers someone already typed by hand.
    do {
      values[field] = await nextNumber(tx, (def.company && companyCodeId) ?? null, numbered);
    } while (await numberTaken(tx, def, field, values));
  }
  if (def.dated) await endPreviousPeriod(tx, def, access, values);
  const [{ id }] = await tx.insert(def.table).values(await toRow(def, stored(def, values))).returning({ id: idColumn(def) });
  const after = await reread(tx, def, access, id);
  // Someone who may only create partners cannot change them afterwards.
  if (!def.newIn) checkCovered(after);
  await log(tx, def, access, 'created', null, after);
  await def.afterSave?.(tx, { before: null, after, access, values });
  return id;
}

/** Without what is only asked for a new record and kept elsewhere. */
const stored = (def, values) => Object.fromEntries(Object.entries(values).filter(([name]) => !def.fields[name].onlyNew));

async function numberTaken(tx, def, field, values) {
  const where = def.key.map((name) => eq(def.table[name], values[name]));
  return (await tx.select({ id: def.table.id }).from(def.table).where(and(...where))).length > 0;
}

/** The record is only known as a whole once it is written, so this runs before the transaction ends. */
const checkCovered = ({ isCovered = true }) => { if (!isCovered) throw forbidden(); };

const checkEditable = (def, row) => {
  if (row.isEditable === false) throw conflict('not_editable', def.notEditable);
};

/** `skipSame` is for lists of records: one that is the same as before is no reason to refuse the others. */
export async function updateIn(tx, access, name, id, { version, ...input }, { skipSame = false } = {}) {
  const def = resource(name);
  const before = await findVisible(tx, def, access, id, true);
  if (skipSame) {
    const errors = {};
    const sent = readValues(def.fields, input, { creating: false, errors });
    if (!Object.keys(errors).length && Object.entries(sent).every(([field, value]) => value === before[field])) return false;
  }
  if (!canWrite(def, access, before.scopeCompanyId)) throw forbidden();
  if (before.isCovered === false) throw forbidden(def.covers ? def.notCovered : undefined);
  if (def.addOnly) throw conflict('add_only', 'Remove this entry and add a new one instead.');
  checkEditable(def, before);
  if (version !== undefined && before.version !== version)
    throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
  const errors = {};
  const values = readValues(Object.fromEntries(Object.entries(def.fields).filter(([, field]) => !field.onlyNew)), input, { creating: false, errors });
  for (const field of Object.keys(values)) {
    if (def.fields[field].createOnly && values[field] !== before[field]) errors[field] = 'This field cannot be changed after creation.';
    if (values[field] === before[field]) delete values[field];
  }
  // Dates are checked together with the one that was not sent.
  const { validFrom, validTo } = { ...before, ...values };
  if (validTo && validFrom && validTo < validFrom) errors.validTo = 'The end date cannot be before the start date.';
  await checkReferences(tx, def, access, values, before, errors);
  if (!Object.keys(errors).length) await def.check?.(tx, { ...before, ...values }, errors);
  throwIfAny(errors);
  if (!Object.keys(values).length) return false;
  await tx
    .update(def.table)
    .set({ ...(await toRow(def, values)), version: sql`${def.table.version} + 1`, updatedAt: sql`now()` })
    .where(eq(def.table.id, id));
  const after = await reread(tx, def, access, id);
  checkCovered(after);
  await log(tx, def, access, 'changed', before, after);
  await def.afterSave?.(tx, { before, after, access });
  return true;
}

export async function removeIn(tx, access, name, id) {
  const def = resource(name);
  const before = await findVisible(tx, def, access, id, true);
  const isCovered = def.remove && def.covers ? before.isRemovable : before.isCovered;
  if (!canWrite(def, access, before.scopeCompanyId, def.remove) || isCovered === false) throw forbidden();
  if (!def.removable) throw conflict('not_removable', 'This entry cannot be deleted. Block it instead.');
  checkEditable(def, before);
  await def.beforeRemove?.(tx, before);
  await tx.delete(def.table).where(eq(def.table.id, id));
  await log(tx, def, access, 'deleted', before, null);
  await def.afterSave?.(tx, { before, after: null, access });
}

/** Runs one change in a transaction and explains database errors. */
export async function inTransaction(db, name, work) {
  try {
    return await db.transaction(work);
  } catch (error) {
    throw error instanceof AppError ? error : explain(resource(name), error);
  }
}

/** `acceptWarnings` says that the person has seen what `confirm` of the definition warns about. */
export async function createRecord(db, access, name, { acceptWarnings, ...input }) {
  const id = await inTransaction(db, name, async (tx) => {
    const created = await createIn(tx, access, name, input);
    if (!acceptWarnings) await resource(name).confirm?.(tx, access, created);
    return created;
  });
  return getRecord(db, access, name, id);
}

export async function updateRecord(db, access, name, id, input) {
  if (!Number.isInteger(input.version)) throw invalid('Some fields need correcting.', { version: 'This field is required.' });
  await inTransaction(db, name, (tx) => updateIn(tx, access, name, id, input));
  return getRecord(db, access, name, id);
}

export const removeRecord = (db, access, name, id) => inTransaction(db, name, (tx) => removeIn(tx, access, name, id));

// ---- Description for the screens ----------------------------------------------------------

/** The field that decides in which company code a record of the client must be usable. */
const companyField = (def, field) => field.type === 'ref' && field !== def.fields[def.parent] && RESOURCES[field.to].extension && (def.fields.companyCodeId ? 'companyCodeId' : RESOURCES[def.fields[def.parent]?.to]?.company && def.parent);

/** Field and layout information the screens are built from, limited to what the user may open. */
export function describe(access, { erp = true, shared = false } = {}) {
  const out = {};
  // Without an ERP, whatever only matters to one stays off the screens. The same for shared installations.
  const isShown = (def, field) => (erp || !def.fields[field]?.erp) && (shared || !def.computed?.[field]?.shared);
  for (const [name, def] of Object.entries(RESOURCES)) {
    if (def.hidden || (def.erp && !erp) || !mayOpen(def, access)) continue;
    // Amounts the user sees nowhere have no column. A record says that they are not included.
    const shown = (names = []) => names.filter((field) => isShown(def, field));
    const listed = (names) => shown(names).filter((field) => !def.computed?.[field]?.amount || access.canAnywhere(`${def.computed[field].amount}.read`));
    out[name] = {
      group: def.group, area: def.area, icon: def.icon, page: Boolean(def.page), ownPage: def.ownPage, parent: def.parent, removable: Boolean(def.removable),
      addOnly: Boolean(def.addOnly), dated: Boolean(def.dated), documents: Boolean(def.documents), companyScoped: Boolean(def.company), entity: def.entity,
      canCreate: canCreateSomewhere(def, access),
      // Records of the client: whether they are extended to company codes, and whether this user may do that.
      extended: Boolean(def.extension), canExtend: Boolean(def.extension) && access.canAll(MANAGE),
      upload: canUpload(def, access),
      columns: listed(def.columns), filters: shown(def.filters), facts: shown(def.facts),
      sections: (def.sections ?? []).map((section) => ({ ...section, fields: shown(section.fields) })).filter((section) => section.fields.length),
      links: Object.fromEntries(Object.entries(def.links ?? {}).map(([key, targets]) => [key, targets.filter(({ to }) => mayOpen(RESOURCES[to], access)).map((target) => ({ to: target.to, key: target.key }))]).filter(([, targets]) => targets.length)),
      children: def.children ?? [], search: Boolean(def.search?.length), sort: def.sort,
      fields: Object.fromEntries([
        ...Object.entries({ ...def.fields, ...def.choices }).filter(([key]) => isShown(def, key)).map(([key, f]) => [key, {
          type: f.type, required: Boolean(f.required || f.isAsked), createOnly: Boolean(f.createOnly), onlyNew: Boolean(f.onlyNew), max: f.max, min: f.min, scale: f.scale, multiline: Boolean(f.multiline),
          values: f.values, numbered: Boolean(f.numbered), defaulted: Boolean(f.defaulted), to: f.type === 'ref' && !RESOURCES[f.to].hidden && RESOURCES[f.to].page ? f.to : undefined,
          // Long lists open in a search dialog with these columns.
          lookup: f.type === 'ref' ? RESOURCES[f.to].lookup : undefined,
          // The other fields whose value decides what can be chosen here.
          dependsOn: [...new Set([...Object.values(f.within ?? {}).map((r) => (typeof r === 'string' ? r : r.field)), companyField(def, f)])].filter(Boolean),
        }]),
        ...Object.entries(def.computed ?? {}).map(([key, { type, values, amount }]) => [key, { type, values, amount, computed: true }]),
      ]),
    };
  }
  return out;
}

// A definition mistake should stop the server at start, not surprise a user later.
for (const [name, def] of Object.entries(RESOURCES)) {
  const columns = getTableColumns(def.table);
  for (const [field, f] of Object.entries(def.fields)) {
    if (!columns[field] && !f.expr && f.type !== 'password' && !f.onlyNew) throw new Error(`${name}.${field} is not a column`);
    if (f.type === 'ref' && !RESOURCES[f.to]) throw new Error(`${name}.${field} points to an unknown resource`);
  }
}
