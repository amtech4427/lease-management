import { createRole, getRole, objectValues, previewRole, removeRole, roleParts, updateRole } from '../services/role.js';

const id = { type: 'integer', minimum: 1 };
const params = { type: 'object', properties: { id } };
const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const text = (maxLength) => ({ type: ['string', 'null'], maxLength });
const ids = { type: 'string', pattern: '^\\d{1,15}(,\\d{1,15}){0,1999}$' };
// "*" for all entries of an object, or the chosen ones.
const objects = { type: 'object', additionalProperties: { anyOf: [{ type: 'string', enum: ['*'] }, { type: 'array', maxItems: 5000, items: id }] } };
const permissions = { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 60 } };

/** Designing roles. The list and the history of roles come from the master data engine. */
export default async function roleRoutes(app) {
  app.get('/api/roles/parts', (request) => roleParts(request.access));
  app.get('/api/roles/values/:object', { schema: { querystring: body({ search: { type: 'string', maxLength: 200 }, companyCodes: ids, buildings: ids }) } }, (request) =>
    objectValues(request.db, request.access, request.params.object, request.query));
  app.post('/api/roles/check', { schema: { body: body({ id: { type: ['integer', 'null'], minimum: 1 }, permissions, objects }) } }, (request) => previewRole(request.db, request.access, request.body));

  const saved = { code: text(60), name: text(200), description: text(1000), permissions, objects, acceptWarnings: { type: 'boolean' } };
  app.post('/api/roles', { schema: { body: body(saved) } }, async (request, reply) => {
    reply.code(201);
    return createRole(request.db, request.access, request.body);
  });
  app.get('/api/roles/:id', { schema: { params } }, (request) => getRole(request.db, request.access, request.params.id));
  app.patch('/api/roles/:id', { schema: { params, body: body({ ...saved, version: { type: 'integer' } }, ['version']) } }, (request) => updateRole(request.db, request.access, request.params.id, request.body));
  app.delete('/api/roles/:id', { schema: { params } }, async (request) => {
    await removeRole(request.db, request.access, request.params.id);
    return { ok: true };
  });
}
