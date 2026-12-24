import Big from 'big.js';
import { addDays, addMonths, dayOfMonth, daysInMonth, earlier, later, parts, shiftMonth } from './dates.js';

/*
 * Turns lease terms into the list of amounts to bill. No database access and no clock:
 * the same terms always give the same schedule.
 *
 * - Billing periods are whole calendar months. The first and last month may be partial.
 * - Amounts of repeating conditions are per month, whatever the billing frequency.
 * - Money is rounded once per item, after everything in it has been added up.
 */

const Money = Big();
Money.DP = 24;
Money.RM = Big.roundHalfUp;

const MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
export const MAX_ITEMS = 12_000;

/** Share of a month between two of its days. Shares of adjoining days always add up to one whole month. */
function monthShare(from, to, proration) {
  const [year, month, first] = parts(from);
  const last = parts(to)[2];
  const length = daysInMonth(year, month);
  if (proration === 'actual') return { days: last - first + 1, of: length };
  const position = (day) => (day >= length ? 30 : Math.min(day, 30));
  return { days: position(last) - position(first - 1), of: 30 };
}

/** The rate after one more increase. `first` is the rate at the start. */
function increase({ escalationKind, escalationValue, escalationCompounds }, rate, first) {
  if (escalationKind === 'amount') return rate.plus(escalationValue);
  // Far more digits than any currency has, but not an ever-growing number of them.
  return rate.plus((escalationCompounds ? rate : first).times(escalationValue).div(100)).round(Money.DP);
}

/** The day of an increase, counted from 1. All follow the first one, which is one interval after the start unless a date was agreed. */
export const increaseDate = ({ escalationEveryMonths: every, firstIncreaseOn }, from, step) =>
  (firstIncreaseOn ? addMonths(firstIncreaseOn, (step - 1) * every) : addMonths(from, step * every));

/** The rate of a condition on a day, with the increases up to then. */
export function rateOn(condition, from, day) {
  const first = new Money(condition.amount);
  let rate = first;
  if (condition.escalationKind) for (let step = 1; increaseDate(condition, from, step) <= day; step += 1) rate = increase(condition, rate, first);
  return rate;
}

/** Stretches of a condition with one monthly amount. Rent-free months are left out. */
function amountPeriods(condition, from, to, { rate, quantity }) {
  const every = condition.escalationKind ? condition.escalationEveryMonths : 0;
  const chargedFrom = condition.freeMonths ? addMonths(from, condition.freeMonths) : from;
  const out = [];
  let current = rate;
  for (let step = 0; ; step += 1) {
    const start = every && step ? increaseDate(condition, from, step) : from;
    if (start > to) break;
    const end = every ? earlier(addDays(increaseDate(condition, from, step + 1), -1), to) : to;
    if (end >= chargedFrom) out.push({ from: later(start, chargedFrom), to: end, amount: current.times(quantity) });
    if (!every) break;
    current = increase(condition, current, rate);
  }
  return out;
}

/** Calendar months from one date to another, grouped by billing frequency. */
function* billingPeriods(from, to, length) {
  const [year, month] = parts(from);
  for (let step = 0; ; step += length) {
    const first = shiftMonth(year, month, step);
    const start = dayOfMonth(...first, 1);
    if (start > to) return;
    const months = Array.from({ length }, (_, i) => shiftMonth(...first, i));
    yield { from: later(start, from), to: earlier(dayOfMonth(...months.at(-1), 31), to), months };
  }
}

function billingDate({ timing, billingDay }, from, to) {
  if (timing === 'arrears') return billingDay ? dayOfMonth(...shiftMonth(...parts(to).slice(0, 2), 1), billingDay) : to;
  return billingDay ? later(dayOfMonth(...parts(from).slice(0, 2), billingDay), from) : from;
}

/**
 * @param {object} terms
 * @param {string} terms.startDate first day of the lease
 * @param {string} terms.endDate last day of the lease
 * @param {number} terms.decimals decimals of the currency
 * @param {'actual' | '30_360'} terms.proration how partial months are counted
 * @param {number} terms.netDays days from billing to due date
 * @param {{ spaceId: number, area: string | null }[]} terms.spaces
 * @param {object[]} terms.conditions see the term_condition table. Those of a changed contract may also say what applies to them alone:
 *   `spaces`, `chargeFrom` (nothing is billed for earlier days) and `rentFrom` (the day whose rent counts for "months of rent")
 * @param {{ before: string, items: object[] }} [terms.settled] advance rent already set against rent or given back before a day, which stays as it is
 * @param {boolean} [terms.returnUnused] gives back advance rent that no rent is left for, instead of reporting it
 * @param {(taxCodeId: number, date: string) => string | null} terms.taxRateOn percentage valid on a date
 * @returns {{ items: object[], totals: object, errors: Record<string, string> }} errors by field, such as "conditions.0.amount"
 */
export function calculateSchedule({ startDate, endDate, decimals, proration, netDays, spaces, conditions, taxRateOn, settled = { before: '', items: [] }, returnUnused = false }) {
  const errors = {};
  const items = [];
  const round = (value) => value.round(decimals);
  const zero = new Money(0);
  const fail = (index, field, message) => { errors[`conditions.${index}.${field}`] ??= message; };

  const areaFor = ({ spaceId, spaces: own = spaces }) => {
    const chosen = spaceId ? own.filter((s) => s.spaceId === spaceId) : own;
    if (!chosen.length || chosen.some((s) => !s.area)) return null;
    return chosen.reduce((sum, s) => sum.plus(s.area), zero);
  };

  const starts = (c) => c.validFrom ?? startDate;

  const ends = (c) => (c.validTo ? earlier(c.validTo, endDate) : endDate);

  /** Rate before any increase, and what it is multiplied by: an area, a month's rent, or one. */
  const baseAmount = (condition, index) => {
    const rate = new Money(condition.amount);
    if (condition.calculation === 'fixed') return { rate, quantity: new Money(1) };
    if (condition.calculation === 'rent_months') {
      const day = condition.rentFrom ?? startDate;
      const monthly = conditions.reduce((sum, c, i) => {
        if (c.kind !== 'rent' || c.frequency === 'one_time' || later(starts(c), c.chargeFrom ?? '') > day || ends(c) < day) return sum;
        return sum.plus(rateOn(c, starts(c), day).times(baseAmount(c, i).quantity));
      }, zero);
      if (monthly.eq(0)) fail(index, 'calculation', 'Add a rent that starts on the first day first.');
      return { rate, quantity: monthly };
    }
    const area = areaFor(condition);
    if (!area) fail(index, 'calculation', spaces.length ? 'Enter the area of the space first.' : 'Add a space first.');
    return { rate, quantity: area ?? zero };
  };

  const percentOf = (net, taxCodeId, date, index, field) => {
    if (!taxCodeId) return zero;
    const rate = taxRateOn(taxCodeId, date);
    if (rate === null || rate === undefined) {
      fail(index, field, `This tax code has no rate on ${date}.`);
      return zero;
    }
    return round(net.times(rate).div(100));
  };

  const add = (index, itemKind, period, billing, net, tax, withholding, months = 1) => {
    items.push({ conditionIndex: index, itemKind, periodFrom: period.from, periodTo: period.to, billingDate: billing, dueDate: addDays(billing, netDays), net, tax, withholding, months });
  };
  const bill = (index, period, billing, exact, months) => {
    const { outputTaxCodeId, withholdingTaxCodeId } = conditions[index];
    const net = round(exact);
    if (net.eq(0)) return;
    add(index, 'billing', period, billing, net, percentOf(net, outputTaxCodeId, billing, index, 'outputTaxCodeId'),
      percentOf(net, withholdingTaxCodeId, billing, index, 'withholdingTaxCodeId'), months);
  };

  for (const [index, condition] of conditions.entries()) {
    const from = starts(condition);
    const to = ends(condition);
    const base = baseAmount(condition, index);
    if (condition.frequency === 'one_time') {
      bill(index, { from, to: from }, from, base.rate.times(base.quantity));
      continue;
    }
    const stretches = amountPeriods(condition, from, to, base);
    for (const period of billingPeriods(from, to, MONTHS[condition.frequency])) {
      if (condition.chargeFrom) period.from = later(period.from, condition.chargeFrom);
      let exact = zero;
      let first = null;
      for (const [year, month] of period.months) {
        const [monthFrom, monthTo] = [dayOfMonth(year, month, 1), dayOfMonth(year, month, 31)];
        for (const stretch of stretches) {
          const start = later(later(stretch.from, monthFrom), period.from);
          const end = earlier(earlier(stretch.to, monthTo), period.to);
          if (start > end) continue;
          const { days, of } = monthShare(start, end, proration);
          exact = exact.plus(stretch.amount.times(days).div(of));
          first ??= start;
        }
      }
      if (first) bill(index, { from: first, to: period.to }, billingDate(condition, first, period.to), exact, period.months.length);
      if (items.length > MAX_ITEMS) return { items: [], totals: null, errors: { conditions: 'This schedule has too many lines. Shorten the lease or bill less often.' } };
    }
  }

  const rentBillings = groupRent(items, conditions);
  for (const [index, condition] of conditions.entries()) if (condition.kind === 'advance') applyAdvance(index, condition);

  /** Advance rent used before the change stays where it was, as far as that rent is still billed. */
  function applySettled(index, advance) {
    const sum = { net: zero, tax: zero, withholding: zero, months: 0 };
    for (const item of settled.items.filter((i) => i.conditionIndex === index)) {
      const isReturn = item.itemKind === 'advance_returned';
      const candidates = isReturn ? [] : rentBillings.filter((r) => r.billingDate === item.billingDate && r.period.from === item.periodFrom);
      // Rents with different periods can be billed on one day. A change may have shortened the period.
      const rent = candidates.findLast((r) => r.period.to <= item.periodTo) ?? candidates[0];
      if (!rent && !isReturn) continue;
      const wanted = new Money(item.net).times(-1);
      const net = [wanted, ...(rent ? [rent.open] : []), advance.net.minus(sum.net)].reduce((a, b) => (a.lt(b) ? a : b));
      if (net.lte(0)) continue;
      const part = (value) => round(new Money(value).times(net).div(wanted));
      const [tax, withholding] = [part(item.tax), part(item.withholding)];
      if (isReturn) add(index, item.itemKind, { from: item.periodFrom, to: item.periodTo }, item.billingDate, net.times(-1), tax, withholding);
      else {
        add(index, item.itemKind, rent.period, rent.billingDate, net.times(-1), tax, withholding);
        rent.open = rent.open.minus(net);
      }
      Object.assign(sum, { net: sum.net.plus(net), tax: sum.tax.minus(tax), withholding: sum.withholding.minus(withholding), months: sum.months + (rent?.months ?? 0) });
    }
    return sum;
  }

  /**
   * Sets advance rent against the first or last rent billings, one month's part at a time.
   * What a short month cannot take moves on to the next, so the advance is always used up.
   */
  function applyAdvance(index, { applyTo, applyMonths }) {
    const advance = items.find((i) => i.conditionIndex === index && i.itemKind === 'billing');
    if (!advance) return;
    const part = round(advance.net.div(applyMonths));
    const free = rentBillings.filter((r) => r.period.from >= settled.before);
    const order = applyTo === 'first' ? free : free.reverse();
    const before = applySettled(index, advance);
    let used = before.net;
    let monthsUsed = before.months;
    let given = { tax: before.tax, withholding: before.withholding };
    for (const rent of order) {
      const open = advance.net.minus(used);
      if (open.lte(0)) break;
      monthsUsed += rent.months;
      // From the planned last month on, everything that is still open may be used.
      const wanted = monthsUsed >= applyMonths ? open : part.times(rent.months);
      const net = [wanted, open, rent.open].reduce((a, b) => (a.lt(b) ? a : b));
      if (net.lte(0)) continue;
      used = used.plus(net);
      rent.open = rent.open.minus(net);
      // Tax goes back in proportion; the last part takes the rounding difference.
      const share = (total) => round(total.times(used).div(advance.net));
      const now = { tax: share(advance.tax), withholding: share(advance.withholding) };
      add(index, 'advance_applied', rent.period, rent.billingDate, net.times(-1), given.tax.minus(now.tax), given.withholding.minus(now.withholding));
      given = now;
    }
    if (used.lt(advance.net) && returnUnused) {
      add(index, 'advance_returned', { from: endDate, to: endDate }, endDate, used.minus(advance.net), given.tax.minus(advance.tax), given.withholding.minus(advance.withholding));
    } else if (used.lt(advance.net)) fail(index, 'amount', 'The advance is more than the rent it can be applied to.');
  }

  items.sort((a, b) => (a.billingDate < b.billingDate ? -1 : a.billingDate > b.billingDate ? 1 : a.conditionIndex - b.conditionIndex));
  const text = (value) => value.toFixed(decimals);
  return {
    errors,
    totals: summarize(items, conditions, decimals),
    items: items.map(({ months, ...i }) => ({
      ...i, net: text(i.net), tax: text(i.tax), gross: text(i.net.plus(i.tax)), withholding: text(i.withholding),
      toCollect: text(i.net.plus(i.tax).minus(i.withholding)),
    })),
  };
}

/** Rent billed together on one date for one period, across conditions, in date order. */
function groupRent(items, conditions) {
  const groups = new Map();
  for (const item of items) {
    const { kind, frequency } = conditions[item.conditionIndex];
    if (kind !== 'rent' || frequency === 'one_time') continue;
    const key = `${item.periodFrom} ${item.periodTo} ${item.billingDate}`;
    const group = groups.get(key) ?? { period: { from: item.periodFrom, to: item.periodTo }, billingDate: item.billingDate, months: item.months, open: new Money(0) };
    group.open = group.open.plus(item.net);
    groups.set(key, group);
  }
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, group]) => group);
}

/**
 * Totals of a schedule. Deposits are owed back to the tenant, so they are kept apart from rent and charges.
 * @param {object[]} items calculated or stored items, in billing order
 */
export function summarize(items, conditions, decimals) {
  const total = (field, keep) => items.filter(keep).reduce((sum, i) => sum.plus(i[field]), new Money(0));
  const kindOf = (i) => conditions[i.conditionIndex].kind;
  const toCollect = (keep) => total('net', keep).plus(total('tax', keep)).minus(total('withholding', keep));
  const billed = (i) => kindOf(i) !== 'deposit';
  const values = {
    rent: total('net', (i) => kindOf(i) === 'rent'),
    net: total('net', billed), tax: total('tax', billed), withholding: total('withholding', billed), toCollect: toCollect(billed),
    deposit: total('net', (i) => !billed(i)),
    firstBilling: toCollect((i) => i.billingDate === items[0].billingDate),
  };
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.toFixed(decimals)]));
}
