import { UsageError } from "./errors.js";

/**
 * Turns an option value into a whole number inside [min, max].
 * @param {string | undefined} value
 * @param {string} name       option name, for the message
 * @param {{ min: number, max: number }} range
 * @returns {number | undefined}
 */
export function wholeNumber(value, name, { min, max }) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new UsageError(`--${name} must be a whole number`);
  const number = Number(value);
  if (number < min || number > max) throw new UsageError(`--${name} must be between ${min} and ${max}`);
  return number;
}
