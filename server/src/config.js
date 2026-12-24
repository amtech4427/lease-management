import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const env = process.env;

const flag = (value, fallback) => (value === undefined || value === '' ? fallback : value === 'true');

// Without its second compose file a shared installation would start as an empty one for a single client, and back up only that.
if (env.EDITION === 'public-cloud' && !env.DIRECTORY_URL) {
  throw new Error('This is a Lease Public Cloud installation, but compose.override.yml is not in use. Put the file back beside compose.yml, or name it in COMPOSE_FILE in .env, and start again.');
}

export const config = {
  databaseUrl: env.DATABASE_URL || 'postgres://lease:lease@localhost:5433/lease',
  /** Set for a shared installation (SaaS): the database that lists the clients. DATABASE_URL is not used then. */
  directoryUrl: env.DIRECTORY_URL || '',
  /** Only for the scripts that make databases: a login of the server's administrator. */
  adminDatabaseUrl: env.ADMIN_DATABASE_URL || '',
  /** The passwords of the client databases are calculated from it, so it never changes. */
  clientSecret: env.CLIENT_SECRET || '',
  host: env.HOST || '0.0.0.0',
  port: Number(env.PORT || 8080),
  logLevel: env.LOG_LEVEL || 'info',
  cookieSecure: flag(env.COOKIE_SECURE, true),
  /** Number of reverse proxies in front of the app whose client address is trusted. */
  trustedProxies: Number(env.TRUSTED_PROXIES || 0),
  /** Decides what "today" is, for example for rates that start or offers that end. */
  timeZone: env.TIME_ZONE || 'UTC',
  /** Where uploaded documents are kept. */
  filesDir: env.FILES_DIR || path.join(repo, '.data/files'),
  /** Logos of the clients of a shared installation. */
  brandingDir: env.BRANDING_DIR || path.join(repo, 'branding'),
  sessionHours: Number(env.SESSION_HOURS || 12),
  uiDir: env.UI_DIR || path.join(repo, 'ui/webapp'),
  frameworkDir: env.FRAMEWORK_DIR || path.join(repo, 'ui/dist/resources'),
  brand: {
    name: env.BRAND_NAME || 'Lease Management',
    color: env.BRAND_COLOR || '',
    logoFile: env.BRAND_LOGO_FILE || '',
  },
};
