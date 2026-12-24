import bcrypt from 'bcryptjs';
import { and, eq, ne, sql } from 'drizzle-orm';
import { hashPassword, hashToken } from '../auth/sessions.js';
import { appUser, session } from '../db/schema/index.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { recordChange } from './changeLog.js';

const elsewhere = () => conflict('platform_user', 'This person signs in to the platform and has no password here.');

const record = (tx, access, id) =>
  recordChange(tx, { entityType: 'app_user', entityId: id, action: 'password', changes: {}, userId: access.user.id });

/** Changes the signed-in user's password and ends their other sessions. */
export async function changeOwnPassword(db, access, token, { current, password }) {
  const { id } = access.user;
  const [user] = await db.select().from(appUser).where(eq(appUser.id, id));
  if (user.isPlatform) throw elsewhere();
  if (!(await bcrypt.compare(current, user.passwordHash)))
    throw invalid('Your current password is incorrect.', { current: 'This password is incorrect.' });
  if (current === password) throw invalid('Choose a password different from the current one.', { password: 'Choose a different password.' });
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await tx.update(appUser).set({ passwordHash, mustChangePassword: false }).where(eq(appUser.id, id));
    await tx.delete(session).where(and(eq(session.userId, id), ne(session.tokenHash, hashToken(token))));
    await record(tx, access, id);
  });
}

/** Sets a starting password for someone else. They must replace it when they sign in. */
export async function resetPassword(db, access, id, password) {
  if (!access.canAll('user.manage')) throw forbidden();
  if (id === access.user.id) throw invalid('Use "Change password" in your own menu.');
  const [user] = await db.select({ isPlatform: appUser.isPlatform }).from(appUser).where(eq(appUser.id, id));
  if (user?.isPlatform) throw elsewhere();
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const changed = await tx
      .update(appUser)
      .set({ passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null, updatedAt: sql`now()` })
      .where(eq(appUser.id, id)).returning({ id: appUser.id });
    if (!changed.length) throw notFound('User');
    await tx.delete(session).where(eq(session.userId, id));
    await record(tx, access, id);
  });
}
