// Presses "Save as PDF" on a printed page in Chrome: with the system's window (replaced here), with that window closed, and as a download.
//   node ui/test/pdfcheck.mjs <folder for a picture and two PDF files>
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const out = process.argv[2];
if (!out) throw new Error('Name the folder for the files.');
if (!process.env.TEST_DATABASE_URL) {
  process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env'));
  process.env.TEST_DATABASE_URL = `postgres://lease:${process.env.DB_PASSWORD}@127.0.0.1:5433/lease`;
}
const { PASSWORD, startTestApp } = await import('../../server/test/helpers.js');

const t = await startTestApp();
const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const check = (what, isRight, found) => {
  console.log(`${isRight ? 'pass' : 'FAIL'}  ${what}: ${JSON.stringify(found)}`);
  if (!isRight) process.exitCode = 1;
};
try {
  const url = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const manager = await t.signIn('manager@example.test');
  const { id, code } = (await manager('GET', '/api/data/contracts?contractStatus=active')).body.items[0];
  const page = await browser.newPage();
  page.on('pageerror', (error) => check('no error on the page', false, error.message));
  await page.goto(url);
  await page.waitForSelector('input[type=password]');
  const [email, password] = await page.$$('input');
  await email.type('manager@example.test');
  await password.type(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.leaseTower');

  await page.goto(`${url}/api/contracts/${id}/print`);
  check('the title', (await page.title()).startsWith(`${code} Lease contract - `), await page.title());
  await page.evaluate(() => {
    window.showSaveFilePicker = async ({ suggestedName }) => {
      window.asked = suggestedName;
      return { createWritable: async () => ({ write: async (file) => { window.saved = [file.type, file.size]; }, close: async () => { window.isClosed = true; } }) };
    };
  });
  await page.click('#save');
  await page.waitForFunction('window.isClosed', { timeout: 10_000 });
  const [asked, saved] = await page.evaluate(() => [window.asked, window.saved]);
  check('the proposed name', asked === `${(await page.title())}.pdf`, asked);
  check('the saved file', saved[0] === 'application/pdf' && saved[1] > 10_000, saved);

  await page.evaluate(() => { window.showSaveFilePicker = async () => { throw new DOMException('closed', 'AbortError'); }; });
  await page.click('#save');
  await page.waitForFunction('!document.getElementById("save").disabled');
  const message = await page.$eval('.toolbar span', (span) => span.textContent);
  check('nothing to say after closing the window', message === '', message);

  await page.evaluate(() => {
    window.showSaveFilePicker = undefined;
    HTMLAnchorElement.prototype.click = function click() { window.link = this.download; };
  });
  await page.click('#save');
  await page.waitForFunction('window.link', { timeout: 10_000 });
  check('the download elsewhere', (await page.evaluate(() => window.link)) === asked, asked);

  await page.setViewport({ width: 1000, height: 700 });
  await page.screenshot({ path: path.join(out, 'letter.png') });
  for (const name of ['print', 'schedule']) writeFileSync(path.join(out, `${name}.pdf`), (await manager('GET', `/api/contracts/${id}/${name}?format=pdf`)).body);
} finally {
  await browser.close();
  await t.close();
}
