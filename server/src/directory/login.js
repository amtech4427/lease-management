import { createHmac } from 'node:crypto';

/**
 * Each client's database has a login of its own, which can open no other. Its password is calculated from a secret,
 * so neither the directory nor its backups hold any password of a database.
 */
export function clientPassword({ clientSecret }, databaseName) {
  if (!clientSecret || clientSecret.length < 32) throw new Error('Set CLIENT_SECRET to at least 32 random characters.');
  return createHmac('sha256', clientSecret).update(databaseName).digest('base64url');
}

/** Address of a client's database, on the same server as the directory. */
export function clientUrl(config, databaseName) {
  const url = new URL(config.directoryUrl);
  url.username = databaseName;
  url.password = clientPassword(config, databaseName);
  url.pathname = `/${databaseName}`;
  return url.href;
}
