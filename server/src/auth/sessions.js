import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { appUser, session } from '../db/schema/index.js';
import { AppError, invalid } from '../errors.js';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const MIN_PASSWORD = 12;
// Compared when the account does not exist, so response time does not reveal which emails do.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 12);

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD)
    throw invalid(`Use a password of at least ${MIN_PASSWORD} characters.`, { password: `Use at least ${MIN_PASSWORD} characters.` });
  // bcrypt ignores anything past 72 bytes, so refuse it instead of silently shortening.
  if (Buffer.byteLength(password) > 72) throw invalid('Use a password of at most 72 characters.', { password: 'Use at most 72 characters.' });
  return bcrypt.hash(password, 12);
}

const refused = () => new AppError(401, 'login_failed', `Email or password is incorrect. After ${MAX_FAILED_LOGINS} failed attempts, sign-in pauses for ${LOCK_MINUTES} minutes.`);

/** Answers like a wrong password, and takes as long, so that nobody learns which clients exist. */
export async function refuseLogin(password) {
  await bcrypt.compare(password, DUMMY_HASH);
  throw refused();
}

/** The person with this password, found by `where` in a table of users. Counts wrong passwords and pauses sign-in after too many. */
export async function checkPassword(db, table, where, password) {
  const [user] = await db.select().from(table).where(where);
  const matches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  const locked = user?.lockedUntil && user.lockedUntil > new Date();

  // Checked again while signing in: guesses sent together may have locked the account since it was read.
  const mayEnter = user?.isActive && matches && !locked && (await db.update(table).set({ failedLogins: 0, lockedUntil: null })
    .where(and(eq(table.id, user.id), eq(table.isActive, true), or(isNull(table.lockedUntil), lte(table.lockedUntil, sql`now()`)))).returning({ id: table.id })).length > 0;

  if (!mayEnter) {
    if (user && !locked && !matches) {
      // Counted in one statement so parallel guesses cannot slip past the limit.
      await db
        .update(table)
        .set({
          failedLogins: sql`case when ${table.failedLogins} + 1 >= ${MAX_FAILED_LOGINS} then 0 else ${table.failedLogins} + 1 end`,
          lockedUntil: sql`case when ${table.failedLogins} + 1 >= ${MAX_FAILED_LOGINS} then now() + make_interval(mins => ${LOCK_MINUTES}) else ${table.lockedUntil} end`,
        })
        .where(eq(table.id, user.id));
    }
    throw refused();
  }
  return user;
}

export async function login(db, email, password, sessionHours) {
  const user = await checkPassword(db, appUser, and(sql`lower(${appUser.email}) = lower(${email.trim()})`, eq(appUser.isPlatform, false)), password);
  const token = newToken();
  const expiresAt = new Date(Date.now() + sessionHours * 3_600_000);
  await db.insert(session).values({ tokenHash: hashToken(token), userId: user.id, csrfToken: newToken(), expiresAt });
  return { token, expiresAt };
}

/** Returns the signed-in user for a cookie value, or null. */
export async function findSession(db, token) {
  if (!token) return null;
  const [row] = await db
    .select({ id: appUser.id, email: appUser.email, displayName: appUser.displayName, mustChangePassword: appUser.mustChangePassword, isPlatform: appUser.isPlatform, csrfToken: session.csrfToken })
    .from(session)
    .innerJoin(appUser, eq(appUser.id, session.userId))
    .where(and(eq(session.tokenHash, hashToken(token)), gt(session.expiresAt, sql`now()`), eq(appUser.isActive, true)));
  if (!row) return null;
  const { csrfToken, ...user } = row;
  return { user, csrfToken };
}

export const logout = (db, token) => db.delete(session).where(eq(session.tokenHash, hashToken(token)));

export const deleteExpiredSessions = (db) => db.delete(session).where(lte(session.expiresAt, sql`now()`));

export function csrfMatches(expected, received) {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(received ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}
