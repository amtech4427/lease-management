import { buildApp } from './app.js';
import { manyClients, oneClient } from './clients.js';
import { config } from './config.js';
import { connect } from './db/client.js';
import { clientPassword } from './directory/login.js';

// A missing secret stops the start, not the first sign-in.
if (config.directoryUrl) clientPassword(config, '');

let app;
const lost = (error) => (app ? app.log.error(error, 'database connection lost') : console.error('database connection lost:', error.message));
const { db, pool, close } = connect(config.directoryUrl || config.databaseUrl);
pool.on('error', lost);
const clients = config.directoryUrl ? manyClients({ directory: db, config, onError: lost }) : oneClient({ db, config });
app = await buildApp({ clients, config });

for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    await app.close();
    await clients.close();
    await close();
    process.exit(0);
  });

await app.listen({ host: config.host, port: config.port });
