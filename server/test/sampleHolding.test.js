import { afterAll, beforeAll, expect, it } from 'vitest';
import { companyCode, journalEntry, leaseContract, leaseOffer } from '../src/db/schema/index.js';
import { seedHarbor } from '../src/services/sampleHolding.js';
import { startTestClients } from './clientsApp.js';
import { PASSWORD } from './helpers.js';

let t;
beforeAll(async () => { t = await startTestClients({ empty: true }); }, 60_000);
afterAll(() => t?.close());

it('fills a client with a second holding company, once', async () => {
  const { db, files } = t.dbs[t.B];
  expect(await seedHarbor(db, PASSWORD, files)).toBe(true);
  expect((await db.select().from(companyCode)).map((c) => c.code).sort()).toEqual(['5000', '6000']);
  expect((await db.select().from(leaseContract)).map((c) => c.status)).toEqual(['active', 'active']);
  expect((await db.select().from(leaseOffer)).map((o) => o.status).sort()).toEqual(['converted', 'converted', 'draft', 'submitted']);
  expect((await db.select().from(journalEntry)).length).toBeGreaterThan(0);
  expect(await seedHarbor(db, PASSWORD, files)).toBe(false);
}, 60_000);
