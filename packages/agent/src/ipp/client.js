import { GROUP, OP, STATUS, attr, attributeValues, decodeResponse, encodeRequest } from "./codec.js";

/** Printer attributes the agent reads: state, accepting jobs, formats and supplies. */
export const PRINTER_ATTRIBUTES = Object.freeze([
  "printer-state",
  "printer-state-reasons",
  "printer-is-accepting-jobs",
  "document-format-supported",
  "marker-names",
  "marker-levels",
  "marker-colors",
  "marker-types",
]);

/** RFC 8011 printer-state enum. */
export const PRINTER_STATE = Object.freeze({ 3: "idle", 4: "processing", 5: "stopped" });

/** RFC 8011 job-state enum. */
export const JOB_STATE = Object.freeze({
  3: "pending",
  4: "pending-held",
  5: "processing",
  6: "processing-stopped",
  7: "canceled",
  8: "aborted",
  9: "completed",
});

export class IppError extends Error {
  /**
   * @param {string} message
   * @param {{ statusCode?: number, retryable?: boolean }} [options]
   */
  constructor(message, { statusCode, retryable = false } = {}) {
    super(message);
    this.name = "IppError";
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

/**
 * Converts ipp:// or ipps:// to the http(s) URL used on the wire.
 * Throws for any other scheme: the agent refuses to talk to anything but IPP.
 * @param {string} printerUrl
 * @returns {URL}
 */
export function ippToHttpUrl(printerUrl) {
  // The WHATWG URL parser does not let a non-special scheme (ipp:) change to a
  // special one (http:), so the scheme is rewritten as text first.
  let wire;
  if (printerUrl.startsWith("ipp://")) wire = `http://${printerUrl.slice("ipp://".length)}`;
  else if (printerUrl.startsWith("ipps://")) wire = `https://${printerUrl.slice("ipps://".length)}`;
  else throw new IppError("printer URL must use ipp:// or ipps://");
  try {
    return new URL(wire);
  } catch {
    throw new IppError("printer URL is not a valid URL");
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function jobState(value) {
  return JOB_STATE[/** @type {keyof typeof JOB_STATE} */ (Number(value))] ?? "unknown";
}

/**
 * IPP client over HTTP. `fetchImpl` and `timeoutMs` are injectable for tests.
 * @param {{ printerUrl: string, fetchImpl?: typeof fetch, timeoutMs?: number, userName?: string }} options
 */
export function createIppClient({ printerUrl, fetchImpl = fetch, timeoutMs = 30_000, userName = "sipsi-agent" }) {
  const target = ippToHttpUrl(printerUrl);
  const printerUri = printerUrl;

  /**
   * @param {Buffer} body
   * @returns {Promise<import("./codec.js").IppResponse>}
   */
  async function send(body) {
    let res;
    try {
      res = await fetchImpl(target, {
        method: "POST",
        headers: { "content-type": "application/ipp", "content-length": String(body.length) },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new IppError(`printer did not answer: ${error instanceof Error ? error.name : "error"}`, { retryable: true });
    }
    if (!res.ok) {
      throw new IppError(`printer answered HTTP ${res.status}`, { statusCode: res.status, retryable: res.status >= 500 });
    }
    const response = decodeResponse(Buffer.from(await res.arrayBuffer()));
    if (response.statusCode >= 0x0400) {
      throw new IppError(`IPP status 0x${response.statusCode.toString(16).padStart(4, "0")}`, {
        statusCode: response.statusCode,
        retryable: response.statusCode === STATUS.SERVER_BUSY || response.statusCode >= STATUS.SERVER_INTERNAL_ERROR,
      });
    }
    return response;
  }

  const baseOperation = () => [
    attr.charset("attributes-charset", "utf-8"),
    attr.language("attributes-natural-language", "en"),
    attr.uri("printer-uri", printerUri),
    attr.text("requesting-user-name", userName),
  ];

  return {
    /**
     * Printer state, supported formats and supplies.
     * @returns {Promise<{ state: string, acceptingJobs: boolean, stateReasons: string[], formats: string[], markers: Array<{ name: string, level: number | null, color: string | null, type: string | null }> }>}
     */
    async getPrinterAttributes() {
      const response = await send(
        encodeRequest({
          operation: OP.GET_PRINTER_ATTRIBUTES,
          groups: [
            { tag: GROUP.OPERATION, attributes: [...baseOperation(), attr.keyword("requested-attributes", ...PRINTER_ATTRIBUTES)] },
          ],
        }),
      );
      const get = (name) => attributeValues(response, GROUP.PRINTER, name) ?? [];
      const names = get("marker-names").map(String);
      const levels = get("marker-levels").map(Number);
      const colors = get("marker-colors").map(String);
      const types = get("marker-types").map(String);
      return {
        state: PRINTER_STATE[/** @type {3} */ (Number(get("printer-state")[0]))] ?? "unknown",
        acceptingJobs: Boolean(get("printer-is-accepting-jobs")[0] ?? false),
        stateReasons: get("printer-state-reasons").map(String),
        formats: get("document-format-supported").map(String),
        markers: names.map((name, i) => ({
          name,
          level: levels[i] !== undefined && levels[i] >= 0 ? levels[i] : null,
          color: colors[i] ?? null,
          type: types[i] ?? null,
        })),
      };
    },

    /**
     * Sends one PDF. Returns the printer's job id.
     * @param {{ pdf: Buffer, jobName: string, copies?: number, color?: boolean, duplex?: boolean, sides?: string }} job
     * @returns {Promise<{ jobId: number, state: string }>}
     */
    async printJob({ pdf, jobName, copies = 1, color = true, duplex = false, sides = undefined }) {
      if (!Buffer.isBuffer(pdf) || pdf.subarray(0, 5).toString("latin1") !== "%PDF-") {
        throw new IppError("only PDF documents can be printed");
      }
      const ippSides =
        sides === "one-sided" || sides === "two-sided-long-edge" || sides === "two-sided-short-edge"
          ? sides
          : duplex
            ? "two-sided-long-edge"
            : "one-sided";
      const response = await send(
        encodeRequest({
          operation: OP.PRINT_JOB,
          groups: [
            {
              tag: GROUP.OPERATION,
              attributes: [
                ...baseOperation(),
                attr.text("job-name", jobName.slice(0, 200)),
                attr.mime("document-format", "application/pdf"),
              ],
            },
            {
              tag: GROUP.JOB,
              attributes: [
                attr.integer("copies", copies),
                attr.keyword("print-color-mode", color ? "color" : "monochrome"),
                attr.keyword("sides", ippSides),
              ],
            },
          ],
          document: pdf,
        }),
      );
      const jobId = Number(attributeValues(response, GROUP.JOB, "job-id")?.[0]);
      const state = jobState(attributeValues(response, GROUP.JOB, "job-state")?.[0]);
      if (!Number.isInteger(jobId)) throw new IppError("printer answered without a job id");
      return { jobId, state };
    },

    /**
     * @param {number} jobId
     * @returns {Promise<{ state: string, stateReasons: string[] }>}
     */
    async getJobAttributes(jobId) {
      const response = await send(
        encodeRequest({
          operation: OP.GET_JOB_ATTRIBUTES,
          groups: [
            {
              tag: GROUP.OPERATION,
              attributes: [...baseOperation(), attr.integer("job-id", jobId)],
            },
          ],
        }),
      );
      return {
        state: jobState(attributeValues(response, GROUP.JOB, "job-state")?.[0]),
        stateReasons: (attributeValues(response, GROUP.JOB, "job-state-reasons") ?? []).map(String),
      };
    },
  };
}
