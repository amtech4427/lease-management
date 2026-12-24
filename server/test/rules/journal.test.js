import { describe, expect, it } from 'vitest';
import { buildJournals, reverseLines, split, sum } from '../../src/rules/journal.js';

const [AR, OFFICE, RETAIL, DEPOSIT, ADVANCE, VAT] = [1, 2, 3, 4, 5, 6];
const TYPES = { rent: 10, deposit: 11, advance: 12 };
const accounts = {
  receivable: () => AR, isIncome: (id) => [OFFICE, RETAIL].includes(id), outputTax: (code) => (code === 7 ? VAT : null),
  condition: (type, spaceType) => ({ 10: spaceType === 21 ? RETAIL : OFFICE, 11: DEPOSIT, 12: ADVANCE })[type] ?? null,
};
const office = { spaceId: 1, area: '100.0000', spaceTypeId: 20, costCenterId: 30, profitCenterId: 40 };
const shop = { spaceId: 2, area: '50.0000', spaceTypeId: 21, costCenterId: 30, profitCenterId: 40 };
let nextId = 0;
const item = (kind, net, tax = '0', more = {}) => ({
  id: nextId += 1, itemKind: 'billing', periodFrom: '2026-01-01', periodTo: '2026-01-31', billingDate: '2026-01-01', dueDate: '2026-01-06', net, tax, withholding: '0.0000',
  contract: { id: 1, partnerId: 9 }, spaces: [office], ...more,
  condition: { conditionTypeId: TYPES[kind], name: kind, spaceId: null, outputTaxCodeId: tax === '0' ? null : 7, withholdingTaxCodeId: 8, ...more.condition },
});
const build = (items, more) => buildJournals({ items, accounts, decimals: 2, ...more });
const short = ({ lines }) => lines.map((l) => [l.glAccountId, l.debit, l.credit]);
const isBalanced = ({ lines, totalAmount }) => sum(lines, 'debit') === sum(lines, 'credit') && sum(lines, 'debit') === totalAmount;

describe('split', () => {
  it('always adds up to the whole amount', () => {
    expect(split('100', ['1', '1', '1'], 2).map(String)).toEqual(['33.33', '33.34', '33.33']);
    expect(split('-100', ['1', '1', '1'], 2).map(String)).toEqual(['-33.33', '-33.34', '-33.33']);
    expect(split('100', ['1', '1', '1'], 0).map(String)).toEqual(['33', '34', '33']);
    expect(split('0.01', ['1', '1'], 2).reduce((a, b) => a.plus(b)).toString()).toBe('0.01');
  });
});

describe('journals', () => {
  it('posts rent as receivable, income and output tax', () => {
    const { entries: [entry], problems } = build([item('rent', '100000.0000', '12000.0000', { withholding: '5000.0000' })]);
    expect(problems).toEqual([]);
    expect(short(entry)).toEqual([[AR, '112000.0000', '0.0000'], [OFFICE, '0.0000', '100000.0000'], [VAT, '0.0000', '12000.0000']]);
    expect(entry).toMatchObject({ documentDate: '2026-01-01', totalAmount: '112000.0000' });
    expect(entry.lines[0]).toMatchObject({ dueDate: '2026-01-06', withholding: '5000.0000', withholdingTaxCodeId: 8, text: 'rent, 2026-01-01 to 2026-01-31' });
    expect(entry.lines[1]).toMatchObject({ costCenterId: 30, profitCenterId: 40, taxCodeId: 7 });
    expect(entry.lines[2]).toMatchObject({ taxBase: '100000.0000', taxCodeId: 7 });
  });

  it('keeps a deposit as a liability, without centers', () => {
    const { entries: [entry] } = build([item('deposit', '300000.0000')]);
    expect(short(entry)).toEqual([[AR, '300000.0000', '0.0000'], [DEPOSIT, '0.0000', '300000.0000']]);
    expect(entry.lines[1]).toMatchObject({ costCenterId: null, profitCenterId: null });
  });

  it('releases advance rent against what the tenant owes for the month', () => {
    const { entries } = build([item('rent', '1000.0000', '120.0000'), item('advance', '-1000.0000', '-120.0000', { itemKind: 'advance_applied' })]);
    expect(entries).toHaveLength(1);
    expect(short(entries[0]).slice(3)).toEqual([[AR, '0.0000', '1120.0000'], [ADVANCE, '1000.0000', '0.0000'], [VAT, '120.0000', '0.0000']]);
    expect(isBalanced(entries[0])).toBe(true);
  });

  it('divides an amount for several spaces by area between their accounts', () => {
    const { entries: [entry] } = build([item('rent', '1000.0000', '0', { spaces: [office, shop] })]);
    expect(short(entry)).toEqual([[AR, '1000.0000', '0.0000'], [OFFICE, '0.0000', '666.6700'], [RETAIL, '0.0000', '333.3300']]);
    expect(isBalanced(entry)).toBe(true);
  });

  it('uses only the space a condition is for, and equal parts when an area is missing', () => {
    expect(short(build([item('rent', '90.0000', '0', { spaces: [office, shop], condition: { spaceId: 2 } })]).entries[0])[1]).toEqual([RETAIL, '0.0000', '90.0000']);
    expect(short(build([item('rent', '90.0000', '0', { spaces: [office, { ...shop, area: null }] })]).entries[0]).slice(1)).toEqual([[OFFICE, '0.0000', '45.0000'], [RETAIL, '0.0000', '45.0000']]);
  });

  it('makes one line for spaces with the same account and centers', () => {
    expect(build([item('rent', '10.0000', '0', { spaces: [office, { ...office, spaceId: 3 }] })]).entries[0].lines).toHaveLength(2);
    expect(build([item('rent', '10.0000', '0', { spaces: [office, { ...office, spaceId: 3, profitCenterId: 41 }] })]).entries[0].lines).toHaveLength(3);
  });

  it('makes one journal for each contract and billing date', () => {
    const { entries } = build([item('rent', '1.0000'), item('rent', '1.0000', '0', { billingDate: '2026-02-01' }), item('rent', '1.0000', '0', { contract: { id: 2, partnerId: 9 } })]);
    expect(entries.map((e) => [e.contractId, e.documentDate])).toEqual([[1, '2026-01-01'], [1, '2026-02-01'], [2, '2026-01-01']]);
  });

  it('lists each missing account once', () => {
    const none = { receivable: () => null, condition: () => null, outputTax: () => null, isIncome: () => false };
    const { problems } = build([item('rent', '1.0000', '0.1200'), item('rent', '1.0000', '0.1200')], { accounts: none });
    expect(problems).toEqual([{ accountKey: 'receivable' }, { accountKey: 'condition', conditionTypeId: 10, spaceTypeId: 20 }, { accountKey: 'output_tax', taxCodeId: 7 }]);
  });

  it('reverses by exchanging debit and credit', () => {
    const { entries: [entry] } = build([item('rent', '100.0000', '12.0000', { withholding: '5.0000' })]);
    const lines = reverseLines(entry.lines);
    expect(short({ lines })).toEqual([[AR, '0.0000', '112.0000'], [OFFICE, '100.0000', '0.0000'], [VAT, '12.0000', '0.0000']]);
    expect(lines[0].withholding).toBe('-5.0000');
  });
});
