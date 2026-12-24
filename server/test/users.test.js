import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t, admin, viewer;
beforeAll(async () => {
  t = await startTestApp();
  [admin, viewer] = await Promise.all(['admin@example.test', 'viewer@example.test'].map((e) => t.signIn(e)));
});
afterAll(() => t?.close());

const users = async () => (await admin('GET', '/api/data/users')).body.items;
const roleKey = async (name) => (await admin('GET', '/api/options/user-roles/roleId')).body.items.find((r) => r.text === name).key;

describe('user administration', () => {
  it('creates a user who must choose a password before doing anything', async () => {
    const start = 'starting-password-1';
    const made = await admin('POST', '/api/data/users', { displayName: 'New Person', email: 'new@example.test', password: start });
    expect(made).toMatchObject({ status: 201, body: { displayName: 'New Person', isBlocked: false, roles: null } });
    await admin('POST', '/api/data/user-roles', { userId: made.body.id, roleId: await roleKey('Viewer') });

    const person = await t.signIn('new@example.test', start);
    expect(person.me.user.mustChangePassword).toBe(true);
    expect((await person('GET', '/api/data/buildings')).body.code).toBe('password_change_required');
    expect((await person('POST', '/api/me/password', { current: 'wrong', password: 'my-own-password-1' })).body.fields).toHaveProperty('current');
    expect((await person('POST', '/api/me/password', { current: start, password: 'short' })).body.fields).toHaveProperty('password');
    expect((await person('POST', '/api/me/password', { current: start, password: 'my-own-password-1' })).status).toBe(200);
    expect((await person('GET', '/api/data/buildings')).body.total).toBe(8);

    const history = JSON.stringify((await admin('GET', `/api/data/users/${made.body.id}/changes`)).body);
    expect(history).toContain('"password"');
    expect(history).not.toMatch(/starting-password|my-own|\$2/);
  });

  it('refuses a short starting password and a second account for one email', async () => {
    const add = (body) => admin('POST', '/api/data/users', { displayName: 'X', email: 'x@example.test', password: 'long-enough-password', ...body });
    expect((await add({ password: 'short' })).body.fields).toHaveProperty('password');
    expect((await add({ email: 'ADMIN@example.test' })).body.fields).toHaveProperty('email');
  });

  it('signs a user out when blocked or reset', async () => {
    const data = await t.signIn('data@example.test');
    const user = (await users()).find((u) => u.email === 'data@example.test');
    expect((await admin('POST', `/api/users/${user.id}/password`, { password: 'another-password-1' })).status).toBe(200);
    expect((await data('GET', '/api/data/buildings')).status).toBe(401);
    const again = await t.signIn('data@example.test', 'another-password-1');
    await admin('PATCH', `/api/data/users/${user.id}`, { version: user.version, isBlocked: true });
    expect((await again('GET', '/api/me')).status).toBe(401);
    await expect(t.signIn('data@example.test', 'another-password-1')).rejects.toThrow(/incorrect/);
  });

  it('never leaves the installation without an administrator', async () => {
    const me = (await users()).find((u) => u.email === 'admin@example.test');
    expect((await admin('PATCH', `/api/data/users/${me.id}`, { version: me.version, isBlocked: true })).body.code).toBe('own_account');
    const [role] = (await admin('GET', `/api/data/user-roles?userId=${me.id}`)).body.items;
    expect((await admin('DELETE', `/api/data/user-roles/${role.id}`)).body.code).toBe('last_administrator');
  });

  it('refuses password resets and user changes by others', async () => {
    const [user] = await users();
    expect((await viewer('POST', `/api/users/${user.id}/password`, { password: 'another-password-1' })).status).toBe(403);
    expect((await viewer('PATCH', `/api/data/users/${user.id}`, { version: 1, displayName: 'X' })).status).toBe(404);
  });
});

describe('saved views', () => {
  it('keeps views private, with one default per list', async () => {
    const save = (name, isDefault) => admin('POST', '/api/views', { resource: 'buildings', name, isDefault, settings: { filters: { city: name } } });
    const a = (await save('Makati', true)).body;
    const b = (await save('Cebu', true)).body;
    const mine = async () => (await admin('GET', '/api/views?resource=buildings')).body.items;
    expect((await mine()).map((v) => [v.name, v.isDefault])).toEqual([['Cebu', true], ['Makati', false]]);
    expect((await save('Cebu', false)).status).toBe(409);
    expect((await viewer('GET', '/api/views?resource=buildings')).body.items).toEqual([]);
    for (const [method, body] of [['PATCH', { name: 'X' }], ['DELETE']]) expect((await viewer(method, `/api/views/${a.id}`, body)).status).toBe(404);
    expect((await admin('DELETE', `/api/views/${b.id}`)).status).toBe(200);
    expect(await mine()).toHaveLength(1);
  });
});
