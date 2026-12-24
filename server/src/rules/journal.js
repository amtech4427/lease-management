import Big from 'big.js';

/*
 * Turns lines of the payment schedule into balanced journals. No database access and no clock.
 *
 * Every line posts the same way: the tenant owes it (debit receivable), and it is income, a deposit or advance rent
 * (credit), plus output tax (credit). A negative line, such as advance rent set against a month, swaps the sides.
 * Withholding tax is not posted: the ERP records it when the tenant pays.
 */

const zero = new Big(0);

/**
 * Splits an amount in proportion to weights. Each part is rounded, and the parts always add up to the amount.
 * @param {string | Big} amount
 * @param {(string | Big)[]} weights at least one above zero
 */
export function split(amount, weights, decimals) {
  const total = weights.reduce((sum, w) => sum.plus(w), zero);
  let weight = zero;
  let given = zero;
  return weights.map((w) => {
    weight = weight.plus(w);
    const upTo = new Big(amount).times(weight).div(total).round(decimals, Big.roundHalfUp);
    const part = upTo.minus(given);
    given = upTo;
    return part;
  });
}

const side = (amount) => (amount.gt(0) ? { debit: amount.toFixed(4), credit: '0.0000' } : { debit: '0.0000', credit: amount.times(-1).toFixed(4) });

/** The spaces a condition is for. Without an area for each of them, they count the same. */
function sharesOf({ condition, spaces }) {
  const chosen = condition.spaceId ? spaces.filter((s) => s.spaceId === condition.spaceId) : spaces;
  const measured = chosen.every((s) => s.area);
  return chosen.map((s) => ({ ...s, weight: measured ? s.area : '1' }));
}

/**
 * @param {object[]} items schedule lines, each with its `contract`, `condition` and the `spaces` leased with it
 * @param {{ receivable: (item: object) => number | null, condition: (conditionTypeId: number, spaceTypeId: number) => number | null, outputTax: (taxCodeId: number) => number | null }} accounts
 * @param {(accountId: number) => boolean} accounts.isIncome accounts whose lines carry cost and profit centers
 * @returns {{ entries: object[], problems: object[] }} one entry for each contract and billing date; `problems` lists accounts that are missing
 */
export function buildJournals({ items, accounts, decimals }) {
  const entries = new Map();
  const problems = new Map();
  const missing = (problem) => { problems.set(JSON.stringify(problem), problem); return null; };

  for (const item of items) {
    const { condition, contract } = item;
    const [net, tax] = [new Big(item.net), new Big(item.tax)];
    const common = { cashFlowItemId: item.id, text: textOf(item) };
    const lines = [{
      ...common, lineKind: 'receivable', glAccountId: accounts.receivable(item) ?? missing({ accountKey: 'receivable' }), ...side(net.plus(tax)), dueDate: item.dueDate,
      ...(new Big(item.withholding).eq(0) ? {} : { withholdingTaxCodeId: condition.withholdingTaxCodeId, withholding: item.withholding }),
    }];

    // Spaces that end up on the same account and the same centers share one line.
    const groups = new Map();
    for (const { spaceTypeId, costCenterId, profitCenterId, weight } of sharesOf(item)) {
      const glAccountId = accounts.condition(condition.conditionTypeId, spaceTypeId) ?? missing({ accountKey: 'condition', conditionTypeId: condition.conditionTypeId, spaceTypeId });
      const centers = glAccountId && accounts.isIncome(glAccountId) ? { costCenterId, profitCenterId } : { costCenterId: null, profitCenterId: null };
      const key = JSON.stringify([glAccountId, centers]);
      const group = groups.get(key) ?? { glAccountId, ...centers, weight: zero };
      groups.set(key, { ...group, weight: group.weight.plus(weight) });
    }
    const shares = [...groups.values()];
    split(net, shares.map((s) => s.weight), decimals).forEach((part, i) => {
      const { weight: _weight, ...share } = shares[i];
      if (!part.eq(0)) lines.push({ ...common, lineKind: 'condition', ...share, ...side(part.times(-1)), taxCodeId: condition.outputTaxCodeId });
    });
    if (!tax.eq(0)) {
      lines.push({
        ...common, lineKind: 'output_tax', ...side(tax.times(-1)), taxCodeId: condition.outputTaxCodeId, taxBase: net.abs().toFixed(4),
        glAccountId: accounts.outputTax(condition.outputTaxCodeId) ?? missing({ accountKey: 'output_tax', taxCodeId: condition.outputTaxCodeId }),
      });
    }

    const key = `${contract.id} ${item.billingDate}`;
    if (!entries.has(key)) entries.set(key, { contractId: contract.id, partnerId: contract.partnerId, documentDate: item.billingDate, lines: [] });
    entries.get(key).lines.push(...lines);
  }
  return {
    problems: [...problems.values()],
    entries: [...entries.values()].map((entry) => ({ ...entry, lines: entry.lines.map((line, i) => ({ lineNo: i + 1, ...line })), totalAmount: sum(entry.lines, 'debit') })),
  };
}

const KIND_TEXT = { billing: '', advance_applied: ' applied', advance_returned: ' returned' };
const textOf = ({ condition, itemKind, periodFrom, periodTo }) =>
  `${condition.name.slice(0, 120)}${KIND_TEXT[itemKind]}, ${periodFrom === periodTo ? periodFrom : `${periodFrom} to ${periodTo}`}`;

export const sum = (rows, field) => rows.reduce((total, row) => total.plus(row[field] ?? 0), zero).toFixed(4);

/** The same lines with debit and credit exchanged. */
export const reverseLines = (lines) => lines.map(({ debit, credit, withholding, ...line }) => ({
  ...line, debit: credit, credit: debit, withholding: withholding && new Big(withholding).times(-1).toFixed(4),
}));
