// Runs the screen tests in the installed Edge or Chrome, against a temporary database and server.
//   npm run build:ui     (once, and after changing the theme or UI5 version)
//   npm run test:ui              all suites, or for example: npm run test:ui -- phone
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (!process.env.TEST_DATABASE_URL) {
  process.loadEnvFile(path.join(repo, '.env'));
  process.env.TEST_DATABASE_URL = `postgres://lease:${process.env.DB_PASSWORD}@127.0.0.1:5433/lease`;
}
const { config } = await import('../../server/src/config.js');
const { PASSWORD, startTestApp } = await import('../../server/test/helpers.js');
const { runClients } = await import('./clients.mjs');
const { saveUser } = await import('../../server/src/services/setup.js');

const browserPath = [
  process.env.BROWSER_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => file && existsSync(file));
if (!browserPath) throw new Error('No Edge or Chrome was found. Set BROWSER_PATH.');
if (!existsSync(path.join(config.frameworkDir, 'sap-ui-core.js'))) throw new Error('Run "npm run build:ui" first.');

/** Sees every record, but no rents, deposits or asking rents. */
async function addUserWithoutAmounts(t) {
  const admin = await t.signIn('admin@example.test');
  const objects = Object.fromEntries(['company_code', 'building', 'space', 'contract_type', 'permit_type'].map((name) => [name, '*']));
  const { status, body } = await admin('POST', '/api/roles', { code: 'NO_AMOUNTS', name: 'No amounts', objects, acceptWarnings: true,
    permissions: ['company.read', 'partner.read', 'building.read', 'setup.read', 'offer.read', 'contract.read'] });
  if (status >= 300) throw new Error(JSON.stringify(body));
  await saveUser(t.db, { email: 'no-amounts@example.test', displayName: 'No amounts', password: PASSWORD, roles: [{ code: 'NO_AMOUNTS' }] });
}

/** Contracts of all company codes need the approval of the leasing manager before they are activated. */
async function addActivationWorkflow(t) {
  const admin = await t.signIn('admin@example.test');
  const send = async (...request) => { const { status, body } = await admin(...request); if (status >= 300) throw new Error(JSON.stringify(body)); return body; };
  const { roles } = await send('GET', '/api/workflows/people?companyCodeId=1&subjectKind=activation');
  const step = { name: 'Check before activation', stageNo: 1, roleId: roles.find((r) => r.text === 'Leasing manager').key, userId: null, minimumAmount: null, isMandatory: true };
  for (const { id: companyCodeId } of (await send('GET', '/api/data/company-codes')).items) {
    const head = { name: 'Before activation', subjectKind: 'activation', contractTypeId: null };
    const { id, version } = await send('POST', '/api/workflows', { companyCodeId, ...head });
    const saved = await send('PATCH', `/api/workflows/${id}`, { version, ...head, steps: [step] });
    await send('POST', `/api/workflows/${id}/activate`, { version: saved.version, acceptWarnings: true });
  }
}

/** One browser page per suite, each on its own database so they can run together. */
async function run(browser, { suite, user, width, height }) {
  if (suite === 'clients') return runClients(browser, path.join(repo, 'ui/test'));
  const t = await startTestApp();
  if (user === 'no-amounts') await addUserWithoutAmounts(t);
  if (suite === 'activation') await addActivationWorkflow(t);
  const context = await browser.createBrowserContext();
  const lines = [];
  let failed = 0;
  try {
    const url = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await context.newPage();
    // The test library needs eval, which the application's own security policy rightly refuses.
    await page.setBypassCSP(true);
    if (width < 600) await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36');
    await page.setViewport({ width, height, isMobile: width < 600, hasTouch: width < 600 });
    page.on('pageerror', (error) => { failed += 1; lines.push(`  page error: ${error.stack ?? error}`); });
    page.on('console', (message) => {
      if (message.type() !== 'error' || /Component-preload|Failed to load resource|unload is not allowed|sap-ui-version/.test(message.text())) return;
      failed += 1;
      lines.push(`  console error: ${message.text().slice(0, 160)}`);
    });
    // A colleague at another computer.
    await page.exposeFunction('actAs', async (email, ...request) => (await (await t.signIn(email))(...request)).status);
    await page.evaluateOnNewDocument((values) => { window.testUser = values; }, { email: `${user}@example.test`, password: PASSWORD });
    const done = new Promise((resolve) => { page.exposeFunction('testsDone', resolve).then(() => page.exposeFunction('testDone', (test) => {
      failed += test.failed ? 1 : 0;
      lines.push(`  ${test.failed ? 'FAIL' : 'pass'}  ${test.name}${test.messages.map((m) => `\n        ${m}`).join('')}`);
    })).then(() => page.goto(`${url}/test/opa.html?suite=${suite}`)); });
    const limit = new Promise((_, reject) => { setTimeout(() => reject(new Error('The tests did not finish within 3 minutes.')), 180_000).unref(); });
    await Promise.race([done, limit]).then((result) => {
      if (!result.total || lines.length < 3) throw new Error(`Only ${lines.length} tests ran. ${JSON.stringify(result)}`);
    }).catch(async (error) => {
      failed += 1;
      lines.push(`  ${error.message}`);
    });
    if (failed) await page.screenshot({ path: path.join(repo, 'ui/test', `failed-${suite}.png`) });
  } finally {
    await context.close();
    await t.close();
  }
  console.log([`${suite}: ${user}, ${width} x ${height}`, ...lines].join('\n'));
  return failed;
}

const browser = await puppeteer.launch({ executablePath: browserPath, headless: true });
try {
  const suites = process.argv.slice(2);
  const failed = await Promise.all([
    { suite: 'admin', user: 'admin', width: 1440, height: 900 },
    { suite: 'company', user: 'admin', width: 1440, height: 900 },
    { suite: 'company-new', user: 'admin', width: 1440, height: 900 },
    { suite: 'one-company', user: 'leasing', width: 1440, height: 900 },
    { suite: 'extend', user: 'admin', width: 1440, height: 900 },
    { suite: 'pages', user: 'admin', width: 1440, height: 900 },
    { suite: 'viewer', user: 'viewer', width: 1440, height: 900 },
    { suite: 'amounts', user: 'no-amounts', width: 1440, height: 900 },
    { suite: 'offers', user: 'leasing', width: 1440, height: 900 },
    { suite: 'approval', user: 'manager', width: 1440, height: 900 },
    { suite: 'activation', user: 'leasing', width: 1440, height: 900 },
    { suite: 'links', user: 'admin', width: 1440, height: 900 },
    { suite: 'todo', user: 'leasing', width: 1440, height: 900 },
    { suite: 'amend', user: 'leasing', width: 1440, height: 900 },
    { suite: 'renew', user: 'manager', width: 1440, height: 900 },
    { suite: 'site', user: 'manager', width: 1440, height: 900 },
    { suite: 'permits', user: 'data', width: 1440, height: 900 },
    { suite: 'posting', user: 'finance', width: 1440, height: 900 },
    { suite: 'reports', user: 'finance', width: 1440, height: 900 },
    { suite: 'erp', user: 'admin', width: 1440, height: 900 },
    { suite: 'setup', user: 'admin', width: 1440, height: 900 },
    { suite: 'roles', user: 'admin', width: 1440, height: 900 },
    { suite: 'workflow', user: 'admin', width: 1440, height: 900 },
    { suite: 'plan', user: 'manager', width: 1440, height: 900 },
    { suite: 'password', user: 'viewer', width: 1440, height: 900 },
    { suite: 'clients' },
    { suite: 'phone', user: 'admin', width: 390, height: 844 },
  ].filter(({ suite }) => !suites.length || suites.includes(suite)).map((options) => run(browser, options)));
  if (!failed.length) console.error('No suite has that name.');
  process.exitCode = !failed.length || failed.some(Boolean) ? 1 : 0;
} finally {
  await browser.close();
}
