import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createIppClient, ippToHttpUrl, IppError } from "../src/ipp/client.js";
import { GROUP, OP, attributeValues } from "../src/ipp/codec.js";
import { startFakeIpp } from "./fake-ipp-server.js";

const PDF = Buffer.from("%PDF-1.4\n% test leaflet\n%%EOF\n");

test("ipp:// and ipps:// map to http and https; other schemes are refused", () => {
  assert.equal(ippToHttpUrl("ipp://printer.local/ipp/print").protocol, "http:");
  assert.equal(ippToHttpUrl("ipps://printer.local/ipp/print").protocol, "https:");
  assert.throws(() => ippToHttpUrl("http://printer.local/ipp"), IppError);
  assert.throws(() => ippToHttpUrl("socket://printer.local:9100"), /ipp:\/\/ or ipps:\//);
  assert.throws(() => ippToHttpUrl("not a url"), IppError);
});

let fake;
before(async () => {
  fake = await startFakeIpp();
});
after(async () => {
  await fake.close();
});

test("reads printer state, formats and supplies; negative levels become null", async () => {
  const ipp = createIppClient({ printerUrl: fake.url });
  const printer = await ipp.getPrinterAttributes();
  assert.equal(printer.state, "idle");
  assert.equal(printer.acceptingJobs, true);
  assert.deepEqual(printer.formats, ["application/pdf", "image/urf"]);
  assert.deepEqual(printer.markers[0], { name: "Black Toner", level: 62, color: "#000000", type: "toner" });
  assert.equal(printer.markers[1].level, null);
  assert.equal(printer.markers[2].level, null);
});

test("prints a PDF with copies, colour mode and the document bytes last", async () => {
  const ipp = createIppClient({ printerUrl: fake.url });
  const before = fake.state.requests.length;
  const result = await ipp.printJob({ pdf: PDF, jobName: "SiPSi 1", copies: 2, color: false });
  assert.equal(result.jobId, 41);
  assert.equal(result.state, "processing");
  const request = fake.state.requests[before];
  assert.equal(request.operation, OP.PRINT_JOB);
  assert.deepEqual(attributeValues(request.parsed, GROUP.JOB, "copies"), [2]);
  assert.deepEqual(attributeValues(request.parsed, GROUP.JOB, "print-color-mode"), ["monochrome"]);
  assert.deepEqual(attributeValues(request.parsed, GROUP.OPERATION, "document-format"), ["application/pdf"]);
  assert.ok(request.body.subarray(request.body.length - PDF.length).equals(PDF));
});

test("refuses anything that is not a PDF without contacting the printer", async () => {
  const ipp = createIppClient({ printerUrl: fake.url });
  const before = fake.state.requests.length;
  await assert.rejects(ipp.printJob({ pdf: Buffer.from("<html>"), jobName: "x" }), /only PDF/);
  assert.equal(fake.state.requests.length, before);
});

test("an IPP error status surfaces as a non-retryable IppError", async () => {
  const rejecting = await startFakeIpp({ rejectStatus: 0x0403 });
  try {
    const ipp = createIppClient({ printerUrl: rejecting.url });
    await assert.rejects(ipp.printJob({ pdf: PDF, jobName: "x" }), (error) => {
      assert.ok(error instanceof IppError);
      assert.equal(error.statusCode, 0x0403);
      assert.equal(error.retryable, false);
      return true;
    });
  } finally {
    await rejecting.close();
  }
});

test("HTTP 503 from the printer is retryable", async () => {
  const busy = await startFakeIpp({ httpStatus: 503 });
  try {
    const ipp = createIppClient({ printerUrl: busy.url });
    await assert.rejects(ipp.getPrinterAttributes(), (error) => error.retryable === true);
  } finally {
    await busy.close();
  }
});

test("job state follows the printer and maps enums to names", async () => {
  const job = await startFakeIpp({ jobStates: [5, 9] });
  try {
    const ipp = createIppClient({ printerUrl: job.url });
    assert.equal((await ipp.getJobAttributes(41)).state, "processing");
    const done = await ipp.getJobAttributes(41);
    assert.equal(done.state, "completed");
  } finally {
    await job.close();
  }
});
