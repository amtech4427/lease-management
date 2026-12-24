import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeLog, taxRate } from '../src/db/schema/index.js';
import { offerChoices, startTestApp } from './helpers.js';

let t, admin, officer, viewer, choices, id2000;
const pick = (list, text) => choices[list].find((c) => c.text.includes(text)).key;
const step = (user, offer, action, version = offer.version) => user('POST', `/api/offers/${offer.id}/${action}`, { version });

beforeAll(async () => {
  t = await startTestApp();
  admin = await t.signIn('admin@example.test');
  const companies = (await admin('GET', '/api/data/company-codes')).body.items;
  const id1000 = companies.find((c) => c.code === '1000').id;
  id2000 = companies.find((c) => c.code === '2000').id;
  [officer, viewer] = await Promise.all([t.signIn('leasing@example.test'), t.signIn('viewer@example.test')]);
  choices = await offerChoices(officer, id1000, '&on=2027-01-01');
  choices.id1000 = id1000;
});
afterAll(() => t?.close());

/** 100 sqm at 1,000 a month for three years, as in the design. */
const input = ({ terms, ...more } = {}) => ({
  companyCodeId: choices.id1000, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: '2030-01-31', notes: null,
  terms: {
    startDate: '2027-01-01', endDate: '2029-12-31', paymentTermId: pick('paymentTerms', 'NET5'),
    spaces: [{ spaceId: pick('spaces', 'MKT-01/201'), area: '100' }], conditions: [rent()], ...terms,
  },
  ...more,
});
const rent = (more) => ({
  conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'per_area', amount: '1000', frequency: 'monthly',
  escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, escalationCompounds: true,
  outputTaxCodeId: pick('taxCodes', 'V12'), withholdingTaxCodeId: pick('taxCodes', 'W5'), ...more,
});
const create = async (more) => {
  const { status, body } = await officer('POST', '/api/offers', input(more));
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};
/** The offer as the screen would send it back. */
const edited = (offer, change = {}) => {
  const plain = ({ id, kind, conditionTypeIdText, outputTaxCodeIdText, withholdingTaxCodeIdText, spaceText, spaceName, buildingName, spaceTypeText, ...row }) => row;
  const { startDate, endDate, paymentTermId, spaces, conditions } = offer.terms;
  return {
    version: offer.version, partnerId: offer.partnerId, contractTypeId: offer.contractTypeId, validUntil: offer.validUntil, notes: offer.notes,
    terms: { startDate, endDate, paymentTermId, spaces: spaces.map(plain), conditions: conditions.map(plain), ...change.terms }, ...change.header,
  };
};

describe('making an offer', () => {
  it('suggests areas, asking rents and the tenant’s own settings', async () => {
    expect(choices.companyCodes).toHaveLength(1);
    expect(choices.spaces.find((s) => s.text === 'MKT-01/101')).toMatchObject({ area: '45.5000', basis: 'per_area', rate: '1890.0000' });
    const { tenant } = await offerChoices(officer, choices.companyCodes[0].key, `&partnerId=${pick('partners', 'Bayanihan')}`);
    expect(tenant).toMatchObject({ paymentTermIdText: expect.stringContaining('NET5'), outputTaxCodeId: pick('taxCodes', 'V12'), paymentTermId: pick('paymentTerms', 'NET5') });
    // The blocked sample building offers no spaces, and other company codes none either.
    expect(choices.spaces.some((s) => /^(QC-01|LAG-01)/.test(s.text))).toBe(false);
  });

  it('previews the same schedule it later saves', async () => {
    const { companyCodeId, contractTypeId, terms } = input();
    const { body: preview } = await officer('POST', '/api/offers/preview', { companyCodeId, contractTypeId, terms });
    expect(preview.errors).toEqual({});
    expect(preview.items[0]).toMatchObject({ net: '100000.00', tax: '12000.00', toCollect: '107000.00', dueDate: '2027-01-06' });
    const offer = await create();
    expect(offer).toMatchObject({ status: 'draft', revisionNo: 1, canEdit: true });
    expect(offer.code).toMatch(/^LO-\d{5}$/);
    expect(offer.schedule.items).toEqual(preview.items);
    expect(offer.schedule.totals).toEqual(preview.totals);
    const row = (await officer('GET', `/api/data/offers?search=${offer.code}`)).body.items[0];
    expect(row).toMatchObject({ name: 'Bayanihan Coffee Roasters, Inc.', spaces: 'MKT-01/201', totalRent: '3783000.0000', offerStatus: 'draft' });
  });

  it('names the field of every problem', async () => {
    const problems = async (more) => (await officer('POST', '/api/offers', input(more))).body.fields;
    expect(await problems({ terms: { endDate: '2026-12-31' } })).toHaveProperty('endDate');
    expect(await problems({ terms: { endDate: '2077-01-01' } })).toHaveProperty('endDate');
    expect(await problems({ partnerId: null })).toHaveProperty('partnerId');
    expect(await problems({ contractTypeId: 999 })).toHaveProperty('contractTypeId');
    const conditions = [rent({ amount: '0' }), rent({ amount: 'abc' }), rent({ escalationValue: null }), rent({ validFrom: '2026-01-01' }), rent({ calculation: 'rent_months' }),
      rent({ outputTaxCodeId: pick('taxCodes', 'W5') }), rent({ spaceId: pick('spaces', 'MKT-01/202') }), { conditionTypeId: pick('conditionTypes', 'Advance'), calculation: 'fixed', amount: '1', frequency: 'one_time' }];
    expect(Object.keys(await problems({ terms: { conditions } })).sort()).toEqual([
      'conditions.0.amount', 'conditions.1.amount', 'conditions.2.escalationValue', 'conditions.3.validFrom', 'conditions.4.calculation',
      'conditions.5.outputTaxCodeId', 'conditions.6.spaceId', 'conditions.7.applyMonths', 'conditions.7.applyTo',
    ]);
    const twice = { spaceId: pick('spaces', 'MKT-01/201'), area: '1' };
    expect(await problems({ terms: { spaces: [twice, twice] } })).toHaveProperty(['spaces.1.spaceId']);
    expect(await problems({ terms: { surprise: 1 } })).toHaveProperty('surprise');
  });

  it('refuses spaces of another company code', async () => {
    const other = (await admin('GET', `/api/offers/choices?companyCodeId=${id2000}`)).body.spaces[0].key;
    expect((await officer('POST', '/api/offers', input({ terms: { spaces: [{ spaceId: other, area: '1' }] } }))).body.fields).toHaveProperty(['spaces.0.spaceId']);
  });

  it('clears values that do not apply to a condition', async () => {
    const deposit = { conditionTypeId: pick('conditionTypes', 'deposit'), calculation: 'rent_months', amount: '3', frequency: 'monthly', freeMonths: 2, escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, applyTo: 'last', applyMonths: 1 };
    const offer = await create({ terms: { conditions: [rent(), deposit] } });
    expect(offer.terms.conditions[1]).toMatchObject({ frequency: 'one_time', freeMonths: 0, escalationKind: null, escalationValue: null, applyTo: null });
    expect(offer.schedule.totals.deposit).toBe('300000.00');
  });

  it('gives every offer its own number when several are made at once', async () => {
    const codes = (await Promise.all(Array.from({ length: 5 }, () => create()))).map((o) => o.code);
    expect(new Set(codes).size).toBe(5);
  });
});

describe('changing an offer', () => {
  it('saves changes and keeps what was agreed before in the history', async () => {
    const offer = await create();
    const { status, body } = await officer('PATCH', `/api/offers/${offer.id}`, edited(offer, { terms: { conditions: [rent({ amount: '1100' })] } }));
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.schedule.items[0].net).toBe('110000.00');
    const [change] = (await officer('GET', `/api/data/offers/${offer.id}/changes`)).body.items;
    expect(change.action).toBe('changed');
    expect(change.changes.conditions.from).toContain('1000 per area');
    expect(change.changes.conditions.to).toContain('1100 per area');
  });

  it('records nothing when nothing changed', async () => {
    const offer = await create();
    const again = (await officer('PATCH', `/api/offers/${offer.id}`, edited(offer))).body;
    expect(again.terms.conditions.map(({ id, ...c }) => c)).toEqual(offer.terms.conditions.map(({ id, ...c }) => c));
    expect((await officer('GET', `/api/data/offers/${offer.id}/changes`)).body.items).toHaveLength(1);
  });

  it('stops two people overwriting each other', async () => {
    const offer = await create();
    const both = await Promise.all([1, 2].map(() => officer('PATCH', `/api/offers/${offer.id}`, edited(offer))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('keeps an entry that was blocked later, but not for new use', async () => {
    const offer = await create({ terms: { spaces: [{ spaceId: pick('spaces', 'MKT-01/301'), area: '100' }] } });
    const spaceId = pick('spaces', 'MKT-01/301');
    const space = (await admin('GET', `/api/data/spaces/${spaceId}`)).body;
    await admin('PATCH', `/api/data/spaces/${spaceId}`, { version: space.version, isBlocked: true });
    expect((await officer('PATCH', `/api/offers/${offer.id}`, edited(offer))).status).toBe(200);
    expect((await officer('POST', '/api/offers', input({ terms: { spaces: [{ spaceId, area: '100' }] } }))).body.fields).toHaveProperty(['spaces.0.spaceId']);
  });
});

describe('submitting and revising', () => {
  it('needs a space, a rent and a date that has not passed', async () => {
    const offer = await create({ validUntil: '2020-01-01', terms: { spaces: [], conditions: [] } });
    const { status, body } = await step(officer, offer, 'submit');
    expect(status).toBe(400);
    expect(Object.keys(body.fields).sort()).toEqual(['conditions', 'spaces', 'validUntil']);
  });

  it('fixes the schedule, whatever happens to tax rates later', async () => {
    const offer = await create();
    const submitted = (await step(officer, offer, 'submit')).body;
    expect(submitted).toMatchObject({ status: 'submitted', canEdit: false, canRevise: true });
    expect(submitted.schedule).toEqual(offer.schedule);
    const vat = pick('taxCodes', 'V12');
    await t.db.update(taxRate).set({ rate: '15' }).where(eq(taxRate.taxCodeId, vat));
    try {
      expect((await officer('GET', `/api/offers/${offer.id}`)).body.schedule).toEqual(offer.schedule);
      // A new draft follows the current rate.
      expect((await create()).schedule.items[0].tax).toBe('15000.00');
    } finally {
      await t.db.update(taxRate).set({ rate: '12' }).where(eq(taxRate.taxCodeId, vat));
    }
    expect((await officer('PATCH', `/api/offers/${offer.id}`, { ...edited(submitted) })).status).toBe(409);
  });

  it('starts a revision and keeps the old one readable', async () => {
    const first = (await step(officer, await create(), 'submit')).body;
    const second = (await step(officer, first, 'revise')).body;
    expect(second).toMatchObject({ status: 'draft', revisionNo: 2, canEdit: true, canChangeParties: false });
    const changed = (await officer('PATCH', `/api/offers/${first.id}`, edited(second, { terms: { conditions: [rent({ amount: '900' })] } }))).body;
    expect(changed.schedule.items[0].net).toBe('90000.00');
    const old = (await officer('GET', `/api/offers/${first.id}?revision=1`)).body;
    expect(old.schedule).toEqual(first.schedule);
    expect(old).toMatchObject({ isCurrent: false, canEdit: false, canRevise: false, canWithdraw: false });
    const other = edited(changed, { header: { partnerId: pick('partners', 'Northwind') } });
    expect((await officer('PATCH', `/api/offers/${first.id}`, other)).body.fields).toHaveProperty('partnerId');
    expect((await officer('GET', `/api/offers/${first.id}?revision=9`)).status).toBe(404);
  });

  it('allows only the steps that fit the status', async () => {
    const draft = await create();
    expect((await step(officer, draft, 'revise')).status).toBe(409);
    const gone = (await step(officer, draft, 'withdraw')).body;
    expect(gone).toMatchObject({ status: 'withdrawn', canEdit: false, canWithdraw: false });
    for (const action of ['submit', 'revise', 'withdraw']) expect((await step(officer, gone, action)).status).toBe(409);
    expect((await step(officer, await create(), 'submit', 99)).status).toBe(409);
  });

  it('records who did what', async () => {
    const offer = (await step(officer, await create(), 'submit')).body;
    await step(officer, offer, 'revise');
    const log = await t.db.select().from(changeLog).where(and(eq(changeLog.entityType, 'lease_offer'), eq(changeLog.entityId, offer.id)));
    expect(log.map((l) => l.action).sort()).toEqual(['created', 'revised', 'submitted']);
    expect(log.every((l) => l.userId === officer.me.user.id)).toBe(true);
  });
});

describe('access', () => {
  it('keeps offers within the company code', async () => {
    const [other] = (await admin('GET', `/api/data/offers?companyCodeId=${id2000}`)).body.items;
    for (const path of ['', '/letter']) expect((await officer('GET', `/api/offers/${other.id}${path}`)).status).toBe(404);
    for (const action of ['submit', 'revise', 'withdraw']) expect((await step(officer, { id: other.id, version: 1 }, action)).status).toBe(404);
    expect((await officer('PATCH', `/api/offers/${other.id}`, { version: 1, terms: {} })).status).toBe(404);
    expect((await officer('POST', '/api/offers', input({ companyCodeId: id2000 }))).status).toBe(403);
    expect((await officer('POST', '/api/offers/preview', { companyCodeId: id2000, terms: {} })).status).toBe(403);
    expect((await officer('GET', `/api/offers/choices?companyCodeId=${id2000}`)).status).toBe(403);
  });

  it('lets a viewer read but not change', async () => {
    const [own] = (await viewer('GET', '/api/data/offers')).body.items;
    expect((await viewer('GET', `/api/offers/${own.id}`)).body).toMatchObject({ canEdit: false, canRevise: false, canWithdraw: false });
    for (const action of ['submit', 'revise', 'withdraw']) expect((await step(viewer, { id: own.id, version: 1 }, action)).status).toBe(403);
    expect((await viewer('GET', '/api/offers/choices')).status).toBe(403);
    expect((await viewer('POST', '/api/offers', input())).status).toBe(403);
  });

  it('cannot be created, changed or deleted through master data', async () => {
    const offer = await create();
    expect((await admin('POST', '/api/data/offers', {})).status).toBe(403);
    expect((await admin('PATCH', `/api/data/offers/${offer.id}`, { version: 1, code: 'X' })).status).toBe(403);
    expect((await admin('DELETE', `/api/data/offers/${offer.id}`)).status).toBe(403);
  });
});

describe('offer letter', () => {
  const letter = async (offer, user = officer) => {
    const cookies = Object.fromEntries([user.cookie]);
    const reply = await t.app.inject({ url: `/api/offers/${offer.id}/letter`, cookies });
    return { status: reply.statusCode, html: reply.body, type: reply.headers['content-type'] };
  };

  it('shows terms, schedule and that it is not final', async () => {
    const offer = await create({ terms: { conditions: [rent(), { conditionTypeId: pick('conditionTypes', 'deposit'), calculation: 'rent_months', amount: '3', frequency: 'one_time' }] } });
    const { status, html, type } = await letter(offer);
    expect(status).toBe(200);
    expect(type).toContain('text/html');
    for (const text of [offer.code, 'Bayanihan Coffee Roasters, Inc.', 'DRAFT', '3 years', 'PHP 1,000.00 per sqm per month', '3 months of rent', 'Increases by 5% every 12 months',
      '100,000.00', 'January 1, 2027', 'January 2027', 'Within 5 days']) expect(html).toContain(text);
    expect(html).not.toMatch(/\{\{|letter_|undefined|null|NaN/);
    expect((await letter((await step(officer, offer, 'submit')).body)).html).toContain('FOR APPROVAL');
  });

  it('escapes what people typed', async () => {
    const { html } = await letter(await create({ notes: '<script>alert(1)</script> & {{partner.name}}' }));
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; {{partner.name}}');
    expect(html).not.toContain('<script>alert');
  });

  it('refuses a template with fields that do not exist', async () => {
    const [template] = (await admin('GET', '/api/data/document-templates')).body.items;
    const { status, body } = await admin('PATCH', `/api/data/document-templates/${template.id}`, { version: template.version, body: 'Dear {{partner.nam}}' });
    expect(status).toBe(400);
    expect(body.fields.body).toContain('{{partner.nam}}');
  });
});
