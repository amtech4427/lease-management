import { eq, sql } from 'drizzle-orm';
import { roleAuthorization, rolePermission, userRole } from '../db/schema/index.js';
import { OBJECTS } from './objects.js';

const OBJECT_NAMES = Object.keys(OBJECTS);

/**
 * What one signed-in user may do, and for which records.
 * Every route and service asks this class; nothing else decides access.
 *
 * Each role a user holds gives one grant: activities, and for each authorization object the values they are allowed for.
 * A missing limit means all values ("*"). Limits of one role never apply to, or widen, the activities of another.
 */
export class Access {
  /** @param {{ permission: string, companyCodeId?: number | null, limits?: Record<string, Set<number>> }[]} grants */
  constructor(user, grants) {
    this.user = user;
    /** @type {Map<string, Record<string, Set<number>>[]>} */
    this.scopes = new Map();
    for (const { permission, companyCodeId = null, limits = {} } of grants) {
      const own = companyCodeId === null ? limits : { ...limits, company_code: new Set([companyCodeId]) };
      this.scopes.set(permission, [...(this.scopes.get(permission) ?? []), own]);
    }
  }

  grantsOf(permission) { return this.scopes.get(permission) ?? []; }

  /** True when the user holds the permission for something in this company code. Which records it covers is decided by `within`. */
  can(permission, companyCodeId) {
    return this.grantsOf(permission).some(({ company_code: allowed }) => !allowed || allowed.has(companyCodeId));
  }

  /** The same, without any limit to buildings, spaces or types. */
  canAllIn(permission, companyCodeId) {
    return this.grantsOf(permission).some(({ company_code: allowed, ...others }) => (!allowed || allowed.has(companyCodeId)) && !Object.keys(others).length);
  }

  /**
   * SQL condition: the user holds the permission for this record. `scope` names the record's value of each object it belongs to
   * (auth/scopes.js): a column, or a function that gets the allowed ids and returns a condition.
   */
  within(permission, scope) {
    const grants = this.grantsOf(permission).map((limits) => {
      const checks = Object.entries(limits).filter(([object]) => scope[object]).map(([object, allowed]) => {
        if (!allowed.size) return sql`false`;
        const ids = sql.join([...allowed].map((id) => sql`${id}`), sql`, `);
        return typeof scope[object] === 'function' ? scope[object](ids) : sql`${scope[object]} in (${ids})`;
      });
      return checks.length ? sql`(${sql.join(checks, sql` and `)})` : sql`true`;
    });
    return grants.length ? sql`coalesce(${sql.join(grants, sql` or `)}, false)` : sql`false`;
  }

  /** SQL condition limiting a company code column to what the user may see. */
  filter(permission, column) { return this.within(permission, { company_code: column }); }

  /** Whether the user holds the permission for one saved record. */
  async holds(db, permission, scope, table, id) {
    if (!this.canAnywhere(permission)) return false;
    const [row] = await db.select({ id: table.id }).from(table).where(sql`${table.id} = ${id} and ${this.within(permission, scope)}`);
    return Boolean(row);
  }

  /** True when no single role gives the permission for every record of this kind. */
  isLimited(permission, scope) { return !this.grantsOf(permission).some((limits) => !Object.keys(scope).some((object) => limits[object])); }

  /** True when the user holds the permission in at least one company code. */
  canAnywhere(permission) { return this.scopes.has(permission); }

  /** True when the user holds the permission in every company code, as shared data requires. */
  canAll(permission) { return this.grantsOf(permission).some((limits) => !limits.company_code); }

  /** True when the user could add a new entry of this object: a list of chosen entries cannot contain one that does not exist yet. */
  canAdd(permission, object) { return this.grantsOf(permission).some((limits) => !limits[object]); }
}

/** The limits of roles, by role: a set of ids for each object that is not "*". An object without any entry allows nothing. */
export function limitsOf(rows) {
  const roles = new Map();
  for (const { roleId, object, ...values } of rows) {
    if (!OBJECTS[object]) continue;
    if (!roles.has(roleId)) roles.set(roleId, Object.fromEntries(OBJECT_NAMES.map((name) => [name, new Set()])));
    const limits = roles.get(roleId);
    const value = values[OBJECTS[object].field];
    if (value === null) delete limits[object];
    else limits[object]?.add(value);
  }
  return (roleId) => roles.get(roleId) ?? Object.fromEntries(OBJECT_NAMES.map((name) => [name, new Set()]));
}

/** What a role gives when it is assigned for one company code, or for all the role allows. */
function assigned(limits, companyCodeId) {
  if (companyCodeId === null) return limits;
  const isCovered = !limits.company_code || limits.company_code.has(companyCodeId);
  return { ...limits, company_code: new Set(isCovered ? [companyCodeId] : []) };
}

/** Grants of assignments of roles: `{ roleId, companyCodeId }`. */
export async function grantsFor(db, assignments) {
  if (!assignments.length) return [];
  const ids = sql.join([...new Set(assignments.map((a) => a.roleId))].map((id) => sql`${id}`), sql`, `);
  const permissions = await db.select().from(rolePermission).where(sql`${rolePermission.roleId} in (${ids})`);
  const limits = limitsOf(await db.select().from(roleAuthorization).where(sql`${roleAuthorization.roleId} in (${ids})`));
  return assignments.flatMap(({ roleId, companyCodeId }) => {
    const own = assigned(limits(roleId), companyCodeId);
    return permissions.filter((p) => p.roleId === roleId).map(({ permission }) => ({ permission, limits: own }));
  });
}

export async function loadAccess(db, user) {
  const roles = await db.select({ roleId: userRole.roleId, companyCodeId: userRole.companyCodeId }).from(userRole).where(eq(userRole.userId, user.id));
  return new Access(user, await grantsFor(db, roles));
}
