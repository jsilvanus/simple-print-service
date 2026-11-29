// Shared helpers for simple-print-service. Grows with the server, agent and kiosk packages.

/** Package version marker used by the skeleton smoke test. */
export const PACKAGE_NAME = "@simple-print/core";

/**
 * Returns true when a value is a positive integer (for example sheet counts or quotas).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}
