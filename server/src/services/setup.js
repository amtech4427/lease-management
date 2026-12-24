import { and, eq, sql } from 'drizzle-orm';
import { OBJECTS } from '../auth/objects.js';
import { STANDARD_ROLES } from '../auth/permissions.js';
import { hashPassword } from '../auth/sessions.js';
import { appUser, country, currency, numberRange, role, roleAuthorization, rolePermission, session, userRole } from '../db/schema/index.js';
import { addLeaseSetup } from './leaseSetup.js';
import { countries, currencies } from './standardLists.js';

/**
 * Adds what every installation needs and is missing: countries, currencies, partner numbers, lease setup and roles.
 * ADMIN always holds every permission; other roles keep local changes.
 */
export async function ensureStandardData(db) {
  await db.transaction(async (tx) => {
    await tx.insert(country).values(countries).onConflictDoNothing();
    await tx.insert(currency).values(currencies).onConflictDoNothing();
    await tx.insert(numberRange).values({ companyCodeId: null, objectType: 'partner', prefix: 'P', width: 5 }).onConflictDoNothing();
    await addLeaseSetup(tx);
    for (const { code, name, permissions } of STANDARD_ROLES) {
      const [created] = await tx.insert(role).values({ code, name }).onConflictDoNothing().returning();
      if (!created && code !== 'ADMIN') continue;
      const [{ id }] = created ? [created] : await tx.select().from(role).where(eq(role.code, code));
      await tx
        .insert(rolePermission)
        .values(permissions.map((permission) => ({ roleId: id, permission })))
        .onConflictDoNothing();
      await tx.insert(roleAuthorization).values(Object.keys(OBJECTS).map((object) => ({ roleId: id, object }))).onConflictDoNothing();
    }
  });
}

/** Creates a user or resets their password, and grants roles. Existing sessions end. */
/** With `passwordHash` the password was hashed elsewhere. With `mustChangePassword` the person chooses another one at the first sign-in. */
export async function saveUser(db, { email, displayName, password, passwordHash: ready, mustChangePassword = false, roles }) {
  const passwordHash = ready ?? (await hashPassword(password));
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(appUser).where(and(sql`lower(${appUser.email}) = lower(${email})`, eq(appUser.isPlatform, false)));
    let userId = existing?.id;
    if (existing) {
      await tx
        .update(appUser)
        .set({ passwordHash, isActive: true, mustChangePassword, failedLogins: 0, lockedUntil: null, updatedAt: sql`now()` })
        .where(eq(appUser.id, userId));
      await tx.delete(session).where(eq(session.userId, userId));
    } else {
      const [created] = await tx.insert(appUser).values({ email, displayName, passwordHash, mustChangePassword }).returning();
      userId = created.id;
    }
    for (const { code, companyCodeId = null } of roles) {
      const [found] = await tx.select().from(role).where(eq(role.code, code));
      if (!found) throw new Error(`Unknown role ${code}`);
      await tx.insert(userRole).values({ userId, roleId: found.id, companyCodeId }).onConflictDoNothing();
    }
    return userId;
  });
}
