import { pdfOf } from './pdf.js';

/* Sends a printed page (services/letter.js) as a page to print, or as a PDF file with the same content. */

export const printQuery = { format: { type: 'string', enum: ['pdf'] } };

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** A file name that Windows, macOS and Linux accept. */
export const fileNameOf = (name) => `${name.replace(/[\p{Cc}<>:"/\\|?*]+/gu, ' ').replace(/\s+/g, ' ').slice(0, 146).replace(/[. ]+$/, '')}.pdf`;

/** The title and the bar are added when a page is sent, so pages saved before get them too. */
function dress(html, labels, name) {
  const button = (id, text) => `<button type="button" id="${id}">${esc(text)}</button>`;
  const bar = `<div class="toolbar" data-name="${esc(fileNameOf(name))}" data-failed="${esc(labels.get('letter_saveFailed'))}">${button('save', labels.get('letter_savePdf'))}${button('print', labels.get('letter_print'))}<span role="status"></span></div>`;
  return html.replace(/<title>.*?<\/title>/s, () => `<title>${esc(fileNameOf(name).slice(0, -4))}</title>`).replace(/<div class="toolbar">.*?<\/div>/s, () => bar);
}

/** @param {{ html: string, name: string }} page */
export async function sendPrinted(request, reply, labels, { html, name }) {
  if (request.query.format !== 'pdf') return reply.type('text/html; charset=utf-8').send(dress(html, labels, name));
  const fileName = fileNameOf(name);
  const pageText = (page, count) => labels.get('letter_pageOf').replace('{0}', page).replace('{1}', count);
  const file = await pdfOf(html, { title: fileName.slice(0, -4), logo: await request.server.logoOf(request), pageText });
  return reply.type('application/pdf').header('cache-control', 'no-store')
    .header('content-disposition', `attachment; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`).send(file);
}
