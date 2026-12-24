import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountDetermination, businessPartner, cashFlowItem, companyCode, glAccount, journalEntry, journalLine, leaseContract, leaseContractVersion, partnerCompany } from '../src/db/schema/index.js';
import { addDays, dayOfMonth, parts, shiftMonth } from '../src/rules/dates.js';
import { sum } from '../src/rules/journal.js';
import { startTestApp } from './helpers.js';

let t, admin, finance, officer, manager, viewer, c1000, c2000, today;
const month = (shift) => dayOfMonth(...shiftMonth(...parts(today).slice(0, 2), shift), 1);
const period = (shift, companyCodeId = c1000) => ({ companyCodeId, billedFrom: month(shift), billedTo: addDays(month(shift + 1), -1) });

beforeAll(async () => {
  t = await startTestApp();
  [admin, finance, officer, manager, viewer] = await Promise.all(['admin', 'finance', 'leasing', 'manager', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
  const companies = await t.db.select().from(companyCode);
  [c1000, c2000] = ['1000', '2000'].map((code) => companies.find((c) => c.code === code).id);
  today = (await t.db.execute(sql`select current_date::text as today`)).rows[0].today;
});
afterAll(() => t?.close());

const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const preview = (input, user = finance) => user('POST', '/api/posting-runs/preview', input);
const post = async (input, user = finance) => {
  const { entryCount, totalAmount, fingerprint } = await ok(preview(input, user));
  return ok(user('POST', '/api/posting-runs', { ...input, expected: { entryCount, totalAmount, fingerprint } }));
};
const reverse = (kind, id, more = {}, user = finance) => user('POST', `/api/${kind}/${id}/reverse`, { postingDate: today, reason: 'Wrong period', ...more });
const dueLines = (companyCodeId, { billedFrom, billedTo }) => t.db.select({ net: cashFlowItem.net, tax: cashFlowItem.tax, status: cashFlowItem.status, journal: cashFlowItem.journalEntryId }).from(cashFlowItem)
  .innerJoin(leaseContractVersion, eq(leaseContractVersion.termSetId, cashFlowItem.termSetId)).innerJoin(leaseContract, eq(leaseContract.id, leaseContractVersion.contractId))
  .where(and(eq(leaseContract.companyCodeId, companyCodeId), eq(leaseContract.status, 'active'), eq(leaseContractVersion.status, 'active'), isNull(cashFlowItem.replacedById), sql`${cashFlowItem.billingDate} between ${billedFrom} and ${billedTo}`));

describe('posting run', () => {
  it('shows what it would post and saves nothing', async () => {
    const run = await ok(preview(period(0)));
    expect(run).toMatchObject({ entryCount: 2, problems: [], currencyCode: 'PHP', entries: [{ contractCode: expect.any(String), partnerName: expect.any(String), documentDate: month(0), postingDate: month(0) }, {}] });
    // Rent and common charges, from offices and a shop, with VAT.
    expect(run.accounts.map((a) => a.account.slice(0, 6))).toEqual(['110100', '220100', '410100', '410200', '420100']);
    expect(sum(run.accounts, 'debit')).toBe(sum(run.accounts, 'credit'));
    expect((await dueLines(c1000, period(0))).every((l) => l.status === 'planned')).toBe(true);
    // Everything billed before, except the month the sample data posted.
    expect(run.earlierCount).toBeGreaterThan(0);
  });

  it('posts each line once, and the journals add up to the schedule', async () => {
    const run = await post(period(0));
    expect(run).toMatchObject({ code: expect.stringMatching(/^PR-\d{5}$/), entryCount: 2, canReverse: true, createdBy: 'Sample Finance Officer' });
    const lines = await dueLines(c1000, period(0));
    expect(lines.every((l) => l.status === 'posted' && run.entries.some((e) => e.id === l.journal))).toBe(true);
    const owed = Number(sum(lines, 'net')) + Number(sum(lines, 'tax'));
    expect(Number(run.accounts.find((a) => a.account.startsWith('110100')).debit)).toBeCloseTo(owed, 4);
    expect(Number(run.totalAmount)).toBeCloseTo(owed, 4);
    expect(await ok(preview(period(0)))).toMatchObject({ entryCount: 0, entries: [] });
    const again = await finance('POST', '/api/posting-runs', { ...period(0), expected: { entryCount: 0, totalAmount: '0', fingerprint: 'none' } });
    expect(again.body.code).toBe('nothing_to_post');
    const contract = await ok(officer('GET', `/api/contracts/${run.entries[0].contractId}`));
    expect(contract.schedule.items.filter((i) => i.journalId === run.entries[0].id).every((i) => i.billingDate === month(0))).toBe(true);
  });

  it('lets only one of two runs post the same lines', async () => {
    const { entryCount, totalAmount, fingerprint } = await ok(preview(period(1)));
    const replies = await Promise.all([1, 2, 3].map(() => finance('POST', '/api/posting-runs', { ...period(1), expected: { entryCount, totalAmount, fingerprint } })));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const lines = await dueLines(c1000, period(1));
    const held = await t.db.select({ item: journalLine.cashFlowItemId }).from(journalLine).innerJoin(journalEntry, eq(journalEntry.id, journalLine.entryId))
      .where(and(eq(journalLine.lineKind, 'receivable'), inArray(journalEntry.id, [...new Set(lines.map((l) => l.journal))])));
    expect(held).toHaveLength(lines.length);
  });

  it('refuses amounts other than those that were shown', async () => {
    const { entryCount, fingerprint } = await ok(preview(period(2)));
    expect((await finance('POST', '/api/posting-runs', { ...period(2), expected: { entryCount, totalAmount: '1.00', fingerprint } })).body.code).toBe('changed_elsewhere');
  });

  it('refuses accounts other than those that were shown', async () => {
    const { entryCount, totalAmount, fingerprint } = await ok(preview(period(2)));
    const [other] = await t.db.select().from(glAccount).where(eq(glAccount.code, '410300'));
    const [entry] = await t.db.select({ id: accountDetermination.id, glAccountId: accountDetermination.glAccountId }).from(accountDetermination)
      .innerJoin(glAccount, eq(glAccount.id, accountDetermination.glAccountId)).where(eq(glAccount.code, '420100'));
    const use = (glAccountId) => t.db.update(accountDetermination).set({ glAccountId }).where(eq(accountDetermination.id, entry.id));
    await use(other.id);
    const reply = await finance('POST', '/api/posting-runs', { ...period(2), expected: { entryCount, totalAmount, fingerprint } });
    await use(entry.glAccountId);
    expect(reply.body.code).toBe('changed_elsewhere');
    expect((await finance('POST', '/api/posting-runs', { ...period(2), expected: { entryCount, totalAmount } })).status).toBe(400);
  });

  it('uses one posting date when it is given', async () => {
    const run = await post({ ...period(2), postingDate: today });
    expect(run.entries.every((e) => e.postingDate === today && e.documentDate === month(2))).toBe(true);
  });

  it('checks the period', async () => {
    expect((await preview({ companyCodeId: c1000 })).body.fields).toMatchObject({ billedFrom: expect.any(String), billedTo: expect.any(String) });
    expect((await preview({ ...period(0), billedTo: month(-1) })).body.fields).toHaveProperty('billedTo');
    expect((await preview({ ...period(0), billedTo: month(13) })).body.fields.billedTo).toContain('12 months');
  });

  it('lists accounts that are missing or blocked and then posts nothing', async () => {
    const [entry] = await t.db.select().from(accountDetermination).where(eq(accountDetermination.accountKey, 'output_tax'));
    await t.db.delete(accountDetermination).where(eq(accountDetermination.id, entry.id));
    const [income] = await t.db.update(glAccount).set({ isBlocked: true }).where(eq(glAccount.code, '420100')).returning();
    const { problems, entryCount, totalAmount, fingerprint } = await ok(preview(period(3)));
    expect(problems).toEqual([
      { kind: 'no_output_tax', resource: 'account-determinations', id: null, names: ['VAT 12%'] }, { kind: 'blocked_account', resource: 'gl-accounts', id: income.id, names: ['420100 – Common area charges'] },
    ]);
    expect((await finance('POST', '/api/posting-runs', { ...period(3), expected: { entryCount, totalAmount, fingerprint } })).body.code).toBe('setup_missing');
    await t.db.insert(accountDetermination).values({ chartOfAccountsId: entry.chartOfAccountsId, accountKey: 'output_tax', taxCodeId: entry.taxCodeId, glAccountId: entry.glAccountId });
    await t.db.update(glAccount).set({ isBlocked: false }).where(eq(glAccount.id, income.id));
    expect((await ok(preview(period(3)))).problems).toEqual([]);
  });
});

describe('journals', () => {
  it('cannot be changed, deleted or left unbalanced', async () => {
    const [entry] = await t.db.select().from(journalEntry).limit(1);
    const [line] = await t.db.select().from(journalLine).where(eq(journalLine.entryId, entry.id)).limit(1);
    const refused = (query) => expect(query).rejects.toMatchObject({ cause: { message: expect.stringContaining('cannot be changed') } });
    await refused(t.db.update(journalEntry).set({ postingDate: '2020-01-01' }).where(eq(journalEntry.id, entry.id)));
    await refused(t.db.update(journalLine).set({ debit: '1' }).where(eq(journalLine.id, line.id)));
    await refused(t.db.delete(journalLine).where(eq(journalLine.id, line.id)));
    await expect(t.db.insert(journalLine).values({ ...line, id: undefined, lineNo: 99 })).rejects.toMatchObject({ cause: { message: expect.stringContaining('does not balance') } });
  });

  it('are reversed once, which frees the schedule lines to be posted again', async () => {
    const run = await post(period(-1));
    const [entry] = run.entries;
    expect((await reverse('journals', entry.id, { postingDate: addDays(month(-1), -1), reason: '' })).body.fields).toEqual({ postingDate: expect.any(String), reason: expect.any(String) });
    const reversal = await ok(reverse('journals', entry.id, { postingDate: month(-1) }));
    expect(reversal).toMatchObject({ journalKind: 'reversal', reverses: { id: entry.id, code: entry.code }, canReverse: false, canPrint: false, erpStatus: 'not_needed', totalAmount: entry.totalAmount });
    const original = await ok(finance('GET', `/api/journals/${entry.id}`));
    expect(original).toMatchObject({ journalKind: 'reversed', reversedBy: { code: reversal.code }, erpStatus: 'not_needed', canReverse: false });
    expect(reversal.lines.map((l) => [l.account, l.debit, l.credit])).toEqual(original.lines.map((l) => [l.account, l.credit, l.debit]));
    expect((await reverse('journals', entry.id, { postingDate: month(-1) })).body.code).toBe('already_reversed');
    expect((await reverse('journals', reversal.id, { postingDate: month(-1) })).body.code).toBe('is_reversal');
    expect((await ok(preview(period(-1)))).entries).toMatchObject([{ contractCode: entry.contractCode, totalAmount: entry.totalAmount }]);
    expect((await finance('GET', `/api/data/journals/${entry.id}/changes`)).body.items[0]).toMatchObject({ action: 'reversed', changes: { reversalCode: { to: reversal.code } } });

    // The rest of the run can still be reversed as a whole.
    const after = await ok(reverse('posting-runs', run.id, { postingDate: month(-1) }));
    expect(after).toMatchObject({ canReverse: false, entries: run.entries.map(() => ({ journalKind: 'reversed' })) });
    expect((await reverse('posting-runs', run.id, { postingDate: month(-1) })).body.code).toBe('already_reversed');
    expect((await dueLines(c1000, period(-1))).every((l) => l.status === 'planned' && !l.journal)).toBe(true);
  });

  it('print as a statement that stays as it was', async () => {
    const { entries: [{ id, code }] } = await post(period(5));
    const print = async (user = finance) => { const r = await user('GET', `/api/journals/${id}/statement`); return { ...r, body: r.body.toString() }; };
    const first = await print();
    expect(first.body).toContain(`Billing statement ${code}`);
    expect(first.body).toMatch(/Please pay PHP [\d,.]+ by/);
    const [partner] = await t.db.select({ id: businessPartner.id, name: businessPartner.name }).from(businessPartner).innerJoin(journalEntry, eq(journalEntry.partnerId, businessPartner.id)).where(eq(journalEntry.id, id));
    await t.db.update(businessPartner).set({ name: 'Renamed' }).where(eq(businessPartner.id, partner.id));
    expect((await print()).body).toBe(first.body);
    await t.db.update(businessPartner).set({ name: partner.name }).where(eq(businessPartner.id, partner.id));
    await ok(reverse('journals', id, { postingDate: month(5) }));
    expect((await print()).body).toContain('class="notice"');
    expect((await print(viewer)).status).toBe(404);
  });
});

describe('access', () => {
  it('keeps posting to finance and to its company codes', async () => {
    const { body: { items: [run] } } = await finance('GET', '/api/data/posting-runs');
    const { body: { items: [journal] } } = await finance('GET', '/api/data/journals');
    expect((await preview(period(0, c2000))).status).toBe(404);
    expect((await preview(period(0), officer)).status).toBe(403);
    expect((await preview(period(0), viewer)).status).toBe(404);
    expect((await officer('GET', `/api/journals/${journal.id}`)).body).toMatchObject({ canReverse: false });
    expect((await reverse('journals', journal.id, {}, officer)).status).toBe(403);
    for (const path of [`/api/posting-runs/${run.id}`, `/api/journals/${journal.id}`, `/api/data/journals/${journal.id}`]) expect((await viewer('GET', path)).status).toBe(404);
    for (const path of [`/api/posting-runs/${run.id}/reverse`, `/api/journals/${journal.id}/reverse`]) expect((await viewer('POST', path, { postingDate: today, reason: 'x' })).status).toBe(404);
    expect((await viewer('GET', '/api/data/journals')).body.total).toBe(0);
    expect((await finance('POST', '/api/data/journals', {})).status).toBe(403);
  });
});

describe('account assignment', () => {
  const create = (body, user = admin) => user('POST', '/api/data/account-determinations', body);
  it('accepts only accounts that fit the purpose', async () => {
    const chart = (await t.db.select().from(companyCode).where(eq(companyCode.id, c1000)))[0].chartOfAccountsId;
    const accounts = Object.fromEntries((await t.db.select().from(glAccount)).map((a) => [a.code, a.id]));
    const [{ conditionTypeId: rent }] = await t.db.select().from(accountDetermination).where(eq(accountDetermination.glAccountId, accounts['410300']));
    const base = { chartOfAccountsId: chart, accountKey: 'condition' };
    expect((await create({ ...base, glAccountId: accounts['410100'] })).body.fields).toEqual({ conditionTypeId: 'This field is required.' });
    expect((await create({ ...base, accountKey: 'output_tax', conditionTypeId: rent, glAccountId: accounts['220100'] })).body.fields).toHaveProperty('taxCodeId');
    expect((await create({ ...base, accountKey: 'receivable', conditionTypeId: rent, glAccountId: accounts['110100'] })).body.fields).toEqual({ conditionTypeId: expect.any(String) });
    const types = (await admin('GET', '/api/data/account-determinations?accountKey=condition')).body.items;
    const deposit = types.find((r) => r.glAccountId === accounts['210100']);
    expect((await admin('PATCH', `/api/data/account-determinations/${deposit.id}`, { version: deposit.version, glAccountId: accounts['410100'] })).body.fields.glAccountId).toContain('liability');
    expect((await create({ ...base, conditionTypeId: rent, glAccountId: accounts['410100'] })).status).toBe(409);
    expect((await create({ ...base, conditionTypeId: rent, glAccountId: accounts['410100'] }, finance)).status).toBe(403);
  });
});

describe('export', () => {
  const exportsOf = (user = finance) => ({ preview: (more) => user('POST', '/api/exports/preview', { companyCodeId: c1000, ...more }), make: (more) => user('POST', '/api/exports', { companyCodeId: c1000, ...more }) });
  const answer = (id, body, user = finance) => user('POST', `/api/exports/${id}/answer`, body);

  it('stops when an ERP code is missing, and uses the codes that are given', async () => {
    await t.db.update(companyCode).set({ erpSameCodes: false }).where(eq(companyCode.id, c1000));
    const { problems, entries } = await ok(exportsOf().preview());
    expect(entries.length).toBeGreaterThan(0);
    expect(problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'no_erp_code', resource: 'gl-accounts', names: ['110100 – Trade receivables – tenants'] }), expect.objectContaining({ resource: 'company-codes', id: c1000 })]));
    // Partners already have a customer number.
    expect(problems.some((p) => p.resource === 'partners')).toBe(false);
    const refused = await exportsOf().make();
    expect(refused).toMatchObject({ status: 409, body: { code: 'codes_missing', message: expect.stringContaining('110100') } });
    await t.db.update(companyCode).set({ erpSameCodes: true, erpCode: 'PH10' }).where(eq(companyCode.id, c1000));
    await t.db.update(glAccount).set({ erpCode: 'AR-TENANT' }).where(eq(glAccount.code, '110100'));
    expect((await ok(exportsOf().preview())).problems).toEqual([]);
  });

  it('sends the same amounts as the journals, as CSV and Excel', async () => {
    const batch = await ok(exportsOf().make({ postedUpTo: month(0) }));
    expect(batch).toMatchObject({ code: 'EX-00001', status: 'sent', canAnswer: true, canCancel: true });
    expect(batch.entries.every((e) => e.erpStatus === 'sent' && e.postingDate <= month(0))).toBe(true);
    const file = await finance('GET', `/api/exports/${batch.id}/file?format=csv`);
    expect(file.headers['content-disposition']).toContain('EX-00001.csv');
    const [head, ...rows] = file.body.toString().replace(/^\ufeff/, '').trimEnd().split('\r\n').map((row) => [...row.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1]));
    const total = (name) => rows.reduce((all, row) => all + BigInt(row[head.indexOf(name)].replace('.', '')), 0n);
    expect(total('debit')).toBe(total('credit'));
    expect(Number(total('debit')) / 100).toBeCloseTo(Number(batch.totalAmount), 2);
    expect(rows[0].slice(0, 2)).toEqual(['PH10', batch.entries[0].code]);
    expect(rows[0]).toContain('AR-TENANT');
    expect((await finance('GET', `/api/exports/${batch.id}/file?format=xlsx`)).body.subarray(0, 2).toString()).toBe('PK');
    expect((await viewer('GET', `/api/exports/${batch.id}/file`)).status).toBe(404);
    expect((await officer('POST', `/api/exports/${batch.id}/cancel`)).status).toBe(403);
  });

  it('takes back a cancelled export and sends its journals again', async () => {
    const { body: { items: [{ id }] } } = await finance('GET', '/api/data/exports?exportStatus=sent');
    const before = await ok(finance('GET', `/api/exports/${id}`));
    expect(await ok(finance('POST', `/api/exports/${id}/cancel`))).toMatchObject({ status: 'cancelled', canAnswer: false, canCancel: false });
    expect((await answer(id, { accepted: true })).body.code).toBe('is_cancelled');
    const next = await ok(exportsOf().make({ postedUpTo: month(0) }));
    expect(next.entries.map((e) => e.code)).toEqual(before.entries.map((e) => e.code));
    expect((await answer(next.id, { accepted: false })).body.fields).toHaveProperty('message');
    const rejected = await ok(answer(next.id, { accepted: false, message: 'Period closed' }));
    expect(rejected).toMatchObject({ status: 'rejected', canAnswer: false, entries: next.entries.map(() => ({ erpStatus: 'rejected', erpMessage: 'Period closed' })) });

    // Rejected journals go again, except one that was reversed: the ERP never had it.
    await ok(reverse('journals', next.entries[0].id));
    const third = await ok(exportsOf().make({ postedUpTo: month(0) }));
    expect(third.entries.map((e) => e.code)).toEqual(next.entries.slice(1).map((e) => e.code));
    expect((await ok(finance('GET', `/api/exports/${next.id}`))).entries.slice(1).every((e) => e.isElsewhere)).toBe(true);
    expect(await ok(answer(third.id, { accepted: true }))).toMatchObject({ status: 'accepted' });
    expect((await answer(third.id, { accepted: true })).body.code).toBe('already_answered');
    expect((await finance('POST', `/api/exports/${third.id}/cancel`)).body.code).toBe('already_answered');

    // The ERP has this one, so its reversal must follow.
    const reversal = await ok(reverse('journals', third.entries[0].id));
    expect(reversal.erpStatus).toBe('open');
    expect((await ok(exportsOf().preview({ postedUpTo: today }))).entries.map((e) => e.code)).toContain(reversal.code);
  });

  it('reconciles schedule, journals and exports for a period', async () => {
    const lines = (await dueLines(c1000, period(1))).filter((l) => l.status === 'posted');
    const batch = await ok(exportsOf().make({ postedUpTo: month(1) }));
    const journals = batch.entries.filter((e) => e.documentDate === month(1) && e.journalKind === 'posting');
    expect(Number(sum(journals, 'totalAmount'))).toBeCloseTo(Number(sum(lines, 'net')) + Number(sum(lines, 'tax')), 4);
  });

  it('is only for company codes the user may post in', async () => {
    expect((await finance('POST', '/api/exports', { companyCodeId: c2000 })).status).toBe(404);
    expect((await exportsOf(manager).make()).status).toBe(403);
  });
});

it('partner account settings go before the general receivable account', async () => {
  const [other] = await t.db.select().from(glAccount).where(eq(glAccount.code, '110200'));
  const { entries: [{ partnerId }] } = await ok(preview(period(6)));
  await t.db.update(partnerCompany).set({ receivableAccountId: other.id }).where(and(eq(partnerCompany.partnerId, partnerId), eq(partnerCompany.companyCodeId, c1000)));
  expect((await ok(preview(period(6)))).accounts.map((a) => a.account)).toContain('110200 – Withholding tax receivable');
});
