/**
 * Errors the CLI reports. Messages are one line and never contain a token or cookie.
 */

/** The server answered with an error status, or could not be reached (status null). */
export class ApiError extends Error {
  /**
   * @param {number | null} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** A bad command line (unknown command, missing argument, invalid value). Exit code 2. */
export class UsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

/** The environment is not set up (for example SIPSI_URL is missing). Exit code 2. */
export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}
