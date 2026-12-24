import { asc, eq } from 'drizzle-orm';
import { AppError } from '../errors.js';
import { logSystem } from './platform.js';
import { addClient, databaseNameOf, reopenClient } from './provision.js';
import { client, clientRequest } from './schema.js';

/* Work asked for on the system page and done by the service "setup" (scripts/setup.js), which alone has the login that may make databases. */

const end = (directory, request, state, message = null) => directory.update(clientRequest)
  .set({ state, message, passwordHash: null, endedAt: new Date() }).where(eq(clientRequest.id, request.id));

const clientOf = (directory, code) => directory.select({ id: client.id }).from(client).where(eq(client.code, code));

/** Does the oldest waiting request. Returns false when there was none. Only one worker may run at a time. */
export async function workOnNext(config, directory, report = () => {}) {
  const [request] = await directory.select().from(clientRequest).where(eq(clientRequest.state, 'waiting')).orderBy(asc(clientRequest.id)).limit(1);
  if (!request) return false;
  await directory.update(clientRequest).set({ state: 'working' }).where(eq(clientRequest.id, request.id));
  const { kind, code, passwordHash, requestedBy: adminId } = request;
  let isMade = false;
  try {
    if (kind === 'add') {
      const { email, displayName, ...own } = request.details;
      await addClient(config, directory, { code, ...own, admin: { email, displayName, passwordHash } });
    } else await reopenClient(config, directory, code);
    isMade = true;
    const [row] = await clientOf(directory, code);
    await logSystem(directory, { adminId, action: kind === 'add' ? 'client_added' : 'client_reopened', clientId: row.id });
    await end(directory, request, 'done');
  } catch (error) {
    report(`${code}: ${error.cause?.message ?? error.message}`);
    if (isMade) { await end(directory, request, 'done'); return true; }
    // Messages of the database are for the log. Ours are written for people.
    const isOurs = error instanceof AppError || (!error.cause && !error.code && error.constructor === Error);
    await end(directory, request, 'failed', isOurs ? error.message : 'The database could not be prepared. The log of the service "setup" says why.');
  }
  return true;
}

/** At the start of the service: a request it was working on when it stopped may have left half a database. Nobody removes that by itself. */
export async function failInterrupted(directory) {
  for (const request of await directory.select().from(clientRequest).where(eq(clientRequest.state, 'working'))) {
    // The entry of a client comes last, so with it the client is complete and must not be called a leftover.
    if (request.kind === 'add' && (await clientOf(directory, request.code)).length) await end(directory, request, 'done');
    else await end(directory, request, 'failed', request.kind === 'add'
      ? `This was interrupted. A database or login named ${databaseNameOf(request.code)} may be left. A server administrator must look at it and remove it before the client can be added again.`
      : 'This was interrupted. Try again.');
  }
}
