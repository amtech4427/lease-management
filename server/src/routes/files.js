/** Largest document that can be uploaded. */
export const MAX_FILE = 20 * 1024 * 1024;

export const uploadQuery = {
  type: 'object', additionalProperties: false, required: ['type', 'name'],
  properties: { type: { type: 'string', maxLength: 20 }, name: { type: 'string', minLength: 1, maxLength: 300 } },
};

/** Sends an uploaded file to be saved. It is never opened inside the application's own address. */
export function sendFile(reply, { fileName, mediaType, content }) {
  const plainName = fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const fullName = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return reply.type(mediaType).header('content-disposition', `attachment; filename="${plainName}"; filename*=UTF-8''${fullName}`).send(content);
}
