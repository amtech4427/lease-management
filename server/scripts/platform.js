// Platform administrators of a shared installation: people of the provider who may open several clients.
//   npm run platform -- list
//   npm run platform -- add <email> [--name "Ana Cruz"]       also gives an existing one a new password
//   npm run platform -- assign <email> <client code>
//   npm run platform -- unassign <email> <client code>
//   npm run platform -- block <email>                         ends their sessions at once
//   npm run platform -- open <email>
//   npm run platform -- team <email> development|support      development runs the system and opens every client
import { asc, eq } from 'drizzle-orm';
import { config } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { assignClient, blockPlatformAdmin, savePlatformAdmin, setTeam, unassignClient } from '../src/directory/platform.js';
import { client, platformAdmin, platformAdminClient } from '../src/directory/schema.js';
import { askPassword, readOptions } from './ask.js';

const [action, email, ...rest] = process.argv.slice(2);
if (!config.directoryUrl) {
  console.error('This installation has one client and no platform administrators. Set DIRECTORY_URL to serve several.');
  process.exit(1);
}
const { db, close } = connect(config.directoryUrl);
try {
  if (action === 'list') {
    const rows = await db.select({ id: platformAdmin.id, email: platformAdmin.email, name: platformAdmin.displayName, isActive: platformAdmin.isActive, team: platformAdmin.team, code: client.code }).from(platformAdmin)
      .leftJoin(platformAdminClient, eq(platformAdminClient.adminId, platformAdmin.id)).leftJoin(client, eq(client.id, platformAdminClient.clientId)).orderBy(asc(platformAdmin.email), asc(client.code));
    for (const own of Map.groupBy(rows, (r) => r.id).values()) {
      const { email: address, name, team, isActive } = own[0];
      const codes = team === 'development' ? 'every client' : own.map((r) => r.code).filter(Boolean).join(', ') || 'no clients';
      console.log(`${address} (${name}), ${team}${isActive ? '' : ', blocked'}: ${codes}`);
    }
    if (!rows.length) console.log('There are no platform administrators yet.');
  } else {
    if (!email) throw new Error('Name the person by their e-mail address.');
    if (action === 'add') {
      const { name } = readOptions(rest, ['name']);
      await savePlatformAdmin(db, { email, displayName: name, password: await askPassword(`Password for ${email}`, process.env.PLATFORM_PASSWORD) });
    } else if (action === 'assign') await assignClient(db, email, rest[0]);
    else if (action === 'unassign') await unassignClient(db, email, rest[0]);
    else if (action === 'block' || action === 'open') await blockPlatformAdmin(db, email, action === 'open');
    else if (action === 'team') await setTeam(db, email, rest[0]);
    else throw new Error('Use list, add, assign, unassign, block, open or team.');
    console.log('Done.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await close();
}
