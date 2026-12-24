// Philippine sample data for trying the application. Refuses to run once real company codes exist.
import { openDatabase } from './database.js';
import { fileStore } from '../src/services/fileStore.js';
import { seedHarbor } from '../src/services/sampleHolding.js';
import { addSampleChange, addSampleCompany, addSampleContracts, addSampleOffers, addSamplePosting, addSampleSite, addSampleUsers, addSampleUserSets, missingSamples, seedPhilippines } from '../src/services/sampleData.js';

// In a shared installation: node scripts/seed-ph.js <client code> [harbor]
// With "harbor" the client gets the samples of a second holding company instead (services/sampleHolding.js).
const { db, close, filesDir } = await openDatabase(process.argv[2]);
const files = fileStore(filesDir);
try {
  if (process.argv[3] === 'harbor') console.log((await seedHarbor(db, process.env.SAMPLE_PASSWORD, files)) ? 'Sample data added.' : 'This client has company codes already, so nothing was added.');
  else await seedStandard();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await close();
}

async function seedStandard() {
  const added = await seedPhilippines(db, process.env.SAMPLE_PASSWORD, files);
  // An installation with samples from an earlier version gets what is missing.
  const parts = [];
  if (!added) {
    if (await addSampleCompany(db)) parts.push('company code 3000');
    if (await addSampleUsers(db, process.env.SAMPLE_PASSWORD)) parts.push('users');
    if (await addSampleOffers(db)) parts.push('offers');
    if (await addSampleContracts(db, files)) parts.push('contracts');
    if (await addSampleSite(db, files)) parts.push('running leases and permits');
    if (await addSampleChange(db)) parts.push('renewal');
    if (await addSamplePosting(db)) parts.push('account assignment and a posting run');
  }
  if (await addSampleUserSets(db, process.env.SAMPLE_PASSWORD)) parts.push('users for one, several and all company codes');
  console.log(added ? 'Sample data added.' : parts.length ? `Added sample ${parts.join(', ')}.` : 'Nothing was added.');
  const reason = await missingSamples(db);
  if (reason) console.log(reason);
}
