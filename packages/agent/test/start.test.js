import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ENTRY = fileURLToPath(new URL("../src/index.js", import.meta.url));
const SRC = fileURLToPath(new URL("../src/", import.meta.url));

const goodEnv = {
  SIPSI_SERVER_URL: "https://sipsi.example.invalid",
  SIPSI_DEVICE_TOKEN: "0123456789abcdef0123",
};

/** Runs the real entry point the way systemd does: `node src/index.js` with only the environment set. */
function startWith(env) {
  return spawnSync(process.execPath, [ENTRY], {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
    timeout: 15_000,
  });
}

test("the agent refuses to start (exit 2) when the printer URL is not ipp:// or ipps://", () => {
  for (const url of ["http://printer.example.invalid/ipp/print", "socket://printer.example.invalid:9100", "ipp:/printer", "IPP://printer.example.invalid"]) {
    const run = startWith({ ...goodEnv, SIPSI_PRINTER_URL: url });
    assert.equal(run.status, 2, `exit code for ${url}`);
    assert.match(run.stderr, /SIPSI_PRINTER_URL|ipp:\/\/|printer URL/, `message for ${url}`);
  }
});

test("the agent refuses to start (exit 2) when the printer URL is missing", () => {
  const run = startWith(goodEnv);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /SIPSI_PRINTER_URL is not set/);
});

test("the agent never listens on a port: no listening call in its source", () => {
  const files = readdirSync(SRC, { recursive: true }).filter((f) => String(f).endsWith(".js"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(join(SRC, String(file)), "utf8");
    assert.doesNotMatch(text, /\.listen\(|createServer\(|new Server\(/, `${file} opens a listening socket`);
  }
});
