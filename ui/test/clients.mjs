import path from 'node:path';
import { connect } from '../../server/src/db/client.js';
import { clientUrl } from '../../server/src/directory/login.js';
import { assignClient, savePlatformAdmin, setTeam } from '../../server/src/directory/platform.js';
import { workOnNext } from '../../server/src/directory/requests.js';
import { startTestClients } from '../../server/test/clientsApp.js';
import { PASSWORD } from '../../server/test/helpers.js';

/** Signing in to a shared installation. Every step loads the page again, which ends a test inside the page, so this one clicks from outside. */
export async function runClients(browser, folder) {
  const t = await startTestClients({ recheckMs: 1000 });
  const context = await browser.createBrowserContext();
  const lines = [];
  let failed = 0;
  let page;
  try {
    for (const code of [t.A, t.B]) await assignClient(t.directory, 'help@provider.test', code);
    const url = await t.app.listen({ port: 0, host: '127.0.0.1' });
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.setViewport({ width: 1440, height: 900 });
    page.on('pageerror', (error) => { failed += 1; lines.push(`  page error: ${error.stack ?? error}`); });

    const byText = (selector, text) => page.waitForFunction((s, wanted) => [...document.querySelectorAll(s)].find((e) => e.innerText.trim() === wanted && e.offsetParent), {}, selector, text);
    const press = async (selector, text) => (await byText(selector, text)).asElement().click();
    const field = (name) => `[id$="--login--${name}-inner"]`;
    const type = async (name, text) => {
      await page.waitForSelector(field(name), { visible: true });
      await page.click(field(name));
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      if (text) await page.type(field(name), text);
    };
    const value = (name) => page.waitForSelector(field(name), { visible: true }).then((e) => e.evaluate((input) => input.value));
    const signIn = async (client, email) => {
      if (client !== undefined) await type('client', client);
      await type('email', email);
      await type('password', PASSWORD);
      await page.click('[id$="--login--signIn"]');
    };
    const home = (name) => page.waitForFunction((wanted) => document.querySelector('[id$="--shell"]')?.offsetParent !== undefined && document.title === wanted && /Home/.test(document.body.innerText) && !document.querySelector('[id$="--login--email-inner"]')?.offsetParent, {}, name);
    const signOut = async () => {
      await page.click('[id$="--avatar"]');
      await press('button', 'Sign out');
      await page.waitForSelector(field('email'), { visible: true });
    };
    const expect = (is, text) => { if (!is) throw new Error(text); };
    const test = async (name, work) => {
      try {
        await work();
        lines.push(`  pass  ${name}`);
      } catch (error) {
        failed += 1;
        lines.push(`  FAIL  ${name}\n        ${error.message}`);
        await page.screenshot({ path: path.join(folder, 'failed-clients.png') });
        throw error;
      }
    };

    await test('takes the client from the link, and shows its name and color after signing in', async () => {
      await page.goto(`${url}/?client=${t.A}`);
      expect((await value('client')) === t.A, 'the link did not fill in the client');
      expect(await page.evaluate(() => document.title === 'Lease Management' && ![...document.images].some((i) => i.offsetParent)), 'the sign-in page is not neutral');
      await signIn(undefined, 'admin@example.test');
      await home('Client A');
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--sapBrandColor').trim().toLowerCase()) === '#124a3c', 'not the color of the client');
      expect(!(await page.$('button[id$="--clientButton"]')), 'an ordinary user can change the client');
    });
    await test('remembers the client, and forgets it when the field is cleared', async () => {
      await signOut();
      expect((await value('client')) === t.A, 'the client was not remembered');
      await signIn('nobody', 'admin@example.test');
      await page.waitForFunction(() => /Email or password is incorrect/.test(document.body.innerText));
    });
    const rows = () => page.evaluate(() => [...document.querySelectorAll('[id$="--system--clients"] tbody .sapMObjectIdentifierTitle')].map((e) => e.innerText.trim()));
    const openFromSystem = async (name) => {
      await byText('.sapMObjectIdentifierTitle', name);
      const button = await page.evaluateHandle((wanted) => [...document.querySelectorAll('[id$="--system--clients"] tbody tr')].find((row) => row.innerText.includes(wanted)).querySelector('button'), name);
      await button.click();
      await home(name);
    };
    await test('shows product support the clients assigned to it, and nothing to change', async () => {
      await signIn('', 'help@provider.test');
      await byText('.sapMObjectIdentifierTitle', 'Client B');
      expect((await rows()).join() === 'Client A,Client B', 'not the assigned clients');
      expect(!(await page.$('button[id$="--system--addClient"]')) && !(await page.$('[id$="--system--clients"] .sapMSwt')), 'support can change the system');
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'system-support.png') });
      await openFromSystem('Client B');
    });
    await test('opens another one from the top bar', async () => {
      await press('button[id$="--clientButton"]', 'Client B');
      await byText('.sapMDialogOpen .sapMSLITitle', 'Client A');
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'clients-change.png') });
      await press('.sapMDialogOpen button', 'Cancel');
      await page.waitForFunction(() => !document.querySelector('.sapMDialogOpen') && !document.querySelector('#sap-ui-blocklayer-popup')?.offsetParent && getComputedStyle(document.querySelector('#sap-ui-blocklayer-popup')).visibility === 'hidden');
      await press('button[id$="--clientButton"]', 'Client B');
      await press('.sapMDialogOpen .sapMSLITitle', 'Client A');
      await home('Client A');
    });
    await test('stops a page that shows another client than the one open now', async () => {
      const second = await context.newPage();
      await second.goto(url);
      await second.waitForSelector('button[id$="--clientButton"]', { visible: true });
      await second.evaluate(async (code) => {
        const { csrfToken } = await (await fetch('api/platform/clients')).json();
        await fetch('api/platform/open', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ code }) });
      }, t.B);
      await second.close();
      await page.bringToFront();
      await page.evaluate(() => { window.location.hash = '#/buildings'; });
      await page.waitForFunction(() => /Another client was opened/.test(document.body.innerText));
      await press('.sapMDialogOpen button', 'Reload');
      await home('Client B');
    });
    await test('offers the other clients when one is being updated', async () => {
      // A connection of its own: the application closes the one to a client that is behind.
      const move = async (by) => {
        const own = connect(clientUrl(t.config, `lease_client_${t.B}`));
        await own.db.execute(`update drizzle.__drizzle_migrations set created_at = created_at + ${by}`).finally(own.close);
      };
      await move(-1000000000000);
      await new Promise((done) => { setTimeout(done, 1100); });
      await page.reload();
      await openFromSystem('Client A');
      await move(1000000000000);
    });
    await test('signs out of both', async () => {
      await signOut();
      expect((await value('client')) === '', 'the empty client was not kept');
      expect((await page.cookies()).length === 0, 'a cookie was left');
    });

    const noDialog = () => page.waitForFunction(() => { const layer = document.querySelector('#sap-ui-blocklayer-popup'); return !document.querySelector('.sapMDialogOpen') && (!layer || getComputedStyle(layer).visibility === 'hidden'); });
    const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }) : null);
    const tab = (name) => press('[id$="--system--systemTabs"] .sapMITBText, [id$="--system--systemTabs"] .sapMITHTextContent', name);
    const fill = async (label, text) => {
      const input = await page.waitForFunction((wanted) => { const l = [...document.querySelectorAll('.sapMDialogOpen label')].find((e) => e.innerText.replace(/[*:]/g, '').trim() === wanted); return l && document.getElementById(l.htmlFor); }, {}, label);
      await page.waitForFunction((e) => { e.focus(); return document.activeElement === e; }, {}, input);
      await new Promise((done) => { setTimeout(done, 300); });
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(text);
    };
    await test('lets product development add a client, which is ready soon after', async () => {
      await savePlatformAdmin(t.directory, { email: 'dev@provider.test', displayName: 'Developer', password: PASSWORD });
      await setTeam(t.directory, 'dev@provider.test', 'development');
      await signIn('', 'dev@provider.test');
      await byText('.sapMObjectIdentifierTitle', 'Client A');
      await press('button', 'Add client');
      await fill('Name', 'Third Holding');
      await fill('Client code', 'Not a code');
      await fill('First administrator', 'Third Admin');
      await fill('Email', 'admin@third.test');
      await fill('Starting password', PASSWORD);
      await press('.sapMDialogOpen button', 'Add client');
      await fill('Client code', `c${t.tag}`);
      await shot('system-add');
      await press('.sapMDialogOpen button', 'Add client');
      await page.waitForFunction(() => /Third Holding is waiting to be set up/.test(document.body.innerText));
      await shot('system-waiting');
      await workOnNext(t.config, t.directory);
      await byText('.sapMObjectIdentifierTitle', 'Third Holding');
      await shot('system-clients');
    });
    await test('turns the access to a client off, and says so in the client', async () => {
      const inRow = (name, selector) => page.evaluateHandle((wanted, s) => [...document.querySelectorAll('[id$="--system--clients"] tbody tr')].find((row) => row.innerText.includes(wanted)).querySelector(s), name, selector);
      await noDialog();
      await (await inRow('Client A', '.sapMSwt')).click();
      await page.waitForFunction(() => /those inside are out at once/.test(document.body.innerText));
      await shot('system-access');
      await press('.sapMDialogOpen button', 'Turn off');
      await page.waitForFunction(() => { const row = [...document.querySelectorAll('[id$="--system--clients"] tbody tr')].find((r) => r.innerText.includes('Client A')); return /Off/.test(row.innerText) && row.querySelector('button').disabled; });
      await noDialog();
      await tab('System people');
      await byText('.sapMObjectIdentifierTitle', 'Helper');
      await shot('system-people');
      await tab('History');
      await page.waitForFunction(() => /Support access turned off/.test(document.body.innerText));
      await shot('system-history');
      await page.click('[id$="--systemAvatar"]');
      await press('button', 'Sign out');
      await signIn(t.A, 'admin@example.test');
      await home('Client A');
      await page.evaluate(() => { window.location.hash = '#/configuration'; });
      await page.waitForFunction(() => /cannot open this client/.test(document.body.innerText));
      await shot('system-client');
    });
  } catch (error) {
    if (!failed) { failed += 1; lines.push(`  ${error.stack}`); }
  } finally {
    await context.close();
    await t.close();
  }
  console.log(['clients: 1440 x 900', ...lines].join('\n'));
  return failed;
}
