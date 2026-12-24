// Draws the logo options: one SVG per mark (light and dark) and a sheet to compare them.   node docs/logo/options/draw.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const fonts = path.join(here, '../../../ui/theme/src/sap/ui/core/themes/lease_theme/fonts');
const LIGHT = { ink: '#1f2d3a', soft: '#c5cbd0', amber: '#b87514' };
const DARK = { ink: '#ffffff', soft: '#5d6f7e', amber: '#e0a040' };
const options = [
  { key: 'a-rooms', name: 'A. Rooms', idea: 'A floor plan with a T in the middle. The amber room is the leased space.',
    draw: (c) => `<path fill="${c.ink}" d="M4 4h56v16H40v40H24V20H4z"/><path fill="${c.soft}" d="M4 24h16v12H4zM4 40h16v20H4zM44 48h16v12H44z"/><path fill="${c.amber}" d="M44 24h16v20H44z"/>` },
  { key: 'b-floors', name: 'B. Floors', idea: 'A tower whose floors are also the lines of a payment schedule. One is due.',
    draw: (c) => `<path fill="${c.ink}" d="M4 4h56v14H4zM22 22h20v10H22zM22 50h20v10H22z"/><path fill="${c.amber}" d="M22 36h20v10H22z"/>` },
  { key: 'c-door', name: 'C. Open door', idea: 'The way an architect draws a door: the wall, and the path the door swings.',
    draw: (c) => `<path fill="${c.ink}" d="M4 4h56v10H37v46H27V14H4z"/><path fill="none" stroke="${c.amber}" stroke-width="6" d="M7 14A20 20 0 0 0 27 34"/>` },
];
const svg = (o, c, size = 64) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="Tenura">${o.draw(c)}</svg>`;
for (const o of options) {
  writeFileSync(path.join(here, `tenura-${o.key}.svg`), svg(o, LIGHT, 512));
  writeFileSync(path.join(here, `tenura-${o.key}-on-dark.svg`), svg(o, DARK, 512));
}
const html = `<!doctype html><meta charset="utf-8"><title>Tenura logo options</title><style>
${[400, 600].map((w) => `@font-face{font-family:Inter;src:url(data:font/woff2;base64,${readFileSync(path.join(fonts, `inter-latin-${w}-normal.woff2`)).toString('base64')});font-weight:${w}}`).join('')}
*{box-sizing:border-box}body{margin:0;padding:56px;background:#fff;color:#1b2631;font:16px/1.45 Inter;width:1500px}
main{display:grid;grid-template-columns:repeat(3,1fr);gap:48px}h2{font-weight:600;font-size:22px;margin:0 0 6px}p{margin:0;color:#55636f;min-height:70px}
.big{height:250px;display:grid;place-items:center}.lock{display:flex;align-items:center;gap:16px;height:110px;justify-content:center}
.word{font-weight:600;font-size:46px;letter-spacing:-.03em}.dark{background:#1f2d3a;color:#fff}
.small{display:flex;align-items:center;justify-content:center;gap:28px;height:90px}
.bar{display:flex;align-items:center;gap:10px;height:52px;padding:0 16px;font-size:15px}.bar b{font-weight:600}.bar i{width:1px;height:20px;background:#5d6f7e;margin:0 6px}
</style><main>${options.map((o) => `<section><h2>${o.name}</h2><p>${o.idea}</p><div class="big">${svg(o, LIGHT, 170)}</div>
<div class="lock">${svg(o, LIGHT, 50)}<span class="word">Tenura</span></div><div class="lock dark">${svg(o, DARK, 50)}<span class="word">Tenura</span></div>
<div class="small">${[48, 32, 24, 16].map((s) => svg(o, LIGHT, s)).join('')}</div>
<div class="bar dark">${svg(o, DARK, 24)}<b>Tenura</b><i></i><span>Client name</span></div></section>`).join('')}</main>`;
const sheet = path.join(here, 'tenura-options.html');
writeFileSync(sheet, html);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 800, deviceScaleFactor: 1.5 });
await page.goto(pathToFileURL(sheet).href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(here, 'tenura-options.png'), fullPage: true });
await browser.close();
