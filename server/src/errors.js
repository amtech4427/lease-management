/** An expected failure with a message meant for the person using the app. */
export class AppError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code stable identifier for programs
   * @param {string} message plain-language message
   * @param {Record<string, string>} [fields] messages per input field
   */
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** What to log of an unexpected error. A failed query names its values, among them password hashes, in its message, so only its cause is logged. */
export const loggable = (error) => (error.params ? { err: error.cause ?? new Error('A query failed.'), query: error.query } : { err: error });

export const notFound = (what) => new AppError(404, 'not_found', `${what} was not found.`);
export const forbidden = (message = 'You do not have permission to do this.') => new AppError(403, 'forbidden', message);
export const conflict = (code, message, fields) => new AppError(409, code, message, fields);
export const invalid = (message, fields) => new AppError(400, 'invalid', message, fields);
