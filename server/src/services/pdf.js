import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pdfmake from 'pdfmake';

/*
 * A PDF of a printed page (services/letter.js). It is made from the page itself, saved or not, so both always say the same.
 * Only the few elements those pages consist of are known; anything else is an error, never left out.
 */

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
pdfmake.setFonts({ Inter: { normal: path.join(FONTS, 'Inter_400Regular.ttf'), bold: path.join(FONTS, 'Inter_700Bold.ttf') } });
// Documents contain no addresses to fetch. The only files are the fonts.
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((file) => path.resolve(file).startsWith(FONTS + path.sep));

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const textOf = (html) => {
  const plain = html.replace(/<br>/g, '\n');
  if (/<(?!\/?strong>)/.test(plain)) throw new Error(`Unknown element in a printed page: ${plain.match(/<[^>]*>/)?.[0]}`);
  return plain.replace(/<\/?strong>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]).trim();
};

const PARTS = [
  ['comment', /^<!--.*?-->/s], ['notice', /^<div class="notice">(.*?)<\/div>/s], ['header', /^<header>(.*?)<\/header>/s], ['h1', /^<h1>(.*?)<\/h1>/s], ['h2', /^<h2>(.*?)<\/h2>/s],
  ['p', /^<p>(.*?)<\/p>/s], ['table', /^<table>(.*?)<\/table>/s], ['signatures', /^<div class="signatures">((?:<div><p>.*?<\/p><div class="line"><\/div><p>.*?<\/p><\/div>)+)<\/div>/s],
];
const cellsOf = (row) => [...row.matchAll(/<(th|td)( class="number")?>(.*?)<\/\1>/gs)].map(([, , number, text]) => ({ text: textOf(text), isNumber: Boolean(number) }));
const rowsOf = (html, tag) => [...(html.match(new RegExp(`<${tag}>(.*?)</${tag}>`, 's'))?.[1] ?? '').matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) => cellsOf(row));

const READ = {
  header(html) {
    const [, name = '', rest = ''] = html.match(/<strong>(.*?)<\/strong>(.*?)<\/div>/s) ?? [];
    return { name: textOf(name), address: textOf(rest) };
  },
  table(html) {
    const [head] = rowsOf(html, 'thead');
    return { head: head.map((c) => c.text), numbers: head.flatMap((c, i) => (c.isNumber ? [i] : [])), rows: rowsOf(html, 'tbody').map((row) => row.map((c) => c.text)), foot: rowsOf(html, 'tfoot')[0]?.map((c) => c.text) ?? null };
  },
  signatures: (html) => ({ names: [...html.matchAll(/<div><p>(.*?)<\/p><div class="line"><\/div><p>(.*?)<\/p><\/div>/gs)].map(([, name, below]) => ({ name: textOf(name), below: textOf(below) })) }),
};

/** The parts of a page in their order. */
export function blocksOf(html) {
  let rest = (html.match(/<main>(.*)<\/main>/s)?.[1] ?? '').trim();
  const blocks = [];
  while (rest) {
    const found = PARTS.map(([type, pattern]) => [type, rest.match(pattern)]).find(([, match]) => match);
    if (!found) throw new Error(`Unknown element in a printed page: ${rest.slice(0, 40)}`);
    const [type, [whole, inner]] = found;
    if (type !== 'comment') blocks.push({ type, ...(READ[type] ? READ[type](inner) : { text: textOf(inner) }) });
    rest = rest.slice(whole.length).trim();
  }
  return blocks;
}

/** The logo for pdfmake. A WebP picture cannot be used, so then only the name of the company shows. */
function picture(logo) {
  if (!logo) return null;
  if (logo.type.startsWith('image/svg')) return { svg: logo.content.toString('utf8'), fit: [90, 34] };
  return ['image/png', 'image/jpeg'].includes(logo.type) ? { image: `data:${logo.type};base64,${logo.content.toString('base64')}`, fit: [90, 34] } : null;
}

const INK = '#1f262d';
const content = (drawn) => (Array.isArray(drawn) ? { stack: drawn } : drawn);
const line = (color, width) => ({ hLineWidth: (i, node) => (i === 0 ? 0 : i === node.table.headerRows ? 0.75 : width), vLineWidth: () => 0, hLineColor: (i, node) => (i === node.table.headerRows ? '#6b747d' : color), paddingTop: () => 4, paddingBottom: () => 4, paddingLeft: () => 5, paddingRight: () => 5 });

/** Room between the margins, and the padding of a column. */
const WIDTH = 505;
const PADDING = 10;
const TEXT_SIZE = 8.5;
/** The size of the text in a table: the usual one, or smaller where long amounts would leave the page. Amounts never wrap, other texts do between words. */
export function tableSize({ head, numbers, rows, foot }) {
  const longest = (text, isNumber) => Math.max(0, ...(isNumber ? [text] : text.split(/\s+/)).map((part) => part.length));
  const letters = head.reduce((sum, title, i) => sum + Math.max(longest(title, false), ...[...rows, ...(foot ? [foot] : [])].map((row) => longest(row[i] ?? '', numbers.includes(i)))), 0);
  // A letter is about 0.6 of its size wide.
  return Math.min(TEXT_SIZE, Math.floor(((WIDTH - PADDING * head.length) / (letters * 0.6)) * 10) / 10);
}

const DRAW = {
  notice: ({ text }) => ({
    table: { widths: ['*'], body: [[{ text, bold: true, color: '#74490a' }]] }, margin: [0, 0, 0, 12],
    layout: { hLineColor: () => '#8a5a10', vLineColor: () => '#8a5a10', hLineWidth: () => 0.75, vLineWidth: () => 0.75, paddingTop: () => 6, paddingBottom: () => 6, paddingLeft: () => 8, paddingRight: () => 8 },
  }),
  header: ({ name, address }, logo) => [
    { columns: [...(logo ? [{ width: 'auto', ...logo }] : []), { width: '*', stack: [{ text: name, bold: true }, { text: address }] }], columnGap: 12 },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 504, y2: 0, lineWidth: 0.75, lineColor: '#b9bec4' }], margin: [0, 10, 0, 4] },
  ],
  h1: ({ text }) => ({ text, fontSize: 16, bold: true, margin: [0, 12, 0, 6], headlineLevel: 1 }),
  h2: ({ text }) => ({ text, fontSize: 11.5, bold: true, margin: [0, 12, 0, 6], headlineLevel: 1 }),
  p: ({ text }) => ({ text, margin: [0, 0, 0, 10] }),
  table: (block) => {
    const { head, numbers, rows, foot } = block;
    const cell = (text, i, more = {}) => ({ text, ...(numbers.includes(i) ? { alignment: 'right', noWrap: true } : {}), ...more });
    // Texts share the room that numbers leave.
    return {
      table: {
        headerRows: 1, dontBreakRows: true, widths: head.map((_, i) => (numbers.includes(i) ? 'auto' : '*')),
        body: [head.map((text, i) => cell(text, i, { bold: true, noWrap: false })), ...rows.map((row) => row.map((text, i) => cell(text, i))), ...(foot ? [foot.map((text, i) => cell(text, i, { bold: true }))] : [])],
      },
      layout: line('#d5d8db', 0.5), fontSize: tableSize(block), margin: [0, 0, 0, 12],
    };
  },
  signatures: ({ names }) => ({
    unbreakable: true, margin: [0, 24, 0, 0], columnGap: 36,
    columns: names.map(({ name, below }) => ({ width: '*', stack: [{ text: name }, { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 230, y2: 0, lineWidth: 0.75, lineColor: INK }], margin: [0, 42, 0, 5] }, { text: below }] })),
  }),
};

/**
 * @param {string} html a page of services/letter.js
 * @param {object} options
 * @param {string} options.title @param {function} options.pageText the text below each page, from its number and the count
 * @param {{ type: string, content: Buffer }} [options.logo]
 */
export function pdfOf(html, { title, logo, pageText }) {
  const blocks = blocksOf(html);
  const image = picture(logo);
  const define = (drawn) => ({
    pageSize: 'A4', pageMargins: [45, 48, 45, 48], info: { title }, defaultStyle: { font: 'Inter', fontSize: 10, lineHeight: 1.25, color: INK },
    content: blocks.map((block, i) => ({ ...content(DRAW[block.type](block, drawn)), ...(i === blocks.length - 1 ? { headlineLevel: undefined } : {}) })),
    footer: (page, count) => ({ text: pageText(page, count), alignment: 'right', fontSize: 8, color: '#55636f', margin: [45, 16, 45, 0] }),
    // A heading is never the last thing on a page, except at the end of the document.
    pageBreakBefore: (node, following) => node.headlineLevel === 1 && (Array.isArray(following) ? following : following.getFollowingNodesOnPage()).length === 0,
  });
  const make = (drawn) => pdfmake.createPdf(define(drawn)).getBuffer();
  // A logo that cannot be drawn must not keep anyone from the document.
  return image ? make(image).catch(() => make(null)) : make(null);
}
