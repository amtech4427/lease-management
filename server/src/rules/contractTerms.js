import Big from 'big.js';
import { addDays, addMonths, earlier, later } from './dates.js';
import { calculateSchedule, increaseDate, rateOn, summarize } from './schedule.js';

/*
 * How the terms of several contract versions follow each other. No database access and no clock.
 *
 * Each version holds complete terms that apply from its effective date. Earlier days keep the terms they had:
 * a condition that a version leaves unchanged runs on, with its increases counted from its own start, and any
 * other ends the day before. So a condition of a new version either starts on the effective date or later,
 * or is an unchanged condition of the version before.
 */

/** Everything that makes two conditions the same agreement. Only the last day may differ. */
const SAME = [
  'conditionTypeId', 'spaceId', 'calculation', 'amount', 'frequency', 'timing', 'billingDay', 'validFrom', 'freeMonths', 'escalationKind', 'escalationValue',
  'escalationEveryMonths', 'escalationCompounds', 'firstIncreaseOn', 'applyTo', 'applyMonths', 'outputTaxCodeId', 'withholdingTaxCodeId',
];
const isSame = (a, b) => SAME.every((name) => (a[name] ?? null) === (b[name] ?? null));

const areaOf = ({ calculation, spaceId }, spaces) => {
  if (calculation !== 'per_area') return '';
  const chosen = spaces.filter((s) => !spaceId || s.spaceId === spaceId);
  return chosen.some((s) => !s.area) ? null : chosen.reduce((sum, s) => sum.plus(s.area), new Big(0)).toFixed(4);
};

/** Versions that ever applied. One that starts on or after the date of a later version was replaced before its time. */
export function chainOf(versions) {
  const chain = [];
  for (const version of versions) {
    while (chain.length && chain.at(-1).effectiveFrom >= version.effectiveFrom) chain.pop();
    chain.push(version);
  }
  return chain;
}

/**
 * All conditions that were ever charged, each with the days and spaces it is charged for.
 * @param {{ effectiveFrom: string, terms: object }[]} versions in the order they were agreed
 * @returns {{ segments: object[], early: number[], past: { index: number, endedOn: string | null }[] }} what the last version may not do:
 *   `early`: conditions that start before it applies, but are not in the one before;
 *   `past`: conditions whose last day would add or remove days before it applies, with the last day they had
 */
export function buildSegments(versions) {
  const chain = chainOf(versions);
  let segments = [];
  let early = [];
  let past = [];
  /** Last day of the lease before each version. */
  let endedOn = null;
  for (const version of chain) {
    const { effectiveFrom: from, terms: { startDate, endDate, spaces, conditions } } = version;
    const lastDay = addDays(from, -1);
    /** The last day of a condition as far as the time before this version goes. */
    const endBefore = ({ validTo }) => (validTo && validTo < lastDay ? validTo : null);
    const open = new Map(conditions.map((condition, index) => [index, condition]));
    const link = (index) => ({ version, index });
    const next = [];
    // One that also kept its last day is found first, then one that is over or runs on in both, so one that ended is not taken for a running one like it.
    const matches = new Map();
    for (const fits of [(a, b) => (a.validTo ?? null) === (b.validTo ?? null), (a, b) => endBefore(a) === endBefore(b), () => true]) {
      for (const segment of segments.filter((s) => s.isOpen && !matches.has(s))) {
        const [index, condition] = [...open].find(([, c]) => isSame(c, segment.condition) && fits(c, segment)) ?? [];
        if (!condition) continue;
        open.delete(index);
        matches.set(segment, { index, condition });
      }
    }
    past = [...matches].filter(([segment, { condition }]) => segment.frequency !== 'one_time' && endBefore(segment) !== endBefore(condition))
      .map(([segment, { index }]) => ({ index, endedOn: segment.validTo ?? null }));
    for (const segment of segments) {
      const start = later(segment.validFrom ?? startDate, segment.chargeFrom ?? startDate);
      const { index, condition } = matches.get(segment) ?? {};
      const carried = condition && { condition, isOpen: true, validTo: condition.validTo, links: [...segment.links, link(index)] };
      // What ended the day before and now runs on starts a new line, because the last one was billed for the days up to then.
      const wasOver = Boolean(endedOn) && (segment.validTo ? earlier(segment.validTo, endedOn) : endedOn) === lastDay;
      if (segment.frequency === 'one_time') {
        // What was already due stays due, also when the new terms no longer list it.
        if (start < from) next.push({ ...segment, ...carried, isOpen: Boolean(carried) });
        else if (carried) next.push({ ...segment, ...carried, spaces });
      } else if (carried && !wasOver && areaOf(segment, segment.spaces) === areaOf(segment, spaces)) next.push({ ...segment, ...carried, spaces });
      else {
        if (start < from) next.push({ ...segment, isOpen: false, validTo: segment.validTo ? earlier(segment.validTo, lastDay) : lastDay });
        if (carried) next.push({ ...segment, ...carried, spaces, chargeFrom: later(from, start) });
      }
    }
    early = [...open].filter(([, c]) => (c.validFrom ?? startDate) < from).map(([index]) => index);
    for (const [index, condition] of open) next.push({ ...condition, condition, spaces, rentFrom: from, isOpen: true, links: [link(index)] });
    segments = next;
    endedOn = endDate;
  }
  return { segments, early: chain.length > 1 ? early : [], past };
}

/** Whether a condition has nothing left to charge from this day on. */
export const isOver = ({ frequency, validFrom, validTo }, day, startDate) =>
  (frequency === 'one_time' ? (validFrom ?? startDate) < day : Boolean(validTo) && validTo < day);

/**
 * A running condition as it stands on a day: the amount reached by then, and when it increases next.
 * People change these values, instead of an amount from years ago.
 */
export function asOf(condition, day, startDate) {
  const start = condition.validFrom ?? startDate;
  if (condition.frequency === 'one_time' || start >= day) return condition;
  const validFrom = later(day, condition.freeMonths ? addMonths(start, condition.freeMonths) : start);
  const out = { ...condition, validFrom, freeMonths: 0, amount: rateOn(condition, start, validFrom).toFixed(4) };
  if (!condition.escalationKind) return out;
  let step = 1;
  while (increaseDate(condition, start, step) <= validFrom) step += 1;
  out.firstIncreaseOn = increaseDate(condition, start, step);
  // Increases on the first amount stay the same amount.
  if (condition.escalationKind === 'percent' && !condition.escalationCompounds)
    Object.assign(out, { escalationKind: 'amount', escalationValue: new Big(condition.amount).times(condition.escalationValue).div(100).toFixed(4) });
  return out;
}

const keyOf = (item, condition) => [
  item.itemKind, condition.conditionTypeId, condition.spaceId, condition.outputTaxCodeId, condition.withholdingTaxCodeId,
  item.periodFrom, item.periodTo, item.billingDate, new Big(item.net).toFixed(4),
].join('|');
const AMOUNTS = ['net', 'tax', 'withholding'];
const sameAmounts = (a, b) => a.dueDate === b.dueDate && AMOUNTS.every((name) => new Big(a[name]).eq(b[name]));

/**
 * The payment schedule of a contract after a change, compared with the one so far.
 * @param {object} input
 * @param {{ effectiveFrom: string, terms: object }[]} input.versions agreed versions, and the new one last
 * @param {object[]} input.items schedule lines in force, each with its `condition`
 * @param {boolean} input.endsEarly gives back advance rent that no rent is left for
 * @returns {{ errors: object, segments: object[], items: object[], totals: object, added: object[], replaced: object[] }}
 *   `items` is the whole schedule. Lines that stay are the stored ones, with their id.
 */
export function changeSchedule({ versions, items: stored, decimals, netDays, taxRateOn, endsEarly }) {
  const { effectiveFrom, terms: { startDate, endDate, proration, spaces } } = versions.at(-1);
  const { segments } = buildSegments(versions);
  const agreed = new Map(versions.flatMap(({ terms }) => terms.conditions).map((c) => [c.id, c]));
  /** The segment of a stored line. A line can come from a version that was replaced before its time; then the same condition in a later one stands for it. */
  const segmentOf = ({ condition }) => {
    const linked = segments.findIndex(({ links }) => links.some(({ version, index }) => version.terms.conditions[index].id === condition.id));
    return linked < 0 && agreed.has(condition.id) ? segments.findIndex((s) => isSame(s.condition, agreed.get(condition.id))) : linked;
  };
  const isAdvanceUsed = (i) => i.itemKind === 'advance_applied' || i.itemKind === 'advance_returned';
  const settled = stored.filter((i) => isAdvanceUsed(i) && i.periodFrom < effectiveFrom).map((i) => ({ ...i, conditionIndex: segmentOf(i) }));
  const { errors, items: calculated } = calculateSchedule({
    startDate, endDate, decimals, proration, netDays, spaces, conditions: segments, taxRateOn, settled: { before: effectiveFrom, items: settled }, 
    // Once an early end has given advance rent back, a later change must not ask for rent to set it against.
    returnUnused: endsEarly || stored.some((i) => i.itemKind === 'advance_returned'),
  });
  if (Object.keys(errors).length) return { errors: placeErrors(errors, segments, versions.at(-1)), segments, items: [], totals: null, added: [], replaced: [] };

  const waiting = Map.groupBy(stored, (item) => keyOf(item, item.condition));
  const items = calculated.map((item) => {
    const same = waiting.get(keyOf(item, segments[item.conditionIndex]));
    // Before the change applies, a corrected tax rate or payment term does not touch what was already agreed.
    const at = same?.findIndex((old) => item.periodFrom < effectiveFrom || sameAmounts(old, item)) ?? -1;
    return at < 0 ? item : { ...item, ...pick(same.splice(at, 1)[0], decimals) };
  });
  return { errors, segments, items, totals: summarize(items, segments, decimals), added: items.filter((i) => !i.id), replaced: [...waiting.values()].flat() };
}

/** The stored line in the form of a calculated one. */
function pick({ id, dueDate, net, tax, withholding }, decimals) {
  const [n, t, w] = [net, tax, withholding].map((value) => new Big(value));
  const text = (value) => value.toFixed(decimals);
  return { id, dueDate, net: text(n), tax: text(t), withholding: text(w), gross: text(n.plus(t)), toCollect: text(n.plus(t).minus(w)) };
}

/** Messages belong to the conditions on the screen. Those about earlier terms concern the list as a whole. */
function placeErrors(errors, segments, last) {
  const out = {};
  for (const [name, message] of Object.entries(errors)) {
    const [part, position, field] = name.split('.');
    const link = field && segments[position].isOpen ? segments[position].links.find(({ version }) => version === last) : null;
    out[link ? `${part}.${link.index}.${field}` : part] ??= message;
  }
  return out;
}
