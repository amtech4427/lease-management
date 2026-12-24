// Draws the Tenura logo (option B, Floors) in every version, and a sheet to check them.   node docs/logo/draw.mjs
// word.json holds the name as shapes, made from the font Inter SemiBold, so the logo needs no font.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = (name) => path.join(here, name);
const word = JSON.parse(readFileSync(file('word.json'), 'utf8'));

const COLORS = {
  '': { ink: '#1f2d3a', due: '#b87514' },
  '-on-dark': { ink: '#ffffff', due: '#e0a040' },
  '-black': { ink: '#000000', due: '#000000' },
  '-white': { ink: '#ffffff', due: '#ffffff' },
};
const mark = (c) => `<path fill="${c.ink}" d="M4 4h56v14H4zM22 22h20v10H22zM22 50h20v10H22z"/><path fill="${c.due}" d="M22 36h20v10H22z"/>`;
const scale = 43 / word.cap;
const wide = Math.ceil(76 + word.width * scale + 2);
const svg = (width, height, content) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width * 4}" height="${height * 4}" role="img" aria-label="Tenura">${content}</svg>`;
const markSvg = (c) => svg(64, 64, mark(c));
const logoSvg = (c) => svg(wide, 64, `${mark(c)}<path fill="${c.ink}" transform="translate(76 53.5) scale(${scale.toFixed(5)})" d="${word.d}"/>`);
// For browser tabs: fewer floors, on whole pixels at 16, and its own background so it shows on light and dark tabs.
const icon = svg(16, 16, '<rect width="16" height="16" rx="3" fill="#1f2d3a"/><path fill="#fff" d="M3 3h10v3H3zM6 10h4v3H6z"/><path fill="#e0a040" d="M6 7h4v2H6z"/>');

for (const [suffix, c] of Object.entries(COLORS)) {
  writeFileSync(file(`tenura-mark${suffix}.svg`), markSvg(c));
  writeFileSync(file(`tenura-logo${suffix}.svg`), logoSvg(c));
}
writeFileSync(file('tenura-icon.svg'), icon);

const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage();
const picture = async (content, width, height, name, scaleFactor = 1) => {
  await page.setViewport({ width, height, deviceScaleFactor: scaleFactor });
  await page.setContent(`<style>body{margin:0}body>svg{display:block;width:${width}px;height:${height}px}</style>${content}`);
  return page.screenshot({ path: file(name), omitBackground: true });
};
const icons = [];
for (const size of [16, 32, 48, 180, 512]) icons.push([size, await picture(icon, size, size, `tenura-icon-${size}.png`)]);
for (const suffix of ['', '-on-dark']) await picture(logoSvg(COLORS[suffix]), wide * 6, 64 * 6, `tenura-logo${suffix}.png`);

// favicon.ico: a short table, then the PNG pictures themselves.
const small = icons.filter(([size]) => size <= 48);
const head = Buffer.alloc(6 + 16 * small.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(small.length, 4);
let at = head.length;
small.forEach(([size, data], i) => {
  const row = 6 + 16 * i;
  head.writeUInt8(size, row); head.writeUInt8(size, row + 1);
  head.writeUInt16LE(1, row + 4); head.writeUInt16LE(32, row + 6);
  head.writeUInt32LE(data.length, row + 8); head.writeUInt32LE(at, row + 12);
  at += data.length;
});
writeFileSync(file('favicon.ico'), Buffer.concat([head, ...small.map(([, data]) => Buffer.from(data))]));

const show = (name, height) => `<img src="${pathToFileURL(file(name)).href}" height="${height}" alt="">`;
const tab = (cls) => `<div class="tab ${cls}">${show('tenura-icon-16.png', 16)}<span>Tenura</span></div>`;
writeFileSync(file('sheet.tmp.html'), `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:48px;width:1300px;background:#fff;font:14px Arial;color:#55636f}
.row{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:24px}.box{height:200px;display:flex;align-items:center;justify-content:center;gap:32px;border:1px solid #e0e0de}
.d{background:#1f2d3a}.k{background:#000}.tab{display:flex;gap:8px;align-items:center;padding:9px 14px;border-radius:8px 8px 0 0;width:170px;background:#f1f2f4;color:#222}.tab.t{background:#2b2b2e;color:#eee}</style>
<div class="row"><div class="box">${show('tenura-logo.svg', 96)}</div><div class="box d">${show('tenura-logo-on-dark.svg', 96)}</div></div>
<div class="row"><div class="box">${show('tenura-logo-black.svg', 72)}</div><div class="box k">${show('tenura-logo-white.svg', 72)}</div></div>
<div class="row"><div class="box">${[180, 48, 32, 16].map((s) => show(`tenura-icon-${s}.png`, Math.min(s, 120))).join('')}</div><div class="box">${tab('')}${tab('t')}</div></div>
<div class="row"><div class="box">${[40, 28, 20, 16].map((h) => show('tenura-logo.svg', h)).join('')}</div><div class="box">${show('favicon.ico', 32)}${show('tenura-mark.svg', 96)}</div></div>`);
await page.setViewport({ width: 1300, height: 800, deviceScaleFactor: 1.5 });
await page.goto(pathToFileURL(file('sheet.tmp.html')).href);
await page.screenshot({ path: file('tenura-sheet.png'), fullPage: true });
await browser.close();
(await import('node:fs')).rmSync(file('sheet.tmp.html'));
