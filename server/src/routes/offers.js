import { loadLabels } from '../masterdata/labels.js';
import { offerLetter } from '../services/letter.js';
import { printQuery, sendPrinted } from '../services/printed.js';
import { listApprovals } from '../services/approval.js';
import { convertOffer } from '../services/contract.js';
import { acceptOffer, changeOfferPlan, createOffer, decideOffer, getOffer, termChoices, previewOffer, reviseOffer, submitOffer, updateOffer, withdrawOffer } from '../services/offer.js';
import { addOfferDocument, readOfferDocument, removeOfferDocument } from '../services/offerDocument.js';
import { MAX_FILE, sendFile, uploadQuery } from './files.js';
import { terms, value } from './terms.js';
import { decision, planRoutes } from './workflows.js';

const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id, documentId: id } };
const version = { type: 'integer' };
const offer = { type: 'object', additionalProperties: value, required: ['terms'], properties: { terms } };
const step = { type: 'object', additionalProperties: false, required: ['version'], properties: { version } };
const revision = { type: 'object', additionalProperties: false, properties: { revision: id } };
const date = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])-\\d{2}$', format: 'date' };

export default async function offerRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);

  app.get(
    '/api/offers/choices',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: { companyCodeId: id, partnerId: id, on: date } } } },
    (request) => termChoices(request.db, request.access, request.query),
  );
  app.post(
    '/api/offers/preview',
    { schema: { body: { type: 'object', additionalProperties: false, required: ['companyCodeId', 'terms'], properties: { offerId: id, companyCodeId: id, contractTypeId: { ...id, type: ['integer', 'null'] }, terms } } } },
    (request) => previewOffer(request.db, request.access, request.body),
  );
  app.post('/api/offers', { schema: { body: offer } }, async (request, reply) => {
    reply.code(201);
    return createOffer(request.db, request.access, request.body);
  });
  app.get('/api/offers/:id', { schema: { params, querystring: revision } }, (request) =>
    getOffer(request.db, request.access, request.params.id, request.query.revision));
  app.patch('/api/offers/:id', { schema: { params, body: { ...offer, required: ['version', 'terms'], properties: { terms, version } } } }, (request) =>
    updateOffer(request.db, request.access, request.params.id, request.body));
  for (const [action, run] of Object.entries({ submit: submitOffer, revise: reviseOffer, withdraw: withdrawOffer, accept: acceptOffer, convert: convertOffer }))
    app.post(`/api/offers/:id/${action}`, { schema: { params, body: step } }, (request) => run(request.db, request.access, request.params.id, request.body));

  planRoutes(app, '/api/offers/:id/approval-plan', (request, input) => changeOfferPlan(request.db, request.access, request.params.id, input));
  for (const action of ['approve', 'return', 'reject'])
    app.post(`/api/offers/:id/${action}`, { schema: { params, body: decision } }, (request) => decideOffer(request.db, request.access, request.params.id, action, request.body));
  app.get('/api/approvals', { schema: { querystring: { type: 'object', additionalProperties: false } } }, (request) => listApprovals(request.db, request.access));

  app.post('/api/offers/:id/documents', { bodyLimit: MAX_FILE, schema: { params, querystring: uploadQuery } }, async (request, reply) => {
    reply.code(201);
    return addOfferDocument(request.db, request.access, request.files, request.params.id, request.query, request.body);
  });
  app.delete('/api/offers/:id/documents/:documentId', { schema: { params } }, (request) =>
    removeOfferDocument(request.db, request.access, request.files, request.params.id, request.params.documentId));
  app.get('/api/offers/:id/documents/:documentId', { schema: { params } }, async (request, reply) =>
    sendFile(reply, await readOfferDocument(request.db, request.access, request.files, request.params.id, request.params.documentId)));

  app.get('/api/offers/:id/letter', { schema: { params, querystring: { ...revision, properties: { ...revision.properties, ...printQuery } } } }, async (request, reply) =>
    sendPrinted(request, reply, labels, await offerLetter(request.db, request.access, labels, request.params.id, request.query.revision)));
}
