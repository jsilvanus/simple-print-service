/** An error with an HTTP status, turned into a JSON response by the app error handler. */
export class HttpError extends Error {
  /**
   * @param {number} status HTTP status code.
   * @param {string} message Message returned to the client (never secrets or paths).
   */
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}
