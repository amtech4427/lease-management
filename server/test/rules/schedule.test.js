import { describe, expect, it } from 'vitest';
import { calculateSchedule } from '../../src/rules/schedule.js';

const RATES = { 1: '12', 2: '5' };
const VAT = 1;
const EWT = 2;

const rent = (more) => ({
  kind: 'rent', calculation: 'per_area', amount: '1000', frequency: 'monthly', timing: 'advance', outputTaxCodeId: VAT, withholdingTaxCodeId: EWT, ...more,
});
const once = (kind, more) => ({ kind, calculation: 'rent_months', amount: '3', frequency: 'one_time', timing: 'advance', ...more });

const run = (conditions, more = {}) => calculateSchedule({
  startDate: '2026-01-01', endDate: '2028-12-31', decimals: 2, proration: 'actual', netDays: 0,
  spaces: [{ spaceId: 1, area: '100' }], taxRateOn: (id) => RATES[id], conditions, ...more,
});
const nets = ({ items }) => items.map((i) => i.net);

describe('amounts and tax', () => {
  it('matches the worked example in the design', () => {
    const { items } = run([rent({ escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, escalationCompounds: true })]);
    expect(items).toHaveLength(36);
    expect(items[0]).toMatchObject({
      periodFrom: '2026-01-01', periodTo: '2026-01-31', billingDate: '2026-01-01', dueDate: '2026-01-01',
      net: '100000.00', tax: '12000.00', gross: '112000.00', withholding: '5000.00', toCollect: '107000.00',
    });
    expect(items[12].net).toBe('105000.00');
    expect(items[24].net).toBe('110250.00');
  });

  it('adds the areas of all spaces, or uses the one a condition names', () => {
    const spaces = [{ spaceId: 1, area: '100' }, { spaceId: 2, area: '45.5' }];
    expect(run([rent()], { spaces }).items[0].net).toBe('145500.00');
    expect(run([rent({ spaceId: 2 })], { spaces }).items[0].net).toBe('45500.00');
  });

  it('rounds to the decimals of the currency, half away from zero', () => {
    const odd = rent({ calculation: 'fixed', amount: '1000.0005', outputTaxCodeId: null, withholdingTaxCodeId: null });
    expect(run([odd], { decimals: 0 }).items[0].net).toBe('1000');
    expect(run([odd], { decimals: 3 }).items[0].net).toBe('1000.001');
    expect(run([rent({ calculation: 'fixed', amount: '0.125' })]).items[0].net).toBe('0.13');
  });

  it('uses the tax rate of the billing date', () => {
    const taxRateOn = (id, date) => (id === VAT ? (date < '2026-03-01' ? '12' : '10') : '0');
    expect(run([rent()], { taxRateOn }).items.slice(1, 3).map((i) => i.tax)).toEqual(['12000.00', '10000.00']);
  });

  it('reports a missing tax rate on the condition', () => {
    const { errors } = run([rent()], { taxRateOn: () => null });
    expect(errors['conditions.0.outputTaxCodeId']).toMatch(/2026-01-01/);
  });

  it('reports a missing area on the condition', () => {
    expect(run([rent()], { spaces: [{ spaceId: 1, area: null }] }).errors).toHaveProperty('conditions.0.calculation');
    expect(run([rent()], { spaces: [] }).errors).toHaveProperty('conditions.0.calculation');
  });
});

describe('partial months', () => {
  const partial = { startDate: '2026-01-15', endDate: '2026-04-10' };

  it('prorates by actual days', () => {
    // 17 of 31 days in January, 10 of 30 in April.
    expect(nets(run([rent()], partial))).toEqual(['54838.71', '100000.00', '100000.00', '33333.33']);
  });

  it('prorates by a 30-day month', () => {
    expect(nets(run([rent()], { ...partial, proration: '30_360' }))).toEqual(['53333.33', '100000.00', '100000.00', '33333.33']);
  });

  it('charges a full February in ordinary and leap years', () => {
    for (const proration of ['actual', '30_360'])
      for (const [year, last] of [['2027', '28'], ['2028', '29']])
        expect(nets(run([rent()], { proration, startDate: `${year}-02-01`, endDate: `${year}-02-${last}` }))).toEqual(['100000.00']);
  });

  it('prorates a leap February by its 29 days', () => {
    expect(nets(run([rent()], { startDate: '2028-02-15', endDate: '2028-02-29' }))).toEqual(['51724.14']);
  });

  it('splits a month in which the rent rises', () => {
    const { items } = run([rent({ escalationKind: 'percent', escalationValue: '10', escalationEveryMonths: 12 })], { startDate: '2026-01-15', endDate: '2027-02-28' });
    // January 2027: 14 days at 100,000 and 17 days at 110,000.
    expect(items.at(-2).net).toBe('105483.87');
    expect(items.at(-1).net).toBe('110000.00');
  });

  it('handles a lease of one day', () => {
    expect(nets(run([rent()], { startDate: '2026-01-31', endDate: '2026-01-31' }))).toEqual(['3225.81']);
  });
});

describe('escalation and rent-free months', () => {
  const yearly = (more) => nets(run([rent({ escalationEveryMonths: 12, ...more })])).filter((_, i) => i % 12 === 0);

  it('can rise on the first rent instead of compounding', () => {
    expect(yearly({ escalationKind: 'percent', escalationValue: '5', escalationCompounds: false })).toEqual(['100000.00', '105000.00', '110000.00']);
  });

  it('can rise by an amount, per unit of area when the rent is', () => {
    expect(yearly({ escalationKind: 'amount', escalationValue: '50' })).toEqual(['100000.00', '105000.00', '110000.00']);
  });

  it('leaves out rent-free months, and escalation still counts from the start', () => {
    const { items } = run([rent({ freeMonths: 2, escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12 })]);
    expect(items).toHaveLength(34);
    expect(items[0].periodFrom).toBe('2026-03-01');
    expect(items[10]).toMatchObject({ periodFrom: '2027-01-01', net: '105000.00' });
  });

  it('ends rent-free months in the middle of a month', () => {
    const { items } = run([rent({ freeMonths: 1 })], { startDate: '2026-01-15', endDate: '2026-03-31' });
    // Free until 14 February; 14 of 28 days are charged.
    expect(items.map((i) => [i.periodFrom, i.net])).toEqual([['2026-02-15', '50000.00'], ['2026-03-01', '100000.00']]);
  });

  it('counts months from a start on the 31st', () => {
    const { items } = run([rent({ escalationKind: 'percent', escalationValue: '10', escalationEveryMonths: 1, escalationCompounds: true })], { startDate: '2026-01-31', endDate: '2026-03-31' });
    // Rises on 28 February and 31 March, not on a date that drifts.
    expect(items.map((i) => i.net)).toEqual(['3225.81', '100357.14', '110354.84']);
  });

  it('stays quick when a long lease compounds every month', () => {
    const { items } = run([rent({ escalationKind: 'percent', escalationValue: '0.1', escalationEveryMonths: 1, escalationCompounds: true })], { endDate: '2075-12-31' });
    expect(items).toHaveLength(600);
    // 100,000 x 1.001^599
    expect(items.at(-1).net).toBe('181975.29');
  }, 2000);

  it('keeps a condition within its own dates', () => {
    expect(run([rent({ validFrom: '2026-06-01', validTo: '2026-08-31' })]).items.map((i) => i.periodFrom)).toEqual(['2026-06-01', '2026-07-01', '2026-08-01']);
  });
});

describe('billing periods and dates', () => {
  it('bills quarterly in arrears', () => {
    const { items } = run([rent({ frequency: 'quarterly', timing: 'arrears' })], { endDate: '2026-12-31', netDays: 30 });
    expect(items.map((i) => [i.periodFrom, i.periodTo, i.billingDate, i.dueDate, i.net])).toEqual([
      ['2026-01-01', '2026-03-31', '2026-03-31', '2026-04-30', '300000.00'],
      ['2026-04-01', '2026-06-30', '2026-06-30', '2026-07-30', '300000.00'],
      ['2026-07-01', '2026-09-30', '2026-09-30', '2026-10-30', '300000.00'],
      ['2026-10-01', '2026-12-31', '2026-12-31', '2027-01-30', '300000.00'],
    ]);
  });

  it('counts longer periods from the first month and cuts the last one short', () => {
    const periods = (frequency) => run([rent({ frequency })], { startDate: '2026-02-01', endDate: '2027-03-31' }).items.map((i) => [i.periodFrom, i.net]);
    expect(periods('semiannual')).toEqual([['2026-02-01', '600000.00'], ['2026-08-01', '600000.00'], ['2027-02-01', '200000.00']]);
    expect(periods('annual')).toEqual([['2026-02-01', '1200000.00'], ['2027-02-01', '200000.00']]);
  });

  it('bills on a set day', () => {
    const dates = (timing, billingDay) => run([rent({ timing, billingDay })], { startDate: '2026-01-15', endDate: '2026-03-31' }).items.map((i) => i.billingDate);
    // Never before the period starts, and never on a day the month does not have.
    expect(dates('advance', 5)).toEqual(['2026-01-15', '2026-02-05', '2026-03-05']);
    expect(dates('advance', 31)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(dates('arrears', 5)).toEqual(['2026-02-05', '2026-03-05', '2026-04-05']);
  });

  it('bills a one-time charge once, without proration', () => {
    const { items } = run([{ kind: 'charge', calculation: 'fixed', amount: '7500', frequency: 'one_time', timing: 'advance', validFrom: '2026-02-10' }]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ periodFrom: '2026-02-10', periodTo: '2026-02-10', billingDate: '2026-02-10', net: '7500.00', tax: '0.00' });
  });

  it('orders items by billing date', () => {
    const { items } = run([rent(), once('deposit')]);
    expect(items.map((i) => i.billingDate)).toEqual([...items.map((i) => i.billingDate)].sort());
  });
});

describe('deposit and advance rent', () => {
  it('asks a deposit of three months of rent, without tax', () => {
    const { items, totals } = run([rent({ freeMonths: 1 }), once('deposit')]);
    expect(items.find((i) => i.conditionIndex === 1)).toMatchObject({ net: '300000.00', tax: '0.00', billingDate: '2026-01-01' });
    // A deposit is owed back, so it is not part of the rent.
    expect(totals.rent).toBe('3500000.00');
    expect(totals.deposit).toBe('300000.00');
  });

  it('applies advance rent to the first months', () => {
    const { items, totals } = run([rent(), once('advance', { amount: '2', applyTo: 'first', applyMonths: 2, outputTaxCodeId: VAT, withholdingTaxCodeId: EWT })]);
    const applied = items.filter((i) => i.itemKind === 'advance_applied');
    expect(applied.map((i) => [i.periodFrom, i.net, i.tax, i.withholding])).toEqual([
      ['2026-01-01', '-100000.00', '-12000.00', '-5000.00'], ['2026-02-01', '-100000.00', '-12000.00', '-5000.00'],
    ]);
    expect(totals).toMatchObject({ rent: '3600000.00', net: '3600000.00', tax: '432000.00', withholding: '180000.00', toCollect: '3852000.00' });
  });

  it('applies advance rent to the last months, leaving the increase to pay', () => {
    const { items } = run([
      rent({ escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, escalationCompounds: true }),
      once('advance', { applyTo: 'last', applyMonths: 3 }),
    ]);
    const applied = items.filter((i) => i.itemKind === 'advance_applied');
    expect(applied.map((i) => [i.periodFrom, i.net])).toEqual([
      ['2028-10-01', '-100000.00'], ['2028-11-01', '-100000.00'], ['2028-12-01', '-100000.00'],
    ]);
  });

  it('carries over what a partial month cannot take', () => {
    const { items } = run([rent(), once('advance', { amount: '1', applyTo: 'first', applyMonths: 1 })], { startDate: '2026-01-15', endDate: '2026-06-30' });
    const applied = items.filter((i) => i.itemKind === 'advance_applied').map((i) => i.net);
    expect(applied).toEqual(['-54838.71', '-45161.29']);
  });

  it('gives back exactly the tax that was billed', () => {
    const { items } = run([
      rent({ amount: '333.3333' }), once('advance', { calculation: 'fixed', amount: '100000.01', applyTo: 'last', applyMonths: 3, outputTaxCodeId: VAT }),
    ]);
    const cents = (field) => items.filter((i) => i.conditionIndex === 1).reduce((sum, i) => sum + Math.round(Number(i[field]) * 100), 0);
    expect(cents('net')).toBe(0);
    expect(cents('tax')).toBe(0);
  });

  it('covers a quarter with three months of advance', () => {
    const { items } = run([rent({ frequency: 'quarterly' }), once('advance', { applyTo: 'last', applyMonths: 3 })]);
    expect(items.filter((i) => i.itemKind === 'advance_applied').map((i) => [i.periodFrom, i.net])).toEqual([['2028-10-01', '-300000.00']]);
  });

  it('needs a rent to take months of rent from', () => {
    expect(run([once('deposit')]).errors).toHaveProperty('conditions.0.calculation');
    expect(run([rent({ validFrom: '2026-02-01' }), once('deposit')]).errors).toHaveProperty('conditions.1.calculation');
  });

  it('refuses an advance larger than the rent it can cover', () => {
    const { errors } = run([rent(), once('advance', { amount: '3', applyTo: 'last', applyMonths: 3 })], { endDate: '2026-02-28' });
    expect(errors).toHaveProperty('conditions.1.amount');
  });
});

describe('date of the first increase', () => {
  it('starts increases on an agreed date and repeats them from there', () => {
    const { items } = run([rent({ escalationKind: 'percent', escalationValue: '10', escalationEveryMonths: 12, escalationCompounds: true, firstIncreaseOn: '2026-07-01' })]);
    expect([0, 5, 6, 17, 18].map((i) => items[i].net)).toEqual(['100000.00', '100000.00', '110000.00', '110000.00', '121000.00']);
  });
});
