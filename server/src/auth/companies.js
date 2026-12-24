import { and, inArray } from 'drizzle-orm';
import { invalid } from '../errors.js';

const MOST = 500;
const PATTERN = `^\\d{1,15}(,\\d{1,15}){0,${MOST - 1}}$`;

/** Company codes in an address, "1,2,3". They narrow what the user may see and never widen it, so every query also asks `Access`. */
export const companyCodeIds = { type: 'string', pattern: PATTERN, maxLength: MOST * 16 };
/** The same in the body of a request. */
export const companyCodeList = { type: 'array', minItems: 1, maxItems: MOST, items: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } };

/** The chosen company codes as numbers, or null for all. */
export function companiesOf(chosen) {
  if (chosen === undefined || chosen === null) return null;
  if (Array.isArray(chosen)) return chosen;
  if (!new RegExp(PATTERN).test(chosen)) throw invalid('The company codes could not be read.');
  return chosen.split(',').map(Number);
}

/** Condition: the record belongs to one of the company codes; no condition for all. */
export const inCompanies = (column, ids, ...more) => (ids ? and(inArray(column, ids), ...more) : undefined);
