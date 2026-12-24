import { eq, sql } from 'drizzle-orm';
import { pgError } from '../db/client.js';
import { appUser, report } from '../db/schema/index.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { readDefinition } from '../reports/definition.js';
import { SOURCE_READ, showsAmounts, sourcesOf } from '../reports/access.js';
import { difference, recordChange } from './changeLog.js';

/*
 * Saved reports. Everyone who may see any records can run and build reports. A report is private until its owner shares it.
 * Sharing passes on the layout only: everyone sees the figures they may see. Shared reports of others, and those that come
 * with the application, are changed with `report.manage`.
 */

const LOGGED = ['name', 'description', 'reportSource', 'isShared'];
const shown = (row) => ({ ...row, reportSource: row.source });

async function find(db, access, id, lock = false) {
  let query = db.select().from(report).where(eq(report.id, id));
  if (lock) query = query.for('update');
  const [row] = await query;
  const canSee = row && (row.isShared || row.ownerId === access.user.id) && access.canAnywhere(SOURCE_READ[row.source]);
  if (!canSee) throw notFound('Report');
  if (!sourcesOf(access).includes(row.source) && !showsAmounts(access)) throw forbidden('This report is about amounts. Your role does not show amounts in reports.');
  return row;
}

const mayChange = (access, ownerId) => (ownerId !== null && ownerId === access.user.id) || access.canAnywhere('report.manage');

export async function getReport(db, access, id) {
  const { createdAt, ownerId, ...row } = await find(db, access, id);
  const [owner] = ownerId ? await db.select({ name: appUser.displayName }).from(appUser).where(eq(appUser.id, ownerId)) : [];
  return { ...row, ownerName: owner?.name ?? null, isOwn: ownerId === access.user.id, canEdit: mayChange(access, ownerId) };
}

function readInput({ name, description, isShared, definition }) {
  const values = { name: name?.trim() ?? '', description: description?.trim() || null, isShared: Boolean(isShared), definition: readDefinition(definition) };
  if (!values.name) throw invalid('Some fields need correcting.', { name: 'This field is required.' });
  return { ...values, source: values.definition.source };
}

async function save(db, work) {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (pgError(error)?.constraint === 'report_shared_name_key') throw conflict('duplicate_name', 'Another shared report has this name.', { name: 'Already used.' });
    throw error;
  }
}

const log = (tx, access, action, before, after) => {
  const changes = difference(before && shown(before), after && shown(after), LOGGED);
  // The layout is not readable as a list of changes, but that it changed is worth knowing.
  if (before && after && JSON.stringify(readDefinition(before.definition)) !== JSON.stringify(after.definition)) changes.layout = { from: null, to: 'changed' };
  if (action === 'changed' && !Object.keys(changes).length) return undefined;
  return recordChange(tx, { entityType: 'report', entityId: (after ?? before).id, action, changes, userId: access.user.id });
};

export async function createReport(db, access, input) {
  if (!sourcesOf(access).length) throw forbidden();
  const values = readInput(input);
  if (!sourcesOf(access).includes(values.source)) throw forbidden();
  const id = await save(db, async (tx) => {
    const [row] = await tx.insert(report).values({ ...values, ownerId: access.user.id }).returning();
    await log(tx, access, 'created', null, row);
    return row.id;
  });
  return getReport(db, access, id);
}

export async function updateReport(db, access, id, { version, ...input }) {
  await save(db, async (tx) => {
    const before = await find(tx, access, id, true);
    if (!mayChange(access, before.ownerId)) throw forbidden();
    if (before.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
    const values = readInput(input);
    if (!sourcesOf(access).includes(values.source)) throw forbidden();
    // Without an owner nobody could find it again.
    const ownerId = before.ownerId ?? (values.isShared ? null : access.user.id);
    if (!values.isShared && before.isShared && ownerId !== access.user.id) throw conflict('not_owner', 'Only the person who made this report can stop sharing it.');
    const [after] = await tx.update(report).set({ ...values, ownerId, version: sql`${report.version} + 1`, updatedAt: sql`now()` }).where(eq(report.id, id)).returning();
    await log(tx, access, 'changed', before, after);
  });
  return getReport(db, access, id);
}

export async function removeReport(db, access, id) {
  await db.transaction(async (tx) => {
    const before = await find(tx, access, id, true);
    if (!mayChange(access, before.ownerId)) throw forbidden();
    await tx.delete(report).where(eq(report.id, id));
    await log(tx, access, 'deleted', before, null);
  });
}
