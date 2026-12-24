import { describe, expect, it } from 'vitest';
import { asOf, buildSegments, chainOf, changeSchedule } from '../../src/rules/contractTerms.js';
import { calculateSchedule } from '../../src/rules/schedule.js';

const [RENT, CHARGE, DEPOSIT, ADVANCE] = [1, 2, 3, 4];
const KINDS = { [RENT]: 'rent', [CHARGE]: 'charge', [DEPOSIT]: 'deposit', [ADVANCE]: 'advance' };
let nextId = 0;
const condition = (conditionTypeId, more) => ({
  id: (nextId += 1), conditionTypeId, kind: KINDS[conditionTypeId], spaceId: null, calculation: 'fixed', amount: '1000.0000', frequency: 'monthly', timing: 'advance', billingDay: null,
  validFrom: null, validTo: null, freeMonths: 0, escalationKind: null, escalationValue: null, escalationEveryMonths: null, escalationCompounds: false, firstIncreaseOn: null,
  applyTo: null, applyMonths: null, outputTaxCodeId: 1, withholdingTaxCodeId: null, ...more,
});
const yearly = { escalationKind: 'percent', escalationValue: '10.0000', escalationEveryMonths: 12, escalationCompounds: true };
const once = (type, more) => condition(type, { frequency: 'one_time', ...more });
const terms = (conditions, more) => ({ startDate: '2026-01-01', endDate: '2027-12-31', proration: 'actual', spaces: [{ spaceId: 1, area: '100.0000' }], conditions, ...more });
/** The same conditions in a new version, as copied in the database: equal values, new ids. */
const copy = (conditions) => conditions.map((c) => ({ ...c, id: (nextId += 1) }));
const settings = { decimals: 2, netDays: 5, taxRateOn: () => '12' };

/** Applies versions one after another, as activating them does, and returns the lines in force after each. */
function agree(first, ...changes) {
  let line = 0;
  const conditions = (version) => version.terms.conditions;
  const versions = [{ effectiveFrom: first.startDate, terms: first }];
  const { items, errors } = calculateSchedule({ ...first, ...settings });
  expect(errors).toEqual({});
  let stored = items.map((i) => ({ ...i, id: (line += 1), condition: first.conditions[i.conditionIndex] }));
  let result = null;
  for (const { effectiveFrom, endsEarly, ...change } of changes) {
    versions.push({ effectiveFrom, terms: change.terms });
    result = changeSchedule({ versions, items: stored, endsEarly, ...settings, ...change.settings });
    expect(result.errors).toEqual({});
    const link = (i) => { const { version, index } = result.segments[i.conditionIndex].links.at(-1); return conditions(version)[index]; };
    const kept = new Map(stored.map((s) => [s.id, s]));
    stored = result.items.map((i) => (i.id ? kept.get(i.id) : { ...i, id: (line += 1), condition: link(i) }));
  }
  return { ...result, stored };
}
const rents = (items, from = '') => items.filter((i) => i.condition.kind === 'rent' && i.itemKind === 'billing' && i.periodTo >= from).map((i) => [i.periodFrom, i.net]);
const sum = (items) => items.reduce((total, i) => total + Number(i.net) * 100, 0) / 100;

describe('a change of the rent', () => {
  it('starts on its date and leaves every earlier line alone', () => {
    const base = terms([condition(RENT)]);
    const { stored, added, replaced } = agree(base, { effectiveFrom: '2026-07-01', terms: terms([condition(RENT, { amount: '900.0000', validFrom: '2026-07-01' })]) });
    expect(stored.slice(0, 6).map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rents(stored).slice(5, 7)).toEqual([['2026-06-01', '1000.00'], ['2026-07-01', '900.00']]);
    expect([added.length, replaced.length, stored.length]).toEqual([18, 18, 24]);
  });

  it('divides a month that it cuts in two', () => {
    const { stored } = agree(terms([condition(RENT, { amount: '3100.0000' })]), { effectiveFrom: '2026-07-11', terms: terms([condition(RENT, { amount: '6200.0000', validFrom: '2026-07-11' })]) });
    expect(rents(stored).slice(6, 9)).toEqual([['2026-07-01', '1000.00'], ['2026-07-11', '4200.00'], ['2026-08-01', '6200.00']]);
  });

  it('does not touch conditions that stay the same, even in the middle of their billing period', () => {
    const same = [condition(CHARGE, { frequency: 'quarterly', ...yearly }), condition(RENT)];
    const { stored, replaced } = agree(terms(same), { effectiveFrom: '2026-08-01', terms: terms([...copy(same.slice(0, 1)), condition(RENT, { amount: '1500.0000', validFrom: '2026-08-01' })]) });
    expect(replaced.every((i) => i.condition.kind === 'rent')).toBe(true);
    const charges = stored.filter((i) => i.condition.kind === 'charge');
    expect(charges.map((i) => i.net)).toEqual([...Array(4).fill('3000.00'), ...Array(4).fill('3300.00')]);
  });

  it('keeps tax and due dates of earlier lines when rates or payment terms changed since', () => {
    const base = [condition(RENT)];
    const { stored } = agree(terms(base), { effectiveFrom: '2026-07-01', terms: terms(copy(base)), settings: { netDays: 30, taxRateOn: () => '15' } });
    expect(stored[5]).toMatchObject({ id: 6, tax: '120.00', dueDate: '2026-06-06' });
    expect(stored[6]).toMatchObject({ tax: '150.00', dueDate: '2026-07-31' });
  });

  it('charges a changed area from its date, with increases counted from the original start', () => {
    const rent = [condition(RENT, { calculation: 'per_area', amount: '10.0000', ...yearly })];
    const { stored } = agree(terms(rent), { effectiveFrom: '2026-07-01', terms: terms(copy(rent), { spaces: [{ spaceId: 1, area: '100.0000' }, { spaceId: 2, area: '50.0000' }] }) });
    expect(rents(stored).filter(([from]) => ['2026-06-01', '2026-07-01', '2027-01-01'].includes(from)).map(([, net]) => net)).toEqual(['1000.00', '1500.00', '1650.00']);
  });

  it('reads months of rent for a new deposit from the rent on that day', () => {
    const base = [condition(RENT), once(DEPOSIT, { calculation: 'rent_months', amount: '2.0000' })];
    const next = [...copy(base.slice(1)), condition(RENT, { amount: '1500.0000', validFrom: '2026-07-01' }), once(DEPOSIT, { calculation: 'rent_months', amount: '1.0000', validFrom: '2026-07-01' })];
    const { stored } = agree(terms(base), { effectiveFrom: '2026-07-01', terms: terms(next) });
    expect(stored.filter((i) => i.condition.kind === 'deposit').map((i) => [i.billingDate, i.net])).toEqual([['2026-01-01', '2000.00'], ['2026-07-01', '1500.00']]);
  });

  it('keeps what was due once, also when the new terms no longer list it', () => {
    const { stored } = agree(terms([condition(RENT), once(DEPOSIT)]), { effectiveFrom: '2026-07-01', terms: terms([condition(RENT, { validFrom: '2026-07-01' })]) });
    expect(stored.filter((i) => i.condition.kind === 'deposit')).toHaveLength(1);
  });

  it('follows several changes', () => {
    const step = (amount, validFrom) => ({ effectiveFrom: validFrom, terms: terms([condition(RENT, { amount, validFrom })]) });
    const { stored } = agree(terms([condition(RENT)]), step('1100.0000', '2026-04-01'), step('1200.0000', '2026-10-01'), step('1300.0000', '2027-01-01'));
    expect([2, 3, 8, 9, 11, 12].map((i) => rents(stored)[i][1])).toEqual(['1000.00', '1100.00', '1100.00', '1200.00', '1200.00', '1300.00']);
  });
});

describe('renewal', () => {
  const base = [condition(RENT, yearly), once(ADVANCE, { calculation: 'rent_months', amount: '2.0000', applyTo: 'last', applyMonths: 2 })];
  const renew = (conditions) => agree(terms(base), { effectiveFrom: '2028-01-01', terms: terms(conditions, { endDate: '2028-12-31' }) });

  it('runs on with its increases and changes nothing in the first term', () => {
    const { stored, replaced } = renew(copy(base));
    expect(replaced).toEqual([]);
    expect(rents(stored, '2027-12-01').slice(0, 2)).toEqual([['2027-12-01', '1100.00'], ['2028-01-01', '1210.00']]);
    expect(stored.filter((i) => i.itemKind === 'advance_applied').map((i) => i.periodFrom)).toEqual(['2027-11-01', '2027-12-01']);
  });

  it('can start with a new rent', () => {
    const { stored } = renew([...copy(base.slice(1)), condition(RENT, { amount: '2000.0000', validFrom: '2028-01-01' })]);
    expect(rents(stored, '2028-01-01')).toHaveLength(12);
    expect(rents(stored, '2028-01-01')[0][1]).toBe('2000.00');
  });
});

describe('what was agreed before a change', () => {
  const applied = (items) => items.filter((i) => i.itemKind === 'advance_applied').map((i) => [i.periodFrom, i.periodTo, i.net]);
  const advance = (more) => once(ADVANCE, { amount: '3000.0000', applyTo: 'first', applyMonths: 3, ...more });
  const fee = (validFrom) => condition(CHARGE, { amount: '5.0000', validFrom });

  it('stays when a lease that ends within a month is renewed', () => {
    const base = [condition(RENT, { amount: '3100.0000' })];
    const { stored, replaced } = agree(terms(base, { endDate: '2027-03-15' }), { effectiveFrom: '2027-03-16', terms: terms(copy(base), { endDate: '2028-03-15' }) });
    expect(replaced).toEqual([]);
    expect(rents(stored, '2027-03-01').slice(0, 3)).toEqual([['2027-03-01', '1500.00'], ['2027-03-16', '1600.00'], ['2027-04-01', '3100.00']]);
  });

  it('stays when a lease that ends within a quarter is renewed', () => {
    const base = [condition(RENT, { frequency: 'quarterly' })];
    const { stored, replaced } = agree(terms(base, { endDate: '2027-02-28' }), { effectiveFrom: '2027-03-01', terms: terms(copy(base), { endDate: '2028-02-29' }) });
    expect(replaced).toEqual([]);
    expect(rents(stored, '2027-01-01').slice(0, 3)).toEqual([['2027-01-01', '2000.00'], ['2027-03-01', '1000.00'], ['2027-04-01', '3000.00']]);
  });

  it('stays when a charge that ended the day before runs on', () => {
    const base = [condition(CHARGE, { amount: '3100.0000', validTo: '2026-07-10' })];
    const { stored, replaced } = agree(terms(base), { effectiveFrom: '2026-07-11', terms: terms(copy(base).map((c) => ({ ...c, validTo: null }))) });
    expect(replaced).toEqual([]);
    expect(stored.slice(6, 9).map((i) => [i.periodFrom, i.net])).toEqual([['2026-07-01', '1000.00'], ['2026-07-11', '2100.00'], ['2026-08-01', '3100.00']]);
  });

  it('keeps advance rent where it was used, also when the terms since then were replaced from their first day', () => {
    const base = [condition(RENT), advance()];
    const { stored, replaced } = agree(terms(base), { effectiveFrom: '2026-01-01', terms: terms([...copy(base), fee('2026-01-01')]) }, { effectiveFrom: '2026-08-01', terms: terms(copy(base)) });
    expect(applied(replaced)).toEqual([]);
    expect(applied(stored).map(([from]) => from)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
  });

  it('keeps advance rent with the rent it was used for, when two are billed on one day', () => {
    const base = [condition(RENT), condition(RENT, { frequency: 'quarterly', spaceId: 1 }), advance()];
    const { replaced } = agree(terms(base), { effectiveFrom: '2026-08-01', terms: terms([...copy(base), fee('2026-08-01')]) });
    expect(replaced).toEqual([]);
  });

  it('keeps advance rent that an early end gave back', () => {
    const base = [condition(RENT), advance({ applyTo: 'last' })];
    const end = { effectiveFrom: '2026-05-10', endsEarly: true, terms: terms(copy(base), { endDate: '2026-06-30' }) };
    const amended = agree(terms(base), end, { effectiveFrom: '2026-06-01', terms: terms([...copy(base), once(CHARGE, { validFrom: '2026-06-30' })], { endDate: '2026-06-30' }) });
    expect([amended.replaced.length, amended.added.length]).toEqual([0, 1]);
    const renewed = agree(terms(base), end, { effectiveFrom: '2026-07-01', terms: terms(copy(base), { endDate: '2027-06-30' }) });
    expect(renewed.replaced).toEqual([]);
    expect(sum(renewed.stored.filter((i) => i.condition.kind === 'advance'))).toBe(0);
  });
});

describe('early termination', () => {
  const advance = (more) => once(ADVANCE, { calculation: 'rent_months', amount: '3.0000', applyTo: 'last', applyMonths: 3, ...more });
  const end = (base, effectiveFrom, endDate, extra = []) => agree(terms(base), { effectiveFrom, endsEarly: true, terms: terms([...copy(base), ...extra], { endDate }) });

  it('drops later lines and moves advance rent to the last months that remain', () => {
    const { stored, replaced } = end([condition(RENT), advance()], '2026-05-10', '2026-09-30');
    expect(rents(stored)).toHaveLength(9);
    expect(stored.filter((i) => i.itemKind === 'advance_applied').map((i) => [i.periodFrom, i.net]).sort()).toEqual([['2026-07-01', '-1000.00'], ['2026-08-01', '-1000.00'], ['2026-09-01', '-1000.00']]);
    expect(replaced.every((i) => i.periodFrom >= '2026-10-01')).toBe(true);
    expect(sum(stored)).toBe(9000);
  });

  it('shortens a month that was already billed', () => {
    const { stored } = end([condition(RENT, { amount: '3100.0000' })], '2026-07-05', '2026-07-10');
    expect(rents(stored).at(-1)).toEqual(['2026-07-01', '1000.00']);
  });

  it('gives back advance rent that has no rent left to go to, with its tax', () => {
    const { stored } = end([condition(RENT), advance()], '2026-05-10', '2026-06-30');
    const returned = stored.filter((i) => i.itemKind === 'advance_returned');
    expect(returned).toMatchObject([{ billingDate: '2026-06-30', net: '-2000.00', tax: '-240.00' }]);
    expect(sum(stored)).toBe(6000);
    expect(stored.reduce((total, i) => total + Number(i.tax), 0)).toBe(720);
  });

  it('keeps advance rent used at the start and gives back the rest', () => {
    const { stored } = end([condition(RENT), advance({ applyTo: 'first' })], '2026-02-10', '2026-02-28');
    expect(stored.filter((i) => i.itemKind !== 'billing').map((i) => [i.itemKind, i.net])).toEqual([['advance_applied', '-1000.00'], ['advance_applied', '-1000.00'], ['advance_returned', '-1000.00']]);
  });

  it('takes back advance rent set against months that fall away afterwards', () => {
    const { stored } = end([condition(RENT), advance()], '2027-12-15', '2027-11-30');
    expect(stored.filter((i) => i.itemKind === 'advance_applied').map((i) => i.periodFrom)).toEqual(['2027-10-01', '2027-11-01']);
    expect(sum(stored)).toBe(23000);
  });

  it('can add a fee', () => {
    const { stored } = end([condition(RENT)], '2026-05-10', '2026-06-30', [once(CHARGE, { amount: '500.0000', validFrom: '2026-06-30' })]);
    expect(stored.at(-1)).toMatchObject({ billingDate: '2026-06-30', net: '500.00' });
  });

  it('sets aside a change that had not started yet', () => {
    const base = [condition(RENT)];
    const { stored } = agree(terms(base), { effectiveFrom: '2026-10-01', terms: terms([condition(RENT, { amount: '2000.0000', validFrom: '2026-10-01' })]) },
      { effectiveFrom: '2026-05-10', endsEarly: true, terms: terms(copy(base), { endDate: '2026-08-31' }) });
    expect(rents(stored).map(([, net]) => net)).toEqual(Array(8).fill('1000.00'));
  });
});

describe('versions and conditions', () => {
  it('leaves out versions replaced before their time', () => {
    const v = (effectiveFrom) => ({ effectiveFrom });
    expect(chainOf([v('2026-01-01'), v('2026-10-01'), v('2026-05-01'), v('2026-07-01')]).map((c) => c.effectiveFrom)).toEqual(['2026-01-01', '2026-05-01', '2026-07-01']);
  });

  it('points out conditions that would change the past', () => {
    const versions = [{ effectiveFrom: '2026-01-01', terms: terms([condition(RENT)]) }, { effectiveFrom: '2026-07-01', terms: terms([condition(RENT, { amount: '1.0000' })]) }];
    expect(buildSegments(versions).early).toEqual([0]);
    versions[1].terms.conditions = [condition(RENT, { validTo: '2026-12-31' })];
    expect(buildSegments(versions).early).toEqual([]);
  });

  it('points out last days that would change the past', () => {
    const past = (before, after, from = '2026-07-01') => buildSegments([{ effectiveFrom: '2026-01-01', terms: terms([condition(CHARGE, { validTo: before })]) }, { effectiveFrom: from, terms: terms([condition(CHARGE, { validTo: after })]) }]).past;
    // Earlier, later or none at all, when either one falls before the change.
    expect(past(null, '2026-03-31')).toEqual([{ index: 0, endedOn: null }]);
    expect(past('2026-12-31', '2026-06-29')).toEqual([{ index: 0, endedOn: '2026-12-31' }]);
    expect(past('2026-03-31', null)).toEqual([{ index: 0, endedOn: '2026-03-31' }]);
    expect(past('2026-03-31', '2026-05-31')).toEqual([{ index: 0, endedOn: '2026-03-31' }]);
    for (const [before, after] of [[null, '2026-06-30'], [null, '2026-07-01'], ['2026-06-30', null], ['2026-03-31', '2026-03-31'], ['2026-12-31', null]]) expect(past(before, after), `${before} ${after}`).toEqual([]);
  });

  it('does not mistake a condition that ended for a running one like it', () => {
    const [ended, running] = [condition(CHARGE, { validTo: '2026-03-31' }), condition(CHARGE)];
    const next = { effectiveFrom: '2026-07-01', terms: terms(copy([running])) };
    expect(buildSegments([{ effectiveFrom: '2026-01-01', terms: terms([ended, running]) }, next]).past).toEqual([]);
    const { replaced, added } = agree(terms([ended, running]), next);
    expect([replaced, added]).toEqual([[], []]);
  });

  it('can end a running condition while leaving out one like it that is over', () => {
    const [ended, running] = [condition(CHARGE, { validTo: '2026-03-31' }), condition(CHARGE)];
    const next = { effectiveFrom: '2026-07-01', terms: terms([{ ...copy([running])[0], validTo: '2026-10-31' }]) };
    expect(buildSegments([{ effectiveFrom: '2026-01-01', terms: terms([ended, running]) }, next]).past).toEqual([]);
  });

  it('shows a running condition as it stands on a day', () => {
    const start = '2026-01-01';
    expect(asOf(condition(RENT, yearly), '2027-07-01', start)).toMatchObject({ amount: '1100.0000', validFrom: '2027-07-01', firstIncreaseOn: '2028-01-01' });
    expect(asOf(condition(RENT, yearly), '2028-01-01', start)).toMatchObject({ amount: '1210.0000', firstIncreaseOn: '2029-01-01' });
    expect(asOf(condition(RENT, { ...yearly, escalationCompounds: false }), '2028-02-01', start)).toMatchObject({ amount: '1200.0000', escalationKind: 'amount', escalationValue: '100.0000' });
    expect(asOf(condition(RENT, { freeMonths: 6 }), '2026-03-01', start)).toMatchObject({ validFrom: '2026-07-01', freeMonths: 0 });
    const later = condition(RENT, { validFrom: '2027-01-01' });
    expect(asOf(later, '2026-07-01', start)).toBe(later);
  });

  it('gives the same amounts when a condition is continued as it stands', () => {
    const base = [condition(RENT, yearly)];
    const next = { ...asOf(base[0], '2026-07-01', '2026-01-01'), id: (nextId += 1) };
    const { replaced } = agree(terms(base), { effectiveFrom: '2026-07-01', terms: terms([next]) });
    expect(replaced).toEqual([]);
  });
});
