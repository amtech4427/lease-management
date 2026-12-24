/** Shape of lease terms in a request. The rules for each field live in services/offerTerms.js. */
export const value = { type: ['string', 'number', 'boolean', 'null'] };
const row = { type: 'object', additionalProperties: value };
export const terms = { type: 'object', additionalProperties: value, properties: { spaces: { type: 'array', items: row }, conditions: { type: 'array', items: row } } };
