import { ConfigError, SourceError, checkHttpUrl, fetchJson, fiDayLabel, fiTime, getPath, helsinkiParts, isValidPath, textOf } from "./common.js";
import { sheetPageCount } from "./pdf-sheet.js";

/**
 * Event list sheet: upcoming events from SiEvE (simple-event-funnel, fed from the church events calendar) or any
 * JSON source of the same shape. Events are grouped by day (Helsinki time) and the list is cut to what fits on
 * one sheet, with a note that points to the full list.
 *
 * Config (stored in generators.config_json):
 *   url      the source URL (http or https; empty until an admin sets it). Placeholder by default.
 *   token    optional bearer token. The admin page shows it as a mask; send the mask back to keep it.
 *   query    { venue, org, days }: sent as the query parameters venue, org and days (default 14 days)
 *   mapping  { items, title, start, end, place, description, url } -> dotted paths; the default fits {items:[...]}
 *   format   "A5" or "A4" (default "A5")
 *   moreUrl  short link printed as text, "Ja lisää: <moreUrl>" (empty: no note)
 */

export const KIND = "event-list";
export const LABEL = "Tapahtumalista";
/** What the admin page shows instead of a stored token. Sending it back keeps the stored token. */
export const TOKEN_MASK = "********";

export const MAPPING_KEYS = Object.freeze(["items", "title", "start", "end", "place", "description", "url"]);

export const DEFAULT_MAPPING = Object.freeze({
  items: "items",
  title: "title",
  start: "start",
  end: "end",
  place: "place",
  description: "description",
  url: "url",
});

export const DEFAULTS = Object.freeze({
  url: "",
  token: "",
  query: Object.freeze({ venue: "", org: "", days: 14 }),
  mapping: DEFAULT_MAPPING,
  format: "A5",
  moreUrl: "",
});

const TOP_KEYS = ["url", "token", "query", "mapping", "format", "moreUrl"];
const QUERY_KEYS = ["venue", "org", "days"];
const MAX_TEXT = 200;

function plainObject(value, what) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError(`${what} must be a JSON object`);
  return value;
}

function checkText(value, field, max = MAX_TEXT) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) throw new ConfigError(`${field} must be text of at most ${max} characters`);
  return value.trim();
}

/**
 * Checks and normalises an event-list config. The token is kept as sent (the store handles the mask).
 * @param {unknown} input
 * @returns {typeof DEFAULTS}
 */
export function parseConfig(input) {
  if (input === undefined || input === null) input = {};
  plainObject(input, "config");
  const unknown = Object.keys(input).filter((k) => !TOP_KEYS.includes(k));
  if (unknown.length) throw new ConfigError(`unknown setting: ${unknown.join(", ")}`);

  const url = checkHttpUrl(input.url === undefined ? "" : input.url, "url");
  const token = checkText(input.token, "token", 500);

  const query = { ...DEFAULTS.query };
  if (input.query !== undefined) {
    plainObject(input.query, "query");
    const unknownQuery = Object.keys(input.query).filter((k) => !QUERY_KEYS.includes(k));
    if (unknownQuery.length) throw new ConfigError(`unknown query setting: ${unknownQuery.join(", ")}`);
    query.venue = checkText(input.query.venue, "query.venue", 100);
    query.org = checkText(input.query.org, "query.org", 100);
    if (input.query.days !== undefined) {
      if (!Number.isInteger(input.query.days) || input.query.days < 1 || input.query.days > 365) {
        throw new ConfigError("query.days must be a whole number from 1 to 365");
      }
      query.days = input.query.days;
    }
  }

  const mapping = { ...DEFAULT_MAPPING };
  if (input.mapping !== undefined) {
    plainObject(input.mapping, "mapping");
    for (const [key, path] of Object.entries(input.mapping)) {
      if (!MAPPING_KEYS.includes(key)) throw new ConfigError(`unknown mapping field: ${key}`);
      if (path === "") mapping[key] = "";
      else if (isValidPath(path)) mapping[key] = path;
      else throw new ConfigError(`mapping for ${key} must be a dotted path such as start (or empty)`);
    }
  }
  if (!mapping.items) throw new ConfigError("mapping.items is required (the path of the events list)");
  if (!mapping.title || !mapping.start) throw new ConfigError("mapping.title and mapping.start are required");

  const format = input.format === undefined ? DEFAULTS.format : input.format;
  if (format !== "A5" && format !== "A4") throw new ConfigError('format must be "A5" or "A4"');
  // A short link, printed as text (for example a short address without the scheme). No spaces.
  const moreUrl = checkText(input.moreUrl, "moreUrl", 200);
  if (moreUrl && !/^\S+$/.test(moreUrl)) throw new ConfigError("moreUrl must be a short link without spaces");

  return { url, token, query, mapping, format, moreUrl };
}

/** Turns one source item into an event, or null when it has no title or no usable start. */
export function toEvent(item, mapping) {
  const title = textOf(getPath(item, mapping.title));
  const startText = getPath(item, mapping.start);
  const startMs = typeof startText === "string" ? Date.parse(startText) : Number.NaN;
  if (!title || Number.isNaN(startMs)) return null;
  const endText = mapping.end ? getPath(item, mapping.end) : undefined;
  const endMs = typeof endText === "string" ? Date.parse(endText) : Number.NaN;
  const urlText = mapping.url ? textOf(getPath(item, mapping.url)) : "";
  return {
    title,
    startMs,
    endMs: Number.isNaN(endMs) ? null : endMs,
    place: mapping.place ? textOf(getPath(item, mapping.place)) : "",
    description: mapping.description ? textOf(getPath(item, mapping.description)) : "",
    url: /^https?:\/\//.test(urlText) ? urlText : "",
  };
}

/** "klo 18" or "klo 18–20.30" (the end only when it is the same day). */
function timeText(event) {
  const start = fiTime(event.startMs);
  if (event.endMs === null || event.endMs <= event.startMs) return start;
  const sameDay = helsinkiParts(event.startMs).iso === helsinkiParts(event.endMs).iso;
  return sameDay ? `${start}–${fiTime(event.endMs).replace("klo ", "")}` : start;
}

/**
 * Sheet model for the first `count` events (already sorted by start).
 * @param {Array<ReturnType<typeof toEvent>>} events
 * @param {{ count: number, days: number, moreUrl: string, today: string, truncated: boolean }} options
 */
export function sheetFor(events, { count, days, moreUrl, today, truncated }) {
  const groups = [];
  for (const event of events.slice(0, count)) {
    const iso = helsinkiParts(event.startMs).iso;
    let group = groups[groups.length - 1];
    if (!group || group.iso !== iso) {
      group = { iso, items: [] };
      groups.push(group);
    }
    group.items.push(`${timeText(event)}  ${event.title}${event.place ? `, ${event.place}` : ""}`);
  }
  const sections = groups.map((group) => ({ heading: fiDayLabel(group.iso), items: group.items }));
  if (sections.length === 0) sections.push({ lines: ["Ei tulevia tapahtumia."] });
  const tail = [];
  if (truncated) tail.push("Kaikkia tapahtumia ei mahtunut tähän arkkiin.");
  if (moreUrl) tail.push(`Ja lisää: ${moreUrl}`);
  if (tail.length) sections.push({ lines: tail });
  return {
    title: "Tulevat tapahtumat",
    subtitle: `Seuraavat ${days} päivää`,
    date: today,
    sections,
  };
}

/**
 * Builds the event-list sheet model from the source. Keeps the largest number of events that still fit on one
 * page (binary search over the layout), so the note is always on the same sheet.
 * @param {typeof DEFAULTS} config a parsed config
 * @param {{ fetch?: typeof fetch, now?: number }} ctx
 */
export async function build(config, { fetch: fetchImpl, now = Date.now() } = {}) {
  if (!config.url) throw new SourceError("the event list URL is not set (generator settings)");
  const url = new URL(config.url);
  if (config.query.venue) url.searchParams.set("venue", config.query.venue);
  if (config.query.org) url.searchParams.set("org", config.query.org);
  url.searchParams.set("days", String(config.query.days));
  const data = await fetchJson({ url: url.toString(), token: config.token, fetchImpl });

  const list = getPath(data, config.mapping.items);
  if (!Array.isArray(list)) throw new SourceError(`source answer has no list at ${config.mapping.items} (check the mapping)`);
  const today = helsinkiParts(now).iso;
  const events = list
    .map((item) => toEvent(item, config.mapping))
    .filter((event) => event !== null && helsinkiParts(event.startMs).iso >= today)
    .sort((a, b) => a.startMs - b.startMs);

  const make = (count) =>
    sheetFor(events, { count, days: config.query.days, moreUrl: config.moreUrl, today, truncated: count < events.length });

  // Largest count whose sheet is one page. Page count grows with the number of events, so binary search is exact.
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((await sheetPageCount(make(mid), { format: config.format })) <= 1) lo = mid;
    else hi = mid - 1;
  }
  return make(lo);
}

export const generator = Object.freeze({ kind: KIND, label: LABEL, defaults: DEFAULTS, parseConfig, build });
