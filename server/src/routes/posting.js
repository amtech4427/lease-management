import { loadLabels } from '../masterdata/labels.js';
import { createToken, removeToken } from '../services/apiClient.js';
import { getErp, saveErp } from '../services/erpSetting.js';
import { answerAll, cancelExport, createExport, exportFile, getExport, previewExport } from '../services/export.js';
import { billingStatement } from '../services/letter.js';
import { printQuery, sendPrinted } from '../services/printed.js';
import { getJournal, getRun, postRun, previewRun, reverseJournal, reverseRun } from '../services/posting.js';

const FILES = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id } };
const text = (maxLength) => ({ type: ['string', 'null'], maxLength });
const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });

/** Posting runs, journals, exports to the ERP and the tokens of programs. */
export default async function postingRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);

  const run = { companyCodeId: id, billedFrom: text(10), billedTo: text(10), postingDate: text(10) };
  const expected = body({ entryCount: { type: 'integer' }, totalAmount: { type: 'string', pattern: '^\\d{1,15}(\\.\\d{1,4})?$' }, fingerprint: { type: 'string', maxLength: 64 } }, ['entryCount', 'totalAmount', 'fingerprint']);
  app.post('/api/posting-runs/preview', { schema: { body: body(run, ['companyCodeId']) } }, (request) => previewRun(request.db, request.access, request.body));
  app.post('/api/posting-runs', { schema: { body: body({ ...run, expected }, ['companyCodeId', 'expected']) } }, async (request, reply) => {
    reply.code(201);
    return postRun(request.db, request.access, request.body);
  });
  app.get('/api/posting-runs/:id', { schema: { params } }, (request) => getRun(request.db, request.access, request.params.id));
  app.get('/api/journals/:id', { schema: { params } }, (request) => getJournal(request.db, request.access, request.params.id));
  const reversal = { schema: { params, body: body({ postingDate: text(10), reason: text(1000) }) } };
  app.post('/api/posting-runs/:id/reverse', reversal, (request) => reverseRun(request.db, request.access, request.params.id, request.body));
  app.post('/api/journals/:id/reverse', reversal, (request) => reverseJournal(request.db, request.access, request.params.id, request.body));
  app.get('/api/journals/:id/statement', { schema: { params, querystring: { type: 'object', properties: printQuery } } }, async (request, reply) =>
    sendPrinted(request, reply, labels, await billingStatement(request.db, request.access, labels, request.params.id)));

  const wanted = body({ companyCodeId: id, postedUpTo: text(10) }, ['companyCodeId']);
  app.post('/api/exports/preview', { schema: { body: wanted } }, (request) => previewExport(request.db, request.access, request.body));
  app.post('/api/exports', { schema: { body: wanted } }, async (request, reply) => {
    reply.code(201);
    return createExport(request.db, request.access, request.body);
  });
  app.get('/api/exports/:id', { schema: { params } }, (request) => getExport(request.db, request.access, request.params.id));
  app.get('/api/exports/:id/file', { schema: { params, querystring: body({ format: { type: 'string', enum: Object.keys(FILES), default: 'csv' } }) } }, async (request, reply) => {
    const { format } = request.query;
    const { code, file } = await exportFile(request.db, request.access, labels, request.params.id, format);
    return reply.type(FILES[format]).header('content-disposition', `attachment; filename="${code}.${format}"`).send(file);
  });
  app.post('/api/exports/:id/answer', { schema: { params, body: body({ accepted: { type: 'boolean' }, message: text(1000) }, ['accepted']) } }, (request) =>
    answerAll(request.db, request.access, request.params.id, request.body));
  app.post('/api/exports/:id/cancel', { schema: { params } }, (request) => cancelExport(request.db, request.access, request.params.id));

  app.get('/api/erp', (request) => getErp(request.db, request.access));
  app.patch('/api/erp', { schema: { body: body({ version: { type: 'integer' }, erpEnabled: { type: 'boolean' }, erpFrom: text(10) }, ['version']) } }, (request) => saveErp(request.db, request.access, request.body));

  app.post('/api/api-clients/:id/token', { schema: { params } }, (request) => createToken(request.db, request.access, request.params.id, request.client.code));
  app.delete('/api/api-clients/:id/token', { schema: { params } }, async (request, reply) => {
    await removeToken(request.db, request.access, request.params.id);
    return reply.code(204).send();
  });
}
