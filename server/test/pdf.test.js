import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issuedDocument } from '../src/db/schema/index.js';
import { fileNameOf } from '../src/services/printed.js';
import { blocksOf, pdfOf, tableSize } from '../src/services/pdf.js';
import { layout, withNotice } from '../src/services/letter.js';
import { startTestApp } from './helpers.js';

/* "Save as PDF" on printed pages: the same content, with a name that says what it is. */

let t, manager, viewer, contract, offer;
const PDF = /^%PDF-/;
const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ui/webapp');
beforeAll(async () => {
  t = await startTestApp();
  [manager, viewer] = await Promise.all(['manager', 'viewer'].map((name) => t.signIn(`${name}@example.test`)));
  contract = (await manager('GET', '/api/data/contracts?contractStatus=active')).body.items[0];
  offer = (await manager('GET', '/api/data/offers?offerStatus=converted')).body.items[0];
});
afterAll(() => t?.close());

describe('file names', () => {
  it('say number, kind and partner, and are allowed on Windows', () => {
    expect(fileNameOf('LC-00001 Lease contract - Bayanihan Coffee Roasters, Inc.')).toBe('LC-00001 Lease contract - Bayanihan Coffee Roasters, Inc.pdf');
    expect(fileNameOf('LC-1 Lease contract - A/B: "C" <D>|E?*\\')).toBe('LC-1 Lease contract - A B C D E.pdf');
    expect(fileNameOf(`X ${'long '.repeat(80)}`).length).toBeLessThanOrEqual(150);
  });
});

describe('PDF files', () => {
  it('are made of every printed page', async () => {
    const [change] = (await manager('GET', '/api/data/contracts?top=100')).body.items;
    const { body: full } = await manager('GET', `/api/contracts/${change.id}`);
    const pages = [`/api/offers/${offer.id}/letter`, `/api/contracts/${contract.id}/print`, `/api/contracts/${contract.id}/schedule`,
      ...full.versions.filter((v) => v.kind !== 'original').map((v) => `/api/contracts/${change.id}/changes/${v.versionNo}/print`)];
    for (const page of pages) {
      const file = await manager('GET', `${page}?format=pdf`);
      expect(file.status, page).toBe(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.body.toString('latin1')).toMatch(PDF);
      expect(file.headers['content-disposition']).toMatch(/^attachment; .*\.pdf/);
    }
    expect((await manager('GET', `/api/contracts/${contract.id}/print?format=doc`)).status).toBe(400);
  });

  it('have the name of the page, which offers both buttons', async () => {
    const html = (await manager('GET', `/api/contracts/${contract.id}/print`)).body.toString();
    const title = html.match(/<title>(.*?)<\/title>/)[1];
    expect(title).toContain(`${contract.code} Lease contract - `);
    expect(html).toContain('id="save"');
    expect(html).toContain('id="print"');
    const { headers } = await manager('GET', `/api/contracts/${contract.id}/print?format=pdf`);
    expect(decodeURIComponent(headers['content-disposition'].split("UTF-8''")[1])).toMatch(new RegExp(`^${contract.code} Lease contract - .*\\.pdf$`));
  });

  it('are offered on pages saved before there were any, and never saved with the page', async () => {
    const [saved] = await t.db.select().from(issuedDocument);
    if (saved) expect(saved.html).not.toContain('id="save"');
    const old = '<!DOCTYPE html><html><head><title>Old</title></head><body><div class="toolbar"><button type="button" id="print">Print</button><span>Hint</span></div><main><p>Old text</p></main></body></html>';
    await t.db.insert(issuedDocument).values({ contractVersionId: (await manager('GET', `/api/contracts/${contract.id}`)).body.versionId, html: old })
      .onConflictDoUpdate({ target: issuedDocument.contractVersionId, set: { html: old } });
    const body = (await manager('GET', `/api/contracts/${contract.id}/print`)).body.toString();
    expect(body).toContain('Old text');
    expect(body.match(/class="toolbar"/g)).toHaveLength(1);
    expect(body).toContain('id="save"');
    expect(body).not.toContain('<title>Old</title>');
  });

  it('need the same rights as the page', async () => {
    for (const path of [`/api/offers/${offer.id}/letter`, `/api/contracts/${contract.id}/print`]) {
      const page = await viewer('GET', path);
      expect((await viewer('GET', `${path}?format=pdf`)).status).toBe(page.status);
    }
  });
});

describe('the look of a PDF', () => {
  const pages = async (main) => (await pdfOf(`<main>${main}</main>`, { title: 'x', pageText: String })).toString('latin1').match(/\/Type \/Page\b/g).length;
  it('keeps a heading at the end of the document on its page', async () => {
    expect(await pages('<p>Text</p><h2>End</h2>')).toBe(1);
  });

  it('makes the text of a table smaller only where long amounts need the room', () => {
    const table = (amount) => ({ head: ['Due', 'Item', 'Period', 'Net (PHP)', 'Tax', 'Withholding', 'To pay'], numbers: [3, 4, 5, 6], rows: [['Apr 6, 2025', 'Security deposit', 'September 2025', amount, amount, amount, amount]], foot: null });
    expect(tableSize(table('8,406,135.06'))).toBe(8.5);
    expect(tableSize(table('123,456,789,012.00'))).toBeLessThan(8);
    expect(tableSize(table('123,456,789,012.00'))).toBeGreaterThan(5);
  });
});

describe('texts of the screens', () => {
  it('exist for every key that is written out', async () => {
    const texts = new Set((await readFile(path.join(UI, 'i18n/i18n.properties'), 'utf8')).split(/\r?\n/).filter((l) => /^[^#\s].*=/.test(l)).map((l) => l.slice(0, l.indexOf('=')).trim()));
    const missing = [];
    for (const file of await readdir(UI, { recursive: true })) {
      if (!/\.(js|xml)$/.test(file) || /^(test|resources)[\\/]/.test(file)) continue;
      const source = await readFile(path.join(UI, file), 'utf8');
      for (const [, a, b] of source.matchAll(/getText\("([A-Za-z_]+)"|\{i18n>([A-Za-z_]+)\}/g)) if (!texts.has(a ?? b)) missing.push(`${file}: ${a ?? b}`);
    }
    expect(missing).toEqual([]);
  });
});

describe('reading a page', () => {
  const labels = { get: (key) => key, option: (_, value) => value };
  const record = { contractTypeIdText: 'Lease', decimals: 2, terms: { startDate: '2027-01-01', endDate: '2027-12-31', currencyCode: 'PHP', spaces: [], conditions: [] },
    schedule: { items: [], totals: { rent: '1', deposit: '0', firstBilling: '1' } } };
  const parties = { company: { name: 'Señor <b> & Co. ₱' }, partner: { name: 'Łódź "Ñ"' }, taxNumber: null, areaUnit: 'sqm' };

  it('finds every part and the texts as they were entered', () => {
    const html = withNotice(layout(labels, record, parties, { body: '# Title\n\n## Part\n\nFirst {{partner.name}}\nsecond\n\n{{spaces}}\n\n{{schedule}}\n\n{{signatures}}\n', title: 'x', values: {} }), 'Draft <1>');
    const blocks = blocksOf(html);
    expect(blocks.map((b) => b.type)).toEqual(['notice', 'header', 'h1', 'h2', 'p', 'table', 'table', 'signatures']);
    expect(blocks[0].text).toBe('Draft <1>');
    expect(blocks[1].name).toBe('Señor <b> & Co. ₱');
    expect(blocks[4].text).toBe('First Łódź "Ñ"\nsecond');
    expect(blocks[6]).toMatchObject({ numbers: [3, 4, 5, 6], foot: expect.any(Array) });
    expect(blocks[7].names).toHaveLength(2);
  });

  it('refuses what it does not know, rather than leaving it out', () => {
    expect(() => blocksOf('<main><p>a</p><video></video></main>')).toThrow();
  });
});
