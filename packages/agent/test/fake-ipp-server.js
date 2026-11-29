import { createServer } from "node:http";
import { GROUP, OP, decodeResponse, encodeRequest } from "../src/ipp/codec.js";

/**
 * A fake IPP printer for tests. It never talks to a real printer.
 * Requests and responses share the same binary layout, so the codec decodes both.
 * @param {object} [options]
 * @param {number} [options.printerState] RFC 8011 printer-state enum (3 idle)
 * @param {Array<{ name: string, level: number, color?: string, type?: string }>} [options.markers]
 * @param {number[]} [options.jobStates] job-state enum values returned in turn by Get-Job-Attributes
 * @param {number} [options.rejectStatus] IPP status to return for Print-Job instead of OK
 * @param {number} [options.httpStatus] HTTP status to answer with (for transport errors)
 */
export async function startFakeIpp(options = {}) {
  const state = {
    printerState: options.printerState ?? 3,
    markers: options.markers ?? [
      { name: "Black Toner", level: 62, color: "#000000", type: "toner" },
      { name: "Cyan Toner", level: -2, color: "#00ffff", type: "toner" },
      { name: "Waste Toner Box", level: -3, type: "receptacleThatIsFull" },
    ],
    jobStates: [...(options.jobStates ?? [9])],
    rejectStatus: options.rejectStatus ?? 0,
    httpStatus: options.httpStatus ?? 200,
    /** @type {Array<{ operation: number, body: Buffer, parsed: any }>} */
    requests: [],
    nextJobId: 41,
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (state.httpStatus !== 200) {
        res.writeHead(state.httpStatus).end();
        return;
      }
      const parsed = decodeResponse(body);
      state.requests.push({ operation: parsed.statusCode, body, parsed });
      const reply = respond(parsed);
      res.writeHead(200, { "content-type": "application/ipp" }).end(reply);
    });
  });

  /** @param {any} parsed */
  function respond(parsed) {
    const requestId = parsed.requestId;
    const operation = parsed.statusCode;
    if (operation === OP.GET_PRINTER_ATTRIBUTES) {
      const markers = state.markers;
      return encodeRequest({
        operation: 0,
        requestId,
        groups: [
          {
            tag: GROUP.PRINTER,
            attributes: [
              { name: "printer-state", tag: 0x23, values: [state.printerState] },
              { name: "printer-is-accepting-jobs", tag: 0x22, values: [true] },
              { name: "document-format-supported", tag: 0x49, values: ["application/pdf", "image/urf"] },
              { name: "marker-names", tag: 0x42, values: markers.map((m) => m.name) },
              { name: "marker-levels", tag: 0x21, values: markers.map((m) => m.level) },
              { name: "marker-colors", tag: 0x44, values: markers.map((m) => m.color ?? "none") },
              { name: "marker-types", tag: 0x44, values: markers.map((m) => m.type ?? "unknown") },
            ],
          },
        ],
      });
    }
    if (operation === OP.PRINT_JOB) {
      if (state.rejectStatus) {
        return encodeRequest({ operation: state.rejectStatus, requestId, groups: [] });
      }
      const jobId = state.nextJobId++;
      return encodeRequest({
        operation: 0,
        requestId,
        groups: [
          {
            tag: GROUP.JOB,
            attributes: [
              { name: "job-id", tag: 0x21, values: [jobId] },
              { name: "job-state", tag: 0x23, values: [5] },
            ],
          },
        ],
      });
    }
    if (operation === OP.GET_JOB_ATTRIBUTES) {
      const jobState = state.jobStates.length > 1 ? state.jobStates.shift() : state.jobStates[0];
      return encodeRequest({
        operation: 0,
        requestId,
        groups: [
          {
            tag: GROUP.JOB,
            attributes: [
              { name: "job-state", tag: 0x23, values: [jobState] },
              { name: "job-state-reasons", tag: 0x44, values: [jobState === 8 ? "aborted-by-system" : "none"] },
            ],
          },
        ],
      });
    }
    return encodeRequest({ operation: 0x0501, requestId, groups: [] });
  }

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    /** ipp:// URL of this fake printer */
    url: `ipp://127.0.0.1:${port}/ipp/print`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
