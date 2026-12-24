import { answerExport, createForErp, exportForErp, listForErp as listExports } from '../../services/export.js';
import { listForErp, saveFromErp } from '../../services/erpData.js';
import { openApi } from './openapi.js';

const id = { type: 'integer', minimum: 1 };
const paging = { top: { type: 'integer', minimum: 1, maximum: 500, default: 100 }, skip: { type: 'integer', minimum: 0, default: 0 } };
const code = { type: 'string', maxLength: 20 };
const date = { type: ['string', 'null'], maxLength: 10 };
const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const params = object({ id, resource: { type: 'string', maxLength: 40 } });

/**
 * The interface for ERPs. A program signs in with a token (`Authorization: Bearer …`), see services/apiClient.js.
 * Every call can be repeated safely. What programs rely on here must not change; add a v2 instead.
 */
export default async function erpRoutes(app) {
  app.get('/api/v1/openapi.json', { config: { public: true } }, async () => openApi());

  app.get('/api/v1/master-data/:resource', { schema: { params, querystring: object({ ...paging, changedSince: { type: 'string', maxLength: 40 } }) } }, (request) =>
    listForErp(request.db, request.access, request.params.resource, request.query));
  app.put('/api/v1/master-data/:resource', { schema: { params, body: object({ items: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object' } } }, ['items']) } }, (request) =>
    saveFromErp(request.db, request.access, request.params.resource, request.body.items));

  const status = { type: 'string', enum: ['sent', 'accepted', 'rejected', 'cancelled'] };
  app.get('/api/v1/exports', { schema: { querystring: object({ ...paging, companyCode: code, status }) } }, (request) => listExports(request.db, request.access, request.query));
  app.post('/api/v1/exports', { schema: { body: object({ companyCode: code, postedUpTo: date }, ['companyCode']) } }, async (request, reply) => {
    reply.code(201);
    return createForErp(request.db, request.access, request.body);
  });
  app.get('/api/v1/exports/:id', { schema: { params } }, (request) => exportForErp(request.db, request.access, request.params.id));

  const answer = object({ journal: code, accepted: { type: 'boolean' }, documentNo: { type: ['string', 'null'], maxLength: 60 }, message: { type: ['string', 'null'], maxLength: 1000 } }, ['journal', 'accepted']);
  app.post('/api/v1/exports/:id/answers', { schema: { params, body: object({ answers: { type: 'array', minItems: 1, maxItems: 5000, items: answer } }, ['answers']) } }, async (request) => {
    await answerExport(request.db, request.access, request.params.id, request.body.answers);
    return exportForErp(request.db, request.access, request.params.id);
  });
}
