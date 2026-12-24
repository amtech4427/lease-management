import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { building, cashFlowItem, changeLog, costCenter, journalEntry, journalLine, space, leaseContract, leaseContractVersion, role, spaceAllocation, termSet } from '../src/db/schema/index.js';
import { addDays, dayOfMonth, parts, shiftMonth } from '../src/rules/dates.js';
import { closeEnded } from '../src/services/contract.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, signLetter, startTestApp } from './helpers.js';

const PDF = Buffer.from('%PDF-1.7\nsigned copy');
let t, officer, manager, finance, viewer, other, choices, c1000, today;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
/** The first day of a month counted from this one. Leases here started six months ago and run for two years. */
const month = (shift) => dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), shift), 1);
const before = (day) => addDays(day, -1);

beforeAll(async () => {
  t = await startTestApp();
  // The sample viewer only sees company 2000.
  [officer, manager, finance, other] = await Promise.all(['leasing', 'manager', 'finance', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
  c1000 = officer.me.companyCodes.find((c) => c.code === '1000').id;
  await saveUser(t.db, { email: 'reader@example.test', displayName: 'Reader', password: PASSWORD, roles: [{ code: 'VIEWER', companyCodeId: c1000 }] });
  viewer = await t.signIn('reader@example.test');
  choices = await offerChoices(officer, c1000);
  today = (await t.db.execute(sql`select current_date::text as today`)).rows[0].today;
});
afterAll(() => t?.close());

const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const free = () => choices.spaces.filter((s) => /^(BGC-01|CEB-01)/.test(s.text));
let nextSpace = 0;
/** The last free space of a building, for a test about two buildings. */
const lastOf = (building) => free().filter((s) => s.text.startsWith(building)).at(-1).key;
const newSpace = () => free().filter((s) => !['BGC-01', 'CEB-01'].some((b) => s.key === lastOf(b)))[(nextSpace += 1) + 4].key;
const upload = (c, type = 'signed_contract') => officer('POST', `/api/contracts/${c.id}/documents?type=${type}&name=signed.pdf`, PDF);
const get = (c, user = officer) => ok(user('GET', `/api/contracts/${c.id}`));

/** A contract in force: 1,000 per sqm for 100 sqm, plus 10% each year. */
async function running({ space = newSpace(), start = month(-6), end = before(month(18)), extra = [] } = {}) {
  let offer = await ok(officer('POST', '/api/offers', {
    companyCodeId: c1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: '2099-01-31', notes: null,
    terms: { startDate: start, endDate: end, paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId: space, area: '100' }], conditions: [
      { conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount: '1000', frequency: 'monthly', escalationKind: 'percent', escalationValue: '10', escalationEveryMonths: 12, escalationCompounds: true, outputTaxCodeId: pick('taxCodes', 'V12') },
      { conditionTypeId: pick('conditionTypes', 'deposit'), calculation: 'rent_months', amount: '2', frequency: 'one_time' }, ...extra,
    ] },
  }));
  for (const [user, action] of [[officer, 'submit'], [manager, 'approve'], [officer, 'accept']]) {
    if (action === 'accept') offer = await signLetter(officer, offer);
    offer = await ok(user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version }));
  }
  const contract = await ok(officer('POST', `/api/offers/${offer.id}/convert`, { version: offer.version }));
  const { version } = await ok(upload(contract));
  return ok(officer('POST', `/api/contracts/${contract.id}/activate`, { version, signedOn: before(start) }));
}
const start = (contract, kind, more, user = officer) => user('POST', `/api/contracts/${contract.id}/changes`, { version: contract.version, kind, reason: 'Agreed with the tenant', ...more });
const step = (user, change, action, more = {}) => user('POST', `/api/contracts/${change.id}/change/${action}`, { version: change.version, ...more });
const input = ({ terms: { endDate, paymentTermId, spaces, conditions } }) => ({
  endDate, paymentTermId, spaces: spaces.map(({ spaceId, area }) => ({ spaceId, area })),
  conditions: conditions.map(({ id, kind, conditionTypeIdText, outputTaxCodeIdText, withholdingTaxCodeIdText, isOver, current, ...c }) => c),
});
const save = (change, edit = (terms) => terms, user = officer) =>
  user('PATCH', `/api/contracts/${change.id}/change`, { version: change.version, reason: change.reason, notes: change.notes, terms: edit(input(change)) });
/** Replaces the rent by its current state with another amount. */
const newRent = (change, amount) => (terms) => ({ ...terms, conditions: terms.conditions.map((c, i) => {
  if (change.terms.conditions[i].kind !== 'rent') return c;
  const { id, kind, conditionTypeIdText, outputTaxCodeIdText, withholdingTaxCodeIdText, ...current } = change.terms.conditions[i].current;
  return { ...current, amount };
}) });
const approve = async (change) => ok(step(manager, await ok(step(officer, change, 'submit')), 'approve'));
const force = async (change) => {
  const { version } = await ok(upload(change));
  return ok(step(officer, { ...change, version }, 'activate', { signedOn: today }));
};
const held = (c) => t.db.select({ spaceId: spaceAllocation.spaceId, kind: spaceAllocation.kind, validFrom: spaceAllocation.validFrom, validTo: spaceAllocation.validTo })
  .from(spaceAllocation).where(eq(spaceAllocation.contractId, c.id)).orderBy(spaceAllocation.validFrom, spaceAllocation.spaceId);
const rents = ({ schedule }) => Object.fromEntries(schedule.items.filter((i) => i.conditionName === 'Rent' && i.itemKind === 'billing').map((i) => [i.periodFrom, i.net]));

describe('amendment', () => {
  it('goes from draft to force and replaces only later lines', async () => {
    const contract = await running();
    expect(contract).toMatchObject({ canAmend: true, canRenew: true, canTerminate: true, change: null, versions: [{ versionNo: 1, kind: 'original', status: 'active' }] });
    const lines = await t.db.select().from(cashFlowItem).innerJoin(leaseContractVersion, eq(leaseContractVersion.termSetId, cashFlowItem.termSetId)).where(eq(leaseContractVersion.contractId, contract.id));

    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(2) }));
    expect(change).toMatchObject({ versionNo: 2, kind: 'amendment', status: 'draft', canEdit: true, canActivate: false, comparison: [], effectiveFrom: month(2) });
    const [rent, deposit] = change.terms.conditions;
    expect(rent.current).toMatchObject({ amount: '1000.0000', validFrom: month(2), firstIncreaseOn: month(6) });
    expect(deposit).toMatchObject({ isOver: true, current: null });
    expect((await step(officer, change, 'submit')).body.code).toBe('nothing_changed');

    change = await ok(save(change, newRent(change, '900')));
    expect(rents(change)).toMatchObject({ [month(1)]: '100000.00', [month(2)]: '90000.00', [month(6)]: '99000.00' });
    expect(change.comparison).toMatchObject([{ field: 'conditions', from: expect.stringContaining('1000 per area'), to: expect.stringContaining(`from ${month(2)}`) }]);
    // Without amounts, the page still says that the conditions differ.
    await ok((await t.signIn('admin@example.test'))('POST', '/api/roles', { code: 'NO_RENT', name: 'No rent', permissions: ['company.read', 'contract.read', 'deposit.read'], objects: Object.fromEntries(['company_code', 'building', 'space', 'contract_type', 'permit_type'].map((o) => [o, '*'])), acceptWarnings: true }));
    await saveUser(t.db, { email: 'norent@example.test', displayName: 'No rent', password: PASSWORD, roles: [{ code: 'NO_RENT' }] });
    expect((await ok((await t.signIn('norent@example.test'))('GET', `/api/contracts/${contract.id}/changes/2`))).comparison).toEqual([{ field: 'conditions', isHidden: true }]);
    // Until it is in force, the contract itself is as before.
    expect(rents(await get(contract))).toEqual(rents(contract));
    expect(await get(contract)).toMatchObject({ versionNo: 1, canAmend: false, change: { versionNo: 2, status: 'draft' } });

    change = await approve(change);
    expect(change).toMatchObject({ status: 'approved', approval: { status: 'approved' }, canEdit: false, canActivate: true, isSigned: false });
    expect((await step(officer, change, 'activate', { signedOn: today })).body.code).toBe('no_signed_copy');
    const done = await force(change);
    expect(done).toMatchObject({ status: 'active', isCurrent: true, canCancel: false, signedOn: today });

    const after = await get(contract);
    expect(after).toMatchObject({ versionNo: 2, kind: 'amendment', status: 'active', canAmend: true, change: null });
    expect(after.schedule).toEqual(change.schedule);
    expect(Number(after.totalRent)).toBe(Number(after.schedule.totals.rent));
    // The lines before the change are the same rows as before, and the replaced ones are still there.
    const now = await t.db.select().from(cashFlowItem).where(eq(cashFlowItem.termSetId, lines[0].lease_contract_version.termSetId));
    expect(now).toHaveLength(lines.length);
    expect(now.filter((i) => i.replacedById).every((i) => i.periodFrom >= month(2))).toBe(true);
    expect(now.filter((i) => !i.replacedById && i.periodFrom >= month(2))).toEqual([]);
    expect((await held(contract))).toMatchObject([{ kind: 'leased', validFrom: month(-6), validTo: before(month(18)) }]);
  });

  it('adds and removes spaces from its date', async () => {
    const [old, added] = [newSpace(), newSpace()];
    const contract = await running({ space: old });
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await ok(save(change, (terms) => ({ ...terms, spaces: [{ spaceId: added, area: '150' }] })));
    expect(rents(change)).toMatchObject({ [month(0)]: '100000.00', [month(1)]: '150000.00', [month(6)]: '165000.00' });
    change = await approve(change);
    expect(await held(contract)).toMatchObject([{ spaceId: old, kind: 'leased' }, { spaceId: added, kind: 'reserved', validFrom: month(1) }]);
    await force(change);
    expect(await held(contract)).toEqual([
      { spaceId: old, kind: 'leased', validFrom: month(-6), validTo: before(month(1)) }, { spaceId: added, kind: 'leased', validFrom: month(1), validTo: before(month(18)) },
    ]);
  });

  it('ends conditions that belong to a removed space, and keeps what was due before', async () => {
    const [old, added] = [newSpace(), newSpace()];
    const parking = { conditionTypeId: pick('conditionTypes', 'Parking'), calculation: 'fixed', amount: '3000', frequency: 'monthly', spaceId: old };
    const contract = await running({ space: old, extra: [parking, { ...parking, amount: '700', frequency: 'one_time' }] });
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await ok(save(change, (terms) => ({ ...terms, spaces: [{ spaceId: added, area: '100' }], conditions: terms.conditions.filter((c) => c.spaceId !== old) })));
    change = await force(await approve(change));
    const parked = change.schedule.items.filter((i) => i.conditionName.includes('Parking'));
    expect(parked.filter((i) => i.net === '3000.00').map((i) => i.periodFrom)).toEqual([-6, -5, -4, -3, -2, -1, 0].map(month));
    expect(parked.filter((i) => i.net === '700.00')).toHaveLength(1);
  });

  it('refuses spaces that someone else holds, and frees its own when cancelled', async () => {
    const [mine, theirs, open] = [newSpace(), newSpace(), newSpace()];
    const contract = await running({ space: mine });
    const rival = await running({ space: theirs });
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    const add = (spaceId) => (terms) => ({ ...terms, spaces: [terms.spaces[0], { spaceId, area: '50' }] });
    change = await ok(save(change, add(theirs)));
    expect(change.taken).toMatchObject([{ holder: rival.code }]);
    change = await ok(step(officer, change, 'submit'));
    const refused = await step(manager, change, 'approve');
    expect(refused.body).toMatchObject({ code: 'space_taken', message: expect.stringContaining(rival.code) });
    change = await ok(step(manager, change, 'return', { comment: 'Taken' }));
    change = await approve(await ok(save(change, add(open))));
    expect(await held(contract)).toHaveLength(2);
    expect((await step(officer, change, 'cancel', { comment: ' ' })).body.fields).toHaveProperty('comment');
    change = await ok(step(officer, change, 'cancel', { comment: 'Not needed' }));
    expect(change).toMatchObject({ status: 'cancelled', canCancel: false });
    expect(await held(contract)).toHaveLength(1);
    expect((await ok(start(await get(contract), 'amendment', { effectiveFrom: month(1) }))).versionNo).toBe(3);
  });

  it('does not let terms change before its date', async () => {
    const contract = await running();
    const change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    const early = await save(change, (terms) => ({ ...terms, conditions: [{ ...terms.conditions[0], amount: '500' }, terms.conditions[1]] }));
    expect(early.body.fields['conditions.0.validFrom']).toContain(month(1));
    const { body } = await officer('POST', `/api/contracts/${contract.id}/change/preview`, { terms: { ...input(change), conditions: [{ ...input(change).conditions[0], amount: '500' }] } });
    expect(body).toMatchObject({ items: [], totals: null, errors: { 'conditions.0.validFrom': expect.any(String) } });
    // Dates that the kind of change fixes are not taken from the page.
    expect((await ok(save(change, (terms) => ({ ...newRent(change, '800')(terms), startDate: month(-9), endDate: month(40) })))).terms).toMatchObject({ startDate: month(-6), endDate: before(month(18)) });
    expect((await start(await get(contract), 'amendment', { effectiveFrom: month(2) })).body.code).toBe('change_open');
  });

  it('does not let a last day change what applied before', async () => {
    const parking = { conditionTypeId: pick('conditionTypes', 'Parking'), calculation: 'fixed', amount: '3000', frequency: 'monthly', validTo: before(month(-3)) };
    const contract = await running({ extra: [parking] });
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    const lastDay = (index, validTo) => (terms) => ({ ...terms, conditions: terms.conditions.map((c, i) => (i === index ? { ...c, validTo } : c)) });
    expect((await save(change, lastDay(0, before(month(-1))))).body.fields).toEqual({ 'conditions.0.validTo': expect.stringContaining(before(month(1))) });
    for (const day of [null, before(month(-1))]) expect((await save(change, lastDay(2, day))).body.fields).toEqual({ 'conditions.2.validTo': expect.stringContaining(before(month(-3))) });
    change = await ok(save(change, lastDay(0, before(month(1)))));
    expect(Object.keys(rents(change)).sort().at(-1)).toBe(month(0));
  });

  it('checks dates, reason and status when it is started', async () => {
    const contract = await running();
    const { fields } = (await start(contract, 'amendment', { effectiveFrom: month(-7), reason: '' })).body;
    expect(fields).toMatchObject({ effectiveFrom: expect.stringContaining(month(-6)), reason: 'This field is required.' });
    expect((await start(contract, 'amendment', { effectiveFrom: month(18) })).body.fields).toHaveProperty('effectiveFrom');
    expect((await start(contract, 'renewal', { endDate: before(month(18)) })).body.fields).toHaveProperty('endDate');
    expect((await start(contract, 'termination', { endDate: before(month(18)) })).body.fields).toHaveProperty('endDate');
    expect((await start(contract, 'termination', { endDate: month(-7) })).body.fields).toHaveProperty('endDate');
    expect((await start(contract, 'sale', {})).status).toBe(400);
    expect((await start({ ...contract, version: contract.version - 1 }, 'amendment', { effectiveFrom: month(1) })).body.code).toBe('changed_elsewhere');
    const drafts = (await officer('GET', '/api/data/contracts?contractStatus=draft')).body.items;
    expect((await start(drafts[0], 'amendment', { effectiveFrom: month(1) })).body.code).toBe('not_active');
  });

  it('refuses to replace a line that is already posted', async () => {
    const contract = await running();
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await approve(await ok(save(change, newRent(change, '900'))));
    const { version } = await ok(upload(change));
    const period = { companyCodeId: c1000, billedFrom: month(3), billedTo: month(3) };
    const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', period));
    const run = await ok(finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } }));
    expect((await step(officer, { ...change, version }, 'activate', { signedOn: today })).body.code).toBe('already_posted');
    expect(await get(contract)).toMatchObject({ versionNo: 1, version });
    await ok(finance('POST', `/api/posting-runs/${run.id}/reverse`, { postingDate: month(3), reason: 'Rent changes' }));
    await ok(step(officer, { ...change, version }, 'activate', { signedOn: today }));
  });

  it('says early that it reaches into posted periods', async () => {
    const contract = await running();
    const change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    const period = { companyCodeId: c1000, billedFrom: month(2), billedTo: month(2) };
    const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', period));
    const run = await ok(finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } }));
    // Unchanged terms replace nothing.
    expect(change.posted).toBeNull();
    const reaches = { count: 1, from: month(2), to: month(2) };
    const terms = newRent(change, '900')(input(change));
    expect(await ok(officer('POST', `/api/contracts/${contract.id}/change/preview`, { terms }))).toMatchObject({ posted: reaches });
    const saved = await ok(save(change, () => terms));
    expect(saved.posted).toEqual(reaches);
    const submitted = await ok(step(officer, saved, 'submit'));
    expect((await ok(manager('GET', `/api/contracts/${contract.id}/changes/2`))).posted).toEqual(reaches);
    await ok(finance('POST', `/api/posting-runs/${run.id}/reverse`, { postingDate: month(2), reason: 'Rent changes' }));
    expect((await ok(officer('GET', `/api/contracts/${contract.id}/changes/2`))).posted).toBeNull();
    await ok(step(officer, submitted, 'cancel', { comment: 'Only a test' }));
  });

  it('counts posted months that would move to other spaces, also when no amount changes', async () => {
    const parking = { conditionTypeId: pick('conditionTypes', 'Parking'), calculation: 'fixed', amount: '3000', frequency: 'monthly' };
    const contract = await running({ extra: [parking] });
    const period = { companyCodeId: c1000, billedFrom: month(2), billedTo: month(2) };
    const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', period));
    const run = await ok(finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } }));
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    expect(change.posted).toBeNull();
    // The new space has the same area, so rent and parking keep their amounts.
    change = await ok(save(change, (terms) => ({ ...terms, spaces: [{ spaceId: newSpace(), area: '100' }] })));
    expect(change.posted).toEqual({ count: 2, from: month(2), to: month(2) });
    change = await approve(change);
    const { version } = await ok(upload(change));
    expect((await step(officer, { ...change, version }, 'activate', { signedOn: today })).body.code).toBe('already_posted');
    await ok(finance('POST', `/api/posting-runs/${run.id}/reverse`, { postingDate: month(2), reason: 'Other space' }));
    await ok(step(officer, { ...change, version }, 'activate', { signedOn: today }));
  });

  it('posts unchanged amounts for the spaces of each month', async () => {
    const [old, added] = ['BGC-01', 'CEB-01'].map(lastOf);
    const parking = { conditionTypeId: pick('conditionTypes', 'Parking'), calculation: 'fixed', amount: '3000', frequency: 'monthly' };
    const advance = { conditionTypeId: pick('conditionTypes', 'Advance'), calculation: 'fixed', amount: '50000', frequency: 'one_time', applyTo: 'last', applyMonths: 1 };
    const contract = await running({ space: old, extra: [parking, advance] });
    const change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    await force(await approve(await ok(save(change, (terms) => ({ ...terms, spaces: [{ spaceId: added, area: '100' }] })))));
    const centers = async (shift) => {
      const period = { companyCodeId: c1000, billedFrom: month(shift), billedTo: month(shift) };
      const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', period));
      const run = await ok(finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } }));
      const lines = await t.db.select({ center: journalLine.costCenterId }).from(journalLine).innerJoin(journalEntry, eq(journalEntry.id, journalLine.entryId))
        .where(and(eq(journalEntry.contractId, contract.id), eq(journalEntry.runId, run.id), eq(journalLine.lineKind, 'condition'), sql`${journalLine.costCenterId} is not null`));
      await ok(finance('POST', `/api/posting-runs/${run.id}/reverse`, { postingDate: today > month(shift) ? today : month(shift), reason: 'Only a test' }));
      return [...new Set(lines.map((l) => l.center))];
    };
    const centerOf = async (id) => (await t.db.select({ id: building.costCenterId }).from(space).innerJoin(building, eq(building.id, space.buildingId)).where(eq(space.id, id)))[0].id;
    const [{ id: _id, ...center }] = await t.db.select().from(costCenter).where(eq(costCenter.companyCodeId, c1000));
    const [own] = await t.db.insert(costCenter).values({ ...center, code: 'CC-OWN' }).returning();
    await t.db.update(building).set({ costCenterId: own.id }).where(eq(building.id, sql`(select building_id from space where id = ${added})`));
    const [before1, after] = [await centerOf(old), await centerOf(added)];
    expect(before1).not.toBe(after);
    expect(await centers(0)).toEqual([before1]);
    expect(await centers(1)).toEqual([after]);
  });

  it('leaves alone what is posted and booked in the ERP', async () => {
    const contract = await running();
    const admin = await t.signIn('admin@example.test');
    const [erpRole] = await t.db.select().from(role).where(eq(role.code, 'ERP'));
    const program = await ok(admin('POST', '/api/data/api-clients', { name: 'ERP', roleId: erpRole.id, companyCodeId: c1000 }));
    const { token } = await ok(admin('POST', `/api/api-clients/${program.id}/token`));
    const erp = async (method, url, payload) => {
      const r = await t.app.inject({ method, url: `/api/v1${url}`, payload, headers: { authorization: `Bearer ${token}` } });
      return { status: r.statusCode, body: r.json() };
    };

    const period = { companyCodeId: c1000, billedFrom: month(0), billedTo: before(month(1)) };
    const { entryCount, totalAmount, fingerprint } = await ok(finance('POST', '/api/posting-runs/preview', period));
    await ok(finance('POST', '/api/posting-runs', { ...period, expected: { entryCount, totalAmount, fingerprint } }));
    const batch = await ok(finance('POST', '/api/exports', { companyCodeId: c1000 }));
    const { journals } = await ok(erp('GET', `/exports/${batch.id}`));
    await ok(erp('POST', `/exports/${batch.id}/answers`, { answers: journals.map(({ journal }) => ({ journal, accepted: true, documentNo: `D-${journal}` })) }));

    const booked = () => t.db.select().from(cashFlowItem).innerJoin(journalEntry, eq(journalEntry.id, cashFlowItem.journalEntryId)).where(eq(journalEntry.contractId, contract.id)).orderBy(cashFlowItem.id);
    const rows = await booked();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.journal_entry.erpStatus === 'accepted' && r.journal_entry.erpDocumentNo === `D-${r.journal_entry.code}`)).toBe(true);

    const change = await ok(start(await get(contract), 'amendment', { effectiveFrom: month(1) }));
    const after = await force(await approve(await ok(save(change, newRent(change, '900')))));
    expect(await booked()).toEqual(rows);
    const schedule = rents(await get(contract));
    expect(after.versionNo).toBe(2);
    expect(schedule[month(0)]).toBe('100000.00');
    expect(schedule[month(1)]).toBe('90000.00');
  });
});

describe('approval of changes', () => {
  it('uses the same steps, shows in the same list and never lets the submitter decide', async () => {
    const contract = await running();
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await ok(save(change, newRent(change, '900')));
    change = await ok(step(officer, change, 'submit'));
    expect(change).toMatchObject({ status: 'submitted', canEdit: false, canDecide: false, approval: { steps: [{ decider: 'Leasing manager', status: 'open' }] } });
    const inbox = async (user) => (await user('GET', '/api/approvals')).body.items.filter((i) => i.contractId === contract.id);
    // The approvers of the higher amount decide, also when rent is given up.
    expect(await inbox(manager)).toMatchObject([{ code: contract.code, offerId: null, versionNo: 2, changeKind: 'amendment', submittedBy: expect.any(String), amount: contract.totalRent }]);
    expect(await inbox(officer)).toEqual([]);
    expect((await manager('GET', '/api/home')).body.approvals.items.some((i) => i.contractId === contract.id)).toBe(true);
    expect((await step(officer, change, 'approve')).status).toBe(403);
    expect((await step(viewer, change, 'approve')).status).toBe(403);
    expect((await step(manager, change, 'return')).body.fields).toHaveProperty('comment');
    change = await ok(step(manager, change, 'return', { comment: 'Too low' }));
    expect(change).toMatchObject({ status: 'returned', approval: { status: 'returned', steps: [{ comment: 'Too low' }] } });
    change = await ok(officer('GET', `/api/contracts/${contract.id}/changes/2`));
    expect(change.canEdit).toBe(true);
    change = await ok(step(officer, await ok(save(change, newRent(change, '950'))), 'submit'));
    expect(change.approval).toMatchObject({ status: 'open', steps: [{ status: 'open', comment: null }] });
    change = await ok(step(manager, change, 'reject', { comment: 'No' }));
    expect(change).toMatchObject({ status: 'rejected', canEdit: false, canCancel: false });
    expect(await get(contract)).toMatchObject({ versionNo: 1, canAmend: true, change: null });

    const own = await ok(start(await get(contract), 'termination', { endDate: before(month(3)) }, manager));
    expect((await step(manager, own, 'submit')).body.code).toBe('no_approver');

    // Whoever submitted it once cannot approve it, also after a colleague submitted it again.
    await saveUser(t.db, { email: 'manager3@example.test', displayName: 'Third manager', password: PASSWORD, roles: [{ code: 'LEASING_MANAGER', companyCodeId: c1000 }] });
    const third = await t.signIn('manager3@example.test');
    const returned = await ok(step(third, await ok(step(manager, own, 'submit')), 'return', { comment: 'Check the date' }));
    const again = await ok(step(officer, returned, 'submit'));
    expect(await inbox(manager)).toEqual([]);
    expect((await step(manager, again, 'approve')).body.code).toBe('second_person');
    expect((await ok(step(third, again, 'approve'))).status).toBe('approved');
  });

  it('follows the rights to the contract', async () => {
    const contract = await running();
    const wanted = { effectiveFrom: month(1) };
    expect((await start(contract, 'amendment', wanted, finance)).status).toBe(403);
    expect((await start(contract, 'amendment', wanted, other)).status).toBe(404);
    const change = await ok(start(contract, 'amendment', wanted));
    expect(await ok(viewer('GET', `/api/contracts/${contract.id}/changes/2`))).toMatchObject({ canEdit: false, canCancel: false, canUpload: false });
    expect((await save(change, undefined, finance)).status).toBe(403);
    for (const path of ['changes/2', 'changes/2/print', 'change/choices']) expect((await other('GET', `/api/contracts/${contract.id}/${path}`)).status).toBe(404);
    expect((await finance('GET', `/api/contracts/${contract.id}/change/choices`)).status).toBe(403);
    expect((await finance('POST', `/api/contracts/${contract.id}/change/preview`, { terms: input(change) })).status).toBe(403);
    expect((await ok(officer('GET', `/api/contracts/${contract.id}/change/choices`))).spaces.length).toBeGreaterThan(5);
    expect((await officer('GET', `/api/contracts/${contract.id}/changes/1`)).status).toBe(404);
    expect((await officer('GET', `/api/contracts/${contract.id}/changes/9`)).status).toBe(404);
  });
});

describe('renewal', () => {
  it('adds a term after the last day and keeps the first one', async () => {
    const contract = await running();
    let change = await ok(start(contract, 'renewal', { endDate: before(month(30)) }));
    expect(change).toMatchObject({ effectiveFrom: month(18), terms: { startDate: month(-6), endDate: before(month(30)) } });
    expect(rents(change)).toMatchObject({ [month(17)]: '110000.00', [month(18)]: '121000.00', [month(29)]: '121000.00' });
    expect((await save(change, (terms) => ({ ...terms, endDate: month(3) }))).body.fields.endDate).toContain(before(month(18)));
    change = await ok(save(change, (terms) => ({ ...newRent(change, '1300')(terms), endDate: before(month(24)) })));
    expect(rents(change)[month(18)]).toBe('130000.00');
    change = await approve(change);
    expect(await held(contract)).toMatchObject([{ kind: 'leased', validTo: before(month(18)) }, { kind: 'reserved', validFrom: month(18), validTo: before(month(24)) }]);
    await force(change);
    expect(await held(contract)).toMatchObject([{ kind: 'leased', validFrom: month(-6), validTo: before(month(24)) }]);
    const [{ replaced }] = await t.db.select({ replaced: sql`count(${cashFlowItem.replacedById})::int` }).from(cashFlowItem)
      .innerJoin(leaseContractVersion, eq(leaseContractVersion.termSetId, cashFlowItem.termSetId)).where(eq(leaseContractVersion.contractId, contract.id));
    expect(replaced).toBe(0);
  });

  it('can still follow after the lease ended, as long as the space is free', async () => {
    const contract = await running({ start: month(-12), end: before(month(-1)) });
    expect(contract).toMatchObject({ status: 'expired', canAmend: false, canRenew: true });
    expect((await start(contract, 'termination', { endDate: month(-3) })).body.code).toBe('not_active');
    const change = await force(await approve(await ok(start(contract, 'renewal', { endDate: before(month(11)) }))));
    expect(change).toMatchObject({ status: 'active', contractStatus: 'active' });
    expect(await get(contract)).toMatchObject({ status: 'active', canAmend: true });
  });
});

describe('early termination', () => {
  const advance = () => ({ conditionTypeId: pick('conditionTypes', 'Advance'), calculation: 'rent_months', amount: '3', frequency: 'one_time', applyTo: 'last', applyMonths: 3, outputTaxCodeId: pick('taxCodes', 'V12') });

  it('ends the lease early, frees the space and uses up advance rent', async () => {
    const contract = await running({ extra: [advance()] });
    const lastDay = before(month(5));
    let change = await ok(start(contract, 'termination', { endDate: lastDay }));
    expect(change).toMatchObject({ effectiveFrom: today, terms: { endDate: lastDay }, before: { endDate: before(month(18)) } });
    const applied = change.schedule.items.filter((i) => i.itemKind === 'advance_applied');
    expect(applied.map((i) => i.periodFrom).sort()).toEqual([month(2), month(3), month(4)]);
    expect(change.schedule.items.every((i) => i.periodTo <= lastDay)).toBe(true);
    // The spaces are fixed, but a fee can be added.
    change = await ok(save(change, (terms) => ({ ...terms, spaces: [], conditions: [...terms.conditions, { conditionTypeId: pick('conditionTypes', 'Common'), calculation: 'fixed', amount: '5000', frequency: 'one_time', validFrom: lastDay }] })));
    expect(change.terms.spaces).toHaveLength(1);
    change = await force(await approve(change));
    expect(change.schedule.items.at(-1)).toMatchObject({ net: '5000.00', billingDate: lastDay });
    expect(await held(contract)).toMatchObject([{ validTo: lastDay }]);
    expect(await get(contract)).toMatchObject({ status: 'active', kind: 'termination' });
    const [{ total }] = await t.db.select({ total: sql`sum(${cashFlowItem.net})::text` }).from(cashFlowItem)
      .innerJoin(leaseContractVersion, eq(leaseContractVersion.termSetId, cashFlowItem.termSetId)).where(and(eq(leaseContractVersion.contractId, contract.id), isNull(cashFlowItem.replacedById)));
    // Eleven months of rent, two months of deposit and the fee.
    expect(Number(total)).toBe(11 * 100000 + 200000 + 5000);
  });

  it('closes the contract at once when the last day has passed, and gives back what is left of the advance', async () => {
    const contract = await running({ extra: [advance()] });
    const change = await force(await approve(await ok(start(contract, 'termination', { endDate: before(month(0)) }))));
    expect(change.contractStatus).toBe('terminated');
    expect(change.schedule.items.filter((i) => i.itemKind === 'advance_returned')).toMatchObject([{ net: '-300000.00', tax: '-36000.00' }]);
    expect(await get(contract)).toMatchObject({ status: 'terminated', canAmend: false, canRenew: false, canTerminate: false });
    const [entry] = await t.db.select().from(changeLog).where(and(eq(changeLog.entityType, 'lease_contract'), eq(changeLog.entityId, contract.id), eq(changeLog.action, 'terminated')));
    expect(entry.userId).toBeNull();
  });

  it('sets aside an amendment that starts after the last day', async () => {
    const contract = await running();
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(9) }));
    await force(await approve(await ok(save(change, newRent(change, '2000')))));
    change = await force(await approve(await ok(start(await get(contract), 'termination', { endDate: before(month(4)) }))));
    expect(change).toMatchObject({ versionNo: 3, effectiveFrom: today });
    expect(Object.values(rents(change))).toEqual(Array(10).fill('100000.00'));
    expect((await get(contract)).schedule.items).toEqual(change.schedule.items);
    // An earlier version still shows its own schedule.
    expect(rents(await ok(officer('GET', `/api/contracts/${contract.id}/changes/2`)))[month(9)]).toBe('200000.00');
  });
});

describe('the last day', () => {
  it('closes contracts by themselves', async () => {
    const contract = await running();
    expect(await closeEnded(t.db)).toBe(0);
    const [{ termSetId }] = await t.db.select().from(leaseContractVersion).where(eq(leaseContractVersion.contractId, contract.id));
    await t.db.update(termSet).set({ endDate: today }).where(eq(termSet.id, termSetId));
    expect(await closeEnded(t.db)).toBe(0);
    await t.db.update(termSet).set({ endDate: before(today) }).where(eq(termSet.id, termSetId));
    expect(await closeEnded(t.db)).toBe(1);
    expect((await t.db.select().from(leaseContract).where(eq(leaseContract.id, contract.id)))[0].status).toBe('expired');
    expect((await officer('GET', '/api/data/contracts?contractStatus=expired')).body.items.map((c) => c.id)).toContain(contract.id);
  });
});

describe('documents and printouts of a change', () => {
  it('needs a copy signed after the approval', async () => {
    const contract = await running();
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await ok(save(change, newRent(change, '900')));
    const { version } = await ok(upload(change));
    change = await ok(save({ ...change, version }, newRent(change, '950')));
    change = await approve(change);
    expect(change.isSigned).toBe(false);
    expect((await step(officer, change, 'activate', { signedOn: today })).body).toMatchObject({ code: 'no_signed_copy', message: expect.stringContaining('after the approval') });
    const later = await ok(upload(change));
    expect((await ok(officer('GET', `/api/contracts/${contract.id}/changes/2`))).isSigned).toBe(true);
    expect(await ok(step(officer, { ...change, version: later.version }, 'activate', { signedOn: today }))).toMatchObject({ status: 'active', isSigned: true });
  });

  it('keeps the signed copy with its version', async () => {
    const contract = await running();
    const change = await ok(start(contract, 'renewal', { endDate: before(month(24)) }));
    const after = await ok(upload(change));
    expect(after.documents.map((d) => [d.versionNo, d.canRemove])).toEqual([[2, true], [1, false]]);
    expect((await officer('DELETE', `/api/contracts/${contract.id}/documents/${after.documents[1].id}`)).body.code).toBe('not_draft');
    expect((await ok(officer('DELETE', `/api/contracts/${contract.id}/documents/${after.documents[0].id}`))).documents).toHaveLength(1);
    const plain = await ok(upload(change, 'other'));
    expect(plain.documents[0]).toMatchObject({ versionNo: null, canRemove: false });
  });

  it('prints each kind and saves what was approved', async () => {
    const contract = await running();
    const print = async (c) => { const { status, body } = await officer('GET', `/api/contracts/${contract.id}/changes/${c.versionNo}/print`); expect(status, body.toString()).toBe(200); return body.toString(); };
    let change = await ok(start(contract, 'amendment', { effectiveFrom: month(1) }));
    change = await ok(save(change, newRent(change, '900')));
    const draft = await print(change);
    for (const part of [`Amendment 1 of lease contract ${contract.code}`, 'DRAFT', 'Agreed with the tenant', 'PHP 900.00', 'First increase on']) expect(draft).toContain(part);
    expect(draft).not.toMatch(/\{\{|<!--notice-->|Security deposit<\/td>/);
    change = await approve(change);
    const approved = await print(change);
    expect(approved).not.toContain('class="notice"');
    await force(change);
    expect(await print(change)).toBe(approved);

    change = await ok(start(await get(contract), 'renewal', { endDate: before(month(24)) }));
    const renewal = await print(change);
    expect(renewal).toContain('Renewal of lease contract');
    // 900 with two increases of 10%: the amount from the first day of the renewal.
    expect(renewal).toContain('PHP 1,089.00');
    expect(renewal).not.toMatch(/PHP 900\.00|Increases by/);
    await ok(step(officer, change, 'cancel', { comment: 'x' }));
    expect(await print(change)).toContain('CANCELLED');
    change = await ok(start(await get(contract), 'termination', { endDate: before(month(4)) }));
    expect(await print(change)).toContain('Early termination of lease contract');
  });
});
