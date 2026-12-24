import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { aliasedTable, and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { hashPassword } from '../auth/sessions.js';
import { asCode } from '../clients.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { isAssigned, logSystem, mayOpen } from './platform.js';
import { checkClient, checkCode } from './provision.js';
import { client, clientRequest, platformAdmin, platformAdminClient, platformLog, platformSession } from './schema.js';

/* The system page. Product Development looks after clients and system people here; Product Support sees the clients assigned to it. */

const LOGOS = /\.(svg|png|webp|jpg)$/i;
const MOST_HISTORY = 200;
const onlyDevelopment = (admin) => { if (admin.team !== 'development') throw forbidden('Only Product Development may do this.'); };
const logosOf = (config) => (existsSync(config.brandingDir) ? readdirSync(config.brandingDir).filter((name) => LOGOS.test(name)).sort() : []);
function checkLogo(config, logoFile) {
  if (logoFile && !logosOf(config).includes(path.basename(logoFile))) throw invalid('Some fields need correcting.', { logoFile: 'There is no such file in the branding folder of the server.' });
}

export async function getSystem(directory, config, admin) {
  const isDeveloper = admin.team === 'development';
  const clients = await directory.select({
    id: client.id, code: client.code, name: client.name, timeZone: client.timeZone, brandColor: client.brandColor, logoFile: client.logoFile, isActive: client.isActive, supportAccess: client.supportAccess,
    canOpen: sql`(${mayOpen(directory, admin)})`,
  }).from(client).where(isDeveloper ? undefined : isAssigned(directory, admin)).orderBy(asc(client.name), asc(client.code));
  if (!isDeveloper) return { team: admin.team, clients };
  const requests = await directory.select({ id: clientRequest.id, kind: clientRequest.kind, code: clientRequest.code, name: sql`${clientRequest.details} ->> 'name'`, state: clientRequest.state, message: clientRequest.message, createdAt: clientRequest.createdAt })
    .from(clientRequest).orderBy(desc(clientRequest.id)).limit(20);
  return { team: admin.team, clients, requests, logos: logosOf(config) };
}

async function clientForUpdate(tx, id) {
  const [row] = await tx.select().from(client).where(eq(client.id, id)).for('update');
  if (!row) throw notFound('Client');
  return row;
}

export async function changeClient(directory, config, admin, id, values) {
  onlyDevelopment(admin);
  checkClient(values);
  checkLogo(config, values.logoFile);
  await directory.transaction(async (tx) => {
    const before = await clientForUpdate(tx, id);
    const after = { name: values.name.trim(), timeZone: values.timeZone, brandColor: values.brandColor || null, logoFile: values.logoFile || null };
    const changed = Object.fromEntries(Object.entries(after).filter(([field, value]) => before[field] !== value));
    if (!Object.keys(changed).length) return;
    await tx.update(client).set(changed).where(eq(client.id, id));
    await logSystem(tx, { adminId: admin.id, action: 'client_changed', clientId: id, details: changed });
  });
}

/** Lets the provider's people into a client, or keeps them out. Out works at once, also for those inside. */
export async function setAccess(directory, admin, id, { isOn, reason }) {
  onlyDevelopment(admin);
  const text = reason?.trim() || null;
  if (isOn && !text) throw invalid('Some fields need correcting.', { reason: 'Say why access is turned on again.' });
  await directory.transaction(async (tx) => {
    if ((await clientForUpdate(tx, id)).supportAccess === isOn) return;
    await tx.update(client).set({ supportAccess: isOn }).where(eq(client.id, id));
    await logSystem(tx, { adminId: admin.id, action: isOn ? 'access_on' : 'access_off', clientId: id, details: text ? { reason: text } : {} });
  });
}

export async function blockClient(directory, admin, id) {
  onlyDevelopment(admin);
  await directory.transaction(async (tx) => {
    if (!(await clientForUpdate(tx, id)).isActive) return;
    await tx.update(client).set({ isActive: false }).where(eq(client.id, id));
    await logSystem(tx, { adminId: admin.id, action: 'client_blocked', clientId: id });
  });
}

/** One open request for each client code; the index of the table sees to it. */
async function request(directory, values, isTaken) {
  const added = await directory.insert(clientRequest).values(values).onConflictDoNothing().returning({ id: clientRequest.id });
  if (!added.length) throw isTaken;
  return added[0];
}

export async function askReopen(directory, admin, id) {
  onlyDevelopment(admin);
  const [row] = await directory.select().from(client).where(eq(client.id, id));
  if (!row) throw notFound('Client');
  if (row.isActive) throw conflict('client_open', 'This client is open already.');
  return request(directory, { kind: 'open', code: row.code, requestedBy: admin.id }, conflict('already_asked', 'This client is being opened already.'));
}

export async function askClient(directory, config, admin, { code: written, email, displayName, password, ...own }) {
  onlyDevelopment(admin);
  const code = asCode(written);
  checkCode(code);
  checkClient(own);
  checkLogo(config, own.logoFile);
  const taken = invalid('Some fields need correcting.', { code: 'Another client has this code already.' });
  if ((await directory.select({ id: client.id }).from(client).where(eq(client.code, code))).length) throw taken;
  const passwordHash = await hashPassword(password);
  return request(directory, { kind: 'add', code, passwordHash, requestedBy: admin.id, details: { name: own.name.trim(), timeZone: own.timeZone, brandColor: own.brandColor || null, logoFile: own.logoFile || null, email: email.trim(), displayName: displayName.trim() } }, taken);
}

// ---- People ----------------------------------------------------------------------------------

export async function listPeople(directory, admin) {
  onlyDevelopment(admin);
  const people = await directory.select({ id: platformAdmin.id, email: platformAdmin.email, displayName: platformAdmin.displayName, team: platformAdmin.team, isActive: platformAdmin.isActive, mustChangePassword: platformAdmin.mustChangePassword })
    .from(platformAdmin).orderBy(asc(platformAdmin.displayName), asc(platformAdmin.id));
  const assigned = await directory.select().from(platformAdminClient);
  return { items: people.map((p) => ({ ...p, isMe: p.id === admin.id, clientIds: assigned.filter((a) => a.adminId === p.id).map((a) => a.clientId) })) };
}

async function assign(tx, adminId, clientIds) {
  const ids = [...new Set(clientIds)];
  if (ids.length && (await tx.select({ id: client.id }).from(client).where(inArray(client.id, ids))).length !== ids.length) throw invalid('Some fields need correcting.', { clientIds: 'Choose clients from the list.' });
  await tx.delete(platformAdminClient).where(eq(platformAdminClient.adminId, adminId));
  if (ids.length) await tx.insert(platformAdminClient).values(ids.map((clientId) => ({ adminId, clientId })));
}
const codesOf = async (tx, ids) => (ids.length ? (await tx.select({ code: client.code }).from(client).where(inArray(client.id, ids)).orderBy(asc(client.code))).map((c) => c.code) : []);

export async function addPerson(directory, admin, { email, displayName, password, team, clientIds }) {
  onlyDevelopment(admin);
  if (!displayName.trim()) throw invalid('Some fields need correcting.', { displayName: 'Enter a name.' });
  const passwordHash = await hashPassword(password);
  return directory.transaction(async (tx) => {
    const [created] = await tx.insert(platformAdmin).values({ email: email.trim(), displayName: displayName.trim(), team, passwordHash, mustChangePassword: true }).onConflictDoNothing().returning({ id: platformAdmin.id });
    if (!created) throw invalid('Some fields need correcting.', { email: 'Someone has this email already.' });
    await assign(tx, created.id, clientIds);
    await logSystem(tx, { adminId: admin.id, action: 'person_added', personId: created.id, details: { team, clients: await codesOf(tx, clientIds) } });
    return created;
  });
}

export async function changePerson(directory, admin, id, { displayName, team, isActive, clientIds }) {
  onlyDevelopment(admin);
  if (!displayName.trim()) throw invalid('Some fields need correcting.', { displayName: 'Enter a name.' });
  await directory.transaction(async (tx) => {
    // Two developers must not remove each other at the same moment.
    const developers = await tx.select({ id: platformAdmin.id }).from(platformAdmin).where(and(eq(platformAdmin.team, 'development'), eq(platformAdmin.isActive, true))).orderBy(asc(platformAdmin.id)).for('update');
    if (!developers.some((d) => d.id === admin.id)) throw forbidden('Only Product Development may do this.');
    const [before] = await tx.select().from(platformAdmin).where(eq(platformAdmin.id, id)).for('update');
    if (!before) throw notFound('Person');
    if (id === admin.id && (team !== before.team || !isActive)) throw conflict('own_account', 'You cannot change your own team or block yourself. Ask someone else of Product Development.');
    await tx.update(platformAdmin).set({ displayName: displayName.trim(), team, isActive }).where(eq(platformAdmin.id, id));
    if (!isActive) await tx.delete(platformSession).where(eq(platformSession.adminId, id));
    await assign(tx, id, clientIds);
    await logSystem(tx, { adminId: admin.id, action: isActive ? 'person_changed' : 'person_blocked', personId: id, details: { team, clients: await codesOf(tx, clientIds) } });
  });
}

export async function givePassword(directory, admin, id, password) {
  onlyDevelopment(admin);
  if (id === admin.id) throw conflict('own_account', 'Change your own password in your menu.');
  const passwordHash = await hashPassword(password);
  await directory.transaction(async (tx) => {
    const changed = await tx.update(platformAdmin).set({ passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null }).where(eq(platformAdmin.id, id)).returning({ id: platformAdmin.id });
    if (!changed.length) throw notFound('Person');
    await tx.delete(platformSession).where(eq(platformSession.adminId, id));
    await logSystem(tx, { adminId: admin.id, action: 'password', personId: id });
  });
}

/** Who did what at system level, the latest first. */
export async function getHistory(directory, admin) {
  onlyDevelopment(admin);
  const person = aliasedTable(platformAdmin, 'person');
  return { items: await directory.select({ id: platformLog.id, action: platformLog.action, actor: platformAdmin.displayName, client: client.name, person: person.displayName, details: platformLog.details, createdAt: platformLog.createdAt })
    .from(platformLog).leftJoin(platformAdmin, eq(platformAdmin.id, platformLog.adminId)).leftJoin(client, eq(client.id, platformLog.clientId)).leftJoin(person, eq(person.id, platformLog.personId))
    .orderBy(desc(platformLog.id)).limit(MOST_HISTORY) };
}
