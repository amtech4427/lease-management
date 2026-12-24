import { and, asc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import {
  building, cashFlowItem, conditionType, currency, paymentTerm, space, spaceType, taxCode, termCondition, termSet, termSpace,
} from '../db/schema/index.js';
import { summarize } from '../rules/schedule.js';
import { inOrder } from './offerTerms.js';

/* Reading, copying and keeping commercial terms. Offers and contracts store them the same way. */

export const codeAndName = (table) => sql`${table.code} || ' – ' || ${table.name}`;

export async function loadTerms(db, termSetId) {
  const [[head], spaces, conditions] = await inOrder([
    db.select({
      startDate: termSet.startDate, endDate: termSet.endDate, currencyCode: termSet.currencyCode, proration: termSet.proration,
      decimals: currency.decimals, paymentTermId: termSet.paymentTermId, paymentTermIdText: codeAndName(paymentTerm),
    }).from(termSet).innerJoin(currency, eq(currency.code, termSet.currencyCode)).leftJoin(paymentTerm, eq(paymentTerm.id, termSet.paymentTermId))
      .where(eq(termSet.id, termSetId)),
    db.select({
      spaceId: termSpace.spaceId, area: termSpace.area, spaceText: sql`${building.code} || '/' || ${space.code}`, spaceName: space.name,
      buildingName: building.name, spaceTypeText: spaceType.name,
    }).from(termSpace).innerJoin(space, eq(space.id, termSpace.spaceId)).innerJoin(building, eq(building.id, space.buildingId))
      .innerJoin(spaceType, eq(spaceType.id, space.spaceTypeId)).where(eq(termSpace.termSetId, termSetId)).orderBy(asc(termSpace.id)),
    db.select({
      row: termCondition, kind: conditionType.kind, conditionTypeIdText: conditionType.name,
      outputTaxCodeIdText: sql`(select ${codeAndName(taxCode)} from ${taxCode} where ${taxCode.id} = ${termCondition.outputTaxCodeId})`,
      withholdingTaxCodeIdText: sql`(select ${codeAndName(taxCode)} from ${taxCode} where ${taxCode.id} = ${termCondition.withholdingTaxCodeId})`,
    }).from(termCondition).innerJoin(conditionType, eq(conditionType.id, termCondition.conditionTypeId))
      .where(eq(termCondition.termSetId, termSetId)).orderBy(asc(termCondition.lineNo)),
  ]);
  const { decimals, ...terms } = head;
  return { decimals, terms: { ...terms, spaces, conditions: conditions.map(({ row: { termSetId: _set, lineNo: _line, ...row }, ...texts }) => ({ ...row, ...texts })) } };
}

/** What the check needs from saved terms, without the texts. */
export const plainTerms = ({ startDate, endDate, paymentTermId, spaces, conditions }) => ({
  startDate, endDate, paymentTermId,
  spaces: spaces.map(({ spaceId, area }) => ({ spaceId, area })),
  conditions: conditions.map(({ id, kind, conditionTypeIdText, outputTaxCodeIdText, withholdingTaxCodeIdText, ...condition }) => condition),
});

/** Stored lines of one set of terms, or of the versions of a contract, each with its condition. Lines that one of these versions replaced are left out. */
export const storedLines = (db, termSetIds) => db.select({
  id: cashFlowItem.id, itemKind: cashFlowItem.itemKind, periodFrom: cashFlowItem.periodFrom, periodTo: cashFlowItem.periodTo, billingDate: cashFlowItem.billingDate,
  dueDate: cashFlowItem.dueDate, net: cashFlowItem.net, tax: cashFlowItem.tax, withholding: cashFlowItem.withholding, status: cashFlowItem.status, journalId: cashFlowItem.journalEntryId,
  condition: {
    id: termCondition.id, name: conditionType.name, kind: conditionType.kind, conditionTypeId: termCondition.conditionTypeId, spaceId: termCondition.spaceId,
    outputTaxCodeId: termCondition.outputTaxCodeId, withholdingTaxCodeId: termCondition.withholdingTaxCodeId, validFrom: termCondition.validFrom, startDate: termSet.startDate,
  },
}).from(cashFlowItem).innerJoin(termCondition, eq(termCondition.id, cashFlowItem.conditionId)).innerJoin(conditionType, eq(conditionType.id, termCondition.conditionTypeId))
  .innerJoin(termSet, eq(termSet.id, cashFlowItem.termSetId)).where(and(inArray(cashFlowItem.termSetId, termSetIds), or(isNull(cashFlowItem.replacedById), notInArray(cashFlowItem.replacedById, termSetIds))))
  .orderBy(asc(cashFlowItem.billingDate), asc(cashFlowItem.termSetId), asc(cashFlowItem.lineNo));

/**
 * The day whose spaces a schedule line is posted to: the first of its period. Advance rent leaves the account it was billed to,
 * so what is applied or given back keeps the spaces of the advance itself.
 */
export const spacesDay = ({ itemKind, periodFrom, condition }) => (itemKind === 'billing' ? periodFrom : condition.validFrom ?? condition.startDate);

export async function storedSchedule(db, termSetIds, decimals) {
  const lines = await storedLines(db, termSetIds);
  const conditions = [...new Map(lines.map(({ condition }) => [condition.id, condition])).values()].sort((a, b) => a.id - b.id);
  const index = new Map(conditions.map((c, i) => [c.id, i]));
  const items = lines.map(({ id, status, journalId, condition, ...item }) => ({ ...item, ...(journalId ? { journalId } : {}), conditionIndex: index.get(condition.id), conditionName: condition.name, conditionKind: condition.kind }));
  return { items: withTotals(items, decimals), totals: items.length ? summarize(items, conditions, decimals) : null, errors: {} };
}

/** Stored amounts have four decimals; people see those of the currency, with the sums of each line. */
export function withTotals(items, decimals) {
  const scale = 10n ** BigInt(4 - decimals);
  const units = (value) => BigInt(value.replace('.', '')) / scale;
  const text = (value) => {
    if (!decimals) return String(value);
    const digits = String(value < 0n ? -value : value).padStart(decimals + 1, '0');
    return `${value < 0n ? '-' : ''}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
  };
  return items.map((i) => {
    const [net, tax, withholding] = [units(i.net), units(i.tax), units(i.withholding)];
    return { ...i, net: text(net), tax: text(tax), gross: text(net + tax), withholding: text(withholding), toCollect: text(net + tax - withholding) };
  });
}

export async function insertTerms(tx, termSetId, { spaces, conditions }) {
  if (spaces.length) await tx.insert(termSpace).values(spaces.map((row) => ({ ...row, termSetId })));
  if (conditions.length) await tx.insert(termCondition).values(conditions.map(({ kind, ...row }, i) => ({ ...row, termSetId, lineNo: i + 1 })));
}
/** The part of the terms kept in term_set itself. */
export const termHead = ({ startDate, endDate, paymentTermId, proration, currencyCode }) => ({ startDate, endDate, paymentTermId, proration, currencyCode });

/** Keeps a calculated schedule. From then on it is read from here and never calculated again. `conditionIds` has one entry for each condition it was calculated from. */
export async function storeSchedule(tx, termSetId, conditionIds, items) {
  const rows = items.map(({ conditionIndex, conditionName, conditionKind, gross, toCollect, ...item }, i) => ({ ...item, termSetId, conditionId: conditionIds[conditionIndex], lineNo: i + 1 }));
  for (let i = 0; i < rows.length; i += 1000) await tx.insert(cashFlowItem).values(rows.slice(i, i + 1000));
}

const number = (value) => value.replace(/\.?0+$/, '');

/** Terms as short lines of text, so people can see what was agreed before and after. */
export function describeTerms(terms) {
  const spaceName = new Map(terms.spaces.map((s) => [s.spaceId, s.spaceText]));
  return {
    startDate: terms.startDate, endDate: terms.endDate, paymentTermId: terms.paymentTermIdText,
    spaces: terms.spaces.map((s) => `${s.spaceText}${s.area ? ` (${number(s.area)})` : ''}`).join('\n') || null,
    conditions: terms.conditions.map((c) => [
      `${c.conditionTypeIdText}${c.spaceId ? ` ${spaceName.get(c.spaceId)}` : ''}: ${number(c.amount)} ${c.calculation.replace('_', ' ')}`,
      c.frequency.replace('_', ' '), c.timing === 'arrears' && 'in arrears', c.billingDay && `day ${c.billingDay}`,
      c.validFrom && `from ${c.validFrom}`, c.validTo && `to ${c.validTo}`, c.freeMonths && `${c.freeMonths} months free`,
      c.escalationKind && `+${number(c.escalationValue)}${c.escalationKind === 'percent' ? '%' : ''} every ${c.escalationEveryMonths} months${c.escalationCompounds ? ' compounding' : ''}`,
      c.firstIncreaseOn && `first increase ${c.firstIncreaseOn}`,
      c.applyTo && `applied to the ${c.applyTo} ${c.applyMonths} months`,
      c.outputTaxCodeIdText, c.withholdingTaxCodeIdText,
    ].filter(Boolean).join(', ')).join('\n') || null,
  };
}

/** Removes the terms of a draft before the new ones are written. */
export async function clearTerms(tx, termSetId) {
  await tx.delete(termCondition).where(eq(termCondition.termSetId, termSetId));
  await tx.delete(termSpace).where(eq(termSpace.termSetId, termSetId));
}

/** Copies agreed terms, for a new revision or for the contract made from an offer. */
export async function copyTerms(tx, termSetId) {
  const { terms } = await loadTerms(tx, termSetId);
  const [set] = await tx.insert(termSet).values(termHead(terms)).returning();
  await insertTerms(tx, set.id, plainTerms(terms));
  return set.id;
}
