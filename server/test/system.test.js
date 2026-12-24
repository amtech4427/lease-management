import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../src/auth/permissions.js';
import { appUser, rolePermission, role, userRole } from '../src/db/schema/index.js';

import { assignClient, savePlatformAdmin, setTeam } from '../src/directory/platform.js';
import { addClient } from '../src/directory/provision.js';
import { failInterrupted, workOnNext } from '../src/directory/requests.js';
import { loggable } from '../src/errors.js';
import { client, clientRequest, platformAdmin } from '../src/directory/schema.js';
import { startTestClients } from './clientsApp.js';
import { PASSWORD } from './helpers.js';

/* The system level of a shared installation: Product Development runs it, Product Support works in the clients given to it. */

let t, A, B, dev, support, idOf;
let address = 0;
const inject = async (method, url, { payload, cookies, headers, from = '127.0.0.1' } = {}) => {
  const r = await t.app.inject({ method, url, payload, cookies, headers, remoteAddress: from });
  return { status: r.statusCode, body: r.headers['content-type']?.startsWith('application/json') ? r.json() : r.body, cookies: Object.fromEntries(r.cookies.map((c) => [c.name, c.value])) };
};
const login = (payload) => inject('POST', '/api/login', { payload, from: `10.1.0.${(address += 1)}` });
const session = async (email, password = PASSWORD) => {
  const { cookies, status } = await login({ email, password });
  expect(status).toBe(200);
  const start = (await inject('GET', '/api/platform/clients', { cookies })).body;
  const send = (method, url, payload) => inject(method, `/api/platform/${url}`, { payload, cookies, headers: { 'x-csrf-token': start.csrfToken } });
  const open = async (code) => {
    const answer = await send('POST', 'open', { code });
    const both = { ...cookies, ...answer.cookies };
    const me = answer.status === 200 ? (await inject('GET', '/api/me', { cookies: both })).body : null;
    return Object.assign((method, url, payload) => inject(method, url, { payload, cookies: both, headers: { 'x-csrf-token': me?.csrfToken } }), { status: answer.status, body: answer.body, me });
  };
  return Object.assign(send, { start, open, cookies });
};
const inClient = async (code, email = 'admin@example.test', password = PASSWORD) => {
  const { cookies, status } = await login({ client: code, email, password });
  if (status !== 200) return { status };
  const me = (await inject('GET', '/api/me', { cookies })).body;
  return Object.assign((method, url, payload) => inject(method, url, { payload, cookies, headers: { 'x-csrf-token': me.csrfToken } }), { status, me });
};

beforeAll(async () => {
  t = await startTestClients();
  ({ A, B } = t);
  await savePlatformAdmin(t.directory, { email: 'dev@provider.test', displayName: 'Developer', password: PASSWORD });
  await setTeam(t.directory, 'dev@provider.test', 'development');
  await assignClient(t.directory, 'help@provider.test', A);
  [dev, support] = [await session('dev@provider.test'), await session('help@provider.test')];
  const rows = await t.directory.select().from(client);
  idOf = (code) => rows.find((r) => r.code === code).id;
}, 60_000);
afterAll(() => t?.close());

describe('teams', () => {
  it('open every client, or only the ones assigned', () => {
    expect(dev.start).toMatchObject({ team: 'development', clients: [{ code: A }, { code: B }] });
    expect(support.start).toMatchObject({ team: 'support', clients: [{ code: A }] });
  });

  it('see the state of their clients, and support changes nothing', async () => {
    expect((await dev('GET', 'system')).body.clients.map((c) => c.code)).toEqual([A, B]);
    expect((await support('GET', 'system')).body.clients.map((c) => c.code)).toEqual([A]);
    const ids = { id: idOf(A) };
    const [person] = await t.directory.select().from(platformAdmin).where(eq(platformAdmin.email, 'dev@provider.test'));
    for (const [method, url, body] of [
      ['GET', 'people'], ['GET', 'history'], ['PATCH', `clients/${ids.id}`, { name: 'X', timeZone: 'UTC', brandColor: null, logoFile: null }], ['POST', `clients/${ids.id}/access`, { isOn: false }],
      ['POST', `clients/${ids.id}/block`], ['POST', `clients/${ids.id}/reopen`], ['POST', 'requests', { code: 'new', name: 'New', timeZone: 'UTC', email: 'a@new.test', displayName: 'A', password: PASSWORD }],
      ['POST', 'people', { email: 'x@provider.test', displayName: 'X', password: PASSWORD, team: 'support', clientIds: [] }], ['PATCH', `people/${person.id}`, { displayName: 'X', team: 'support', isActive: true, clientIds: [] }],
      ['POST', `people/${person.id}/password`, { password: PASSWORD }],
    ]) expect((await support(method, url, body)).status, `${method} ${url}`).toBe(403);
    // Every address of the system level is closed without its session.
    for (const { method, url } of t.app.routeList.filter((r) => r.url.startsWith('/api/platform')))
      expect([400, 401], `${method} ${url}`).toContain((await inject(method, url.replace(/:\w+/, '1'), { payload: method === 'GET' ? undefined : {} })).status);
  });

  it('are kept by at least one developer, and nobody changes their own', async () => {
    const people = (await dev('GET', 'people')).body.items;
    const me = people.find((p) => p.email === 'dev@provider.test');
    for (const change of [{ team: 'support' }, { isActive: false }])
      expect((await dev('PATCH', `people/${me.id}`, { displayName: me.displayName, team: 'development', isActive: true, clientIds: [], ...change })).body.code).toBe('own_account');
  });

  it('get people, who must choose their own password first', async () => {
    const made = await dev('POST', 'people', { email: 'new@provider.test', displayName: 'New', password: PASSWORD, team: 'support', clientIds: [idOf(B)] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await dev('POST', 'people', { email: 'NEW@provider.test', displayName: 'New', password: PASSWORD, team: 'support', clientIds: [] })).body.fields).toHaveProperty('email');
    const person = await session('new@provider.test');
    // No clients are named before that.
    expect(person.start).toMatchObject({ mustChangePassword: true, clients: [] });
    expect((await person.open(B)).body.code).toBe('password_change_required');
    expect((await person('GET', 'system')).body.code).toBe('password_change_required');
    expect((await person('POST', 'password', { current: 'wrong', password: 'another long password' })).status).toBe(400);
    expect((await person('POST', 'password', { current: PASSWORD, password: 'another long password' })).status).toBe(200);
    expect((await person.open(B)).status).toBe(200);
    const { id } = (await dev('GET', 'people')).body.items.find((p) => p.email === 'new@provider.test');
    expect((await dev('PATCH', `people/${id}`, { displayName: 'New', team: 'support', isActive: false, clientIds: [idOf(B)] })).status).toBe(200);
    expect((await person('GET', 'clients')).status).toBe(401);
  });
});

describe('access to a client', () => {
  it('can be turned off for both teams at once, and on again with a reason', async () => {
    const [one, two] = [await dev.open(A), await support.open(A)];
    expect([one.status, two.status]).toEqual([200, 200]);
    // What they made for the client stays, so its administrators are told.
    expect((await two('POST', '/api/data/users', { displayName: 'Made by support', email: 'made@example.test', password: PASSWORD })).status).toBeLessThan(300);
    const admin = await inClient(A);
    expect((await admin('GET', '/api/support-access')).body).toEqual({ isOn: true, left: [] });

    expect((await dev('POST', `clients/${idOf(A)}/access`, { isOn: false })).status).toBe(200);
    for (const inside of [one, two]) expect((await inside('GET', '/api/data/buildings')).status).toBe(401);
    expect((await dev.open(A)).status).toBe(404);
    expect((await support('GET', 'clients')).body.clients).toEqual([]);
    expect((await dev('GET', 'system')).body.clients.find((c) => c.code === A)).toMatchObject({ supportAccess: false, canOpen: false });
    // The client itself goes on.
    expect((await admin('GET', '/api/data/buildings')).status).toBe(200);
    expect((await admin('GET', '/api/support-access')).body).toMatchObject({ isOn: false, left: [{ kind: 'users', name: 'Made by support' }] });
    const viewer = await inClient(A, 'viewer@example.test');
    expect((await viewer('GET', '/api/support-access')).status).toBe(403);

    expect((await dev('POST', `clients/${idOf(A)}/access`, { isOn: true })).body.fields).toHaveProperty('reason');
    expect((await dev('POST', `clients/${idOf(A)}/access`, { isOn: true, reason: 'Asked by the client' })).status).toBe(200);
    expect((await support.open(A)).status).toBe(200);
    const history = (await dev('GET', 'history')).body.items;
    expect(history.map((h) => h.action)).toEqual(expect.arrayContaining(['access_on', 'access_off', 'client_opened', 'person_added']));
    expect(history.find((h) => h.action === 'access_on')).toMatchObject({ actor: 'Developer', client: 'Client A', details: { reason: 'Asked by the client' } });
  });
});

describe('inside a client', () => {
  it('system people configure and see everything, but make no offers, contracts or postings', async () => {
    const inside = await support.open(A);
    const me = await t.dbs[A].db.select({ code: role.code, companyCodeId: userRole.companyCodeId }).from(userRole).innerJoin(role, eq(role.id, userRole.roleId)).where(eq(userRole.userId, inside.me.user.id));
    expect(me).toEqual([{ code: 'PROVIDER', companyCodeId: null }]);
    const c1000 = inside.me.companyCodes[0].id;
    expect((await inside('GET', '/api/data/offers')).body.items.length).toBeGreaterThan(0);
    expect((await inside('POST', '/api/data/partners', { name: 'New customer', partnerType: 'organization', countryCode: 'PH', extendTo: c1000 })).status).not.toBe(403);
    expect((await inside('POST', '/api/data/space-types', { code: 'KIOSK', name: 'Kiosk' })).status).toBeLessThan(300);
    expect((await inside('POST', '/api/posting-runs/preview', { companyCodeId: c1000, billedFrom: '2026-01-01', billedTo: '2026-01-31' })).status).toBe(403);
    const { items } = (await inside('GET', '/api/data/offers?offerStatus=draft')).body;
    for (const offer of items.slice(0, 1)) expect((await inside('GET', `/api/offers/${offer.id}`)).body.canEdit).toBeFalsy();
    const resources = (await inside('GET', '/api/resources')).body;
    expect((resources.offers ?? resources.resources?.offers).canCreate).toBe(false);
  });

  it('nobody can give them more, and the role belongs to them only', async () => {
    const inside = await support.open(A);
    const admin = await inClient(A);
    const { db } = t.dbs[A];
    const [provider] = await db.select().from(role).where(eq(role.code, 'PROVIDER'));
    const [administrator] = await db.select().from(role).where(eq(role.code, 'ADMIN'));
    const userId = inside.me.user.id;
    for (const who of [inside, admin]) {
      expect((await who('POST', '/api/data/user-roles', { userId, roleId: administrator.id })).body.code).toBe('platform_user');
      expect((await who('POST', '/api/data/user-roles', { userId: admin.me.user.id, roleId: provider.id })).body.fields).toHaveProperty('roleId');
      expect((await who('POST', '/api/data/api-clients', { name: 'X', roleId: provider.id })).body.fields).toHaveProperty('roleId');
    }
    const [own] = await db.select().from(userRole).where(eq(userRole.userId, userId));
    expect((await admin('DELETE', `/api/data/user-roles/${own.id}`)).body.code).toBe('platform_user');
    expect((await admin('GET', '/api/options/user-roles/roleId')).body.items.map((i) => i.key)).not.toContain(provider.id);
    const saved = (await admin('GET', `/api/roles/${provider.id}`)).body;
    expect(saved).toMatchObject({ canEdit: false, canDelete: false });
    expect((await admin('PATCH', `/api/roles/${provider.id}`, { version: saved.version, name: 'X', permissions: [], objects: {} })).body.code).toBe('fixed_role');
    expect((await admin('POST', '/api/roles', { code: 'PROVIDER', name: 'X', permissions: [], objects: {} })).status).toBe(400);

    // Whatever was changed in the database is put right with the next opening.
    await db.insert(userRole).values({ userId, roleId: administrator.id });
    await db.delete(rolePermission).where(and(eq(rolePermission.roleId, provider.id), eq(rolePermission.permission, 'setup.write')));
    await db.insert(rolePermission).values({ roleId: provider.id, permission: 'offer.write' });
    await support.open(A);
    expect((await db.select().from(userRole).where(eq(userRole.userId, userId))).map((r) => r.roleId)).toEqual([provider.id]);
    expect((await db.select().from(rolePermission).where(eq(rolePermission.roleId, provider.id))).map((r) => r.permission).sort()).toEqual(PERMISSIONS.filter((p) => !['offer.write', 'contract.write', 'posting.write'].includes(p)).sort());
  });
});

describe('people of the system inside a client', () => {
  it('keep their own name, and only the client itself blocks and unblocks them', async () => {
    const inside = await support.open(A);
    const admin = await inClient(A);
    const { id } = inside.me.user;
    const change = async (who, values) => {
      const { version } = (await admin('GET', `/api/data/users/${id}`)).body;
      return who('PATCH', `/api/data/users/${id}`, { version, ...values });
    };
    for (const who of [inside, admin]) expect((await change(who, { displayName: 'Ana Cruz' })).body.code).toBe('platform_user');
    expect((await change(admin, { isBlocked: true })).status).toBe(200);
    const other = await dev.open(A);
    expect((await change(other, { isBlocked: false })).body.code).toBe('platform_user');
    expect((await change(admin, { isBlocked: false })).status).toBe(200);
  });

  it('leave a list of the users they gave a role', async () => {
    const inside = await support.open(A);
    const admin = await inClient(A);
    const viewer = (await inClient(A, 'viewer@example.test')).me.user;
    const [administrator] = await t.dbs[A].db.select().from(role).where(eq(role.code, 'ADMIN'));
    expect((await inside('POST', '/api/data/user-roles', { userId: viewer.id, roleId: administrator.id })).status).toBeLessThan(300);
    await dev('POST', `clients/${idOf(A)}/access`, { isOn: false });
    expect((await admin('GET', '/api/support-access')).body.left.map((l) => l.id)).toContain(viewer.id);
    await dev('POST', `clients/${idOf(A)}/access`, { isOn: true, reason: 'Test' });
  });
});

it('never writes the values of a failed query to the log', () => {
  const error = Object.assign(new Error('Failed query: insert params: secret-hash'), { query: 'insert', params: ['secret-hash'], cause: new Error('disk full') });
  expect(loggable(error)).toEqual({ err: error.cause, query: 'insert' });
  const other = new Error('x');
  expect(loggable(other)).toEqual({ err: other });
});

describe('clients from the page', () => {
  const wanted = (code) => ({ code, name: 'Third Holding', timeZone: 'Asia/Manila', email: 'admin@third.test', displayName: 'Third Admin', password: PASSWORD });
  const C = () => `c${t.tag}`;

  it('are asked for, made by the setup service, and start with a new password', async () => {
    for (const [change, field] of [[{ code: A }, 'code'], [{ code: 'Not a code' }, 'code'], [{ timeZone: 'Mars' }, 'timeZone'], [{ brandColor: '#ffffff' }, 'brandColor'], [{ password: 'short' }, 'password']])
      expect((await dev('POST', 'requests', { ...wanted(C()), ...change })).body.fields, field).toHaveProperty(field);
    expect((await dev('POST', 'requests', wanted(C()))).status).toBe(201);
    expect((await dev('POST', 'requests', wanted(C()))).body.fields).toHaveProperty('code');
    expect((await dev('GET', 'system')).body.requests).toMatchObject([{ code: C(), state: 'waiting' }]);
    expect((await dev.open(C())).status).toBe(404);

    expect(await workOnNext(t.config, t.directory)).toBe(true);
    expect(await workOnNext(t.config, t.directory)).toBe(false);
    expect((await t.directory.select().from(clientRequest))[0]).toMatchObject({ state: 'done', passwordHash: null });
    const admin = await inClient(C(), 'admin@third.test');
    expect(admin.me.user.mustChangePassword).toBe(true);
    expect((await dev.open(C())).status).toBe(200);
  }, 30_000);

  it('are blocked at once, and updated before they open again', async () => {
    const [{ id }] = await t.directory.select().from(client).where(eq(client.code, C()));
    expect((await dev('POST', `clients/${id}/block`)).status).toBe(200);
    expect((await inClient(C(), 'admin@third.test')).status).toBe(401);
    expect((await dev('POST', `clients/${id}/reopen`)).status).toBe(201);
    await workOnNext(t.config, t.directory);
    expect((await inClient(C(), 'admin@third.test')).status).toBe(200);
  }, 30_000);

  it('say what went wrong, and a stopped request is never repeated by itself', async () => {
    const code = `d${t.tag}`;
    await dev('POST', 'requests', wanted(code));
    await workOnNext({ ...t.config, adminDatabaseUrl: '' }, t.directory);
    const last = async () => (await dev('GET', 'system')).body.requests.find((r) => r.code === code);
    expect(await last()).toMatchObject({ state: 'failed' });
    expect((await last()).message).toBeTruthy();
    expect((await dev('POST', 'requests', wanted(code))).status).toBe(201);
    await t.directory.update(clientRequest).set({ state: 'working' }).where(and(eq(clientRequest.code, code), eq(clientRequest.state, 'waiting')));
    await failInterrupted(t.directory);
    expect((await last()).message).toContain(`lease_client_${code}`);
    expect((await t.directory.select().from(clientRequest)).every((r) => r.passwordHash === null)).toBe(true);
  });

  it('are never reported as left over once they exist', async () => {
    const [request] = await t.directory.select().from(clientRequest).where(and(eq(clientRequest.code, C()), eq(clientRequest.kind, 'add')));
    await t.directory.update(clientRequest).set({ state: 'working' }).where(eq(clientRequest.id, request.id));
    await failInterrupted(t.directory);
    expect((await t.directory.select().from(clientRequest).where(eq(clientRequest.id, request.id)))[0]).toMatchObject({ state: 'done', message: null });
  });

  it('leave no login behind when the database cannot be made', async () => {
    const code = `d${t.tag}`;
    const real = pg.Client.prototype.query;
    pg.Client.prototype.query = function query(text, ...rest) {
      return typeof text === 'string' && text.startsWith('create database') ? Promise.reject(new Error('disk full')) : real.call(this, text, ...rest);
    };
    const admin = { email: 'a@d.test', displayName: 'A', password: PASSWORD };
    await expect(addClient(t.config, t.directory, { code, name: 'D', admin }).finally(() => { pg.Client.prototype.query = real; })).rejects.toThrow('disk full');
    await addClient(t.config, t.directory, { code, name: 'D', admin });
  }, 30_000);

  it('get another name and color', async () => {
    const id = idOf(B);
    expect((await dev('PATCH', `clients/${id}`, { name: 'Client B Holdings', timeZone: 'UTC', brandColor: '#1f3a5f', logoFile: null })).status).toBe(200);
    expect((await dev('PATCH', `clients/${id}`, { name: 'B', timeZone: 'UTC', brandColor: null, logoFile: 'missing.svg' })).body.fields).toHaveProperty('logoFile');
    expect((await dev('GET', 'clients')).body.clients.find((c) => c.code === B).name).toBe('Client B Holdings');
  });
});

describe('approvals', () => {
  it('are never decided by system people, whatever their role', async () => {
    const inside = await support.open(A);
    const { db } = t.dbs[A];
    const [offer] = (await inside('GET', '/api/data/offers?offerStatus=submitted')).body.items;
    const full = (await inside('GET', `/api/offers/${offer.id}`)).body;
    const [manager] = await db.select().from(role).where(eq(role.code, 'LEASING_MANAGER'));
    await db.insert(userRole).values({ userId: inside.me.user.id, roleId: manager.id });
    expect((await inside('POST', `/api/offers/${offer.id}/approve`, { version: full.version })).status).toBe(403);
    expect((await db.select().from(appUser).where(eq(appUser.id, inside.me.user.id)))[0].isPlatform).toBe(true);
  });
});
