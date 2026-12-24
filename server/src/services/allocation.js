import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { CONTRACT, OFFER } from '../auth/scopes.js';
import { building, leaseContract, leaseOffer, space, spaceAllocation } from '../db/schema/index.js';
import { conflict } from '../errors.js';
import { addDays, earlier, later } from '../rules/dates.js';

/* Which spaces offers and contracts hold. Only this file does that; people take spaces out of use through the `space-occupancy` resource. */

/**
 * Spaces of these terms that something else already holds during the lease: { spaceText, holder }.
 * @param {{ offerId?: number, contractId?: number }} own whose rows do not count
 */
export async function takenSpaces(db, { offerId = 0, contractId = 0 }, { spaces, startDate, endDate }, access) {
  if (!spaces.length) return [];
  // Someone else's offer or contract is named only to people who may open it.
  const holder = access ? sql`coalesce(case when ${access.within('contract.read', CONTRACT)} then ${leaseContract.code} end, case when ${access.within('offer.read', OFFER)} then ${leaseOffer.code} end)`
    : sql`coalesce(${leaseContract.code}, ${leaseOffer.code})`;
  return db.selectDistinct({
    spaceText: sql`${building.code} || '/' || ${space.code}`, holder,
  }).from(spaceAllocation)
    .innerJoin(space, eq(space.id, spaceAllocation.spaceId)).innerJoin(building, eq(building.id, space.buildingId))
    .leftJoin(leaseOffer, eq(leaseOffer.id, spaceAllocation.offerId)).leftJoin(leaseContract, eq(leaseContract.id, spaceAllocation.contractId))
    .where(and(
      inArray(spaceAllocation.spaceId, spaces.map((s) => s.spaceId)),
      or(isNull(spaceAllocation.offerId), ne(spaceAllocation.offerId, offerId)), or(isNull(spaceAllocation.contractId), ne(spaceAllocation.contractId, contractId)),
      sql`daterange(${spaceAllocation.validFrom}, ${spaceAllocation.validTo}, '[]') && daterange(${startDate}::date, ${endDate}::date, '[]')`,
    ));
}

/** Two approvals at the same moment wait for each other here, and the database constraint refuses a double booking whatever happens. */
async function lockFree(tx, own, terms) {
  // Always in the same order, so two approvals cannot block each other.
  const ids = terms.spaces.map((s) => s.spaceId).sort((a, b) => a - b);
  await tx.select({ id: space.id }).from(space).where(inArray(space.id, ids)).orderBy(space.id).for('no key update');
  const taken = await takenSpaces(tx, own, terms);
  if (taken.length) {
    const list = taken.map(({ spaceText, holder }) => (holder ? `${spaceText} (${holder})` : spaceText)).join(', ');
    throw conflict('space_taken', `Already reserved, leased or unavailable for these dates: ${list}.`);
  }
  return ids;
}

/** Holds the spaces for an approved offer. */
export async function reserveSpaces(tx, offerId, terms) {
  const ids = await lockFree(tx, { offerId }, terms);
  await tx.insert(spaceAllocation).values(ids.map((spaceId) => ({ spaceId, validFrom: terms.startDate, validTo: terms.endDate, kind: 'reserved', offerId })));
}

/** Frees what an offer, or the unsigned contract made from it, had reserved. */
export const releaseSpaces = (tx, offerId) =>
  tx.delete(spaceAllocation).where(and(eq(spaceAllocation.offerId, offerId), eq(spaceAllocation.kind, 'reserved')));

export const passToContract = (tx, offerId, contractId) =>
  tx.update(spaceAllocation).set({ contractId }).where(eq(spaceAllocation.offerId, offerId));

export const leaseSpaces = (tx, contractId) =>
  tx.update(spaceAllocation).set({ kind: 'leased' }).where(eq(spaceAllocation.contractId, contractId)).returning({ spaceId: spaceAllocation.spaceId });

// ---- Changes of a running contract --------------------------------------------------------

const leasedBy = (tx, contractId) => tx.select().from(spaceAllocation).where(and(eq(spaceAllocation.contractId, contractId), eq(spaceAllocation.kind, 'leased')))
  .orderBy(asc(spaceAllocation.validFrom));

/** Days of a period that none of these rows cover. The rows are in order of their dates. */
function gaps(rows, from, to) {
  const out = [];
  let day = from;
  for (const { validFrom, validTo } of rows) {
    if (validTo < day || validFrom > to) continue;
    if (validFrom > day) out.push({ validFrom: day, validTo: addDays(validFrom, -1) });
    day = later(day, addDays(validTo, 1));
  }
  if (day <= to) out.push({ validFrom: day, validTo: to });
  return out;
}

/** Holds the days and spaces an approved change adds, until it is in force or cancelled. */
export async function reserveChange(tx, contractId, terms, effectiveFrom) {
  const ids = await lockFree(tx, { contractId }, { spaces: terms.spaces, startDate: effectiveFrom, endDate: terms.endDate });
  const rows = await leasedBy(tx, contractId);
  const added = ids.flatMap((spaceId) => gaps(rows.filter((r) => r.spaceId === spaceId), effectiveFrom, terms.endDate).map((period) => ({ ...period, spaceId, kind: 'reserved', contractId })));
  if (added.length) await tx.insert(spaceAllocation).values(added);
}

export const releaseChange = (tx, contractId) => tx.delete(spaceAllocation).where(and(eq(spaceAllocation.contractId, contractId), eq(spaceAllocation.kind, 'reserved')));

/** Leases exactly the spaces of the new terms from their first day on. What was leased before that day stays. */
export async function leaseChange(tx, contractId, terms, effectiveFrom) {
  await releaseChange(tx, contractId);
  const lastDay = addDays(effectiveFrom, -1);
  const wanted = new Set(terms.spaces.map((s) => s.spaceId));
  const set = (id, values) => tx.update(spaceAllocation).set({ ...values, version: sql`${spaceAllocation.version} + 1`, updatedAt: sql`now()` }).where(eq(spaceAllocation.id, id));
  const running = [];
  for (const row of await leasedBy(tx, contractId)) {
    if (row.validFrom >= effectiveFrom) await tx.delete(spaceAllocation).where(eq(spaceAllocation.id, row.id));
    else if (wanted.has(row.spaceId) && row.validTo >= lastDay) running.push(row);
    else if (row.validTo > lastDay) await set(row.id, { validTo: earlier(row.validTo, lastDay) });
  }
  for (const spaceId of wanted) {
    const row = running.find((r) => r.spaceId === spaceId);
    if (row) await set(row.id, { validTo: terms.endDate });
    else await tx.insert(spaceAllocation).values({ spaceId, validFrom: effectiveFrom, validTo: terms.endDate, kind: 'leased', contractId });
  }
}
