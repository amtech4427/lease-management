import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RESOURCES } from '../src/masterdata/resources.js';
import { startTestApp } from './helpers.js';

/* Links from one record to another, and the documents that belong together. */

let t, admin, manager, finance, viewer, limited;
const ok = async (promise) => { const { status, body } = await promise; expect(status, JSON.stringify(body)).toBeLessThan(300); return body; };
const list = async (user, name, query = '') => (await ok(user('GET', `/api/data/${name}?top=100${query}`))).items;

beforeAll(async () => {
  t = await startTestApp({ userSets: true });
  [admin, manager, finance, viewer] = await Promise.all(['admin', 'manager', 'finance', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
});
afterAll(() => t?.close());

describe('links in lists', () => {
  it('come with the id of the record they open', async () => {
    const [offer] = await list(admin, 'offers');
    expect((await ok(admin('GET', `/api/data/partners/${offer.partnerId}`))).name).toBe(offer.name);
    const contract = (await list(admin, 'contracts')).find((c) => c.contractStatus === 'active');
    expect((await ok(admin('GET', `/api/data/partners/${contract.partnerId}`))).name).toBe(contract.name);
    const [journal] = await list(admin, 'journals');
    if (journal) expect((await ok(admin('GET', `/api/contracts/${journal.contractId}`))).code).toBe(journal.contractCode);
  });

  it('say who holds a space only with the right to see it', async () => {
    const holders = await list(admin, 'space-occupancy');
    const leased = holders.find((h) => h.allocationKind === 'leased');
    expect((await ok(admin('GET', `/api/contracts/${leased.holderContractId}`))).code).toBe(leased.holder);
    const reserved = holders.find((h) => h.allocationKind === 'reserved' && h.holderOfferId && !h.holderContractId);
    if (reserved) expect((await ok(admin('GET', `/api/offers/${reserved.holderOfferId}`))).code).toBe(reserved.holder);
    const keeper = await t.signIn('data@example.test');
    for (const row of await list(keeper, 'space-occupancy')) if (row.holder === null) expect([row.holderContractId, row.holderOfferId]).toEqual([null, null]);
  });

  it('are described only where the target may be opened', async () => {
    const links = async (user) => (await ok(user('GET', '/api/resources'))).resources;
    const all = await links(admin);
    expect(all.offers.links.name).toEqual([{ to: 'partners', key: 'partnerId' }]);
    expect(all.journals.links.contractCode).toEqual([{ to: 'contracts', key: 'contractId' }]);
    for (const user of [finance, viewer]) {
      const described = await links(user);
      for (const def of Object.values(described)) for (const targets of Object.values(def.links)) for (const { to } of targets) expect(described[to]?.page).toBe(true);
    }
  });

  it('point to columns and lists that exist', () => {
    for (const [name, def] of Object.entries(RESOURCES)) for (const [column, targets] of Object.entries(def.links ?? {})) for (const { to, key, expr } of targets) {
      expect(def.columns, `${name}.${column}`).toContain(column);
      expect(RESOURCES[to]?.page, `${name}.${column}`).toBe(true);
      expect(Boolean(expr || def.fields[key]), `${name}.${key}`).toBe(true);
    }
  });
});

describe('links in reports', () => {
  it('carry the record of each row beside its texts, and none on sums', async () => {
    const definition = { source: 'contracts', rows: [{ field: 'partner' }, { field: 'contract' }], across: null, values: [{ field: 'records', fn: 'sum' }], filters: [], sort: null, subtotals: true };
    const { columns, rows, total } = await ok(admin('POST', '/api/reports/run', { definition }));
    expect(columns.slice(0, 2).map((c) => c.to)).toEqual(['partners', 'contracts']);
    const row = rows.find((r) => r.kind === 'row');
    expect(row.cells).toHaveLength(3);
    expect((await ok(admin('GET', `/api/contracts/${row.links[1]}`))).code).toBe(row.cells[1]);
    expect(row.links[2]).toBeUndefined();
    expect(rows.find((r) => r.kind === 'subtotal').links).toBeUndefined();
    expect(total.links).toBeUndefined();
  });
});

describe('related documents', () => {
  const related = async (user, resource, id) => (await ok(user('GET', `/api/related/${resource}/${id}`))).items;
  const has = (items, resource, id) => items.some((i) => i.resource === resource && i.recordId === id);

  it('follow a lease from the partner to the journals, in every direction', async () => {
    const active = (await list(admin, 'contracts')).find((c) => c.contractStatus === 'active');
    const contract = await ok(admin('GET', `/api/contracts/${active.id}`));
    const ofContract = await related(admin, 'contracts', active.id);
    expect(has(ofContract, 'offers', contract.offerId)).toBe(true);
    expect(has(ofContract.filter((i) => !i.changeKind), 'contracts', active.id)).toBe(false);
    const ofOffer = await related(admin, 'offers', contract.offerId);
    expect(has(ofOffer, 'contracts', active.id)).toBe(true);
    expect(has(ofOffer, 'offers', contract.offerId)).toBe(false);
    const ofPartner = await related(admin, 'partners', active.partnerId);
    expect(has(ofPartner, 'contracts', active.id) && has(ofPartner, 'offers', contract.offerId)).toBe(true);
    expect(JSON.stringify(ofPartner)).not.toMatch(/amount|rent"/i);
    const changed = (await Promise.all((await list(admin, 'contracts')).map((c) => related(admin, 'contracts', c.id)))).flat().filter((i) => i.changeKind);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed[0]).toMatchObject({ resource: 'contracts', versionNo: expect.any(Number), status: expect.any(String) });
  });

  it('show only what each person may see', async () => {
    const mine = (await list(viewer, 'contracts')).map((c) => c.id);
    const foreign = (await list(admin, 'contracts')).find((c) => !mine.includes(c.id));
    expect((await viewer('GET', `/api/related/contracts/${foreign.id}`)).status).toBe(404);
    expect((await viewer('GET', '/api/related/contracts/999999')).status).toBe(404);
    expect((await admin('GET', '/api/related/tax-codes/1')).status).toBe(404);
    limited = await t.signIn('data@example.test');
    const [partner] = await list(limited, 'partners');
    const { resources } = await ok(limited('GET', '/api/resources'));
    const items = await related(limited, 'partners', partner.id);
    for (const { resource } of items) expect(resources[resource]).toBeDefined();
  });
});
