import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PASSWORD, startTestApp } from './helpers.js';

let t;
beforeAll(async () => { t = await startTestApp(); });
afterAll(() => t?.close());

const attempt = (email, password, remoteAddress = '10.0.0.1') =>
  t.app.inject({ method: 'POST', url: '/api/login', payload: { email, password }, remoteAddress });

it('requires sign-in for the API', async () => {
  for (const url of ['/api/me', '/api/data/buildings', '/api/data/buildings/1', '/api/nothing'])
    expect((await t.app.inject({ url })).statusCode, url).toBe(401);
});

it('gives the same answer for a wrong password and an unknown email', async () => {
  const [a, b] = await Promise.all([attempt('admin@example.test', 'wrong'), attempt('nobody@example.test', 'wrong')]);
  expect(a.statusCode).toBe(401);
  expect(a.json()).toEqual(b.json());
});

it('sets a cookie scripts cannot read and stores only its hash', async () => {
  const reply = await attempt('ADMIN@example.test', PASSWORD);
  expect(reply.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
  const { rows } = await t.db.execute(sql`select token_hash from session`);
  expect(rows.map((r) => r.token_hash)).not.toContain(reply.cookies[0].value);
});

it('refuses changes without the CSRF token', async () => {
  const user = await t.signIn('data@example.test');
  const body = { companyCodeId: user.me.companyCodes[0].id, name: 'X' };
  expect((await user('POST', '/api/data/buildings', body, {})).status).toBe(403);
  expect((await user('POST', '/api/data/buildings', body, { 'x-csrf-token': 'wrong' })).status).toBe(403);
});

it('ends the session on sign-out', async () => {
  const user = await t.signIn('data@example.test');
  expect((await user('POST', '/api/logout', {})).status).toBe(200);
  expect((await user('GET', '/api/me')).status).toBe(401);
});

it('ends access as soon as a user is deactivated', async () => {
  const user = await t.signIn('data@example.test');
  await t.db.execute(sql`update app_user set is_active = false where email = 'data@example.test'`);
  expect((await user('GET', '/api/me')).status).toBe(401);
});

it('locks an account after five wrong passwords', async () => {
  await Promise.all(Array.from({ length: 5 }, () => attempt('viewer@example.test', 'wrong', '10.0.0.2')));
  expect((await attempt('viewer@example.test', PASSWORD, '10.0.0.2')).statusCode).toBe(401);
  await t.db.execute(sql`update app_user set locked_until = now() - interval '1 second' where email = 'viewer@example.test'`);
  expect((await attempt('viewer@example.test', PASSWORD, '10.0.0.2')).statusCode).toBe(200);
});

it('refuses a right password when guesses sent at the same time locked the account', async () => {
  const compare = vi.spyOn(bcrypt, 'compare').mockImplementationOnce(async () => {
    await t.db.execute(sql`update app_user set locked_until = now() + interval '15 minutes' where email = 'viewer@example.test'`);
    return true;
  });
  expect((await attempt('viewer@example.test', PASSWORD, '10.0.0.3')).statusCode).toBe(401);
  compare.mockRestore();
  await t.db.execute(sql`update app_user set locked_until = null where email = 'viewer@example.test'`);
});

it('serves the app and its branding without sign-in, under a strict content policy', async () => {
  const page = await t.app.inject({ url: '/' });
  expect(page.statusCode).toBe(200);
  expect(page.headers['content-security-policy']).toContain("script-src 'self'");
  expect((await t.app.inject({ url: '/branding/logo' })).headers['content-type']).toBe('image/svg+xml');
  expect((await t.app.inject({ url: '/branding/brand.json' })).json()).toEqual({ name: 'Test' });
});
