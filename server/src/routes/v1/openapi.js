import { RESOURCES } from '../../masterdata/resources.js';
import { ERP_RESOURCES, erpName, WRITABLE } from '../../services/erpData.js';

/* Describes the interface for ERPs in the OpenAPI format. Master data comes from the same definitions the interface uses. */

const TYPES = { int: 'integer', bool: 'boolean' };
const nullable = (type) => ({ type: [type, 'null'] });

function record(def) {
  const properties = {};
  for (const [name, field] of Object.entries(def.fields)) {
    if (field.onlyNew) continue;
    properties[erpName(name, field)] = {
      ...(field.required || def.key.includes(name) ? { type: TYPES[field.type] ?? 'string' } : nullable(TYPES[field.type] ?? 'string')),
      ...(field.values ? { enum: field.values } : {}), ...(field.max && !TYPES[field.type] ? { maxLength: field.max } : {}), ...(field.type === 'date' ? { format: 'date' } : {}),
      ...(field.type === 'ref' && !field.textKey ? { description: `Code of an entry in ${field.to}.` } : {}),
    };
  }
  if (def.extension) properties.companyCodes = {
    type: 'array', items: { type: 'string' },
    description: 'Company codes this record is extended to. Sent codes are added and none is taken away. Without them, a new record is extended as set for this access.',
  };
  properties.updatedAt = { type: 'string', format: 'date-time', readOnly: true, description: 'When the record was last changed. Only read; ignored when it is sent.' };
  return { type: 'object', properties, required: def.key.map((name) => erpName(name, def.fields[name])) };
}

const text = { type: 'string' };
const amount = { type: 'string', description: 'A decimal number as text, with as many decimals as the currency has.', examples: ['112000.00'] };
const day = { type: 'string', format: 'date' };
const array = (items) => ({ type: 'array', items });
const object = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) });
const link = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema) => ({ 'application/json': { schema } });
const reply = (description, schema) => ({ 200: { description, content: json(schema) }, default: { $ref: '#/components/responses/Error' } });
const query = (name, schema, description) => ({ name, in: 'query', schema, description });
const PAGING = [query('top', { type: 'integer', maximum: 500, default: 100 }, 'How many entries to return.'), query('skip', { type: 'integer', default: 0 }, 'How many entries to pass over.')];
const ID = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };

const journal = object({
  journal: text, companyCode: text, documentDate: day, postingDate: day, currency: text, total: amount, contract: text, customer: text, customerName: text,
  reverses: { ...nullable('string'), description: 'The journal this one reverses.' }, reversesDocumentNo: nullable('string'),
  lines: array(object({
    line: { type: 'integer' }, kind: { type: 'string', enum: ['receivable', 'condition', 'output_tax'] }, account: text, debit: amount, credit: amount, text,
    dueDate: { ...nullable('string'), format: 'date' }, taxCode: nullable('string'), taxBase: nullable('string'), costCenter: nullable('string'), profitCenter: nullable('string'),
    withholdingTaxCode: nullable('string'), withholding: { ...nullable('string'), description: 'Tax the tenant is expected to hold back. It is not posted here; record it when the tenant pays.' },
  })),
  status: { type: 'string', enum: ['sent', 'accepted', 'rejected', 'not_needed', 'moved'], description: 'moved: sent again in a later export.' }, documentNo: nullable('string'), message: nullable('string'),
});
const outline = { id: { type: 'integer' }, code: text, companyCode: text, status: { type: 'string', enum: ['sent', 'accepted', 'rejected', 'cancelled'] }, currency: text, journalCount: { type: 'integer' }, total: amount, createdAt: { type: 'string', format: 'date-time' } };

export function openApi() {
  const paths = {};
  for (const name of ERP_RESOURCES) {
    paths[`/api/v1/master-data/${name}`] = {
      get: {
        tags: ['Master data'], summary: `Read ${name}`, parameters: [...PAGING, query('changedSince', { type: 'string', format: 'date-time' }, 'Only records changed at or after this time.')],
        responses: reply('Records and how many there are in all.', object({ items: array(link(name)), total: { type: 'integer' } })),
      },
      ...(WRITABLE.includes(name) ? {
        put: {
          tags: ['Master data'], summary: `Add or change ${name}`,
          description: 'Records are found by their codes. Fields left out stay as they are. Each record is saved on its own; check every result.',
          requestBody: { required: true, content: json(object({ items: { ...array(link(name)), maxItems: 500 } }, ['items'])) },
          responses: reply('One result for each record, in the same order.', object({ results: array(link('Result')) })),
        },
      } : {}),
    };
  }
  const batch = link('Export');
  return {
    openapi: '3.1.0',
    info: { title: 'Lease management: interface for ERPs', version: '1.0.0', description: 'Keep master data up to date, collect journals, and report what the ERP did with them. Every call can be repeated safely.' },
    security: [{ token: [] }],
    paths: {
      ...paths,
      '/api/v1/exports': {
        get: { tags: ['Journals'], summary: 'List exports, oldest first', parameters: [...PAGING, query('companyCode', text), query('status', outline.status, 'Use "sent" for exports that wait for an answer.')], responses: reply('Exports without their journals.', object({ items: array(object(outline)) })) },
        post: {
          tags: ['Journals'], summary: 'Export every journal the ERP does not have yet',
          description: 'Answers 409 with the code nothing_to_export when there is none. If an answer got lost, look for the export in the list with the status "sent".',
          requestBody: { required: true, content: json(object({ companyCode: text, postedUpTo: { ...nullable('string'), format: 'date' } }, ['companyCode'])) },
          responses: { 201: { description: 'The new export.', content: json(batch) }, default: { $ref: '#/components/responses/Error' } },
        },
      },
      '/api/v1/exports/{id}': { get: { tags: ['Journals'], summary: 'Read an export with its journals', parameters: [ID], responses: reply('The export.', batch) } },
      '/api/v1/exports/{id}/answers': {
        post: {
          tags: ['Journals'], summary: 'Report which journals the ERP accepted or rejected', parameters: [ID],
          description: 'All answers of a call are saved, or none. A rejected journal needs a message, and goes into the next export unless it is reversed first. The reversal of a journal follows once that journal has an answer.',
          requestBody: { required: true, content: json(object({ answers: { ...array(object({ journal: { ...text, maxLength: 20 }, accepted: { type: 'boolean' }, documentNo: { ...nullable('string'), maxLength: 60 }, message: { ...nullable('string'), maxLength: 1000 } }, ['journal', 'accepted'])), maxItems: 5000 } }, ['answers'])) },
          responses: reply('The export as it is now.', batch),
        },
      },
    },
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer', description: 'Made under Configuration → ERP access → Access tokens.' } },
      responses: { Error: { description: 'What went wrong.', content: json(object({ code: text, message: text, fields: { type: 'object', additionalProperties: text } })) } },
      schemas: {
        ...Object.fromEntries(ERP_RESOURCES.map((name) => [name, record(RESOURCES[name])])),
        Result: object({ result: { type: 'string', enum: ['created', 'changed', 'unchanged', 'error'] }, code: text, message: text, fields: { type: 'object', additionalProperties: text } }, ['result']),
        Export: object({ ...outline, journals: array(journal) }),
      },
    },
  };
}
