import { csrfMatches } from '../auth/sessions.js';
import { asCode } from '../clients.js';
import { changeSystemPassword, clientsOf, findPlatformSession, openClient, platformLogout } from '../directory/platform.js';
import { TEAMS } from '../directory/schema.js';
import { addPerson, askClient, askReopen, blockClient, changeClient, changePerson, getHistory, getSystem, givePassword, listPeople, setAccess } from '../directory/system.js';
import { AppError } from '../errors.js';
import { cookieFor, PLATFORM_COOKIE, SESSION_COOKIE } from './auth.js';

const text = (maxLength) => ({ type: 'string', maxLength });
const orNull = (maxLength) => ({ type: ['string', 'null'], maxLength });
const id = { type: 'integer', minimum: 1 };
const body = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const password = text(200);
const email = { type: 'string', format: 'email', maxLength: 254 };

/** The system level of a shared installation: its people, its clients, and opening one. These routes check their own session, never that of a client. */
export default async function platformRoutes(app, { clients, config }) {
  const cookie = cookieFor(config);
  const own = { config: { platform: true } };
  const adminOf = async (request, { beforePasswordChange = false } = {}) => {
    const admin = await findPlatformSession(clients.directory, request.cookies[PLATFORM_COOKIE]);
    if (!admin) throw new AppError(401, 'signed_out', 'Sign in to continue.');
    if (request.method !== 'GET' && !csrfMatches(admin.csrfToken, request.headers['x-csrf-token'])) throw new AppError(403, 'bad_token', 'Your session changed. Reload the page and try again.');
    if (admin.mustChangePassword && !beforePasswordChange) throw new AppError(403, 'password_change_required', 'Choose a new password first.');
    return admin;
  };
  const { directory } = clients;
  /** Something that changes the system and answers with nothing more to say. */
  const change = (method, url, schema, work, status = 200) => app[method](`/api/platform/${url}`, { ...own, schema }, async (request, reply) => {
    const made = await work(await adminOf(request), request);
    return reply.code(status).send(made ?? { ok: true });
  });
  const params = body({ id });

  app.get('/api/platform/clients', own, async (request) => {
    const admin = await adminOf(request, { beforePasswordChange: true });
    return { displayName: admin.displayName, team: admin.team, mustChangePassword: admin.mustChangePassword, csrfToken: admin.csrfToken, clients: admin.mustChangePassword ? [] : await clientsOf(clients.directory, admin) };
  });
  app.post('/api/platform/open', {
    ...own, schema: { body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', maxLength: 60 } } } },
  }, async (request, reply) => {
    const { token, expiresAt } = await openClient(clients.directory, clients, await adminOf(request), asCode(request.body.code));
    reply.setCookie(SESSION_COOKIE, token, { ...cookie, expires: expiresAt });
    return { ok: true };
  });
  app.post('/api/platform/logout', own, async (request, reply) => {
    await adminOf(request, { beforePasswordChange: true });
    await platformLogout(clients.directory, request.cookies[PLATFORM_COOKIE]);
    reply.clearCookie(PLATFORM_COOKIE, cookie).clearCookie(SESSION_COOKIE, cookie);
    return { ok: true };
  });
  app.post('/api/platform/password', { config: { platform: true, rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { body: body({ current: password, password }) } }, async (request) => {
    await changeSystemPassword(directory, await adminOf(request, { beforePasswordChange: true }), request.cookies[PLATFORM_COOKIE], request.body);
    return { ok: true };
  });

  app.get('/api/platform/system', own, async (request) => getSystem(directory, config, await adminOf(request)));
  app.get('/api/platform/people', own, async (request) => listPeople(directory, await adminOf(request)));
  app.get('/api/platform/history', own, async (request) => getHistory(directory, await adminOf(request)));

  const look = { name: text(120), timeZone: text(60), brandColor: orNull(7), logoFile: orNull(200) };
  change('patch', 'clients/:id', { params, body: body(look) }, (admin, r) => changeClient(directory, config, admin, r.params.id, r.body));
  change('post', 'clients/:id/access', { params, body: body({ isOn: { type: 'boolean' }, reason: text(500) }, ['isOn']) }, (admin, r) => setAccess(directory, admin, r.params.id, r.body));
  change('post', 'clients/:id/block', { params }, (admin, r) => blockClient(directory, admin, r.params.id));
  change('post', 'clients/:id/reopen', { params }, (admin, r) => askReopen(directory, admin, r.params.id), 201);
  change('post', 'requests', { body: body({ code: text(60), ...look, email, displayName: text(120), password }, ['code', 'name', 'timeZone', 'email', 'displayName', 'password']) }, (admin, r) => askClient(directory, config, admin, r.body), 201);

  const team = { type: 'string', enum: TEAMS };
  const clientIds = { type: 'array', maxItems: 2000, items: id };
  change('post', 'people', { body: body({ email, displayName: text(120), password, team, clientIds }) }, (admin, r) => addPerson(directory, admin, r.body), 201);
  change('patch', 'people/:id', { params, body: body({ displayName: text(120), team, isActive: { type: 'boolean' }, clientIds }) }, (admin, r) => changePerson(directory, admin, r.params.id, r.body));
  change('post', 'people/:id/password', { params, body: body({ password }) }, (admin, r) => givePassword(directory, admin, r.params.id, r.body.password));
}
