/**
 * Handles one "job" message from the server: fetch the signed PDF, send it to the
 * printer, follow the printer job until it ends, and report each step back.
 *
 * Guarantees: the PDF comes only from the server's own origin, with no redirects;
 * size is capped; only "%PDF-" documents are sent; a job id already in progress is
 * ignored, so a reconnect cannot print twice.
 */

const MAX_COPIES = 10;
const POLL_MS = 5_000;
const MAX_WAIT_MS = 15 * 60_000;

/**
 * @param {{
 *   ipp: ReturnType<import("./ipp/client.js").createIppClient>,
 *   serverUrl: URL,
 *   maxPdfBytes: number,
 *   fetchImpl?: typeof fetch,
 *   report: (message: object) => void,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   pollMs?: number,
 *   maxWaitMs?: number,
 *   log?: (message: string) => void,
 * }} deps
 */
export function createJobRunner({
  ipp,
  serverUrl,
  maxPdfBytes,
  fetchImpl = fetch,
  report,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  pollMs = POLL_MS,
  maxWaitMs = MAX_WAIT_MS,
  log = () => {},
}) {
  /** @type {Set<number | string>} */
  const active = new Set();
  // Jobs run one after another: one PDF in memory and one printer job at a time.
  let queue = Promise.resolve();

  /**
   * @param {any} message
   * @returns {Promise<void>}
   */
  async function handle(message) {
    if (message?.type !== "job") return;
    const jobId = typeof message.jobId === "string" ? message.jobId : Number(message.jobId);
    const valid = typeof jobId === "string" ? /^[A-Za-z0-9-]{1,64}$/.test(jobId) : Number.isInteger(jobId) && jobId > 0;
    if (!valid) return;
    if (active.has(jobId)) return;
    active.add(jobId);
    const turn = queue.then(() => run(jobId, message));
    queue = turn.catch(() => {});
    try {
      await turn;
    } finally {
      active.delete(jobId);
    }
  }

  /**
   * @param {number | string} jobId
   * @param {any} message
   */
  async function run(jobId, message) {
    const fail = (error) => {
      log(`agent: job ${jobId} failed: ${error}`);
      report({ type: "job.status", jobId, status: "failed", error: String(error).slice(0, 200) });
    };

    let pdf;
    try {
      pdf = await fetchPdf(message.pdfUrl);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "pdf download failed");
    }

    const copies = Number(message.copies ?? 1);
    if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) return fail("copies out of range");

    let printer;
    try {
      printer = await ipp.printJob({
        pdf,
        jobName: `SiPSi ${jobId}`,
        copies,
        color: message.color !== false,
        duplex: message.duplex === true,
        sides: typeof message.sides === "string" ? message.sides : undefined,
      });
    } catch (error) {
      return fail(error instanceof Error ? error.message : "printer rejected the job");
    }
    report({ type: "job.status", jobId, status: "printing", printerJobId: printer.jobId });

    const deadline = now() + maxWaitMs;
    for (;;) {
      await sleep(pollMs);
      let state;
      try {
        state = await ipp.getJobAttributes(printer.jobId);
      } catch (error) {
        if (now() > deadline) return fail("printer stopped answering");
        continue;
      }
      if (state.state === "completed") {
        report({ type: "job.status", jobId, status: "done", printerJobId: printer.jobId });
        return;
      }
      if (state.state === "canceled" || state.state === "aborted") {
        return fail(`printer ${state.state}: ${state.stateReasons.join(", ") || "no reason given"}`);
      }
      if (now() > deadline) return fail("printer did not finish in time");
    }
  }

  /**
   * @param {unknown} pdfUrl
   * @returns {Promise<Buffer>}
   */
  async function fetchPdf(pdfUrl) {
    if (typeof pdfUrl !== "string") throw new Error("job has no pdf url");
    const url = new URL(pdfUrl, serverUrl);
    if (url.origin !== serverUrl.origin) throw new Error("pdf url is not on the server");
    const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`pdf download answered HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > maxPdfBytes) throw new Error("pdf is larger than the agent allows");
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxPdfBytes) throw new Error("pdf is larger than the agent allows");
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("downloaded file is not a PDF");
    return buffer;
  }

  return { handle, activeCount: () => active.size };
}
