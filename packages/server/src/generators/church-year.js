import { ConfigError, SourceError, fetchJson, fiDate, getPath, isIsoDate, isValidPath, nextWeekdayIso, textOf } from "./common.js";

/**
 * Church-year sheet for one day (Evangelic-Lutheran Church of Finland terms). The day comes from a JSON source
 * (SIPSI_ANNO_URL, optional bearer SIPSI_ANNO_TOKEN). The source's field names are not known in advance, so the
 * generator config holds a mapping from sheet fields to dotted paths in the source answer ("readings.gospel").
 * The default mapping is for a plausible anno-api shape; change it in the admin page if the source differs.
 *
 * Config (stored in generators.config_json, all keys optional):
 *   weekday  1 (Monday) ... 7 (Sunday): the first such day on or after today, Helsinki time (default 7)
 *   date     explicit YYYY-MM-DD; wins over weekday
 *   format   "A5" or "A4" (default "A5")
 *   mapping  { dayName, season, colour, ot, epistle, gospel, psalm, collect, hymns } -> dotted path, "" = not used
 */

export const KIND = "church-year";
export const LABEL = "Kirkkovuosi (sunnuntain tiedot)";

export const MAPPING_KEYS = Object.freeze(["dayName", "season", "colour", "ot", "epistle", "gospel", "psalm", "collect", "hymns"]);

export const DEFAULT_MAPPING = Object.freeze({
  dayName: "name",
  season: "season",
  colour: "colour",
  ot: "readings.ot",
  epistle: "readings.epistle",
  gospel: "readings.gospel",
  psalm: "readings.psalm",
  collect: "collect",
  hymns: "hymns",
});

/** Finnish names for the liturgical colours a source may send in English. Other text is shown as it is. */
const COLOURS = Object.freeze({
  white: "valkoinen",
  green: "vihreä",
  red: "punainen",
  violet: "violetti",
  purple: "violetti",
  black: "musta",
  gold: "kultainen",
  golden: "kultainen",
  blue: "sininen",
  rose: "ruusunpunainen",
  pink: "ruusunpunainen",
});

export const DEFAULTS = Object.freeze({
  weekday: 7,
  date: null,
  format: "A5",
  mapping: DEFAULT_MAPPING,
});

const TOP_KEYS = ["weekday", "date", "format", "mapping"];

/**
 * Checks and normalises a church-year config. Unknown keys are refused, a partial mapping is merged with the default.
 * @param {unknown} input
 * @returns {typeof DEFAULTS}
 */
export function parseConfig(input) {
  if (input === undefined || input === null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) throw new ConfigError("config must be a JSON object");
  const unknown = Object.keys(input).filter((k) => !TOP_KEYS.includes(k));
  if (unknown.length) throw new ConfigError(`unknown setting: ${unknown.join(", ")}`);

  const weekday = input.weekday === undefined ? DEFAULTS.weekday : input.weekday;
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new ConfigError("weekday must be a whole number from 1 (Monday) to 7 (Sunday)");

  const date = input.date === undefined || input.date === null || input.date === "" ? null : input.date;
  if (date !== null && !isIsoDate(date)) throw new ConfigError("date must be an ISO date (YYYY-MM-DD) or empty");

  const format = input.format === undefined ? DEFAULTS.format : input.format;
  if (format !== "A5" && format !== "A4") throw new ConfigError('format must be "A5" or "A4"');

  const mapping = { ...DEFAULT_MAPPING };
  if (input.mapping !== undefined) {
    if (typeof input.mapping !== "object" || input.mapping === null || Array.isArray(input.mapping)) {
      throw new ConfigError("mapping must be a JSON object");
    }
    for (const [key, path] of Object.entries(input.mapping)) {
      if (!MAPPING_KEYS.includes(key)) throw new ConfigError(`unknown mapping field: ${key}`);
      if (path === "") {
        mapping[key] = "";
      } else if (isValidPath(path)) {
        mapping[key] = path;
      } else {
        throw new ConfigError(`mapping for ${key} must be a dotted path such as readings.gospel (or empty)`);
      }
    }
  }
  return { weekday, date, format, mapping };
}

/** Finnish colour name for a colour the source sent in English, otherwise the text as it is. */
export function colourName(text) {
  return COLOURS[text.toLowerCase()] ?? text;
}

/** A reading may be plain text or an object with a reference and text. */
function readingText(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const reference = textOf(value.reference ?? value.ref ?? value.title);
    const body = textOf(value.text);
    return [reference, body].filter(Boolean).join(": ");
  }
  return textOf(value);
}

function hymnText(value) {
  if (typeof value === "string" || typeof value === "number") return textOf(value);
  if (value && typeof value === "object") {
    const title = textOf(value.title);
    const number = textOf(value.number);
    if (!title && !number) return "";
    return number ? `Virsi ${number}${title ? `: ${title}` : ""}` : title;
  }
  return "";
}

/**
 * Builds the sheet model for one day.
 * @param {typeof DEFAULTS} config a parsed config
 * @param {{ fetch?: typeof fetch, now?: number, annoUrl?: string | null, annoToken?: string }} ctx
 * @returns {Promise<{ title: string, subtitle: string, date: string, sections: Array<{ heading: string, lines?: string[], items?: string[] }> }>}
 */
export async function build(config, { fetch: fetchImpl, now = Date.now(), annoUrl = null, annoToken = "" } = {}) {
  if (!annoUrl) throw new SourceError("SIPSI_ANNO_URL is not set (church-year source)");
  const date = config.date ?? nextWeekdayIso(now, config.weekday);
  const url = new URL(annoUrl);
  url.searchParams.set("date", date);
  const data = await fetchJson({ url: url.toString(), token: annoToken, fetchImpl });

  const field = (key) => (config.mapping[key] ? getPath(data, config.mapping[key]) : undefined);
  const dayName = textOf(field("dayName"));
  const season = textOf(field("season"));
  const colour = colourName(textOf(field("colour")));
  const ot = readingText(field("ot"));
  const epistle = readingText(field("epistle"));
  const gospel = readingText(field("gospel"));
  const psalm = readingText(field("psalm"));
  const collect = readingText(field("collect"));
  const hymnsRaw = field("hymns");
  const hymns = Array.isArray(hymnsRaw) ? hymnsRaw.map(hymnText).filter(Boolean).slice(0, 10) : [];

  const found = [dayName, season, colour, ot, epistle, gospel, psalm, collect, hymns.length ? "x" : ""].some(Boolean);
  if (!found) throw new SourceError("source answer has none of the mapped church-year fields (check the mapping)");

  const sections = [];
  if (season) sections.push({ heading: "Kirkkovuoden aika", lines: [season] });
  if (colour) sections.push({ heading: "Liturginen väri", lines: [colour] });
  const readings = [];
  if (ot) readings.push(`Vanhan testamentin teksti: ${ot}`);
  if (epistle) readings.push(`Epistolateksti: ${epistle}`);
  if (gospel) readings.push(`Evankeliumi: ${gospel}`);
  if (readings.length) sections.push({ heading: "Lukukappaleet", items: readings });
  if (psalm) sections.push({ heading: "Psalmi", lines: [psalm] });
  if (collect) sections.push({ heading: "Kollehtarukous", lines: [collect] });
  if (hymns.length) sections.push({ heading: "Virsiehdotuksia", items: hymns });

  return {
    title: dayName || "Kirkkovuoden päivä",
    subtitle: fiDate(date),
    date,
    sections,
  };
}

export const generator = Object.freeze({ kind: KIND, label: LABEL, defaults: DEFAULTS, parseConfig, build });
