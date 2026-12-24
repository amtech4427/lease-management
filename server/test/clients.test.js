import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { forEachClient, manyClients } from '../src/clients.js';
import { appUser, changeLog } from '../src/db/schema/index.js';
import { clientUrl } from '../src/directory/login.js';
import { assignClient, blockPlatformAdmin, savePlatformAdmin, setClientActive, unassignClient } from '../src/directory/platform.js';
import { addClient, prepareLogins, updateClients } from '../src/directory/provision.js';
import { client, platformLog } from '../src/directory/schema.js';
import { fileStore } from '../src/services/fileStore.js';
import { startTestClients } from './clientsApp.js';
import { PASSWORD } from './helpers.js';

/* Several clients in one application. Two of them have the same people, records and ids, so a mix-up would look right at first sight. */

let t, A, B, own, tag, adminUrl, config, directory, clients, app, dbs;

const inject = async (method, address, { payload, cookies, headers, from } = {}) => {
  const r = await app.inject({ method, url: address, payload, cookies, headers, remoteAddress: from });
  return { status: r.statusCode, body: r.headers['content-type']?.startsWith('application/json') ? r.json() : r.rawPayload, cookies: Object.fromEntries(r.cookies.map((c) => [c.name, c.value])), text: r.body };
};
const databaseOf = (code) => `lease_client_${code}`;
// Each from another address, because sign-in is limited for each address.
let address = 0;
const login = (more) => inject('POST', '/api/login', { payload: { password: PASSWORD, ...more }, from: `10.0.0.${(address += 1)}` });
const signIn = async (code, email = 'admin@example.test') => {
  const { cookies, status, text } = await login({ client: code, email });
  if (status !== 200) throw new Error(text);
  const me = (await inject('GET', '/api/me', { cookies })).body;
  const send = (method, address, payload) => inject(method, address, { payload, cookies, headers: { 'x-csrf-token': me.csrfToken } });
  return Object.assign(send, { me, cookies });
};
const platformSignIn = async (email = 'help@provider.test') => {
  const { cookies, body, status, text } = await login({ email });
  if (status !== 200) throw new Error(text);
  expect(body).toMatchObject({ choosesClient: true });
  const { body: start } = await inject('GET', '/api/platform/clients', { cookies });
  const open = async (code, csrf = start.csrfToken) => {
    const answer = await inject('POST', '/api/platform/open', { cookies, payload: { code }, headers: { 'x-csrf-token': csrf } });
    const both = { ...cookies, ...answer.cookies };
    const me = answer.status === 200 ? (await inject('GET', '/api/me', { cookies: both })).body : null;
    return Object.assign((method, address, payload) => inject(method, address, { payload, cookies: both, headers: { 'x-csrf-token': me?.csrfToken } }), { ...answer, me, cookies: both });
  };
  return { cookies, start, open };
};

beforeAll(async () => {
  t = await startTestClients();
  ({ A, B, own, tag, adminUrl, config, clients, app, dbs } = t);
  directory = { db: t.directory };
  await assignClient(directory.db, 'help@provider.test', A);
}, 60_000);
afterAll(() => t?.close());

describe('signing in', () => {
  it('needs the client, and tells nothing about which exist', async () => {
    const wrong = [await login({ client: 'nobody', email: 'admin@example.test' }), await login({ client: B, email: 'admin@example.test', password: 'not the password' }), await login({ client: "a'--", email: 'admin@example.test' }), await login({ email: 'admin@example.test' })];
    for (const { status, body } of wrong) expect([status, body]).toEqual([401, wrong[1].body]);
    expect((await signIn(` ${A.toUpperCase()} `)).me.client).toMatchObject({ name: 'Client A', canChange: false });
    expect((await inject('GET', '/branding/brand.json')).body).toEqual({ name: 'Lease Management', asksClient: true });
  });

  it('shows the brand of a client only to those signed in there', async () => {
    const user = await signIn(A);
    expect((await user('GET', '/branding/brand.json')).body).toEqual({ name: 'Client A', asksClient: true });
    const [mine, forged, none] = [(await user('GET', '/branding/theme.css')).text, (await inject('GET', '/branding/theme.css', { cookies: { lease_session: `${A}.made-up` } })).text, (await inject('GET', '/branding/theme.css')).text];
    expect(mine).toContain('#124a3c');
    expect([forged, none]).toEqual(['', '']);
  });

  it('keeps cookies and tokens inside their client', async () => {
    const user = await signIn(A);
    const token = user.cookies.lease_session.split('.')[1];
    for (const value of [`${B}.${token}`, token, `.${token}`, `${A}.`, `${A}`]) expect((await inject('GET', '/api/me', { cookies: { lease_session: value } })).status, value).toBe(401);
    const roles = (await user('GET', '/api/data/roles?search=ADMIN')).body.items;
    const made = (await user('POST', '/api/data/api-clients', { name: 'ERP', roleId: roles[0].id })).body;
    const { body } = await user('POST', `/api/api-clients/${made.id}/token`);
    expect(body.token).toMatch(new RegExp(`^${A}\\.lm_`));
    const ask = async (value) => (await inject('GET', '/api/v1/exports', { headers: { authorization: `Bearer ${value}` } })).status;
    expect(await ask(body.token)).toBe(200);
    for (const value of [body.token.replace(A, B), body.token.split('.')[1], 'x']) expect(await ask(value)).toBe(401);
  });
});

describe('data', () => {
  it('stays in its client, on every address', async () => {
    const [a, b] = [await signIn(A), await signIn(B)];
    // Everything readable in B carries this mark; nothing in A may.
    const mark = `MARK${tag}`;
    for (const table of ['building', 'space', 'business_partner', 'company_code', 'contract_type', 'condition_type', 'payment_term', 'workflow', 'role', 'report'])
      await dbs[B].db.execute(sql.raw(`update ${table} set name = '${mark}' || id`));
    await dbs[B].db.execute(sql.raw(`update app_user set display_name = '${mark}'`));
    const seen = { [A]: 0, [B]: 0 };
    const gets = app.routeList.filter((r) => r.method === 'GET' && r.url.startsWith('/api/') && !r.url.startsWith('/api/v1/') && !r.url.startsWith('/api/platform'));
    const names = Object.keys((await a('GET', '/api/resources')).body.resources);
    const addresses = gets.flatMap(({ url: route }) => (route.includes(':name') || route.includes(':resource') ? names.map((n) => route.replace(/:name|:resource/, n)) : [route]).map((r) => r.replace(/:\w+/g, '1')));
    for (const [code, user] of [[A, a], [B, b]]) for (const address of addresses) if ((await user('GET', address)).text.includes(mark)) seen[code] += 1;
    expect(seen[A]).toBe(0);
    expect(seen[B]).toBeGreaterThan(20);
  }, 30_000);

  it('refuses a page of one client after another was opened in the same browser', async () => {
    const user = await signIn(B);
    const ask = async (address, headers) => (await inject('GET', address, { cookies: user.cookies, headers })).body;
    expect((await ask('/api/data/buildings', { 'x-client': A })).code).toBe('client_changed');
    expect((await ask(`/api/offers/1/letter?client=${A}`)).code).toBe('client_changed');
    expect((await ask('/api/data/buildings', { 'x-client': B })).items.length).toBeGreaterThan(0);
  });

  it('writes and files go to the own client only', async () => {
    const [a, b] = [await signIn(A), await signIn(B)];
    const count = async (code) => (await dbs[code].db.execute(sql`select count(*)::int as n from change_log`)).rows[0].n;
    const before = await count(B);
    expect((await a('POST', '/api/data/space-types', { code: 'ONLYA', name: 'Only A' })).status).toBeLessThan(300);
    expect(await count(B)).toBe(before);
    expect((await b('GET', '/api/data/space-types?search=ONLYA')).body.items).toEqual([]);
    expect(dbs[A].files).not.toBe(dbs[B].files);
    const key = await dbs[A].files.save(Buffer.from('mine'));
    await expect(dbs[B].files.read(key)).rejects.toThrow();
    expect((await fileStore(`${config.filesDir}/${A}`).read(key)).toString()).toBe('mine');
  });

  it('has a login that opens no other database', async () => {
    const other = new URL(clientUrl(config, databaseOf(A)));
    for (const name of [databaseOf(B), own]) {
      other.pathname = `/${name}`;
      const connection = new pg.Client({ connectionString: other.href });
      await expect(connection.connect(), name).rejects.toThrow(/permission denied/);
      await connection.end().catch(() => {});
    }
  });

  it('uses the time zone of the client', async () => {
    const zone = async (code) => (await dbs[code].db.execute(sql`show timezone`)).rows[0].TimeZone;
    expect([await zone(A), await zone(B)]).toEqual(['Asia/Manila', 'UTC']);
  });
});

describe('platform administrators', () => {
  it('open only the clients assigned to them, as a marked user', async () => {
    const helper = await platformSignIn();
    expect(helper.start.clients).toEqual([{ code: A, name: 'Client A' }]);
    // The sign-in itself opens no data.
    expect((await inject('GET', '/api/data/buildings', { cookies: helper.cookies })).status).toBe(401);
    expect((await helper.open(B)).status).toBe(404);
    expect((await helper.open(A, 'wrong')).status).toBe(403);
    const inside = await helper.open(A);
    // Nobody of the client can count on them for approvals.
    expect((await inside('GET', `/api/workflows/people?companyCodeId=${inside.me.companyCodes[0].id}`)).body.people.map((p) => p.text)).not.toContain('Helper');
    expect(inside.me).toMatchObject({ user: { displayName: 'Helper', isPlatform: true }, client: { code: A, name: 'Client A', canChange: true } });
    expect((await inside('GET', '/api/data/buildings')).body.items.length).toBeGreaterThan(0);
    const [user] = await dbs[A].db.select().from(appUser).where(eq(appUser.isPlatform, true));
    expect(user).toMatchObject({ email: 'help@provider.test', passwordHash: null });
    expect((await dbs[A].db.select().from(changeLog).where(eq(changeLog.action, 'platform_opened'))).length).toBe(1);
    expect((await directory.db.select().from(platformLog).where(eq(platformLog.action, 'client_opened'))).length).toBe(1);
    // Opening it again does not make a second user.
    await helper.open(A);
    expect((await dbs[A].db.select().from(appUser).where(eq(appUser.isPlatform, true))).length).toBe(1);
  });

  it('have no password in the client, and do not count as its administrator', async () => {
    const admin = await signIn(A);
    const inside = await (await platformSignIn()).open(A);
    const id = inside.me.user.id;
    expect((await admin('POST', `/api/users/${id}/password`, { password: 'a long new password' })).status).toBe(409);
    expect((await inside('POST', '/api/me/password', { current: PASSWORD, password: 'a long new password' })).status).toBe(409);
    expect((await login({ client: A, email: 'help@provider.test' })).status).toBe(401);
    // An ordinary user may have the same address.
    const roles = (await admin('GET', '/api/data/roles?search=VIEWER')).body.items;
    const twin = await admin('POST', '/api/data/users', { displayName: 'Twin', email: 'help@provider.test', password: 'a long new password' });
    expect(twin.status, twin.text).toBeLessThan(300);
    expect(roles.length).toBe(1);
    // Without the ordinary administrators nobody of the client could manage users.
    const others = (await admin('GET', '/api/data/users?top=200')).body.items;
    const last = others.find((u) => u.email === 'admin@example.test');
    expect((await inside('PATCH', `/api/data/users/${last.id}`, { version: last.version, isBlocked: true })).body.code).toBe('last_administrator');
    // The client decides who works there.
    const mine = (await admin('GET', `/api/data/users/${id}`)).body;
    expect((await admin('PATCH', `/api/data/users/${id}`, { version: mine.version, isBlocked: true })).status).toBe(200);
    expect((await inside('GET', '/api/me')).status).toBe(401);
    expect((await (await platformSignIn()).open(A)).body.code).toBe('blocked_here');
    const blocked = (await admin('GET', `/api/data/users/${id}`)).body;
    expect((await admin('PATCH', `/api/data/users/${id}`, { version: blocked.version, isBlocked: false })).status).toBe(200);
  });

  it('are out at once when the client is taken away, they are blocked or sign out', async () => {
    const helper = await platformSignIn();
    let inside = await helper.open(A);
    // The cookie of the client alone is not enough.
    expect((await inject('GET', '/api/me', { cookies: { lease_session: inside.cookies.lease_session } })).status).toBe(401);
    await unassignClient(directory.db, 'help@provider.test', A);
    expect((await inside('GET', '/api/data/buildings')).status).toBe(401);
    await assignClient(directory.db, 'help@provider.test', A);
    expect((await inside('GET', '/api/data/buildings')).status).toBe(200);
    await blockPlatformAdmin(directory.db, 'help@provider.test');
    expect((await inside('GET', '/api/data/buildings')).status).toBe(401);
    expect((await login({ email: 'help@provider.test' })).status).toBe(401);
    // A new password does not open a blocked account.
    await savePlatformAdmin(directory.db, { email: 'help@provider.test', password: PASSWORD });
    expect((await login({ email: 'help@provider.test' })).status).toBe(401);
    await blockPlatformAdmin(directory.db, 'help@provider.test', true);
    inside = await (await platformSignIn()).open(A);
    expect((await inside('POST', '/api/logout')).status).toBe(200);
    expect((await inject('GET', '/api/platform/clients', { cookies: inside.cookies })).status).toBe(401);
  });

  it('are locked out after too many wrong passwords', async () => {
    await savePlatformAdmin(directory.db, { email: 'other@provider.test', displayName: 'Other', password: PASSWORD });
    for (let i = 0; i < 5; i += 1) expect((await login({ email: 'other@provider.test', password: 'wrong' })).status).toBe(401);
    expect((await login({ email: 'other@provider.test' })).status).toBe(401);
  });
});

describe('looking after clients', () => {
  it('blocks a client at once', async () => {
    const user = await signIn(B);
    await setClientActive(directory.db, B, false);
    expect((await user('GET', '/api/me')).status).toBe(401);
    expect((await login({ client: B, email: 'admin@example.test' })).status).toBe(401);
    await setClientActive(directory.db, B, true);
    expect((await user('GET', '/api/me')).status).toBe(200);
  });

  it('goes on with the others when one fails, and keeps a client that is behind closed', async () => {
    const told = [];
    const done = [];
    const failed = await forEachClient({ directory: directory.db, config }, async (_db, { code }) => { if (code === A) throw new Error('broken'); done.push(code); }, (line) => told.push(line));
    expect([failed, done, told]).toEqual([[A], [B], [`${A}: broken`]]);

    const user = await signIn(B);
    const { rows: [last] } = await dbs[B].db.execute(sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations) returning *`);
    const fresh = manyClients({ directory: directory.db, config });
    await expect(fresh.find(B)).rejects.toMatchObject({ status: 503, code: 'updating' });
    expect((await fresh.find(A)).name).toBe('Client A');
    await dbs[B].db.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${last.hash}, ${last.created_at})`);
    expect((await fresh.find(B)).name).toBe('Client B');
    await fresh.close();
    expect(await updateClients(config, directory.db)).toEqual([]);
    expect((await user('GET', '/api/me')).status).toBe(200);
  });

  it('never touches a database that something else uses', async () => {
    const connection = new pg.Client({ connectionString: adminUrl });
    await connection.connect();
    const code = `d${tag}`;
    await connection.query(`create role "lease_client_${code}" login password 'before'`);
    await connection.query(`create database "lease_client_${code}"`);
    const hash = async () => (await connection.query('select rolpassword from pg_authid where rolname = $1', [`lease_client_${code}`])).rows[0].rolpassword;
    const before = await hash();
    await expect(addClient(config, directory.db, { code, name: 'x', admin: { email: 'x@example.test', password: PASSWORD } })).rejects.toThrow(/already a database/);
    expect(await hash()).toBe(before);
    await connection.query(`drop database "lease_client_${code}"`);
    await connection.query(`drop role "lease_client_${code}"`);
    await connection.end();
    // The directory of compose.saas.yml is called lease_directory, which no client can get.
    for (const { databaseName } of await directory.db.select().from(client)) expect(databaseName).toMatch(/^lease_client_/);
  });

  it('makes missing logins again, as on a new server', async () => {
    const connection = new pg.Client({ connectionString: adminUrl });
    await connection.connect();
    await connection.query(`alter role "${databaseOf(B)}" password 'something else'`);
    const fresh = () => { const c = manyClients({ directory: directory.db, config }); return c.find(B).finally(c.close); };
    await expect(fresh()).rejects.toMatchObject({ status: 503, code: 'unavailable' });
    await prepareLogins(config, directory.db);
    expect((await fresh()).name).toBe('Client B');
    await connection.end();
  });

  it('notices within a minute, or after a lost connection, that a restored database is behind', async () => {
    const fresh = manyClients({ directory: directory.db, config, recheckMs: 0 });
    await fresh.find(B);
    const { rows: [last] } = await dbs[B].db.execute(sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations) returning *`);
    await expect(fresh.find(B)).rejects.toMatchObject({ code: 'updating' });
    // Jobs leave it alone as well.
    const told = [];
    const done = [];
    expect(await forEachClient({ directory: directory.db, config, onlyReady: true }, async (_db, { code }) => { done.push(code); }, (line) => told.push(line))).toEqual([B]);
    expect([done, told]).toEqual([[A], [expect.stringContaining('not up to date')]]);
    await dbs[B].db.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${last.hash}, ${last.created_at})`);
    await fresh.close();
  });

  it('lets people leave a client that cannot be opened', async () => {
    const helper = await platformSignIn();
    const inside = await helper.open(A);
    await dbs[A].db.execute(sql`update drizzle.__drizzle_migrations set created_at = created_at - 1000000000000`);
    const stuck = await buildApp({ clients: manyClients({ directory: directory.db, config, recheckMs: 0 }), config });
    const ask = (method, url) => stuck.inject({ method, url, cookies: inside.cookies, headers: { 'x-csrf-token': inside.me.csrfToken } });
    expect((await ask('GET', '/api/me')).statusCode).toBe(503);
    expect((await ask('GET', '/api/platform/clients')).statusCode).toBe(200);
    const out = await ask('POST', '/api/logout');
    expect([out.statusCode, out.cookies.map((c) => c.value)]).toEqual([200, ['', '']]);
    expect((await ask('GET', '/api/platform/clients')).statusCode).toBe(401);
    await dbs[A].db.execute(sql`update drizzle.__drizzle_migrations set created_at = created_at + 1000000000000`);
    await stuck.close();
  });

  it('makes no client twice, and leaves nothing behind when it cannot', async () => {
    const admin = { email: 'x@example.test', password: PASSWORD };
    await expect(addClient(config, directory.db, { code: A, name: 'Again', admin })).rejects.toThrow(/already a client/);
    // The backup has a folder of that name for itself.
    await expect(addClient(config, directory.db, { code: 'directory', name: 'x', admin })).rejects.toThrow(/code/);
    await expect(addClient(config, directory.db, { code: 'Bad Code', name: 'x', admin })).rejects.toThrow(/code/);
    await expect(addClient(config, directory.db, { code: `c${tag}`, name: 'x', timeZone: 'Mars/Base', admin })).rejects.toThrow(/time zone/);
    await expect(addClient(config, directory.db, { code: `c${tag}`, name: 'x', admin: { ...admin, password: 'short' } })).rejects.toThrow(/password/);
    const connection = new pg.Client({ connectionString: adminUrl });
    await connection.connect();
    const { rowCount } = await connection.query('select 1 from pg_database where datname = $1', [databaseOf(`c${tag}`)]);
    await connection.end();
    expect(rowCount).toBe(0);
    expect((await directory.db.select().from(client)).length).toBe(2);
  });
});
