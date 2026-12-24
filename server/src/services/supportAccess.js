import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { apiClient, appUser, changeLog } from '../db/schema/index.js';
import { client } from '../directory/schema.js';
import { forbidden } from '../errors.js';

/**
 * For the client's administrators: whether the provider's people may come in, and when not, which logins they made gave a
 * password or gave a role. Those belong to the client and go on working, so its administrators decide about them.
 */
export async function supportAccess(clients, { db, client: own, access }) {
  if (!access.canAll('user.manage')) throw forbidden();
  // A private server has nobody from outside.
  if (!clients.isShared) return { isOn: null, left: [] };
  const [{ isOn }] = await clients.directory.select({ isOn: client.supportAccess }).from(client).where(eq(client.id, own.id));
  if (isOn) return { isOn, left: [] };
  const touched = (type, id = changeLog.entityId) => db.select({ id }).from(changeLog).innerJoin(appUser, eq(appUser.id, changeLog.userId)).where(and(eq(appUser.isPlatform, true), eq(changeLog.entityType, type)));
  const users = await db.select({ id: appUser.id, name: appUser.displayName }).from(appUser).where(and(or(inArray(appUser.id, touched('app_user')), inArray(appUser.id, touched('user_role', changeLog.parentId))), eq(appUser.isPlatform, false), eq(appUser.isActive, true))).orderBy(asc(appUser.displayName));
  const accesses = await db.select({ id: apiClient.id, name: apiClient.name }).from(apiClient).where(and(inArray(apiClient.id, touched('api_client')), eq(apiClient.isBlocked, false))).orderBy(asc(apiClient.name));
  return { isOn, left: [...users.map((u) => ({ kind: 'users', ...u })), ...accesses.map((a) => ({ kind: 'api-clients', ...a }))] };
}
