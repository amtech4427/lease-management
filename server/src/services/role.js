import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { OBJECTS } from '../auth/objects.js';
import { PERMISSIONS, PROVIDER, STANDARD_ROLES } from '../auth/permissions.js';
import { building, companyCode, role, roleAuthorization, rolePermission, space } from '../db/schema/index.js';
import { AppError, conflict, forbidden, invalid, notFound } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { readValues } from '../masterdata/values.js';
import { recordChange } from './changeLog.js';
import { checkRole, holdersOf, knownPermissions } from './roleRules.js';

/*
 * Roles: which activities, and for which values of the authorization objects. Every save runs the consistency check of
 * roleRules.js. The role ADMIN is fixed, so that someone can always set everything right again.
 */

const FIXED = ['ADMIN', PROVIDER];
const ALL = '*';
const MOST_VALUES = 2000;
const MOST_CHOICES = 100;
const FIELDS = { code: { type: 'code', max: 40, required: true, createOnly: true }, name: { type: 'text', max: 80, required: true }, description: { type: 'text', max: 500 } };

const mayManage = (access) => { if (!access.canAll('user.manage')) throw forbidden(); };
const isStandard = ({ code }) => code === PROVIDER || STANDARD_ROLES.some((r) => r.code === code);

/** How an entry of each object is shown and searched. */
const label = {
  company_code: sql`${companyCode.code} || ' – ' || ${companyCode.name}`, building: sql`${building.code} || ' – ' || ${building.name}`,
  space: sql`${building.code} || '/' || ${space.code} || ' – ' || ${space.name}`, contract_type: sql`${OBJECTS.contract_type.table.name}`, permit_type: sql`${OBJECTS.permit_type.table.name}`,
};
const from = (db, object) => {
  const query = db.select({ key: OBJECTS[object].table.id, text: label[object] }).from(OBJECTS[object].table);
  return object === 'space' ? query.innerJoin(building, eq(building.id, space.buildingId)) : query;
};

/** What a role can be made of. */
export function roleParts(access) {
  mayManage(access);
  return { permissions: PERMISSIONS, objects: Object.keys(OBJECTS) };
}

/** Entries to choose for one object, within the company codes and buildings already chosen. */
export async function objectValues(db, access, object, { search, companyCodes, buildings }) {
  mayManage(access);
  if (!Object.hasOwn(OBJECTS, object)) throw notFound('This list');
  const ids = (text) => text.split(',').map(Number);
  const where = and(
    search ? sql`${label[object]} ilike ${`%${search.replace(/[\\%_]/g, '\\$&')}%`}` : undefined,
    companyCodes && ['building', 'space'].includes(object) ? inArray(building.companyCodeId, ids(companyCodes)) : undefined,
    buildings && object === 'space' ? inArray(space.buildingId, ids(buildings)) : undefined,
  );
  return { items: await from(db, object).where(where).orderBy(asc(label[object])).limit(MOST_CHOICES) };
}

async function find(db, id, lock = false) {
  let query = db.select().from(role).where(eq(role.id, id));
  if (lock) query = query.for('update');
  const [row] = await query;
  if (!row) throw notFound('Role');
  return row;
}

/** The saved values of a role, each with its text. */
async function valuesOf(db, id) {
  const rows = await db.select().from(roleAuthorization).where(eq(roleAuthorization.roleId, id));
  const objects = {};
  for (const [object, { field, table }] of Object.entries(OBJECTS)) {
    const own = rows.filter((r) => r.object === object);
    const chosen = own.map((r) => r[field]).filter((value) => value !== null);
    if (own.length > chosen.length) objects[object] = ALL;
    else objects[object] = chosen.length ? await from(db, object).where(inArray(table.id, chosen)).orderBy(asc(label[object])) : [];
  }
  return objects;
}
const permissionsOf = async (db, id) => knownPermissions((await db.select().from(rolePermission).where(eq(rolePermission.roleId, id))).map((r) => r.permission));

export async function getRole(db, access, id) {
  mayManage(access);
  const row = await find(db, id);
  const isFixed = FIXED.includes(row.code);
  return {
    id, code: row.code, name: row.name, description: row.description, version: row.version, isStandard: isStandard(row), canEdit: !isFixed, canDelete: !isStandard(row),
    permissions: await permissionsOf(db, id), objects: await valuesOf(db, id), holders: await holdersOf(db, id),
  };
}

function readInput({ permissions = [], objects = {}, ...input }, before) {
  const errors = {};
  const values = readValues(FIELDS, input, { creating: true, errors });
  if (before && values.code !== before.code) errors.code = 'This field cannot be changed after creation.';
  if (!before && values.code === PROVIDER) errors.code = 'This code is reserved. Choose another one.';
  const unknown = permissions.filter((p) => !PERMISSIONS.includes(p));
  if (unknown.length) errors.permissions = `Unknown activity: ${unknown.join(', ')}.`;
  const chosen = {};
  for (const [object, value] of Object.entries(objects)) if (!Object.hasOwn(OBJECTS, object)) errors.objects = `Unknown authorization object: ${object}.`;
    else if (value !== ALL && value.length > MOST_VALUES) errors[object] = `Choose at most ${MOST_VALUES} entries, or * for all.`;
  for (const object of Object.keys(OBJECTS)) {
    const value = objects[object] ?? [];
    chosen[object] = value === ALL ? ALL : [...new Set(value)];
  }
  if (Object.keys(errors).length) throw invalid('Some fields need correcting.', errors);
  return { values: { ...values, description: values.description ?? null }, permissions: knownPermissions(permissions), objects: chosen };
}

/** What the consistency check says about a role that is still being designed. */
export async function previewRole(db, access, { id = null, permissions = [], objects = {} }) {
  mayManage(access);
  if (id !== null) await find(db, id);
  const input = readInput({ code: 'CHECK', name: 'Check', permissions, objects });
  return { findings: await checkRole(db, { id, permissions: input.permissions, objects: input.objects }) };
}

/** Refuses a role with errors. Warnings must have been seen: `accepted` says so. */
async function checked(tx, id, { permissions, objects }, accepted) {
  const findings = await checkRole(tx, { id, permissions, objects });
  const isWrong = findings.some((f) => f.severity === 'error');
  if (isWrong || (findings.length && !accepted))
    throw Object.assign(new AppError(isWrong ? 400 : 409, isWrong ? 'inconsistent' : 'warnings', isWrong ? 'This role would not work. Correct what the check found.' : 'The check found something you should know. Save anyway?'), { findings });
}

async function write(tx, id, { permissions, objects }) {
  await tx.delete(rolePermission).where(eq(rolePermission.roleId, id));
  if (permissions.length) await tx.insert(rolePermission).values(permissions.map((permission) => ({ roleId: id, permission })));
  await tx.delete(roleAuthorization).where(eq(roleAuthorization.roleId, id));
  const rows = Object.entries(objects).flatMap(([object, value]) => (value === ALL ? [{ roleId: id, object }] : value.map((v) => ({ roleId: id, object, [OBJECTS[object].field]: v }))));
  if (rows.length) await tx.insert(roleAuthorization).values(rows);
}

/** A role as people read it, for the change history. */
async function readable(tx, id) {
  const row = await find(tx, id);
  const objects = await valuesOf(tx, id);
  return {
    code: row.code, name: row.name, description: row.description, permissions: (await permissionsOf(tx, id)).join('\n') || null,
    ...Object.fromEntries(Object.entries(objects).map(([object, value]) => [object, value === ALL ? ALL : value.map((v) => v.text).join('\n') || null])),
  };
}
async function log(tx, access, id, action, before, after) {
  const changes = {};
  for (const field of Object.keys(after ?? before)) {
    const [a, b] = [before?.[field] ?? null, after?.[field] ?? null];
    if (a === b) continue;
    // Of long lists only what was added or removed.
    const lines = (text, other) => (text && other ? text.split('\n').filter((line) => !other.split('\n').includes(line)).join('\n') || null : text);
    changes[field] = { from: lines(a, b), to: lines(b, a) };
  }
  if (Object.keys(changes).length) await recordChange(tx, { entityType: 'role', entityId: id, action, changes, userId: access.user.id });
}

export async function createRole(db, access, { acceptWarnings, ...input }) {
  mayManage(access);
  const { values, ...design } = readInput(input);
  const id = await inTransaction(db, 'roles', async (tx) => {
    await checked(tx, null, design, acceptWarnings);
    const [created] = await tx.insert(role).values(values).returning();
    await write(tx, created.id, design);
    await log(tx, access, created.id, 'created', null, await readable(tx, created.id));
    return created.id;
  });
  return getRole(db, access, id);
}

export async function updateRole(db, access, id, { version, acceptWarnings, ...input }) {
  mayManage(access);
  await inTransaction(db, 'roles', async (tx) => {
    const row = await find(tx, id, true);
    if (FIXED.includes(row.code)) throw conflict('fixed_role', row.code === PROVIDER ? 'This role belongs to Product Support and Development and cannot be changed.' : 'The administrator role always allows everything and cannot be changed.');
    if (row.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
    const { values, ...design } = readInput({ code: row.code, ...input }, row);
    await checked(tx, id, design, acceptWarnings);
    const before = await readable(tx, id);
    await tx.update(role).set({ ...values, version: sql`${role.version} + 1`, updatedAt: sql`now()` }).where(eq(role.id, id));
    await write(tx, id, design);
    await log(tx, access, id, 'changed', before, await readable(tx, id));
  });
  return getRole(db, access, id);
}

export async function removeRole(db, access, id) {
  mayManage(access);
  await inTransaction(db, 'roles', async (tx) => {
    const row = await find(tx, id, true);
    if (isStandard(row)) throw conflict('standard_role', 'Roles that come with the application cannot be deleted. Remove them from the users instead.');
    const before = await readable(tx, id);
    await tx.delete(role).where(eq(role.id, id));
    await log(tx, access, id, 'deleted', before, null);
  });
}
