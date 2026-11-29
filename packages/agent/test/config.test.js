import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError, loadConfig } from "../src/config.js";

const base = {
  SIPSI_PRINTER_URL: "ipp://printer.example.invalid/ipp/print",
  SIPSI_SERVER_URL: "https://sipsi.example.invalid",
  SIPSI_DEVICE_TOKEN: "0123456789abcdef0123",
};

test("accepts ipp:// and ipps:// printer URLs", () => {
  assert.equal(loadConfig(base).printerUrl, base.SIPSI_PRINTER_URL);
  assert.equal(loadConfig({ ...base, SIPSI_PRINTER_URL: "ipps://printer.example.invalid/ipp/print" }).printerUrl.startsWith("ipps://"), true);
});

test("refuses a printer URL that is not IPP", () => {
  for (const url of ["http://printer.example.invalid", "socket://printer.example.invalid:9100", "", undefined]) {
    assert.throws(() => loadConfig({ ...base, SIPSI_PRINTER_URL: url }), ConfigError, `url ${url}`);
  }
});

test("requires a server URL on http(s), a real token and a sane PDF cap", () => {
  assert.throws(() => loadConfig({ ...base, SIPSI_SERVER_URL: "ftp://x.example.invalid" }), /http/);
  assert.throws(() => loadConfig({ ...base, SIPSI_SERVER_URL: "" }), /SIPSI_SERVER_URL/);
  assert.throws(() => loadConfig({ ...base, SIPSI_DEVICE_TOKEN: "short" }), /DEVICE_TOKEN/);
  assert.throws(() => loadConfig({ ...base, SIPSI_MAX_PDF_BYTES: "-1" }), /SIPSI_MAX_PDF_BYTES/);
});
