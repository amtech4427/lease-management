import { loadLabels } from '../masterdata/labels.js';
import { activateContract, addDocument, cancelContract, changeContractPlan, decideContract, getContract, readDocument, removeDocument, submitContract, takeBackContract } from '../services/contract.js';
import { activateChange, cancelChange, changeChangePlan, changeChoices, decideChange, getChange, previewChange, saveChange, startChange, submitChange } from '../services/contractChange.js';
import { changePage, contractPage, schedulePage } from '../services/letter.js';
import { printQuery, sendPrinted } from '../services/printed.js';
import { MAX_FILE, sendFile, uploadQuery } from './files.js';
import { terms } from './terms.js';
import { decision, planRoutes } from './workflows.js';

const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id, documentId: id, versionNo: id } };
const version = { type: 'integer' };
const body = (properties) => ({ type: 'object', additionalProperties: false, required: ['version'], properties: { version, ...properties } });
const text = (maxLength) => ({ type: ['string', 'null'], maxLength });

export default async function contractRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);

  app.get('/api/contracts/:id', { schema: { params } }, (request) => getContract(request.db, request.access, request.params.id));
  app.post('/api/contracts/:id/activate', { schema: { params, body: body({ signedOn: text(10) }) } }, (request) =>
    activateContract(request.db, request.access, request.params.id, request.body));
  app.post('/api/contracts/:id/cancel', { schema: { params, body: body({ comment: text(1000) }) } }, (request) =>
    cancelContract(request.db, request.access, request.params.id, request.body));

  app.post('/api/contracts/:id/submit', { schema: { params, body: body({}) } }, (request) => submitContract(request.db, request.access, request.params.id, request.body));
  app.post('/api/contracts/:id/take-back', { schema: { params, body: body({}) } }, (request) => takeBackContract(request.db, request.access, request.params.id, request.body));
  planRoutes(app, '/api/contracts/:id/approval-plan', (request, input) => changeContractPlan(request.db, request.access, request.params.id, input));
  for (const action of ['approve', 'return'])
    app.post(`/api/contracts/:id/${action}`, { schema: { params, body: decision } }, (request) => decideContract(request.db, request.access, request.params.id, action, request.body));

  const printed = { schema: { params, querystring: { type: 'object', properties: printQuery } } };
  const html = (path, render) => app.get(path, printed, async (request, reply) =>
    sendPrinted(request, reply, labels, await render(request.db, request.access, labels, request.params.id)));
  html('/api/contracts/:id/print', contractPage);
  html('/api/contracts/:id/schedule', schedulePage);

  // A contract has at most one change in preparation, so it needs no number of its own.
  const kind = { type: 'string', enum: ['amendment', 'renewal', 'termination'] };
  app.get('/api/contracts/:id/changes/:versionNo', { schema: { params } }, (request) => getChange(request.db, request.access, request.params.id, request.params.versionNo));
  app.post('/api/contracts/:id/changes', { schema: { params, body: { ...body({ kind, effectiveFrom: text(10), endDate: text(10), reason: text(1000) }), required: ['version', 'kind'] } } }, async (request, reply) => {
    reply.code(201);
    return startChange(request.db, request.access, request.params.id, request.body);
  });
  app.get('/api/contracts/:id/change/choices', { schema: { params } }, (request) => changeChoices(request.db, request.access, request.params.id));
  app.post('/api/contracts/:id/change/preview', { schema: { params, body: { type: 'object', additionalProperties: false, required: ['terms'], properties: { terms } } } }, (request) =>
    previewChange(request.db, request.access, request.params.id, request.body));
  app.patch('/api/contracts/:id/change', { schema: { params, body: { ...body({ terms, reason: text(1000), notes: text(2000) }), required: ['version', 'terms'] } } }, (request) =>
    saveChange(request.db, request.access, request.params.id, request.body));
  app.post('/api/contracts/:id/change/submit', { schema: { params, body: body({}) } }, (request) => submitChange(request.db, request.access, request.params.id, request.body));
  app.post('/api/contracts/:id/change/activate', { schema: { params, body: body({ signedOn: text(10) }) } }, (request) => activateChange(request.db, request.access, request.params.id, request.body));
  app.post('/api/contracts/:id/change/cancel', { schema: { params, body: body({ comment: text(1000) }) } }, (request) => cancelChange(request.db, request.access, request.params.id, request.body));
  planRoutes(app, '/api/contracts/:id/change/approval-plan', (request, input) => changeChangePlan(request.db, request.access, request.params.id, input));
  for (const action of ['approve', 'return', 'reject'])
    app.post(`/api/contracts/:id/change/${action}`, { schema: { params, body: decision } }, (request) =>
      decideChange(request.db, request.access, request.params.id, action, request.body));
  app.get('/api/contracts/:id/changes/:versionNo/print', printed, async (request, reply) =>
    sendPrinted(request, reply, labels, await changePage(request.db, request.access, labels, request.params.id, request.params.versionNo)));

  app.post('/api/contracts/:id/documents', { bodyLimit: MAX_FILE, schema: { params, querystring: uploadQuery } }, async (request, reply) => {
    reply.code(201);
    return addDocument(request.db, request.access, request.files, request.params.id, request.query, request.body);
  });
  app.delete('/api/contracts/:id/documents/:documentId', { schema: { params } }, (request) =>
    removeDocument(request.db, request.access, request.files, request.params.id, request.params.documentId));
  app.get('/api/contracts/:id/documents/:documentId', { schema: { params } }, async (request, reply) =>
    sendFile(reply, await readDocument(request.db, request.access, request.files, request.params.id, request.params.documentId)));
}
