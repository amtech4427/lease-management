// Creates the administrator, or resets their password, from ADMIN_EMAIL and ADMIN_PASSWORD.
// In a shared installation: node scripts/create-admin.js <client code>
import { saveUser } from '../src/services/setup.js';
import { openDatabase } from './database.js';

const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
if (!email || !password) {
  console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD first.');
  process.exit(1);
}
const { db, close } = await openDatabase(process.argv[2]);
try {
  await saveUser(db, { email, displayName: 'Administrator', password, roles: [{ code: 'ADMIN' }] });
  console.log(`Administrator ${email} is ready.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await close();
}
