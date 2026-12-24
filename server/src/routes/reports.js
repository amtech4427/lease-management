import { companyCodeIds, companyCodeList } from '../auth/companies.js';
import { forbidden } from '../errors.js';
import { loadLabels } from '../masterdata/labels.js';
import { fieldsOf, sourcesOf } from '../reports/access.js';
import { reportFile } from '../reports/file.js';
import { fieldValues, runReport } from '../reports/run.js';
import { FUNCTIONS, GRAINS, PERIODS, SOURCES } from '../reports/sources.js';
import { createReport, getReport, removeReport, updateReport } from '../services/report.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SCREEN_ROWS = 500;
const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id } };
const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const text = (maxLength) => ({ type: ['string', 'null'], maxLength });
// reports/definition.js checks the layout itself and says in words what is wrong.
const definition = { type: 'object' };

/** Reports: what they can be made of, running them, and the saved ones. The list of saved reports comes from the master data engine. */
export default async function reportRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);
  const mayRead = (request) => { if (!sourcesOf(request.access).length) throw forbidden(); };

  app.get('/api/reports/sources', async (request) => {
    mayRead(request);
    return {
      sources: Object.fromEntries(sourcesOf(request.access).map((name) => {
        const { icon } = SOURCES[name];
        const fields = fieldsOf(SOURCES[name], request.access);
        return [name, { icon, fields: Object.fromEntries(Object.entries(fields).map(([key, { type, values, erp }]) => [key, { type, values, erp }])) }];
      })),
      functions: FUNCTIONS, grains: GRAINS, periods: Object.keys(PERIODS),
    };
  });

  app.get('/api/reports/values', {
    schema: { querystring: body({ source: { type: 'string', maxLength: 40 }, field: { type: 'string', maxLength: 40 }, search: { type: 'string', maxLength: 200 }, keys: { type: 'string', pattern: '^\\d{1,15}(,\\d{1,15}){0,199}$' }, companyCodeIds }, ['source', 'field']) },
  }, (request) => {
    mayRead(request);
    return fieldValues(request.db, request.access, request.query.source, request.query.field, request.query);
  });

  // Running sends a layout, saved or not, so filters can be changed without changing the report.
  app.post('/api/reports/run', { schema: { body: body({ definition, companyCodeIds: companyCodeList }, ['definition']) } }, (request) => {
    mayRead(request);
    return runReport(request.db, request.access, request.body.definition, { companyCodeIds: request.body.companyCodeIds, limit: SCREEN_ROWS });
  });
  app.post('/api/reports/file', { schema: { body: body({ name: { type: 'string', maxLength: 120 }, definition, companyCodeIds: companyCodeList }, ['name', 'definition']) } }, async (request, reply) => {
    mayRead(request);
    const result = await runReport(request.db, request.access, request.body.definition, { companyCodeIds: request.body.companyCodeIds });
    return reply.type(XLSX).header('content-disposition', 'attachment; filename="report.xlsx"').send(await reportFile(labels, request.body.name, result));
  });

  const saved = { name: text(120), description: text(500), isShared: { type: 'boolean' }, definition };
  app.post('/api/reports', { schema: { body: body(saved, ['name', 'definition']) } }, async (request, reply) => {
    reply.code(201);
    return createReport(request.db, request.access, request.body);
  });
  app.get('/api/reports/:id', { schema: { params } }, (request) => getReport(request.db, request.access, request.params.id));
  app.patch('/api/reports/:id', { schema: { params, body: body({ ...saved, version: { type: 'integer' } }, ['name', 'definition', 'version']) } }, (request) =>
    updateReport(request.db, request.access, request.params.id, request.body));
  app.delete('/api/reports/:id', { schema: { params } }, async (request) => {
    await removeReport(request.db, request.access, request.params.id);
    return { ok: true };
  });
}
