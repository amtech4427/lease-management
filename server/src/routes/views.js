import { createView, listViews, removeView, updateView } from '../services/savedView.js';

const name = { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' };
const settings = {
  type: 'object',
  additionalProperties: false,
  required: ['filters'],
  properties: {
    filters: { type: 'object', maxProperties: 20, additionalProperties: { type: 'string', maxLength: 200 } },
    sort: { type: 'string', maxLength: 40 },
    descending: { type: 'boolean' },
  },
};
const resource = { type: 'string', maxLength: 40 };
const params = { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } };

/** Filters and sorting each user saves for their own lists. */
export default async function viewRoutes(app) {
  app.get(
    '/api/views',
    { schema: { querystring: { type: 'object', required: ['resource'], properties: { resource } } } },
    async (request) => ({ items: await listViews(request.db, request.access.user.id, request.query.resource) }),
  );
  app.post(
    '/api/views',
    {
      schema: {
        body: {
          type: 'object', additionalProperties: false, required: ['resource', 'name', 'settings'],
          properties: { resource, name, settings, isDefault: { type: 'boolean' } },
        },
      },
    },
    async (request, reply) => {
      reply.code(201);
      return createView(request.db, request.access.user.id, request.body);
    },
  );
  app.patch(
    '/api/views/:id',
    { schema: { params, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { name, settings, isDefault: { type: 'boolean' } } } } },
    (request) => updateView(request.db, request.access.user.id, request.params.id, request.body),
  );
  app.delete('/api/views/:id', { schema: { params } }, async (request) => {
    await removeView(request.db, request.access.user.id, request.params.id);
    return { ok: true };
  });
}
