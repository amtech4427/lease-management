import { and, eq, isNull, sql } from 'drizzle-orm';
import { numberRange } from '../db/schema/index.js';
import { conflict } from '../errors.js';

/** Takes several numbers at once, for records that are made together. */
export async function nextNumbers(tx, companyCodeId, objectType, count) {
  const [range] = await tx.update(numberRange).set({ nextNumber: sql`${numberRange.nextNumber} + ${count}` })
    .where(and(eq(numberRange.companyCodeId, companyCodeId), eq(numberRange.objectType, objectType))).returning();
  if (!range) throw conflict('no_number_range', 'No number range is set up for this company code.');
  return Array.from({ length: count }, (_, i) => range.prefix + String(range.nextNumber - count + i).padStart(range.width, '0'));
}

/** Takes the next number, from the shared range when companyCodeId is null. Call it inside the transaction that uses the number. */
export async function nextNumber(tx, companyCodeId, objectType) {
  const [range] = await tx
    .update(numberRange)
    .set({ nextNumber: sql`${numberRange.nextNumber} + 1` })
    .where(and(companyCodeId === null ? isNull(numberRange.companyCodeId) : eq(numberRange.companyCodeId, companyCodeId), eq(numberRange.objectType, objectType)))
    .returning();
  if (!range) throw conflict('no_number_range', 'No number range is set up here. Enter a code yourself.');
  return range.prefix + String(range.nextNumber - 1).padStart(range.width, '0');
}
