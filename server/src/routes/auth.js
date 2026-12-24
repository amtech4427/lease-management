import { asc, eq } from 'drizzle-orm';
import { companyCode, measurementType } from '../db/schema/index.js';
import { login, logout, refuseLogin } from '../auth/sessions.js';
import { asCode } from '../clients.js';
import { platformLogin, platformLogout } from '../directory/platform.js';
import { supportAccess } from '../services/supportAccess.js';
import { hasErp } from '../services/erpSetting.js';
import { changeOwnPassword, resetPassword } from '../services/password.js';

export const SESSION_COOKIE = 'lease_session';
/** Of platform administrators, for the list of clients. It opens no client by itself. */
export const PLATFORM_COOKIE = 'lease_platform';
export const cookieFor = (config) => ({ path: '/', httpOnly: true, sameSite: 'strict', secure: config.cookieSecure });

export default async function authRoutes(app, { clients, config }) {
  const cookie = cookieFor(config);

  app.post(
    '/api/login',
    {
      config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        body: {
          type: 'object',
          required: ['email', 'password'],
          additionalProperties: false,
          properties: { client: { type: 'string', maxLength: 60 }, email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const code = clients.isShared ? asCode(request.body.client) : null;
      if (code === '') {
        const { token, expiresAt } = await platformLogin(clients.directory, email, password, config.sessionHours);
        reply.clearCookie(SESSION_COOKIE, cookie).setCookie(PLATFORM_COOKIE, token, { ...cookie, expires: expiresAt });
        return { ok: true, choosesClient: true };
      }
      const client = await clients.find(code);
      if (!client) return refuseLogin(password);
      const { token, expiresAt } = await login(client.db, email, password, config.sessionHours);
      reply.setCookie(SESSION_COOKIE, code ? `${code}.${token}` : token, { ...cookie, expires: expiresAt });
      return { ok: true };
    },
  );

  app.post('/api/logout', { config: { beforePasswordChange: true, withoutClient: true } }, async (request, reply) => {
    if (request.db) await logout(request.db, request.sessionToken);
    reply.clearCookie(SESSION_COOKIE, cookie);
    if (clients.isShared && request.cookies[PLATFORM_COOKIE]) {
      await platformLogout(clients.directory, request.cookies[PLATFORM_COOKIE]);
      reply.clearCookie(PLATFORM_COOKIE, cookie);
    }
    return { ok: true };
  });

  /** Everything the shell needs right after sign-in. */
  app.get('/api/me', { config: { beforePasswordChange: true } }, async (request) => {
    const { access, csrfToken, client, db } = request;
    const [companyCodes, [leasable], erp] = await Promise.all([
      db
        .select({
          id: companyCode.id,
          code: companyCode.code,
          name: companyCode.name,
          chartOfAccountsId: companyCode.chartOfAccountsId,
        })
        .from(companyCode)
        .where(access.filter('company.read', companyCode.id))
        .orderBy(asc(companyCode.code)),
      db.select({ unit: measurementType.unit }).from(measurementType).where(eq(measurementType.isLeasable, true)),
      hasErp(db),
    ]);
    return {
      user: access.user,
      client: { code: client.code, name: client.name, canChange: Boolean(access.user.isPlatform) },
      csrfToken,
      areaUnit: leasable?.unit ?? '',
      companyCodes,
      hasErp: erp,
    };
  });

  app.get('/api/support-access', (request) => supportAccess(clients, request));

  const password = { type: 'string', maxLength: 200 };
  const limit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

  app.post(
    '/api/me/password',
    {
      config: { ...limit, beforePasswordChange: true },
      schema: { body: { type: 'object', additionalProperties: false, required: ['current', 'password'], properties: { current: password, password } } },
    },
    async (request) => {
      await changeOwnPassword(request.db, request.access, request.sessionToken, request.body);
      return { ok: true };
    },
  );

  app.post(
    '/api/users/:id/password',
    {
      schema: {
        params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } },
        body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password } },
      },
    },
    async (request) => {
      await resetPassword(request.db, request.access, request.params.id, request.body.password);
      return { ok: true };
    },
  );
}
