import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import Fastify from 'fastify';
import { loadAccess } from './auth/access.js';
import { csrfMatches, findSession } from './auth/sessions.js';
import { brandingCss } from './branding.js';
import { AppError, loggable } from './errors.js';
import { oneClient } from './clients.js';
import { mayStay } from './directory/platform.js';
import { bearer, clientAccess, denied } from './services/apiClient.js';
import { needsErp } from './services/erpSetting.js';
import authRoutes, { PLATFORM_COOKIE, SESSION_COOKIE } from './routes/auth.js';
import contractRoutes from './routes/contracts.js';
import masterDataRoutes from './routes/masterData.js';
import offerRoutes from './routes/offers.js';
import { MAX_FILE } from './routes/files.js';
import platformRoutes from './routes/platform.js';
import postingRoutes from './routes/posting.js';
import reportRoutes from './routes/reports.js';
import roleRoutes from './routes/roles.js';
import workflowRoutes from './routes/workflows.js';
import siteRoutes from './routes/site.js';
import templateRoutes from './routes/templates.js';
import erpRoutes from './routes/v1/index.js';
import viewRoutes from './routes/views.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOGO_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

/**
 * @param {object} options.config
 * @param {object} [options.db] the database of a private server, which has one client
 * @param {object} [options.clients] the clients of a shared installation, from clients.js
 */
export async function buildApp({ db, config, clients = oneClient({ db, config }) }) {
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel, redact: ['req.headers.cookie', 'req.headers.authorization'] },
    // A page that opens in a tab of its own cannot send a header, so it names its client in the address.
    rewriteUrl(request) {
      if (!/^\/api\/[^?]*\?(.*&)?client=/.test(request.url)) return request.url;
      const [path, query] = request.url.split('?');
      const values = new URLSearchParams(query);
      request.headers['x-client'] = values.get('client');
      values.delete('client');
      return values.size ? `${path}?${values}` : path;
    },
    trustProxy: config.trustedProxies || false,
    // Unknown fields are refused rather than dropped, so typos surface.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: true, allowUnionTypes: true } },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // UI5 sets element styles from script.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    // Limited to this host: the client may run other sites on its subdomains.
    strictTransportSecurity: config.cookieSecure ? { maxAge: 31_536_000, includeSubDomains: false } : false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  /** Every address of the application, so a test can check that none is open by mistake. */
  const routeList = [];
  app.decorate('routeList', routeList);
  app.addHook('onRoute', ({ method, url, config: options }) => { for (const m of [method].flat()) if (m !== 'HEAD') routeList.push({ method: m, url, isPublic: Boolean(options?.public) }); });

  // The client a request belongs to, its database and its uploaded files. Only the hook below sets them.
  for (const name of ['client', 'db', 'files']) app.decorateRequest(name, null);
  app.decorateRequest('access', null);
  app.decorateRequest('csrfToken', null);
  app.decorateRequest('sessionToken', null);

  /** Finds the client a cookie or token names, and what is left of it. */
  const clientOf = async (value) => {
    if (!clients.isShared) return { client: await clients.find(), token: value };
    const [, code, token] = /^([^.]+)\.([\w-]+)$/.exec(value ?? '') ?? [];
    return { client: code ? await clients.find(code) : null, token };
  };
  const work = (request, client) => Object.assign(request, { client, db: client.db, files: client.files });
  /** The client and the user of a session cookie, or null. */
  const signedIn = async (request) => {
    const { client, token } = await clientOf(request.cookies[SESSION_COOKIE]);
    const found = client && (await findSession(client.db, token));
    if (!found) return null;
    // Whoever looks after the platform is asked about there as well, so that removing them works at once.
    if (found.user.isPlatform && !(clients.isShared && (await mayStay(clients.directory, request.cookies[PLATFORM_COOKIE], found.user.email, client.id)))) return null;
    return { client, token, ...found };
  };

  // Every /api route needs a session unless it says it is public.
  app.addHook('onRequest', async (request) => {
    // An address can be written in more than one way, so the route found for it counts too.
    const isUnder = (path) => request.url.startsWith(path) || request.routeOptions.url?.startsWith(path);
    if (!isUnder('/api/') || request.routeOptions.config?.public || request.routeOptions.config?.platform) return;
    if (isUnder('/api/v1/')) {
      const { client, token } = await clientOf(bearer(request.headers.authorization));
      if (!client) throw denied();
      work(request, client);
      request.access = await clientAccess(client.db, token);
      await needsErp(client.db);
      return;
    }
    const found = await signedIn(request).catch((error) => {
      // Signing out works also when the client cannot be opened, or its people would be stuck there.
      if (request.routeOptions.config?.withoutClient) return undefined;
      throw error;
    });
    if (found === undefined) return;
    if (!found) throw new AppError(401, 'signed_out', 'Sign in to continue.');
    if (!SAFE_METHODS.has(request.method) && !csrfMatches(found.csrfToken, request.headers['x-csrf-token']))
      throw new AppError(403, 'bad_token', 'Your session changed. Reload the page and try again.');
    if (found.user.mustChangePassword && !request.routeOptions.config?.beforePasswordChange)
      throw new AppError(403, 'password_change_required', 'Choose a new password first.');
    // Another tab may have opened another client meanwhile. This page still shows the first one.
    const shown = request.headers['x-client'];
    if (clients.isShared && shown && shown !== found.client.code) throw new AppError(409, 'client_changed', 'Another client was opened in this browser. Reload the page to go on there.');
    work(request, found.client);
    request.sessionToken = found.token;
    request.access = await loadAccess(found.client.db, found.user);
    request.csrfToken = found.csrfToken;
  });

  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError)
      return reply.code(error.status).send({ code: error.code, message: error.message, fields: error.fields, findings: error.findings });
    if (error.validation) {
      const fields = {};
      for (const issue of error.validation) {
        const name = issue.instancePath.slice(1).replaceAll('/', '.') || issue.params?.missingProperty || issue.params?.additionalProperty;
        if (name) fields[name] = issue.message;
      }
      return reply.code(400).send({ code: 'invalid', message: 'Some fields need correcting.', fields });
    }
    if (error.statusCode === 429)
      return reply.code(429).send({ code: 'too_many', message: 'Too many attempts. Wait a minute and try again.' });
    if (error.statusCode === 413) return reply.code(413).send({ code: 'too_big', message: 'This file is too big.' });
    if (error.statusCode && error.statusCode < 500)
      return reply.code(error.statusCode).send({ code: 'bad_request', message: 'The request could not be read.' });
    request.log.error(loggable(error));
    return reply.code(500).send({ code: 'server_error', message: 'Something went wrong. Try again in a moment.' });
  });

  app.get('/healthz', async () => {
    await clients.check();
    return { ok: true };
  });

  // Uploaded documents, whatever they are. The file store checks what they contain.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE }, (_request, payload, done) => done(null, payload));

  await app.register(authRoutes, { clients, config });
  if (clients.isShared) await app.register(platformRoutes, { clients, config });
  await app.register(masterDataRoutes, { config });
  await app.register(offerRoutes, { config });
  await app.register(contractRoutes, { config });
  await app.register(siteRoutes, { config });
  await app.register(viewRoutes);
  await app.register(postingRoutes, { config });
  await app.register(reportRoutes, { config });
  await app.register(roleRoutes);
  await app.register(workflowRoutes);
  await app.register(templateRoutes, { config });
  await app.register(erpRoutes);

  // Branding is public because the sign-in page shows it. In a shared installation it is neutral until someone has signed in: a logo would tell which clients exist.
  const brandOf = async (request) => (clients.isShared ? (await signedIn(request).catch(() => null))?.client.brand ?? config.brand : config.brand);
  const sheets = new Map();
  const sheet = (color = '') => {
    if (!sheets.has(color)) sheets.set(color, brandingCss(color, config.frameworkDir));
    return sheets.get(color);
  };
  // A wrong color stops the start instead of a page.
  sheet(config.brand.color);
  app.get('/branding/theme.css', async (request, reply) => reply.type('text/css').header('cache-control', 'private, no-cache').send(sheet((await brandOf(request)).color)));
  app.get('/branding/brand.json', async (request) => ({ name: (await brandOf(request)).name, ...(clients.isShared ? { asksClient: true } : {}) }));
  const logoOf = async (request) => {
    const { logoFile } = await brandOf(request);
    const own = logoFile && existsSync(logoFile) ? logoFile : null;
    const file = own ?? path.join(config.uiDir, 'img/logo.svg');
    const type = LOGO_TYPES[path.extname(file).toLowerCase()];
    return type && existsSync(file) ? { type, content: await readFile(file) } : null;
  };
  app.decorate('logoOf', logoOf);
  app.get('/branding/logo', async (request, reply) => {
    const logo = await logoOf(request);
    if (!logo) throw new AppError(404, 'not_found', 'The logo must be SVG, PNG, WebP or JPG.');
    return reply.type(logo.type).header('cache-control', 'private, no-cache').send(logo.content);
  });

  // Browsers keep files but check for a newer one each time, so an upgrade never mixes versions.
  const serve = (root, prefix, first) =>
    existsSync(root) &&
    app.register(serveStatic, {
      root,
      prefix,
      decorateReply: first,
      cacheControl: false,
      setHeaders: (reply) => reply.header('cache-control', 'no-cache'),
    });
  await serve(config.frameworkDir, '/resources/', true);
  await serve(config.uiDir, '/', !existsSync(config.frameworkDir));

  return app;
}
