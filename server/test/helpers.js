import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { installationSetting } from '../src/db/schema/index.js';
import { addSampleUserSets, seedPhilippines } from '../src/services/sampleData.js';
import { fileStore } from '../src/services/fileStore.js';
import { ensureStandardData, saveUser } from '../src/services/setup.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PASSWORD = randomBytes(12).toString('hex');

/** What can be chosen in an offer, with the first page of the lists people search in a dialog. */
export async function offerChoices(send, companyCodeId, more = '') {
  const get = async (path) => (await send('GET', path)).body;
  const [choices, partners, paymentTerms] = await Promise.all([
    get(`/api/offers/choices?companyCodeId=${companyCodeId}${more}`), get(`/api/options/offers/partnerId?companyCodeId=${companyCodeId}`), get(`/api/options/offers/paymentTermId?companyCodeId=${companyCodeId}`),
  ]);
  return { ...choices, partners: partners.items, paymentTerms: paymentTerms.items };
}

/** Uploads a signed letter, as the tenant's answer to an approved offer, and returns the offer. */
export async function signLetter(user, offer) {
  const reply = await user('POST', `/api/offers/${offer.id}/documents?type=signed_offer&name=signed-letter.pdf`, Buffer.from('%PDF-1.7\nsigned letter'));
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.body;
}

/**
 * A fresh database with sample data, dropped when `close` is called.
 * @param {{ erp?: boolean, userSets?: boolean }} [options] whether the installation works with an ERP; a new one does not.
 *   `userSets` adds the sample users for one, several and all company codes, which takes a few seconds
 */
export async function startTestApp({ erp = true, userSets = false } = {}) {
  const adminUrl = process.env.TEST_DATABASE_URL || config.databaseUrl;
  const name = `lease_test_${randomBytes(6).toString('hex')}`;
  const run = async (statement) => {
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    await client.query(statement).finally(() => client.end());
  };
  await run(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const connection = connect(url.href);
  const { db } = connection;
  await runMigrations(db);
  await ensureStandardData(db);
  const filesDir = await mkdtemp(path.join(tmpdir(), 'lease-files-'));
  await seedPhilippines(db, PASSWORD, fileStore(filesDir));
  if (userSets) await addSampleUserSets(db, PASSWORD);
  await saveUser(db, { email: 'admin@example.test', displayName: 'Admin', password: PASSWORD, roles: [{ code: 'ADMIN' }] });
  if (erp) await db.update(installationSetting).set({ erpEnabled: true });
  const app = await buildApp({ db, config: { ...config, filesDir, logLevel: 'silent', cookieSecure: false, brand: { name: 'Test' } } });

  /** Signs in and returns a function that sends requests as that user. */
  const signIn = async (email, password = PASSWORD) => {
    const reply = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password } });
    if (reply.statusCode !== 200) throw new Error(reply.body);
    const cookies = { lease_session: reply.cookies[0].value };
    const me = (await app.inject({ url: '/api/me', cookies })).json();
    const send = async (method, url, payload, headers = { 'x-csrf-token': me.csrfToken }) => {
      const type = Buffer.isBuffer(payload) ? { 'content-type': url.includes('/documents') ? 'application/octet-stream' : XLSX } : {};
      const r = await app.inject({ method, url, payload, cookies, headers: { ...headers, ...type } });
      return { status: r.statusCode, body: r.headers['content-type']?.startsWith('application/json') ? r.json() : r.rawPayload, headers: r.headers };
    };
    return Object.assign(send, { me, cookie: ['lease_session', cookies.lease_session] });
  };

  return {
    app, db, signIn, filesDir,
    close: async () => {
      await app.close();
      await connection.close();
      await rm(filesDir, { recursive: true, force: true });
      await run(`drop database ${name}`);
    },
  };
}
