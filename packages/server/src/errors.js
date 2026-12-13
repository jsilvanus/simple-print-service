/** An error with an HTTP status, turned into a JSON response by the app error handler. */
export class HttpError extends Error {
  /**
   * @param {number} status HTTP status code.
   * @param {string} message Message returned to the client (never secrets or paths).
   * @param {{ details?: Record<string, unknown>, headers?: Record<string, string> }} [extra]
   *   details: returned as `details` in the JSON body (quota numbers). headers: set on the response (Retry-After).
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    if (extra.details) this.details = extra.details;
    if (extra.headers) this.headers = extra.headers;
  }
}
