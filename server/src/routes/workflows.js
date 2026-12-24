import { SUBJECT_KINDS } from '../rules/workflow.js';
import { assignStep } from '../services/approval.js';
import {
  activateWorkflow, changeWorkflow, checkWorkflow, copyWorkflow, createWorkflow, deciders, getWorkflow, removeWorkflow, retireWorkflow, tryWorkflow, updateWorkflow,
} from '../services/workflow.js';

const id = { type: 'integer', minimum: 1 };
const orNone = (type) => ({ ...type, type: [type.type, 'null'] });
const params = { type: 'object', properties: { id } };
const version = { type: 'integer' };
const text = (maxLength) => ({ type: ['string', 'null'], maxLength });
const amount = { type: ['string', 'null'], maxLength: 30 };
const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const kind = { type: ['string', 'null'], enum: [...SUBJECT_KINDS, null] };
const key = { type: ['string', 'null'], format: 'uuid' };
const steps = (own) => ({
  type: 'array', maxItems: 50, items: body({ [own]: key, name: text(200), stageNo: { type: 'integer', minimum: 1, maximum: 100 }, roleId: orNone(id), userId: orNone(id), minimumAmount: amount, isMandatory: { type: 'boolean' } }, ['stageNo']),
});

/** What an approver sends. It names the step, or the version of the record when only one can be meant. */
export const decision = { ...body({ version, stepId: id, comment: text(1000) }), anyOf: [{ required: ['version'] }, { required: ['stepId'] }] };

/** The approval of a draft: PUT steps of its own, DELETE for the standard, POST to take over a changed workflow. */
export function planRoutes(app, path, change) {
  app.put(path, { schema: { params, body: body({ version, steps: steps('sourceKey') }, ['version', 'steps']) } }, (request) => change(request, request.body));
  app.delete(path, { schema: { params, querystring: body({ version }, ['version']) } }, (request) => change(request, { version: request.query.version, steps: null }));
  app.post(path, { schema: { params, body: body({ version }, ['version']) } }, (request) => change(request, { version: request.body.version }));
}

/** Designing approval workflows. Their list and history come from the master data engine. */
export default async function workflowRoutes(app) {
  const head = { name: text(200), subjectKind: kind, contractTypeId: orNone(id) };
  const created = (run) => async (request, reply) => {
    reply.code(201);
    return run(request);
  };
  app.get('/api/workflows/people', { schema: { querystring: body({ companyCodeId: id, subjectKind: { type: 'string', enum: SUBJECT_KINDS } }, ['companyCodeId']) } }, (request) => deciders(request.db, request.access, request.query));
  app.post('/api/workflows/try', { schema: { body: body({ companyCodeId: id, workflowId: id, subjectKind: { type: 'string', enum: SUBJECT_KINDS }, contractTypeId: orNone(id), amount: { type: 'string', pattern: '^\\d{1,15}(\\.\\d{1,4})?$' } }, ['companyCodeId', 'subjectKind', 'amount']) } },
    (request) => tryWorkflow(request.db, request.access, request.body));
  app.post('/api/workflows', { schema: { body: body({ companyCodeId: id, ...head }, ['companyCodeId']) } }, created((request) => createWorkflow(request.db, request.access, request.body)));
  app.get('/api/workflows/:id', { schema: { params } }, (request) => getWorkflow(request.db, request.access, request.params.id));
  app.patch('/api/workflows/:id', { schema: { params, body: body({ version, ...head, steps: steps('key') }, ['version', 'steps']) } }, (request) => updateWorkflow(request.db, request.access, request.params.id, request.body));
  app.delete('/api/workflows/:id', { schema: { params } }, async (request) => {
    await removeWorkflow(request.db, request.access, request.params.id);
    return { ok: true };
  });
  app.get('/api/workflows/:id/check', { schema: { params } }, (request) => checkWorkflow(request.db, request.access, request.params.id));
  app.post('/api/workflows/:id/change', { schema: { params } }, created((request) => changeWorkflow(request.db, request.access, request.params.id)));
  app.post('/api/workflows/:id/copy', { schema: { params, body: body({ companyCodeId: id }, ['companyCodeId']) } }, created((request) => copyWorkflow(request.db, request.access, request.params.id, request.body)));
  app.post('/api/workflows/:id/activate', { schema: { params, body: body({ version, acceptWarnings: { type: 'boolean' } }, ['version']) } }, (request) => activateWorkflow(request.db, request.access, request.params.id, request.body));
  app.post('/api/workflows/:id/retire', { schema: { params, body: body({ version }, ['version']) } }, (request) => retireWorkflow(request.db, request.access, request.params.id, request.body));
  app.post('/api/approval-steps/:id/assign', { schema: { params, body: body({ roleId: orNone(id), userId: orNone(id), reason: text(1000) }) } }, (request) => assignStep(request.db, request.access, request.params.id, request.body));
}
