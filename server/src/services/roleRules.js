import { and, eq, inArray, sql } from 'drizzle-orm';
import { limitsOf } from '../auth/access.js';
import { OBJECTS } from '../auth/objects.js';
import { PERMISSIONS, PROVIDER } from '../auth/permissions.js';
import { apiClient, appUser, building, companyCode, role, roleAuthorization, rolePermission, space, userRole, workflow, workflowStep } from '../db/schema/index.js';
import { SOURCE_READ } from '../reports/access.js';

/*
 * Whether a role works: its activities have what they need, and the values of its authorization objects fit together.
 * An error stops saving, because part of the role could never work or would work wrongly. A warning points out
 * something that is allowed but probably not meant.
 */

const AMOUNTS = ['rent.read', 'deposit.read', 'rate.read'];
const seesAll = (who) => [[AMOUNTS, `${who} must see all amounts: rents and charges, deposits and advance rent, and asking rents.`]];
/** Activities that cannot be used without others, and why. */
const NEEDS = {
  'partner.create': [['partner.read', 'Whoever adds business partners must also see them.']],
  'partner.delete': [['partner.read', 'Whoever deletes business partners must also see them.']],
  'offer.write': [['partner.read', 'Preparing offers needs a tenant to choose, so business partners must be shown.'], ...seesAll('Whoever prepares offers')],
  'contract.write': seesAll('Whoever changes contracts'),
  'building.write': [['rate.read', 'Whoever changes spaces must see asking rents, or they would be overwritten unseen.']],
};
/** Objects that only some activities look at. */
const USED_BY = { contract_type: ['offer', 'contract'], permit_type: ['building'], building: ['building', 'offer', 'contract'], space: ['building', 'offer', 'contract'] };
/** Everything about a lease, besides its company code. */
const LEASE_OBJECTS = ['building', 'space', 'contract_type'];
const PLURAL = { company_code: 'company codes', building: 'buildings', space: 'spaces', contract_type: 'contract types', permit_type: 'permit types' };

const few = (names) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

async function entriesOf(db, objects) {
  const pick = (name, more) => (objects[name] === '*' || !objects[name].length ? [] : db.select({ id: OBJECTS[name].table.id, ...more }).from(OBJECTS[name].table).where(inArray(OBJECTS[name].table.id, objects[name])));
  const [company, buildings, contractTypes, permitTypes] = [
    await pick('company_code', { name: companyCode.code, isBlocked: companyCode.isBlocked }),
    await pick('building', { name: building.code, isBlocked: building.isBlocked, companyCodeId: building.companyCodeId }),
    await pick('contract_type', { name: OBJECTS.contract_type.table.name, isBlocked: OBJECTS.contract_type.table.isBlocked }),
    await pick('permit_type', { name: OBJECTS.permit_type.table.name, isBlocked: OBJECTS.permit_type.table.isBlocked }),
  ];
  const spaces = objects.space === '*' || !objects.space.length ? [] : await db.select({
    id: space.id, name: sql`${building.code} || '/' || ${space.code}`, isBlocked: sql`(${space.isBlocked} or ${building.isBlocked})`, buildingId: space.buildingId, companyCodeId: building.companyCodeId,
  }).from(space).innerJoin(building, eq(building.id, space.buildingId)).where(inArray(space.id, objects.space));
  return { company_code: company, building: buildings, space: spaces, contract_type: contractTypes, permit_type: permitTypes };
}

/**
 * @param {{ id?: number, permissions: string[], objects: Record<string, '*' | number[]> }} input a role as it would be saved
 * @returns {Promise<{ severity: 'error' | 'warning', part: 'activity' | 'object', at: string, message: string }[]>} `at` is the area or the object
 */
export async function checkRole(db, { id = null, permissions, objects }) {
  const found = [];
  // An area and an object can have the same name, such as building.
  const add = (severity) => (at, message, part = Object.hasOwn(OBJECTS, at) ? 'object' : 'activity') => found.push({ severity, part, at, message });
  const [error, warning] = [add('error'), add('warning')];
  const has = (permission) => permissions.includes(permission);
  const reads = (area) => has(`${area}.read`) || has(`${area}.write`);
  const isLimited = (name) => objects[name] !== '*';

  // ---- Activities on their own --------------------------------------------------------------
  if (!permissions.length) error('activities', 'Choose at least one activity. Without any, this role allows nothing.');
  for (const permission of permissions) {
    const [area, kind] = permission.split('.');
    if (kind === 'write' && !has(`${area}.read`)) error(area, 'Whoever may change these records must also see them.', 'activity');
    for (const [needed, message] of NEEDS[permission] ?? []) if (![needed].flat().every(has)) error(area, message, 'activity');
  }
  if (permissions.length && !has('company.read')) error('company', 'Every role needs to see company codes, because all records belong to one.');
  if (has('contract.write') && !has('offer.read')) warning('contract', 'Contracts are made from accepted offers. Without seeing offers, this role can only change existing contracts.');
  if (has('rent.read') && !['offer.read', 'contract.read'].some(has)) error('rent', 'Rents belong to offers and contracts. This role sees neither.', 'activity');
  if (has('deposit.read') && !['offer.read', 'contract.read'].some(has)) error('deposit', 'Deposits belong to offers and contracts. This role sees neither.', 'activity');
  // Whoever prepares a lease sees the asking rents of the spaces to choose from.
  if (has('rate.read') && !['building.read', 'offer.write', 'contract.write'].some(has)) error('rate', 'Asking rents belong to spaces, so buildings must be shown.', 'activity');
  if (has('deposit.read') && !has('rent.read')) warning('deposit', 'A deposit is often a number of months of rent, so it can tell the rent.');
  if (has('posting.read') && !has('rent.read')) warning('posting', 'Journals and exports show rents, although this role does not see rents of leases.');
  if (has('report.financial') && ![...AMOUNTS, 'posting.read'].some(has)) warning('amounts', 'This role sees no amounts that a report could show.');
  if (has('report.manage') && !Object.values(SOURCE_READ).some(has)) error('report', 'Reports show offers, contracts, buildings or postings. This role sees none of them.');

  // ---- Values on their own --------------------------------------------------------------------
  for (const name of Object.keys(OBJECTS)) if (isLimited(name) && !objects[name].length) error(name, `Choose ${PLURAL[name]}, or * for all. Without a value this role would see nothing.`);
  const entries = await entriesOf(db, objects);
  for (const [name, rows] of Object.entries(entries)) {
    if (isLimited(name) && rows.length < objects[name].length) error(name, `Some of the chosen ${PLURAL[name]} do not exist any more. Remove them.`);
    const blocked = rows.filter((row) => row.isBlocked).map((row) => row.name);
    if (blocked.length) warning(name, `Blocked for new use: ${few(blocked)}.`);
  }

  // ---- Values together -----------------------------------------------------------------------
  const companies = isLimited('company_code') ? new Set(objects.company_code) : null;
  const buildings = isLimited('building') ? new Set(objects.building) : null;
  const outside = (rows, fits) => rows.filter((row) => !fits(row)).map((row) => row.name);
  if (companies?.size) {
    const wrong = outside(entries.building, (b) => companies.has(b.companyCodeId));
    if (wrong.length) error('building', `These buildings belong to company codes this role does not cover: ${few(wrong)}.`);
    const wrongSpaces = outside(entries.space, (s) => companies.has(s.companyCodeId));
    if (wrongSpaces.length) error('space', `These spaces belong to company codes this role does not cover: ${few(wrongSpaces)}.`);
    if (buildings?.size) {
      const empty = entries.company_code.filter((c) => !entries.building.some((b) => b.companyCodeId === c.id)).map((c) => c.name);
      if (empty.length) warning('building', `No building is chosen for company code ${few(empty)}, so this role sees no property there.`);
    }
  }
  if (buildings?.size) {
    const wrong = outside(entries.space, (s) => buildings.has(s.buildingId));
    if (wrong.length) error('space', `These spaces are in buildings this role does not cover: ${few(wrong)}.`);
    if (entries.space.length) {
      const empty = entries.building.filter((b) => !entries.space.some((s) => s.buildingId === b.id)).map((b) => b.name);
      if (empty.length) warning('space', `No space is chosen in ${few(empty)}, so this role sees the building but nothing in it.`);
    }
  }

  // ---- Activities and values together ----------------------------------------------------------
  // Where nothing is chosen yet, that has been said already.
  const limited = LEASE_OBJECTS.filter((name) => isLimited(name) && objects[name].length);
  if (reads('posting')) for (const name of limited) error(name, `Posting runs, journals and exports always cover whole company codes. Use * for ${PLURAL[name]}, or give postings to a separate role.`);
  if (has('user.manage') && isLimited('company_code')) error('company_code', 'Users and roles are managed for all company codes at once. Use * for company codes.');
  if (has('company.write') && isLimited('company_code')) warning('company_code', 'This role can change the chosen company codes, but not add new ones.');
  if (has('client.manage') && isLimited('company_code')) error('company_code', 'Accounts, tax codes, types and partners of the client are kept for all company codes at once. Use * for company codes.');
  if (has('client.manage') && !['finance', 'partner', 'setup', 'building'].some((area) => has(`${area}.read`))) error('client', 'This role keeps the records of the client, but sees none of them. Add seeing finance, business partners, setup or buildings.', 'activity');
  if (has('setup.write') && isLimited('company_code')) warning('setup', 'Document templates are shared by all company codes, so only a role that covers all of them can change them.');
  if (has('building.write')) for (const name of ['building', 'space']) if (isLimited(name)) warning(name, `This role can change the chosen ${PLURAL[name]}, but not add new ones.`);
  if (has('client.manage')) for (const name of ['contract_type', 'permit_type']) if (isLimited(name)) warning(name, `This role can change the chosen ${PLURAL[name]}, but not add new ones.`);
  for (const [name, areas] of Object.entries(USED_BY))
    if (isLimited(name) && objects[name].length && !areas.some(reads)) warning(name, `The chosen ${PLURAL[name]} have no effect, because no activity of this role uses them.`);

  if (id === null) return found;

  // ---- Where the role is used --------------------------------------------------------------------
  const steps = await db.select({ companyCodeId: workflow.companyCodeId, code: companyCode.code, kind: workflow.subjectKind }).from(workflowStep).innerJoin(workflow, and(eq(workflow.id, workflowStep.workflowId), eq(workflow.status, 'active')))
    .innerJoin(companyCode, eq(companyCode.id, workflow.companyCodeId)).where(eq(workflowStep.roleId, id));
  if (steps.length) {
    const codes = [...new Set(steps.map((s) => s.code))];
    for (const area of ['offer', 'contract']) if (!has(`${area}.read`) && steps.some((s) => s.kind === null || (s.kind === 'offer') === (area === 'offer'))) error(area, `This role approves in company code ${few(codes)}. Approvers must see ${area}s.`);
    for (const area of ['rent', 'deposit']) if (!has(`${area}.read`)) error(area, `This role approves in company code ${few(codes)}. Approvers must see all amounts.`);
    for (const name of limited) warning(name, `This role approves in company code ${few(codes)}, but only what it covers here. Someone else must be able to approve the rest.`);
    const missing = [...new Set(steps.filter((s) => companies && !companies.has(s.companyCodeId)).map((s) => s.code))];
    if (missing.length) error('company_code', `This role approves in company code ${few(missing)}. Add it, or change the approval workflow first.`);
  }
  if (companies) {
    const holders = await db.select({ name: appUser.displayName, code: companyCode.code, companyCodeId: companyCode.id }).from(userRole).innerJoin(appUser, eq(appUser.id, userRole.userId))
      .innerJoin(companyCode, eq(companyCode.id, userRole.companyCodeId)).where(eq(userRole.roleId, id));
    const programs = await db.select({ name: apiClient.name, code: companyCode.code, companyCodeId: companyCode.id }).from(apiClient).innerJoin(companyCode, eq(companyCode.id, apiClient.companyCodeId)).where(eq(apiClient.roleId, id));
    const lost = [...holders, ...programs].filter((h) => !companies.has(h.companyCodeId)).map((h) => `${h.name} (${h.code})`);
    if (lost.length) error('company_code', `This role is assigned for company codes it would no longer cover: ${few(lost)}. Change those assignments first.`);
  }
  return found;
}

// ---- The same rules from the other side: where a role is used ------------------------------------

/** What a saved role allows. The lock keeps the role as it is until the assignment is saved too. */
async function savedRole(tx, roleId) {
  await tx.select({ id: role.id }).from(role).where(eq(role.id, roleId)).for('share');
  const permissions = await tx.select().from(rolePermission).where(eq(rolePermission.roleId, roleId));
  return { permissions: permissions.map((p) => p.permission), limits: limitsOf(await tx.select().from(roleAuthorization).where(eq(roleAuthorization.roleId, roleId)))(roleId) };
}
const covers = ({ limits }, companyCodeId) => !limits.company_code || limits.company_code.has(companyCodeId);

/** A role can be given only for company codes it covers. */
export async function checkAssignment(tx, { roleId, companyCodeId }, errors) {
  const [own] = await tx.select({ id: role.id }).from(role).where(and(eq(role.id, roleId), eq(role.code, PROVIDER)));
  if (own) errors.roleId = 'This role belongs to Product Support and Development. Choose another one.';
  else if (companyCodeId && !covers(await savedRole(tx, roleId), companyCodeId)) errors.companyCodeId = 'This role does not cover this company code.';
}

/** Permissions in the order of the application, without unknown ones. */
export const knownPermissions = (names) => PERMISSIONS.filter((name) => names.includes(name));

/** Users who hold a role, with the company code it is given for. */
export const holdersOf = (db, roleId) => db.select({ id: appUser.id, name: appUser.displayName, isActive: appUser.isActive, companyCode: companyCode.code })
  .from(userRole).innerJoin(appUser, eq(appUser.id, userRole.userId)).leftJoin(companyCode, eq(companyCode.id, userRole.companyCodeId))
  .where(eq(userRole.roleId, roleId)).orderBy(appUser.displayName);
