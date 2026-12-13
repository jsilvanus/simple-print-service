/**
 * Helpers shared by the generators: dotted-path lookup in JSON, Helsinki calendar dates, Finnish date and
 * time text, and a bounded fetch of a JSON source (timeout, no redirects, size cap, optional bearer token).
 */

export const SOURCE_TIMEOUT_MS = 10_000;
export const SOURCE_MAX_BYTES = 512 * 1024;
export const ZONE = "Europe/Helsinki";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const FI_DAYS = ["ma", "ti", "ke", "to", "pe", "la", "su"];

/** Dotted path: segments of letters, digits, _ and - separated by dots; numeric segments index arrays. */
const PATH_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

/** A generator config the admin sent is not valid (the message says what to fix). */
export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

export class SourceError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "SourceError";
  }
}

/** @param {unknown} path @returns {boolean} */
export function isValidPath(path) {
  return typeof path === "string" && path.length <= 200 && PATH_RE.test(path);
}

/**
 * Reads a dotted path from JSON: "readings.gospel", "items.0.title". Missing segments give undefined.
 * @param {unknown} data
 * @param {string} path
 */
export function getPath(data, path) {
  if (!path) return undefined;
  let node = data;
  for (const segment of path.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = Array.isArray(node) ? (/^\d+$/.test(segment) ? node[Number(segment)] : undefined) : node[segment];
  }
  return node;
}

/** Text from a JSON value: strings as they are, numbers as text, anything else empty. */
export function textOf(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

const partsFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Calendar parts of an instant in Helsinki time.
 * @param {number} ms
 * @returns {{ iso: string, hour: number, minute: number }}
 */
export function helsinkiParts(ms) {
  const parts = Object.fromEntries(partsFormat.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    iso: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** @param {string} iso YYYY-MM-DD @returns {boolean} */
export function isIsoDate(iso) {
  if (typeof iso !== "string" || !ISO_DATE.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Monday = 0 ... Sunday = 6 for an ISO date. */
export function weekdayIndex(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** @param {string} iso @param {number} days */
export function addDays(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/**
 * The first date on or after today (Helsinki) that falls on the given ISO weekday (1 = Monday ... 7 = Sunday).
 * @param {number} nowMs
 * @param {number} isoWeekday
 */
export function nextWeekdayIso(nowMs, isoWeekday) {
  const today = helsinkiParts(nowMs).iso;
  const diff = (isoWeekday - 1 - weekdayIndex(today) + 7) % 7;
  return addDays(today, diff);
}

/** "su 13.12.2026" */
export function fiDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${FI_DAYS[weekdayIndex(iso)]} ${d}.${m}.${y}`;
}

/** "ma 14.12." (day group heading) */
export function fiDayLabel(iso) {
  const [, m, d] = iso.split("-").map(Number);
  return `${FI_DAYS[weekdayIndex(iso)]} ${d}.${m}.`;
}

/** "klo 18" or "klo 18.30" */
export function fiTime(ms) {
  const { hour, minute } = helsinkiParts(ms);
  return minute === 0 ? `klo ${hour}` : `klo ${hour}.${String(minute).padStart(2, "0")}`;
}

/** "ma 14.12. klo 18" */
export function fiWhen(ms) {
  return `${fiDayLabel(helsinkiParts(ms).iso)} ${fiTime(ms)}`;
}

/**
 * GET a JSON document with a timeout and a size cap. Redirects are not followed (a 3xx answer is an error),
 * so the request never reaches a host other than the configured one.
 * @param {object} options
 * @param {string} options.url absolute http(s) URL, query already set
 * @param {string} [options.token] sent as a bearer token
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxBytes]
 * @returns {Promise<unknown>}
 */
export async function fetchJson({ url, token = "", fetchImpl = fetch, timeoutMs = SOURCE_TIMEOUT_MS, maxBytes = SOURCE_MAX_BYTES }) {
  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchImpl(url, { headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const reason = error?.name === "TimeoutError" || error?.name === "AbortError" ? "timed out" : "could not be reached";
    throw new SourceError(`source ${reason}`);
  }
  if (res.status >= 300 && res.status < 400) throw new SourceError(`source answered with a redirect (HTTP ${res.status}); redirects are not followed`);
  if (!res.ok) throw new SourceError(`source answered HTTP ${res.status}`);
  const declared = Number(res.headers?.get?.("content-length") ?? 0);
  if (declared > maxBytes) throw new SourceError("source answer is too large");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) throw new SourceError("source answer is too large");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new SourceError("source did not return JSON");
  }
}

/**
 * Checks an http(s) URL from the generator config. The empty string means "not set yet".
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
export function checkHttpUrl(value, field) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > 2000) throw new ConfigError(`${field} must be an http or https URL`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${field} must be an http or https URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ConfigError(`${field} must be an http or https URL`);
  return value;
}
