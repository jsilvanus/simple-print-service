import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertLocalPopplerInstalled,
  createFleetPdfRenderer,
  createLocalPdfRenderer,
  createPdfRendererFromEnv,
  getPdfPageCount,
  renderPdfPagePng,
} from "../src/pdf-render.js";
import { verifyLeafletLink } from "../src/signing.js";

const SECRET = "test-link-secret-with-enough-length-0123456789";
const BASE = "https://print.example.test";
const NOW = 1_800_000_000;

/** A minimal, valid PDF with the given number of blank pages. */
function makePdf(pageCount) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  const kids = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`).join(" ");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`);
  for (let i = 0; i < pageCount; i += 1) {
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>");
  }
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(out, "latin1");
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function popplerAvailable() {
  try {
    execFileSync("pdfinfo", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * A fake fffleet client. It checks the signed link the way the real worker's fetch would (the link must
 * verify for the leaflet), then runs the same poppler code locally and returns a snapshot shaped like a
 * finished job's.
 */
function fakeFleet(pdf, { fail = false, seen = [], local = STUB_RENDERER } = {}) {
  return {
    async submit(spec) {
      seen.push(spec);
      const url = new URL(spec.inputs[0].uri);
      const leafletId = decodeURIComponent(url.pathname.split("/").pop());
      const ok = verifyLeafletLink({
        secret: SECRET,
        leafletId,
        expires: Number(url.searchParams.get("exp")),
        signature: url.searchParams.get("sig"),
        now: NOW,
      });
      if (!ok) throw new Error("link did not verify");
      if (fail) return { done: Promise.resolve({ state: "failed", error: { code: "PDF_INVALID" } }) };
      let outputs;
      if (spec.pdf.op === "pageCount") {
        outputs = [{ name: "info", uri: "inline:", data: { pageCount: await local.getPageCount(pdf) } }];
      } else {
        const png = await local.renderPagePng(pdf, spec.pdf.page, { dpi: spec.pdf.dpi });
        outputs = [{ name: "page", uri: "inline:", base64: png.toString("base64") }];
      }
      return { done: Promise.resolve({ state: "succeeded", result: { outputs } }) };
    },
  };
}

/** Stands in for poppler so the protocol tests do not depend on what the CI image has installed. */
const STUB_RENDERER = {
  getPageCount: async () => 2,
  renderPagePng: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
};

function renderer(fleet) {
  return createFleetPdfRenderer({ fleet, publicUrl: `${BASE}/`, linkSecret: SECRET, now: () => NOW });
}

test("unknown WORK_BACKEND fails", async () => {
  await assert.rejects(createPdfRendererFromEnv({ WORK_BACKEND: "cloud" }), /WORK_BACKEND must be "local" or "fleet"/);
});

test("fleet backend needs FFFLEET_URL", async () => {
  await assert.rejects(createPdfRendererFromEnv({ WORK_BACKEND: "fleet" }), /needs FFFLEET_URL/);
});

test("fleet renderer needs the public URL and the link secret", () => {
  assert.throws(() => createFleetPdfRenderer({ fleet: fakeFleet(Buffer.alloc(0)), publicUrl: BASE, linkSecret: null }), /SIPSI_PUBLIC_URL and SIPSI_LINK_SECRET/);
  assert.throws(() => createFleetPdfRenderer({ fleet: fakeFleet(Buffer.alloc(0)), publicUrl: null, linkSecret: SECRET }), /SIPSI_PUBLIC_URL/);
});

test("local backend fails loudly when poppler is not on PATH", async () => {
  const empty = mkdtempSync(join(tmpdir(), "sipsi-nopath-"));
  try {
    await assert.rejects(assertLocalPopplerInstalled({ PATH: empty }), /WORK_BACKEND=local needs pdfinfo/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("fleet page count and page render submit pdf jobs with a verifiable link", async () => {
  const pdf = makePdf(2);
  const seen = [];
  const r = renderer(fakeFleet(pdf, { seen }));
  assert.equal(await r.getPageCount(pdf, { leafletId: "lf-1" }), 2);
  const png = await r.renderPagePng(pdf, 1, { dpi: 96, leafletId: "lf-1" });
  assert.equal(png[0], 0x89); // PNG signature
  assert.equal(seen[0].type, "pdf");
  assert.equal(seen[0].kind, "batch");
  assert.deepEqual(seen[0].pdf, { op: "pageCount" });
  assert.equal(seen[1].pdf.op, "renderPage");
  assert.equal(seen[1].pdf.dpi, 96);
  assert.match(seen[0].inputs[0].uri, /^https:\/\/print\.example\.test\/api\/v1\/signed\/leaflets\/lf-1\?exp=\d+&sig=[0-9a-f]{64}$/);
});

test("a failed fleet job throws instead of returning null", async () => {
  const pdf = makePdf(1);
  const r = renderer(fakeFleet(pdf, { fail: true }));
  await assert.rejects(r.getPageCount(pdf, { leafletId: "lf-2" }), /ended failed \(PDF_INVALID\)/);
});

test("fleet work needs a leaflet id", async () => {
  const pdf = makePdf(1);
  await assert.rejects(renderer(fakeFleet(pdf)).getPageCount(pdf), /needs the leaflet id/);
});

test("local and fleet backends agree on page count and page PNG", { skip: !popplerAvailable() && "poppler not installed" }, async () => {
  const pdf = makePdf(3);
  const local = createLocalPdfRenderer();
  const fleet = renderer(fakeFleet(pdf, { local }));
  assert.equal(await fleet.getPageCount(pdf, { leafletId: "lf-3" }), await local.getPageCount(pdf));
  assert.equal(await getPdfPageCount(pdf), 3);
  const a = await fleet.renderPagePng(pdf, 2, { dpi: 72, leafletId: "lf-3" });
  const b = await renderPdfPagePng(pdf, 2, { dpi: 72 });
  assert.ok(b);
  assert.deepEqual(a, b);
});
