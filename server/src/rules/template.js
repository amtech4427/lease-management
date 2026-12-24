/*
 * Printed documents are written as plain text: "# Heading", "## Smaller heading", a blank line between
 * paragraphs, and merge fields such as {{partner.name}}. No HTML, so a template can never run code.
 */

/** Fields that become text, in every kind of document. */
const COMMON_FIELDS = [
  'company.name', 'company.address', 'company.taxNumber', 'partner.name', 'partner.address', 'partner.contact', 'partner.taxNumber',
  'offer.number', 'lease.type', 'lease.start', 'lease.end', 'lease.term', 'lease.spaces', 'lease.paymentTerm', 'total.rent', 'total.deposit', 'total.firstBilling',
];
const CHANGE_FIELDS = [...COMMON_FIELDS, 'contract.number', 'contract.date', 'contract.notes', 'change.number', 'change.effective', 'change.reason', 'change.previousEnd'];
export const TEXT_FIELDS = {
  amendment: CHANGE_FIELDS,
  renewal: CHANGE_FIELDS,
  termination: CHANGE_FIELDS,
  offer_letter: [...COMMON_FIELDS, 'offer.revision', 'offer.date', 'offer.validUntil', 'offer.notes'],
  billing_statement: [...COMMON_FIELDS, 'contract.number', 'statement.number', 'statement.date', 'statement.due', 'statement.total', 'statement.withholding', 'statement.toPay'],
  contract: [...COMMON_FIELDS, 'contract.number', 'contract.date', 'contract.notes'],
};
/** Every kind of document a template can be for. */
export const DOCUMENTS = Object.keys(TEXT_FIELDS);
/** Fields that become a table and stand on a line of their own. */
export const BLOCK_FIELDS = ['spaces', 'conditions', 'schedule', 'signatures'];

const FIELD = /\{\{\s*([^{}]*?)\s*\}\}/g;

export const unknownFields = (body, documentType) =>
  [...new Set([...body.matchAll(FIELD)].map((m) => m[1]).filter((f) => !TEXT_FIELDS[documentType].includes(f) && !BLOCK_FIELDS.includes(f)))].map((f) => `{{${f}}}`);

/**
 * Splits a template into headings, paragraphs and tables, with text fields filled in.
 * A line whose fields are all empty is left out, so "Attention:" never stands alone.
 */
export function parseTemplate(body, values) {
  const blocks = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', lines: paragraph });
    paragraph = [];
  };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const block = /^\{\{\s*(\w+)\s*\}\}$/.exec(line)?.[1];
    if (!line) flush();
    else if (BLOCK_FIELDS.includes(block)) {
      flush();
      blocks.push({ type: block });
    } else {
      const used = [...line.matchAll(FIELD)].map((m) => values[m[1]] || '');
      if (used.length && used.every((value) => !value)) continue;
      const text = line.replace(FIELD, (_, name) => values[name] || '');
      const heading = /^(#{1,2})\s+(.*)$/.exec(text);
      if (heading) {
        flush();
        blocks.push({ type: heading[1] === '#' ? 'title' : 'heading', text: heading[2] });
      } else paragraph.push(...text.split('\n'));
    }
  }
  flush();
  return blocks;
}
