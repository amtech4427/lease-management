import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { grantsFor, loadAccess } from '../auth/access.js';
import { PROVIDER } from '../auth/permissions.js';
import { appUser, approvalPlanStep, role, userRole, workflow, workflowStep } from '../db/schema/index.js';

/* The steps of workflows and plans, and who can decide them. Used by workflow.js, approval.js and new company codes. */

const stepColumns = (table, key) => ({
  id: table.id, [key]: table[key === 'key' ? 'stepKey' : key], stageNo: table.stageNo, position: table.position, name: table.name, roleId: table.roleId, userId: table.userId,
  minimumAmount: table.minimumAmount, isMandatory: table.isMandatory, decider: sql`coalesce(${appUser.displayName}, ${role.name})`,
});
export const loadSteps = (db, table, key, where) => db.select({ ...stepColumns(table, key), owner: table === workflowStep ? workflowStep.workflowId : approvalPlanStep.planId }).from(table)
  .leftJoin(role, eq(role.id, table.roleId)).leftJoin(appUser, eq(appUser.id, table.userId)).where(where).orderBy(asc(table.stageNo), asc(table.position));
export const stepsOf = (db, workflowId) => loadSteps(db, workflowStep, 'key', eq(workflowStep.workflowId, workflowId));

export const stepRow = ({ stageNo, position, name, roleId, userId, minimumAmount, isMandatory }) => ({ stageNo, position, name, roleId: roleId ?? null, userId: userId ?? null, minimumAmount: minimumAmount ?? null, isMandatory });

// ---- Who can decide -------------------------------------------------------------------------

/** What someone must see to decide about this kind. */
export const neededFor = (subjectKind) => [...(subjectKind === null || subjectKind === 'offer' ? ['offer.read'] : []), ...(subjectKind === 'offer' ? [] : ['contract.read']), 'rent.read', 'deposit.read'];

/** Active people who hold the role in this company code, or the named person. People of the platform do not count: nobody of the client can rely on them. */
export const candidatesFor = (db, { roleId, userId }, companyCodeId) => (roleId
  ? db.selectDistinct({ id: appUser.id, name: appUser.displayName }).from(appUser).innerJoin(userRole, eq(userRole.userId, appUser.id))
    .where(and(eq(appUser.isActive, true), eq(appUser.isPlatform, false), eq(userRole.roleId, roleId), or(isNull(userRole.companyCodeId), eq(userRole.companyCodeId, companyCodeId))))
  : db.select({ id: appUser.id, name: appUser.displayName }).from(appUser).where(and(eq(appUser.isActive, true), eq(appUser.isPlatform, false), eq(appUser.id, userId)))).orderBy(asc(appUser.displayName));

/** The access of people, loaded once for each. */
export function accessCache(db) {
  const known = new Map();
  return async (id) => {
    if (!known.has(id)) known.set(id, await loadAccess(db, { id }));
    return known.get(id);
  };
}

/** The people for each step who see everything it is about somewhere in this company code. Whether they cover one offer is known only for that offer. */
export async function peopleFor(db, steps, companyCodeId, subjectKind) {
  const accessOf = accessCache(db);
  const out = [];
  for (const step of steps) {
    const people = [];
    for (const person of await candidatesFor(db, step, companyCodeId)) {
      const access = await accessOf(person.id);
      if (neededFor(subjectKind).every((permission) => access.can(permission, companyCodeId))) people.push(person);
    }
    out.push(people);
  }
  return out;
}

/** Why this role or person cannot decide here, or null. */
export async function whyNot(db, step, companyCodeId, subjectKind) {
  const who = step.roleId ? 'This role' : 'This person';
  let can;
  if (step.roleId) {
    const [own] = await db.select({ id: role.id }).from(role).where(and(eq(role.id, step.roleId), eq(role.code, PROVIDER)));
    if (own) return 'This role belongs to Product Support and Development, who do not approve for you.';
    const grants = await grantsFor(db, [{ roleId: step.roleId, companyCodeId: null }]);
    can = (permission) => grants.some((g) => g.permission === permission && (!g.limits.company_code || g.limits.company_code.has(companyCodeId)));
  } else {
    const [person] = await db.select({ isActive: appUser.isActive, isPlatform: appUser.isPlatform }).from(appUser).where(eq(appUser.id, step.userId));
    if (!person?.isActive) return 'This person cannot sign in any more.';
    if (person.isPlatform) return 'This person belongs to the platform, not to your organization.';
    const access = await loadAccess(db, { id: step.userId });
    can = (permission) => access.can(permission, companyCodeId);
  }
  const missing = neededFor(subjectKind).filter((permission) => !can(permission));
  if (!missing.length) return null;
  const names = { 'offer.read': 'offers', 'contract.read': 'contracts', 'rent.read': 'rents', 'deposit.read': 'deposits' };
  return `${who} does not see ${missing.map((p) => names[p]).join(', ')} in this company code.`;
}

export const insertSteps = (tx, workflowId, steps) => (steps.length ? tx.insert(workflowStep).values(steps.map((s) => ({ ...stepRow(s), workflowId, stepKey: s.key ?? randomUUID() }))) : undefined);


/** What every company code starts with: a leasing manager approves everything. The client may have limited that role; then an administrator does. */
export async function addDefaultWorkflow(tx, companyCodeId) {
  const roles = await tx.select({ id: role.id, code: role.code, name: role.name }).from(role).where(inArray(role.code, ['LEASING_MANAGER', 'ADMIN']));
  const manager = roles.find((r) => r.code === 'LEASING_MANAGER');
  const chosen = manager && !(await whyNot(tx, { roleId: manager.id }, companyCodeId, null)) ? manager : roles.find((r) => r.code === 'ADMIN');
  const [row] = await tx.insert(workflow).values({ companyCodeId, name: 'Standard approval', status: 'active', activatedAt: sql`now()` }).returning();
  await insertSteps(tx, row.id, [{ name: chosen.name, stageNo: 1, position: 1, roleId: chosen.id, isMandatory: true }]);
}
