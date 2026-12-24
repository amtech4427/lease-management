import { eq } from 'drizzle-orm';
import { OBJECTS } from '../auth/objects.js';
import { PERMISSIONS, PROVIDER } from '../auth/permissions.js';
import { role, roleAuthorization, rolePermission } from '../db/schema/index.js';

/** What the provider's people never do in a client: its offers, contracts and postings. */
const NOT_THEIRS = ['offer.write', 'contract.write', 'posting.write'];

/** The role of Product Support and Product Development inside a client. Made when they first open it, and put right each time. Returns its id. */
export async function ensureProviderRole(tx) {
  await tx.insert(role).values({ code: PROVIDER, name: 'Product support and development' }).onConflictDoNothing();
  const [{ id }] = await tx.select({ id: role.id }).from(role).where(eq(role.code, PROVIDER)).for('update');
  await tx.delete(rolePermission).where(eq(rolePermission.roleId, id));
  await tx.insert(rolePermission).values(PERMISSIONS.filter((p) => !NOT_THEIRS.includes(p)).map((permission) => ({ roleId: id, permission })));
  await tx.delete(roleAuthorization).where(eq(roleAuthorization.roleId, id));
  await tx.insert(roleAuthorization).values(Object.keys(OBJECTS).map((object) => ({ roleId: id, object })));
  return id;
}
