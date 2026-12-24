// Photographs the main screens of a temporary copy with sample data, to look at after changes to the design.
//   node ui/test/shots.mjs <folder for the pictures>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.argv[2];
if (!out) throw new Error('Name the folder for the pictures.');
if (!process.env.TEST_DATABASE_URL) {
  process.loadEnvFile(path.join(repo, '.env'));
  process.env.TEST_DATABASE_URL = `postgres://lease:${process.env.DB_PASSWORD}@127.0.0.1:5433/lease`;
}
const { PASSWORD, startTestApp } = await import('../../server/test/helpers.js');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const t = await startTestApp();
const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const url = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/Component-preload|Failed to load resource|unload is not allowed|sap-ui-version/.test(message.text())) console.log('console error:', message.text().slice(0, 200)); });
  await page.setViewport({ width: 1180, height: 1000 });
  await page.goto(url);
  await page.waitForSelector('input[type=password]');
  const [email, password] = await page.$$('input');
  await email.type('manager@example.test');
  await password.type(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.leaseTower');

  const get = (address) => page.evaluate(async (a) => (await fetch(a)).json(), address);
  const { buildings } = await get('/api/occupancy');
  const idOf = (code) => buildings.find((b) => b.code === code).id;
  const { items: contracts } = await get('/api/data/contracts?top=50');
  const { items: offers } = await get('/api/data/offers?top=50');
  const { items: spaces } = await get(`/api/occupancy/${idOf('MKT-01')}`);
  const reservedOn = new Date(Date.parse(spaces.find((s) => s.code === '102').freeUntil) + 2 * 864e5).toISOString().slice(0, 10);
  const contract = `contracts/${contracts.find((c) => c.contractStatus === 'active').id}`;

  const shoot = async (name, hash, width, height) => {
    await page.setViewport({ width, height, isMobile: width < 600, hasTouch: width < 600 });
    await page.evaluate((h) => { window.location.hash = `/${h}`; }, hash);
    await wait(1500);
    await page.screenshot({ path: path.join(out, `${name}.png`) });
  };
  await shoot('home', '', 1180, 1000);
  await page.click('[id$="--bellButton"]');
  await wait(1500);
  await page.screenshot({ path: path.join(out, 'bell.png') });
  await page.evaluate(() => [...document.querySelectorAll('.sapMITBFilter')].filter((e) => e.offsetParent).at(-1)?.click());
  await wait(800);
  await page.screenshot({ path: path.join(out, 'bell-news.png') });
  await page.keyboard.press('Escape');
  await shoot('building', `occupancy/${idOf('MKT-01')}`, 1180, 1000);
  await shoot('building-reserved', `occupancy/${idOf('MKT-01')}?on=${reservedOn}`, 1180, 1000);
  await shoot('building-low', `occupancy/${idOf('LAG-01')}`, 1180, 1000);
  await shoot('offer', `offers/${offers[0].id}`, 1180, 1000);
  await shoot('contract', contract, 1180, 1000);
  await page.evaluate(() => [...document.querySelectorAll('[id$="--scheduleTotals"]')].find((e) => e.offsetParent)?.scrollIntoView({ block: 'center' }));
  await wait(1800);
  await page.screenshot({ path: path.join(out, 'schedule.png') });
  await shoot('contracts', 'contracts', 1180, 1000);
  await shoot('home-wide', '', 1600, 900);
  // The menu starts closed only when the browser says it is a phone.
  await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36');
  await page.setViewport({ width: 390, height: 1500, isMobile: true, hasTouch: true });
  await page.reload();
  await page.waitForSelector('.leaseTower');
  await shoot('home-phone', '', 390, 1500);
  await shoot('building-phone', `occupancy/${idOf('MKT-01')}`, 390, 1900);

  // What only administrators see: records of the client and roles.
  const other = await (await browser.createBrowserContext()).newPage();
  other.on('pageerror', (error) => console.log('page error:', error.message));
  await other.setViewport({ width: 1180, height: 1000 });
  await other.goto(url);
  await other.waitForSelector('input[type=password]');
  const [adminEmail, adminPassword] = await other.$$('input');
  await adminEmail.type('admin@example.test');
  await adminPassword.type(PASSWORD);
  await other.keyboard.press('Enter');
  await other.waitForSelector('.leaseTower');
  const role = await other.evaluate(async () => (await (await fetch('/api/data/roles?search=MASTER_DATA')).json()).items[0].id);
  const report = await other.evaluate(async () => (await (await fetch('/api/data/reports')).json()).items[0].id);
  const flow = await other.evaluate(async () => (await (await fetch('/api/data/workflows?workflowStatus=active')).json()).items[0].id);
  const draft = await other.evaluate(async (id) => (await (await fetch(`/api/workflows/${id}/change`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': (await (await fetch('/api/me')).json()).csrfToken }, body: '{}' })).json()).id, flow);
  for (const [name, hash] of [['admin-home', ''], ['admin-terms', 'payment-terms'], ['admin-term', 'payment-terms/1'], ['admin-partner', 'partners/3'], ['admin-vacancy', 'vacancy'], ['admin-report', `reports/${report}`], ['admin-role', `roles/${role}`], ['admin-companies', 'company-codes'], ['admin-workflows', 'workflows'], ['admin-workflow', `workflows/${draft}`]]) {
    await other.evaluate((h) => { window.location.hash = `/${h}`; }, hash);
    await wait(1500);
    await other.screenshot({ path: path.join(out, `${name}.png`) });
  }
  await other.evaluate(() => document.querySelector('.leaseFlowStep').click());
  await wait(500);
  await other.screenshot({ path: path.join(out, 'admin-workflow-step.png') });
  await other.evaluate(() => { window.location.hash = '/company-codes'; });
  await wait(1500);
  await other.evaluate(() => sap.ui.require('sap/ui/core/Element').getElementById([...document.querySelectorAll('[id$="--createButton"]')].find((b) => b.offsetParent).id).firePress());
  await wait(1200);
  await other.screenshot({ path: path.join(out, 'admin-company-new.png') });
} finally {
  await browser.close();
  await t.close();
}
