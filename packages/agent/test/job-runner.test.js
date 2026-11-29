import { test } from "node:test";
import assert from "node:assert/strict";
import { createJobRunner } from "../src/job-runner.js";

const SERVER = new URL("https://sipsi.example.invalid");
const PDF = Buffer.from("%PDF-1.4 leaflet");

/** @param {Partial<{ states: string[], printError: Error | null, pdfStatus: number, pdf: Buffer }>} [options] */
function fakes(options = {}) {
  const calls = { printJob: [], getJobAttributes: 0 };
  const states = [...(options.states ?? ["completed"])];
  const ipp = {
    async printJob(job) {
      calls.printJob.push(job);
      if (options.printError) throw options.printError;
      return { jobId: 9, state: "processing" };
    },
    async getJobAttributes() {
      calls.getJobAttributes += 1;
      const state = states.length > 1 ? states.shift() : states[0];
      return { state, stateReasons: state === "canceled" ? ["job-canceled-by-user"] : [] };
    },
  };
  const reports = [];
  const fetchImpl = async () =>
    new Response(options.pdf ?? PDF, {
      status: options.pdfStatus ?? 200,
      headers: { "content-length": String((options.pdf ?? PDF).length) },
    });
  const runner = createJobRunner({
    ipp,
    serverUrl: SERVER,
    maxPdfBytes: 1024,
    fetchImpl,
    report: (m) => reports.push(m),
    sleep: async () => {},
    pollMs: 0,
  });
  return { runner, calls, reports };
}

const job = { type: "job", jobId: 5, pdfUrl: "/api/v1/signed/leaflets/abc?exp=1&sig=x", copies: 2, color: false };

test("prints a job, reports printing then done", async () => {
  const { runner, calls, reports } = fakes({ states: ["processing", "completed"] });
  await runner.handle(job);
  assert.equal(calls.printJob.length, 1);
  assert.equal(calls.printJob[0].copies, 2);
  assert.equal(calls.printJob[0].color, false);
  assert.deepEqual(reports.map((r) => r.status), ["printing", "done"]);
  assert.equal(reports[0].printerJobId, 9);
});

test("a PDF from another origin is refused before printing", async () => {
  const { runner, calls, reports } = fakes();
  await runner.handle({ ...job, pdfUrl: "https://evil.example.invalid/x.pdf" });
  assert.equal(calls.printJob.length, 0);
  assert.equal(reports[0].status, "failed");
  assert.match(reports[0].error, /not on the server/);
});

test("a downloaded file that is not a PDF is refused", async () => {
  const { runner, calls, reports } = fakes({ pdf: Buffer.from("<html>not a pdf</html>") });
  await runner.handle(job);
  assert.equal(calls.printJob.length, 0);
  assert.match(reports[0].error, /not a PDF/);
});

test("copies above the limit are refused", async () => {
  const { runner, calls, reports } = fakes();
  await runner.handle({ ...job, copies: 11 });
  assert.equal(calls.printJob.length, 0);
  assert.match(reports[0].error, /copies/);
});

test("a cancelled printer job is reported as failed with the reason", async () => {
  const { runner, reports } = fakes({ states: ["canceled"] });
  await runner.handle(job);
  assert.equal(reports.at(-1).status, "failed");
  assert.match(reports.at(-1).error, /job-canceled-by-user/);
});

test("the same job id is not printed twice while it is in progress", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const calls = [];
  const runner = createJobRunner({
    ipp: {
      async printJob(j) {
        calls.push(j);
        await gate;
        return { jobId: 1, state: "pending" };
      },
      async getJobAttributes() {
        return { state: "completed", stateReasons: [] };
      },
    },
    serverUrl: SERVER,
    maxPdfBytes: 1024,
    fetchImpl: async () => new Response(PDF),
    report: () => {},
    sleep: async () => {},
  });
  const first = runner.handle(job);
  await new Promise((r) => setImmediate(r));
  await runner.handle(job);
  release();
  await first;
  assert.equal(calls.length, 1);
});
