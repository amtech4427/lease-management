import bcrypt from 'bcryptjs';
import { and, asc, eq, exists, gt, lte, ne, sql } from 'drizzle-orm';
import { checkPassword, hashPassword, hashToken, newToken } from '../auth/sessions.js';
import { appUser, session, userRole } from '../db/schema/index.js';
import { AppError, conflict, invalid } from '../errors.js';
import { recordChange } from '../services/changeLog.js';
import { ensureProviderRole } from '../services/providerRole.js';
import { client, platformAdmin, platformAdminClient, platformLog, platformSession, TEAMS } from './schema.js';

/*
 * System people ("platform administrators"): Product Development and Product Support, who may open several clients.
 * They sign in here, and in each client they are a marked user with the role of services/providerRole.js.
 */

export const logSystem = (db, entry) => db.insert(platformLog).values(entry);

export async function platformLogin(directory, email, password, sessionHours) {
  const admin = await checkPassword(directory, platformAdmin, sql`lower(${platformAdmin.email}) = lower(${email.trim()})`, password);
  const token = newToken();
  const expiresAt = new Date(Date.now() + sessionHours * 3_600_000);
  await directory.insert(platformSession).values({ tokenHash: hashToken(token), adminId: admin.id, csrfToken: newToken(), expiresAt });
  return { token, expiresAt };
}

/** The platform administrator behind a cookie value, or null. */
export async function findPlatformSession(directory, token) {
  if (!token) return null;
  const [row] = await directory.select({ id: platformAdmin.id, email: platformAdmin.email, displayName: platformAdmin.displayName, team: platformAdmin.team, mustChangePassword: platformAdmin.mustChangePassword, csrfToken: platformSession.csrfToken, expiresAt: platformSession.expiresAt })
    .from(platformSession).innerJoin(platformAdmin, eq(platformAdmin.id, platformSession.adminId))
    .where(and(eq(platformSession.tokenHash, hashToken(token)), gt(platformSession.expiresAt, sql`now()`), eq(platformAdmin.isActive, true)));
  return row ?? null;
}

/** SQL: the client is assigned to this person. */
export const isAssigned = (directory, admin) => exists(directory.select({ one: sql`1` }).from(platformAdminClient).where(and(eq(platformAdminClient.adminId, admin.id), eq(platformAdminClient.clientId, client.id))));
/** SQL: this person may open the client. The one place that says so: for the list, for opening, and for every request inside. */
export const mayOpen = (directory, admin) => and(eq(client.isActive, true), eq(client.supportAccess, true), admin.team === 'development' ? undefined : isAssigned(directory, admin));

export const clientsOf = (directory, admin) => directory.select({ code: client.code, name: client.name }).from(client)
  .where(mayOpen(directory, admin)).orderBy(asc(client.name), asc(client.code));

/**
 * Whether the marked user of a client may still work there: signed in to the platform as the same person, who may open this client.
 * Asked with every request, so signing out, blocking, taking away a client or turning its access off works at once.
 */
export async function mayStay(directory, token, email, clientId) {
  const admin = await findPlatformSession(directory, token);
  if (!admin || admin.email.toLowerCase() !== email.toLowerCase()) return false;
  const [row] = await directory.select({ id: client.id }).from(client).where(and(mayOpen(directory, admin), eq(client.id, clientId)));
  return Boolean(row);
}

/** Opens a client for someone of the system. Returns the cookie value of a session in the client's own database. */
export async function openClient(directory, clients, admin, code) {
  const [choice] = await directory.select({ id: client.id }).from(client).where(and(mayOpen(directory, admin), eq(client.code, code)));
  const chosen = choice ? await clients.find(code) : null;
  if (!chosen) throw new AppError(404, 'not_found', 'This client is not available to you.');
  const token = newToken();
  await chosen.db.transaction(async (tx) => {
    const isLinked = and(sql`lower(${appUser.email}) = lower(${admin.email})`, eq(appUser.isPlatform, true));
    await tx.insert(appUser).values({ email: admin.email, displayName: admin.displayName, isPlatform: true, passwordHash: null }).onConflictDoNothing();
    const [user] = await tx.select().from(appUser).where(isLinked).for('update');
    if (!user.isActive) throw conflict('blocked_here', 'An administrator of this client has blocked you there.');
    // Exactly this role, whatever was there before.
    const roleId = await ensureProviderRole(tx);
    await tx.delete(userRole).where(eq(userRole.userId, user.id));
    await tx.insert(userRole).values({ userId: user.id, roleId, companyCodeId: null });
    if (user.displayName !== admin.displayName) await tx.update(appUser).set({ displayName: admin.displayName }).where(eq(appUser.id, user.id));
    await tx.insert(session).values({ tokenHash: hashToken(token), userId: user.id, csrfToken: newToken(), expiresAt: admin.expiresAt });
    await recordChange(tx, { entityType: 'app_user', entityId: user.id, action: 'platform_opened', changes: {}, userId: user.id });
  });
  await logSystem(directory, { adminId: admin.id, action: 'client_opened', clientId: choice.id });
  return { token: `${code}.${token}`, expiresAt: admin.expiresAt };
}

export const platformLogout = (directory, token) => directory.delete(platformSession).where(eq(platformSession.tokenHash, hashToken(token)));
export const deleteExpiredPlatformSessions = (directory) => directory.delete(platformSession).where(lte(platformSession.expiresAt, sql`now()`));

/** People get their first password from Product Development, so they choose their own before anything else. */
export async function changeSystemPassword(directory, admin, token, { current, password }) {
  const [row] = await directory.select({ passwordHash: platformAdmin.passwordHash }).from(platformAdmin).where(eq(platformAdmin.id, admin.id));
  if (!(await bcrypt.compare(current, row.passwordHash))) throw invalid('Your current password is incorrect.', { current: 'This password is incorrect.' });
  if (current === password) throw invalid('Choose a password different from the current one.', { password: 'Choose a different password.' });
  const passwordHash = await hashPassword(password);
  await directory.transaction(async (tx) => {
    // Someone may have given a new password since the current one was checked.
    const changed = await tx.update(platformAdmin).set({ passwordHash, mustChangePassword: false }).where(and(eq(platformAdmin.id, admin.id), eq(platformAdmin.passwordHash, row.passwordHash))).returning({ id: platformAdmin.id });
    if (!changed.length) throw conflict('password_changed', 'Your password was changed at the same moment. Sign in again.');
    await tx.delete(platformSession).where(and(eq(platformSession.adminId, admin.id), ne(platformSession.tokenHash, hashToken(token))));
    await logSystem(tx, { adminId: admin.id, action: 'password', personId: admin.id });
  });
}

// ---- Looking after platform administrators, from the command line ---------------------------

const adminBy = async (directory, email) => {
  const [admin] = await directory.select().from(platformAdmin).where(sql`lower(${platformAdmin.email}) = lower(${email})`);
  if (!admin) throw new Error(`There is no platform administrator ${email}.`);
  return admin;
};
const clientBy = async (directory, code) => {
  const [found] = await directory.select().from(client).where(eq(client.code, code));
  if (!found) throw new Error(`There is no client ${code}.`);
  return found;
};

/** Adds a platform administrator, or gives an existing one a new password. Their sessions end, and who is blocked stays blocked. */
export async function savePlatformAdmin(directory, { email, displayName, password }) {
  const passwordHash = await hashPassword(password);
  return directory.transaction(async (tx) => {
    const [existing] = await tx.select().from(platformAdmin).where(sql`lower(${platformAdmin.email}) = lower(${email})`);
    if (!existing) {
      const [{ id }] = await tx.insert(platformAdmin).values({ email, displayName: displayName || email, passwordHash }).returning({ id: platformAdmin.id });
      return logSystem(tx, { action: 'person_added', personId: id, details: { team: 'support' } });
    }
    await tx.update(platformAdmin).set({ passwordHash, failedLogins: 0, lockedUntil: null, ...(displayName ? { displayName } : {}) }).where(eq(platformAdmin.id, existing.id));
    await tx.delete(platformSession).where(eq(platformSession.adminId, existing.id));
    await logSystem(tx, { action: 'password', personId: existing.id });
  });
}
export async function assignClient(directory, email, code) {
  const [{ id: adminId }, { id: clientId }] = [await adminBy(directory, email), await clientBy(directory, code)];
  await directory.insert(platformAdminClient).values({ adminId, clientId }).onConflictDoNothing();
  await logSystem(directory, { action: 'person_assigned', personId: adminId, clientId });
}
export async function unassignClient(directory, email, code) {
  const [{ id: adminId }, { id: clientId }] = [await adminBy(directory, email), await clientBy(directory, code)];
  await directory.delete(platformAdminClient).where(and(eq(platformAdminClient.adminId, adminId), eq(platformAdminClient.clientId, clientId)));
  await logSystem(directory, { action: 'person_unassigned', personId: adminId, clientId });
}
export async function blockPlatformAdmin(directory, email, isActive = false) {
  const { id } = await adminBy(directory, email);
  await directory.update(platformAdmin).set({ isActive }).where(eq(platformAdmin.id, id));
  await directory.delete(platformSession).where(eq(platformSession.adminId, id));
  await logSystem(directory, { action: isActive ? 'person_changed' : 'person_blocked', personId: id });
}
export async function setTeam(directory, email, team) {
  if (!TEAMS.includes(team)) throw new Error(`The team is one of: ${TEAMS.join(', ')}.`);
  const { id } = await adminBy(directory, email);
  await directory.update(platformAdmin).set({ team }).where(eq(platformAdmin.id, id));
  await logSystem(directory, { action: 'person_changed', personId: id, details: { team } });
}
export async function setClientActive(directory, code, isActive) {
  const { id } = await clientBy(directory, code);
  await directory.update(client).set({ isActive }).where(eq(client.id, id));
  await logSystem(directory, { action: isActive ? 'client_reopened' : 'client_blocked', clientId: id });
}
