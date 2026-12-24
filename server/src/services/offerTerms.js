import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import {
  building, companyCode, conditionType, contractType, currency, paymentTerm, space, taxCode, taxRate,
} from '../db/schema/index.js';
import { conflict } from '../errors.js';
import { extendedTo, holdExtension } from '../masterdata/extension.js';
import { RESOURCES } from '../masterdata/resources.js';
import { readValues } from '../masterdata/values.js';
import { addDays, addMonths } from '../rules/dates.js';
import { buildSegments, changeSchedule } from '../rules/contractTerms.js';
import { calculateSchedule } from '../rules/schedule.js';

/*
 * Reads and checks lease terms, and calculates their schedule.
 * Messages are collected by field, such as "conditions.0.amount", so the screen can mark the right one.
 */

const MAX_YEARS = 50;
const MAX_SPACES = 50;
const MAX_CONDITIONS = 60;
const NOT_LISTED = 'Choose an entry from the list.';
const BLOCKED = 'This entry is blocked for new use.';

const required = { required: true };
const TERM_FIELDS = { startDate: { type: 'date', ...required }, endDate: { type: 'date', ...required }, paymentTermId: { type: 'ref' } };
const SPACE_FIELDS = { spaceId: { type: 'ref', ...required }, area: { type: 'decimal', digits: 14, scale: 4, min: 0.0001 } };
const CONDITION_FIELDS = {
  conditionTypeId: { type: 'ref', ...required },
  spaceId: { type: 'ref' },
  calculation: { type: 'enum', values: ['fixed', 'per_area', 'rent_months'], ...required },
  amount: { type: 'decimal', digits: 19, scale: 4, min: 0.0001, ...required },
  frequency: { type: 'enum', values: ['one_time', 'monthly', 'quarterly', 'semiannual', 'annual'], ...required },
  timing: { type: 'enum', values: ['advance', 'arrears'] },
  billingDay: { type: 'int', min: 1, max: 31 },
  validFrom: { type: 'date' },
  validTo: { type: 'date' },
  freeMonths: { type: 'int', min: 0, max: 120 },
  escalationKind: { type: 'enum', values: ['percent', 'amount'] },
  escalationValue: { type: 'decimal', digits: 19, scale: 4, min: 0.0001 },
  escalationEveryMonths: { type: 'int', min: 1, max: 120 },
  escalationCompounds: { type: 'bool' },
  firstIncreaseOn: { type: 'date' },
  applyTo: { type: 'enum', values: ['first', 'last'] },
  applyMonths: { type: 'int', min: 1, max: 120 },
  outputTaxCodeId: { type: 'ref' },
  withholdingTaxCodeId: { type: 'ref' },
};

/** Reads one part of the input. Everything not entered becomes null. */
function readPart(fields, input, path, errors) {
  const own = {};
  const values = readValues(fields, input ?? {}, { creating: true, errors: own });
  for (const [name, message] of Object.entries(own)) errors[`${path}${name}`] = message;
  return Object.fromEntries(Object.keys(fields).map((name) => [name, values[name] ?? null]));
}

const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const idsOf = (rows, field) => [...new Set(rows.map((row) => row[field]).filter(Boolean))];
/** Records of the client, each with whether it may be used in this company code. */
const load = (db, name, ids, companyCodeId) => {
  const { table } = RESOURCES[name];
  return ids.length ? db.select({ ...getTableColumns(table), isExtended: sql`${extendedTo(RESOURCES[name], table.id, companyCodeId)}` }).from(table).where(inArray(table.id, ids)) : [];
};
/**
 * Holds what is newly chosen in terms until the transaction ends, so that nobody can withdraw it from the company code in between.
 * Call it after evaluateTerms(), inside the transaction that saves the terms.
 */
export async function holdTerms(tx, { companyCodeId, contractTypeId, terms }, before = null) {
  const conditions = (field) => [idsOf(terms.conditions, field), idsOf(before?.conditions ?? [], field)];
  for (const [name, [now, old]] of [
    ['contract-types', [[contractTypeId], [before?.contractTypeId]]], ['payment-terms', [[terms.paymentTermId], [before?.paymentTermId]]], ['condition-types', conditions('conditionTypeId')],
    ['tax-codes', conditions('outputTaxCodeId')], ['tax-codes', conditions('withholdingTaxCodeId')],
  ]) for (const id of now.filter((value) => value && !old.includes(value)).sort((a, b) => a - b))
    if (!(await holdExtension(tx, RESOURCES[name], id, companyCodeId)).length) throw conflict('withdrawn', 'Someone has just withdrawn one of the entries from this company code. Choose another one.');
}
/** Runs queries one after another, as a transaction requires. Queries start only when awaited. */
export async function inOrder(queries) {
  const out = [];
  for (const query of queries) out.push(await query);
  return out;
}

/** Clears what does not apply, so the screen can hide a field without having to empty it. */
function settle(condition, kind) {
  const c = { ...condition, timing: condition.timing ?? 'advance', freeMonths: condition.freeMonths ?? 0, escalationCompounds: Boolean(condition.escalationCompounds) };
  if (kind === 'deposit' || kind === 'advance') c.frequency = 'one_time';
  if (c.frequency === 'one_time') Object.assign(c, { timing: 'advance', billingDay: null, validTo: null, freeMonths: 0, escalationKind: null });
  if (!c.escalationKind) Object.assign(c, { escalationValue: null, escalationEveryMonths: null, firstIncreaseOn: null });
  if (c.escalationKind !== 'percent') c.escalationCompounds = false;
  if (kind !== 'advance') Object.assign(c, { applyTo: null, applyMonths: null });
  if (c.calculation !== 'per_area' && c.calculation !== 'fixed') c.spaceId = null;
  return c;
}

/**
 * Checks terms and calculates their schedule.
 * @param {object} db connection or transaction
 * @param {object} input { companyCodeId, contractTypeId, terms } as sent by the screen
 *   `proration` keeps the rule already agreed instead of the one in the contract type;
 *   `change` calculates the terms as a change of a running contract: { effectiveFrom, versions, items, endsEarly }, see rules/contractTerms.js
 * @param {object | 'any'} [before] saved terms; entries they already use may be blocked or withdrawn by now. "any" accepts all of them,
 *   `anyBlocked` accepts blocked ones, for a preview that does not know the saved terms
 */
export async function evaluateTerms(db, { companyCodeId, contractTypeId, terms, proration, change }, before = null) {
  const errors = {};
  const { spaces: spaceInput = [], conditions: conditionInput = [], ...headerInput } = terms ?? {};
  const header = readPart(TERM_FIELDS, headerInput, '', errors);
  if (header.startDate && header.endDate) {
    if (header.endDate < header.startDate) errors.endDate = 'The end date cannot be before the start date.';
    else if (header.endDate >= addMonths(header.startDate, MAX_YEARS * 12)) errors.endDate = `A lease can last at most ${MAX_YEARS} years.`;
  }
  if (spaceInput.length > MAX_SPACES) errors.spaces = `Use at most ${MAX_SPACES} spaces.`;
  if (conditionInput.length > MAX_CONDITIONS) errors.conditions = `Use at most ${MAX_CONDITIONS} conditions.`;
  if (errors.spaces || errors.conditions) return { errors };

  const spaces = spaceInput.map((row, i) => readPart(SPACE_FIELDS, row, `spaces.${i}.`, errors));
  let conditions = conditionInput.map((row, i) => readPart(CONDITION_FIELDS, row, `conditions.${i}.`, errors));

  const [[company], [type], [term], typeRows, taxRows, rows] = await inOrder([
    db.select({ currencyCode: companyCode.currencyCode, decimals: currency.decimals }).from(companyCode)
      .innerJoin(currency, eq(currency.code, companyCode.currencyCode)).where(eq(companyCode.id, companyCodeId)),
    load(db, 'contract-types', contractTypeId ? [contractTypeId] : [], companyCodeId),
    load(db, 'payment-terms', header.paymentTermId ? [header.paymentTermId] : [], companyCodeId),
    load(db, 'condition-types', idsOf(conditions, 'conditionTypeId'), companyCodeId),
    load(db, 'tax-codes', [...idsOf(conditions, 'outputTaxCodeId'), ...idsOf(conditions, 'withholdingTaxCodeId')], companyCodeId),
    spaces.length ? db.select({ id: space.id, text: sql`${building.code} || '/' || ${space.code}`, isBlocked: sql`${space.isBlocked} or ${building.isBlocked}` })
      .from(space).innerJoin(building, eq(building.id, space.buildingId))
      .where(and(eq(building.companyCodeId, companyCodeId), inArray(space.id, idsOf(spaces, 'spaceId').concat(0)))) : [],
  ]);

  const [types, taxes] = [byId(typeRows), byId(taxRows)];

  /** Marks a reference that does not exist, or that is blocked or not extended to the company code and was not used before. */
  const check = (field, value, row, usedBefore, fits = true) => {
    if (!value || errors[field]) return;
    if (!row || !fits) errors[field] = NOT_LISTED;
    else if (row.isExtended === false && !usedBefore) errors[field] = NOT_LISTED;
    else if (row.isBlocked && !usedBefore && !before?.anyBlocked) errors[field] = BLOCKED;
  };
  const same = (field, value) => before === 'any' || before?.[field] === value;
  const usedBefore = (part, field, value) => before === 'any' || Boolean(before?.[part]?.some((row) => row[field] === value));

  if (!contractTypeId) errors.contractTypeId ??= 'This field is required.';
  check('contractTypeId', contractTypeId, type, same('contractTypeId', contractTypeId));
  check('paymentTermId', header.paymentTermId, term, same('paymentTermId', header.paymentTermId));
  const known = byId(rows);
  spaces.forEach(({ spaceId }, i) => {
    check(`spaces.${i}.spaceId`, spaceId, known.get(spaceId), usedBefore('spaces', 'spaceId', spaceId));
    if (spaceId && spaces.findIndex((s) => s.spaceId === spaceId) !== i) errors[`spaces.${i}.spaceId`] = 'This space is already listed.';
  });

  conditions = conditions.map((condition, i) => {
    const at = (field) => `conditions.${i}.${field}`;
    const conditionKind = types.get(condition.conditionTypeId)?.kind;
    check(at('conditionTypeId'), condition.conditionTypeId, types.get(condition.conditionTypeId), usedBefore('conditions', 'conditionTypeId', condition.conditionTypeId));
    const c = settle(condition, conditionKind);
    for (const [field, kind] of [['outputTaxCodeId', 'output'], ['withholdingTaxCodeId', 'withholding']])
      check(at(field), c[field], taxes.get(c[field]), usedBefore('conditions', field, c[field]), taxes.get(c[field])?.kind === kind);
    if (c.spaceId && !spaces.some((s) => s.spaceId === c.spaceId)) errors[at('spaceId')] = 'Add this space first.';
    if (c.calculation === 'rent_months' && conditionKind && conditionKind !== 'deposit' && conditionKind !== 'advance')
      errors[at('calculation')] = 'Only deposits and advance rent can be a number of months of rent.';
    if (c.escalationKind) for (const field of ['escalationValue', 'escalationEveryMonths']) if (!c[field]) errors[at(field)] ??= 'This field is required.';
    const start = c.validFrom ?? header.startDate;
    if (c.firstIncreaseOn && start && c.firstIncreaseOn <= start) errors[at('firstIncreaseOn')] ??= 'Choose a date after the condition starts.';
    if (conditionKind === 'advance') for (const field of ['applyTo', 'applyMonths']) if (!c[field]) errors[at(field)] ??= 'This field is required.';
    for (const field of ['validFrom', 'validTo'])
      if (c[field] && header.startDate && header.endDate && (c[field] < header.startDate || c[field] > header.endDate)) errors[at(field)] ??= 'Choose a date within the lease.';
    return { ...c, kind: conditionKind };
  });

  const result = {
    errors,
    terms: { ...header, spaces, conditions, proration: proration ?? type?.proration, currencyCode: company?.currencyCode },
    decimals: company?.decimals ?? 2,
  };
  if (Object.keys(errors).length || !company) return result;
  const settings = { decimals: result.decimals, netDays: term?.netDays ?? 0 };
  const nameOf = (c) => types.get(c.conditionTypeId)?.name ?? c.conditionTypeIdText;
  const named = (schedule, from) => ({ ...schedule, items: schedule.items.map(({ id: _id, ...i }) => ({ ...i, conditionName: nameOf(from[i.conditionIndex]), conditionKind: from[i.conditionIndex].kind })) });
  if (!change) {
    const schedule = calculateSchedule({ ...result.terms, ...settings, taxRateOn: await taxRates(db, [...taxes.keys()]) });
    return { ...result, errors: schedule.errors, schedule: named(schedule, conditions) };
  }

  const versions = [...change.versions, { effectiveFrom: change.effectiveFrom, terms: result.terms }];
  const { early, past } = buildSegments(versions);
  for (const index of early) errors[`conditions.${index}.validFrom`] = `Changed terms cannot start before ${change.effectiveFrom}.`;
  const lastDay = addDays(change.effectiveFrom, -1);
  for (const { index, endedOn } of past) {
    errors[`conditions.${index}.validTo`] = endedOn && endedOn < lastDay ? `This ended on ${endedOn}. Keep that date, and add a new condition for later months.`
      : `Choose ${lastDay} or a later date. What applied before this change stays as agreed.`;
  }
  if (Object.keys(errors).length) return result;
  const used = versions.flatMap((v) => v.terms.conditions);
  const schedule = changeSchedule({
    versions, items: change.items, endsEarly: change.endsEarly, ...settings,
    taxRateOn: await taxRates(db, [...idsOf(used, 'outputTaxCodeId'), ...idsOf(used, 'withholdingTaxCodeId')]),
  });
  return { ...result, errors: schedule.errors, schedule: named(schedule, schedule.segments) };
}

async function taxRates(db, ids) {
  const rates = ids.length ? await db.select().from(taxRate).where(inArray(taxRate.taxCodeId, ids)) : [];
  return (id, date) => rates.find((r) => r.taxCodeId === id && r.validFrom <= date && (!r.validTo || r.validTo >= date))?.rate ?? null;
}
