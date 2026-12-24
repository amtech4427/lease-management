import { companyCodeIds } from '../auth/companies.js';
import { loadLabels } from '../masterdata/labels.js';
import { addDocument, listDocuments, readDocument, removeDocument } from '../services/document.js';
import { listActionItems } from '../services/actionItems.js';
import { relatedDocuments } from '../services/related.js';
import { listNotifications, readNotifications } from '../services/notification.js';
import { getHome, getReminders } from '../services/home.js';
import { buildingOccupancy, occupancy, occupancyFile, vacancies } from '../services/occupancy.js';
import { MAX_FILE, sendFile, uploadQuery } from './files.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id, documentId: id, resource: { type: 'string', maxLength: 40 } } };
const query = (properties) => ({ type: 'object', additionalProperties: false, properties });
const on = { type: 'string', maxLength: 10 };

/** The start page, occupancy, and documents of buildings, spaces and permits. */
export default async function siteRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);

  app.get('/api/home', { schema: { querystring: query({}) } }, (request) => getHome(request.db, request.access));
  app.get('/api/action-items', { schema: { querystring: query({ top: { type: 'integer', minimum: 1, maximum: 100 } }) } }, (request) => listActionItems(request.db, request.access, request.query));
  app.get('/api/related/:resource/:id', { schema: { params: { type: 'object', properties: { resource: { type: 'string' }, id: { type: 'integer', minimum: 1 } } } } }, (request) => relatedDocuments(request.db, request.access, request.params.resource, request.params.id));
  app.get('/api/notifications', (request) => listNotifications(request.db, request.access));
  app.post('/api/notifications/read', {
    schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { ids: { type: 'array', maxItems: 100, items: { type: 'integer', minimum: 1 } }, all: { type: 'boolean', enum: [true] } } } },
  }, (request) => readNotifications(request.db, request.access, request.body));
  app.get('/api/reminders', { schema: { querystring: query({}) } }, (request) => getReminders(request.db, request.access));

  app.get('/api/occupancy', { schema: { querystring: query({ on, companyCodeIds }) } }, (request) => occupancy(request.db, request.access, request.query));
  app.get('/api/occupancy/:id', { schema: { params, querystring: query({ on }) } }, (request) => buildingOccupancy(request.db, request.access, request.params.id, request.query));
  app.get('/api/vacancy', { schema: { querystring: query({ on, companyCodeIds }) } }, (request) => vacancies(request.db, request.access, request.query));
  app.get('/api/occupancy/file', { schema: { querystring: query({ on, companyCodeIds, vacantOnly: { type: 'boolean', default: false } }) } }, async (request, reply) => {
    const { day, file } = await occupancyFile(request.db, request.access, labels, request.query);
    return reply.type(XLSX).header('content-disposition', `attachment; filename="${request.query.vacantOnly ? 'vacant-spaces' : 'occupancy'}-${day}.xlsx"`).send(file);
  });

  app.get('/api/documents/:resource/:id', { schema: { params } }, (request) => listDocuments(request.db, request.access, request.params.resource, request.params.id));
  app.post('/api/documents/:resource/:id', { bodyLimit: MAX_FILE, schema: { params, querystring: uploadQuery } }, async (request, reply) => {
    reply.code(201);
    return addDocument(request.db, request.access, request.files, request.params.resource, request.params.id, request.query, request.body);
  });
  app.delete('/api/documents/:resource/:id/:documentId', { schema: { params } }, (request) =>
    removeDocument(request.db, request.access, request.files, request.params.resource, request.params.id, request.params.documentId));
  app.get('/api/documents/:resource/:id/:documentId', { schema: { params } }, async (request, reply) =>
    sendFile(reply, await readDocument(request.db, request.access, request.files, request.params.resource, request.params.id, request.params.documentId)));
}
