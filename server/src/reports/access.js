import { sql } from 'drizzle-orm';
import { forbidden } from '../errors.js';

/** The kinds of rows a report can be about, and the permission each needs. sources.js says what they contain. */
export const SOURCE_READ = {
  payments: 'contract.read', journalLines: 'posting.read', contracts: 'contract.read', offers: 'offer.read', spaces: 'building.read', permits: 'building.read',
};
/** Sources that are about nothing but amounts. */
const ONLY_AMOUNTS = ['payments', 'journalLines'];
export const showsAmounts = (access) => access.canAnywhere('report.financial');

/** The sources this user may report on. */
export const sourcesOf = (access) => Object.keys(SOURCE_READ).filter((name) => access.canAnywhere(SOURCE_READ[name]) && (showsAmounts(access) || !ONLY_AMOUNTS.includes(name)));

/** The fields of a source this user may put into a report. */
export const fieldsOf = (source, access) => Object.fromEntries(Object.entries(source.fields).filter(([, f]) => !f.amount || showsAmounts(access)));

/**
 * The source as this user may see it. Amounts are empty where the role does not show them, also for filters.
 * `missing` is the condition for rows that lack something because of that.
 */
export function sourceFor(source, access, used) {
  const names = [...new Set(used)].filter((name) => source.fields[name]?.amount);
  if (names.length && !showsAmounts(access)) throw forbidden(`Your role does not show amounts in reports. This report uses: ${names.map((name) => source.fields[name].label).join(', ')}.`);
  // Both activities count for this record, each with the limits of its role.
  const sees = (permission) => sql`(${access.within(permission, source.scope)} and ${access.within('report.financial', source.scope)})`;
  const missing = [...(source.rows ? [sql`not ${source.rows(sees)}`] : []), ...names.map((name) => sql`not ${sees(source.fields[name].amount)}`)];
  return {
    ...source, isShown: source.rows?.(sees), missing: missing.length ? sql`(${sql.join(missing, sql` or `)})` : null,
    fields: Object.fromEntries(Object.entries(source.fields).map(([name, f]) => [name, f.amount ? { ...f, expr: sql`case when ${sees(f.amount)} then ${f.expr} end` } : f])),
  };
}
