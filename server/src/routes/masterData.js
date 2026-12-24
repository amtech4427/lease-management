import { companyCodeIds as chosenCompanies } from '../auth/companies.js';
import {
  createRecord, describe, getChanges, getRecord, listOptions, listRecords, removeRecord, updateRecord,
} from '../masterdata/engine.js';
import { exportExcel, importExcel } from '../masterdata/excel.js';
import { loadLabels } from '../masterdata/labels.js';
import { extendRecords, getExtensions, withdrawRecord } from '../services/extension.js';
import { hasErp } from '../services/erpSetting.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const resource = { type: 'string', maxLength: 40 };
const params = { type: 'object', properties: { resource, id: { type: 'integer', minimum: 1 } } };
// Field rules live in masterdata/resources.js. Here only the shape is checked.
const body = { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } };
const filters = { type: 'object', additionalProperties: { type: 'string', maxLength: 200 } };
const listQuery = {
  ...filters,
  properties: {
    sort: { type: 'string', maxLength: 40 },
    descending: { type: 'boolean', default: false },
    companyCodeIds: chosenCompanies,
    top: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    skip: { type: 'integer', minimum: 0, default: 0 },
  },
};

export default async function masterDataRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);
  app.addContentTypeParser(XLSX, { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 }, (_request, payload, done) => done(null, payload));

  app.get('/api/resources', async (request) => ({ resources: describe(request.access, { erp: await hasErp(request.db), shared: Boolean(request.client.code) }) }));

  app.get('/api/data/:resource', { schema: { params, querystring: listQuery } }, (request) =>
    listRecords(request.db, request.access, request.params.resource, request.query));

  app.post('/api/data/:resource', { schema: { params, body } }, async (request, reply) => {
    reply.code(201);
    return createRecord(request.db, request.access, request.params.resource, request.body);
  });

  app.get('/api/data/:resource/:id', { schema: { params } }, (request) =>
    getRecord(request.db, request.access, request.params.resource, request.params.id));

  app.patch('/api/data/:resource/:id', { schema: { params, body } }, (request) =>
    updateRecord(request.db, request.access, request.params.resource, request.params.id, request.body));

  app.delete('/api/data/:resource/:id', { schema: { params } }, async (request) => {
    await removeRecord(request.db, request.access, request.params.resource, request.params.id);
    return { ok: true };
  });

  app.get('/api/data/:resource/:id/changes', { schema: { params } }, async (request) => ({
    items: await getChanges(request.db, request.access, request.params.resource, request.params.id),
  }));

  // Which company codes may use a record of the client.
  const id = { type: 'integer', minimum: 1 };
  const companyCodeIds = { type: 'array', minItems: 1, maxItems: 500, items: id };
  app.get('/api/data/:resource/:id/extensions', { schema: { params } }, (request) => getExtensions(request.db, request.access, request.params.resource, request.params.id));
  app.post('/api/data/:resource/:id/extensions', { schema: { params, body: { type: 'object', additionalProperties: false, required: ['companyCodeIds'], properties: { companyCodeIds } } } }, (request) =>
    extendRecords(request.db, request.access, request.params.resource, { ids: [request.params.id], ...request.body }));
  app.post('/api/data/:resource/extensions', {
    schema: { params, body: { type: 'object', additionalProperties: false, required: ['companyCodeIds'], properties: { companyCodeIds, ids: { type: 'array', maxItems: 2000, items: id }, chartOfAccountsId: id } } },
  }, (request) => extendRecords(request.db, request.access, request.params.resource, request.body));
  app.delete('/api/data/:resource/:id/extensions/:companyCodeId', { schema: { params: { type: 'object', properties: { resource, id, companyCodeId: id } } } }, async (request) => {
    await withdrawRecord(request.db, request.access, request.params.resource, request.params.id, request.params.companyCodeId);
    return { ok: true };
  });

  app.get('/api/options/:resource/:field', { schema: { querystring: { ...filters, properties: { companyCodeIds: chosenCompanies } } } }, (request) =>
    listOptions(request.db, request.access, request.params.resource, request.params.field, request.query));

  const { top, skip, ...exportQuery } = listQuery.properties;
  app.get(
    '/api/files/:resource',
    { schema: { params, querystring: { ...filters, properties: { ...exportQuery, template: { type: 'boolean', default: false } } } } },
    async (request, reply) => {
      const { template, ...query } = request.query;
      const name = request.params.resource;
      const file = await exportExcel(request.db, request.access, labels, name, query, { template });
      return reply.type(XLSX).header('content-disposition', `attachment; filename="${name}${template ? '-template' : ''}.xlsx"`).send(file);
    },
  );

  app.post(
    '/api/files/:resource',
    { schema: { params, querystring: { type: 'object', properties: { check: { type: 'boolean', default: true } } } } },
    (request) => importExcel(request.db, request.access, labels, request.params.resource, request.body, { dryRun: request.query.check }),
  );
}
