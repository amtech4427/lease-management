import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { Access, grantsFor } from '../auth/access.js';
import { hashToken } from '../auth/sessions.js';
import { apiClient } from '../db/schema/index.js';
import { AppError, forbidden, notFound } from '../errors.js';
import { recordChange } from './changeLog.js';

/* Programs that use the interface for ERPs (routes/v1). The program and its role are master data; the token is made here. */

export const denied = () => new AppError(401, 'bad_token', 'This token is missing, unknown or no longer valid.');

/** The token in the header of a request. In a shared installation it starts with the code of the client. */
export const bearer = (header) => /^Bearer ([\w.-]{20,130})$/i.exec(header ?? '')?.[1];

/** What the program behind a token may do: the permissions of its role, in its company code or in all of them. */
export async function clientAccess(db, token) {
  if (!token) throw denied();
  const [client] = await db.select().from(apiClient).where(and(eq(apiClient.tokenHash, hashToken(token)), eq(apiClient.isBlocked, false)));
  if (!client) throw denied();
  // One write a minute is enough to see whether a program is still in use.
  await db.update(apiClient).set({ lastUsedAt: sql`now()` }).where(and(eq(apiClient.id, client.id), sql`coalesce(${apiClient.lastUsedAt}, '-infinity') < now() - interval '1 minute'`));
  return new Access({ id: null, apiClientId: client.id, displayName: client.name, extendsNew: client.extendsNew }, await grantsFor(db, [client]));
}

async function changeToken(db, access, id, token) {
  if (!access.canAll('user.manage')) throw forbidden();
  await db.transaction(async (tx) => {
    const [client] = await tx.update(apiClient).set({
      tokenHash: token && hashToken(token), tokenCreatedAt: token ? sql`now()` : null, version: sql`${apiClient.version} + 1`, updatedAt: sql`now()`,
    }).where(eq(apiClient.id, id)).returning();
    if (!client) throw notFound('ERP access');
    await recordChange(tx, { entityType: 'api_client', entityId: id, action: token ? 'token_created' : 'token_removed', changes: {}, userId: access.user.id });
  });
}

/** Makes a token and returns it this one time. An earlier token stops working. */
export async function createToken(db, access, id, clientCode) {
  const token = `lm_${randomBytes(32).toString('base64url')}`;
  await changeToken(db, access, id, token);
  return { token: clientCode ? `${clientCode}.${token}` : token };
}

export const removeToken = (db, access, id) => changeToken(db, access, id, null);
