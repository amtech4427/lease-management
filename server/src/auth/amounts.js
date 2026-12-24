import { sql } from 'drizzle-orm';
import { forbidden } from '../errors.js';

/*
 * Which amounts of a lease someone sees. Rents and charges, and deposits and advance rent, are activities of their own
 * (`rent.read`, `deposit.read`), so a role can show a contract without its amounts. What is hidden is absent: null, or a
 * line left out, with the area named in `hidden`. Asking rents (`rate.read`) belong to spaces.
 */

/** The area of each kind of condition. */
export const AREA_OF = { rent: 'rent', charge: 'rent', deposit: 'deposit', advance: 'deposit' };
const AREAS = ['rent', 'deposit'];

/** The areas of this offer or contract that stay hidden from the user. */
export async function hiddenAreas(db, access, scope, table, id) {
  const [row] = await db.select(Object.fromEntries(AREAS.map((area) => [area, access.within(`${area}.read`, scope)]))).from(table).where(sql`${table.id} = ${id}`);
  return AREAS.filter((area) => !row?.[area]);
}

/** Texts that contain every amount are for people who may see them all. */
export function needAll(hidden) {
  if (hidden.length) throw forbidden('This contains amounts that are not included in your role.');
}

const NOTHING = { amount: null, escalationValue: null };
/** Conditions keep their name and dates. */
export const hideConditions = (conditions, hidden) => conditions.map((c) => (hidden.includes(AREA_OF[c.kind])
  ? { ...c, ...NOTHING, ...(c.current ? { current: { ...c.current, ...NOTHING } } : {}), isHidden: true } : c));

/** Lines of hidden kinds are absent. Sums of both kinds need both areas. */
export function hideSchedule(schedule, hidden) {
  if (!hidden.length) return schedule;
  const { totals } = schedule;
  return {
    ...schedule, items: schedule.items.filter((i) => !hidden.includes(AREA_OF[i.conditionKind])),
    totals: totals && Object.fromEntries(Object.entries(totals).map(([name, value]) => [name, AREAS.includes(name) && !hidden.includes(name) ? value : null])),
  };
}

/** History entries without the amounts. One that says nothing else is left out. */
export function hideHistory(entries, hidden) {
  if (!hidden.length) return entries;
  // The conditions are one text with amounts of every kind, and the steps of a workflow name the rents they start from.
  const names = ['conditions', ...(hidden.includes('rent') ? ['totalRent', 'workflow'] : [])];
  return entries.map((entry) => ({ ...entry, changes: Object.fromEntries(Object.entries(entry.changes ?? {}).filter(([name]) => !names.includes(name))) }))
    .filter((entry, i) => entry.action !== 'changed' || Object.keys(entry.changes).length || !Object.keys(entries[i].changes ?? {}).length);
}

/** A value only for the records whose amounts the user sees. Sorting and filtering by it reveal nothing either. */
export const guarded = (access, permission, scope, expr) => sql`case when ${access.within(permission, scope)} then ${expr} end`;
