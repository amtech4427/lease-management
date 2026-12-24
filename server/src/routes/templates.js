import { loadLabels } from '../masterdata/labels.js';
import { previewTemplate, templateFields } from '../services/template.js';

const body = {
  type: 'object', additionalProperties: false, required: ['documentType', 'body'],
  properties: { documentType: { type: 'string', maxLength: 20 }, body: { type: 'string', maxLength: 20_000 } },
};

/** For the template editor. The templates themselves are master data (`document-templates`). */
export default async function templateRoutes(app, { config }) {
  const labels = loadLabels(config.uiDir);
  app.get('/api/templates/fields', (request) => templateFields(request.access));
  app.post('/api/templates/preview', { schema: { body } }, (request) => previewTemplate(request.db, request.access, labels, request.body));
}
