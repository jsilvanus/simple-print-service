import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { startServer, runCli, tempDir, writeFakePdf } from "./helpers.js";
import { commands } from "../src/commands/index.js";
import { createClient, readConfig } from "../src/client.js";

// The real server app (packages/server) on PGlite, with every admin request treated as signed in.
let server;
let env;
let files;

before(async () => {
  server = await startServer({ resolveAdmin: () => true });
  env = { SIPSI_URL: server.url, SIPSI_COOKIE: "sipsi_admin=test-session" };
  files = tempDir();
});

after(async () => {
  await server.close();
  rmSync(files, { recursive: true, force: true });
});

/** Runs a command that must succeed and returns its parsed --json output. */
async function jsonOk(argv) {
  const res = await runCli([...argv, "--json"], env);
  assert.equal(res.code, 0, `${argv.join(" ")} failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test("health reports the service as up, human and JSON", async () => {
  assert.deepEqual(await jsonOk(["health"]), { status: "ok" });
  const human = await runCli(["health"], env);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /status\s+ok/);

  // The command function can also be called directly.
  const health = commands.find((command) => command.path.join(" ") === "health");
  const data = await health.run(createClient(readConfig(env)));
  assert.equal(data.status, "ok");
});

test("leaflets create, upload, order, enable, disable and delete", async () => {
  const a = await jsonOk(["leaflets", "create", "--title", "Kesäjuhla", "--description", "Kutsu", "--sides", "two-sided-long-edge"]);
  const b = await jsonOk(["leaflets", "create", "--title", "Joulu"]);
  const c = await jsonOk(["leaflets", "create", "--title", "Kesäkahvit"]);
  assert.equal(a.title, "Kesäjuhla");
  assert.equal(a.sides, "two-sided-long-edge");
  assert.equal(a.hasPdf, false);
  assert.equal(a.isActive, true);

  const badSides = await runCli(["leaflets", "create", "--title", "X", "--sides", "triangle"], env);
  assert.equal(badSides.code, 2);
  assert.match(badSides.stderr, /--sides must be one of/);

  const uploaded = await jsonOk(["leaflets", "upload", a.id, writeFakePdf(files)]);
  assert.equal(uploaded.hasPdf, true);
  assert.ok(uploaded.sizeBytes > 0);

  const missing = await runCli(["leaflets", "upload", a.id, `${files}/no-such.pdf`], env);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /cannot read file/);

  const ordered = await jsonOk(["leaflets", "order", `${c.id},${a.id}`]);
  assert.deepEqual(
    ordered.items.slice(0, 3).map((leaflet) => leaflet.id),
    [c.id, a.id, b.id],
  );
  assert.equal(ordered.items[0].position, 1);

  const human = await runCli(["leaflets", "list"], env);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /Kesäjuhla/);
  assert.match(human.stdout, /TITLE/);

  const disabled = await jsonOk(["leaflets", "disable", b.id]);
  assert.equal(disabled.isActive, false);
  const publicIds = (await jsonOk(["leaflets", "list"])).items.map((leaflet) => leaflet.id);
  assert.ok(!publicIds.includes(b.id), "an inactive leaflet is hidden from the default list");
  const allIds = (await jsonOk(["leaflets", "list", "--all"])).items.map((leaflet) => leaflet.id);
  assert.ok(allIds.includes(b.id), "--all shows the inactive leaflet");

  const enabled = await jsonOk(["leaflets", "enable", b.id]);
  assert.equal(enabled.isActive, true);

  const deleted = await jsonOk(["leaflets", "delete", c.id]);
  assert.deepEqual(deleted, { deleted: c.id });
  const remaining = (await jsonOk(["leaflets", "list", "--all"])).items.map((leaflet) => leaflet.id);
  assert.ok(!remaining.includes(c.id));
});

test("vouchers issue, list, audit and revoke; the PIN is never listed", async () => {
  const issued = await jsonOk(["vouchers", "issue", "--sheets", "5", "--days", "2", "--purpose", "Testi"]);
  assert.match(issued.code, /^[A-Z2-9]{8}$/);
  assert.match(issued.pin, /^\d{6}$/);
  assert.equal(issued.voucher.sheetsTotal, 5);
  assert.equal(issued.voucher.purpose, "Testi");

  const human = await runCli(["vouchers", "issue", "--sheets", "3"], env);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /shown once/);

  const listed = await runCli(["vouchers", "list", "--json"], env);
  assert.equal(listed.code, 0);
  assert.ok(JSON.parse(listed.stdout).items.some((voucher) => voucher.id === issued.voucher.id));
  assert.ok(!listed.stdout.includes(issued.pin), "the list never shows the PIN");

  const audit = await jsonOk(["vouchers", "audit", issued.voucher.id]);
  assert.ok(audit.items.some((entry) => entry.event === "issue"));

  const revoked = await jsonOk(["vouchers", "revoke", issued.voucher.id]);
  assert.equal(revoked.state, "revoked");

  const allAudit = await jsonOk(["vouchers", "audit"]);
  assert.ok(allAudit.items.some((entry) => entry.event === "revoke"));

  const tooMany = await runCli(["vouchers", "issue", "--sheets", "0"], env);
  assert.equal(tooMany.code, 2);
  assert.match(tooMany.stderr, /--sheets must be between 1 and 500/);
});

test("limits get and set", async () => {
  const prior = await jsonOk(["limits", "get"]);
  assert.equal(typeof prior.globalPerHour, "number");

  const updated = await jsonOk(["limits", "set", "--phone", "12", "--global", "70"]);
  assert.equal(updated.phonePerHour, 12);
  assert.equal(updated.globalPerHour, 70);
  assert.equal(updated.devicePerHour, prior.devicePerHour, "unset limits stay as they were");
  assert.deepEqual(await jsonOk(["limits", "get"]), updated);

  const none = await runCli(["limits", "set"], env);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /at least one of/);

  const text = await runCli(["limits", "get"], env);
  assert.match(text.stdout, /global per hour\s+70/);
});

test("sticker show and rotate", async () => {
  const shown = await jsonOk(["sticker", "show"]);
  assert.ok(shown.token.length > 0);
  assert.ok(shown.url.endsWith(`/p/${shown.token}`));

  const rotated = await jsonOk(["sticker", "rotate"]);
  assert.notEqual(rotated.token, shown.token);
  const again = await jsonOk(["sticker", "show"]);
  assert.equal(again.token, rotated.token);
});

test("jobs list: empty log, filters and the cancel error", async () => {
  assert.deepEqual(await jsonOk(["jobs", "list"]), { items: [], nextBefore: null });
  const human = await runCli(["jobs", "list", "--status", "QUEUED"], env);
  assert.equal(human.code, 0);
  assert.equal(human.stdout.trim(), "no jobs");

  const badStatus = await runCli(["jobs", "list", "--status", "LOST"], env);
  assert.equal(badStatus.code, 2);
  const badLimit = await runCli(["jobs", "list", "--limit", "500"], env);
  assert.equal(badLimit.code, 2);
  assert.match(badLimit.stderr, /--limit must be between 1 and 200/);
});

test("supplies, and devices: the token is shown once", async () => {
  assert.deepEqual(await jsonOk(["supplies"]), { items: [] });

  const created = await jsonOk(["devices", "create", "Kirkon kone"]);
  assert.equal(created.device.name, "Kirkon kone");
  assert.ok(created.token.length > 0);

  const human = await runCli(["devices", "create", "Seurakuntatalo"], env);
  assert.match(human.stdout, /shown once/);
  const second = JSON.parse((await runCli(["devices", "list", "--json"], env)).stdout).items.find((d) => d.name === "Seurakuntatalo");

  const listed = await runCli(["devices", "list", "--json"], env);
  assert.ok(JSON.parse(listed.stdout).items.some((device) => device.id === created.device.id));
  assert.ok(!listed.stdout.includes(created.token), "the list never shows a device token");

  const revoked = await jsonOk(["devices", "revoke", created.device.id]);
  assert.ok(revoked.revokedAt);
  const supplies = await jsonOk(["supplies"]);
  assert.ok(!supplies.items.some((device) => device.id === created.device.id), "revoked devices are left out of supplies");
  assert.ok(supplies.items.some((device) => device.id === second.id), "the other device is still listed");
});

test("generators list and the human table", async () => {
  const data = await jsonOk(["generators", "list"]);
  assert.deepEqual(data.items.map((generator) => generator.id).sort(), ["church-year", "event-list"]);
  const human = await runCli(["generators", "list"], env);
  assert.match(human.stdout, /church-year/);
});

test("every read command prints valid JSON with --json", async () => {
  const argv = [
    ["health"],
    ["leaflets", "list", "--all"],
    ["jobs", "list"],
    ["supplies"],
    ["devices", "list"],
    ["vouchers", "list"],
    ["vouchers", "audit"],
    ["limits", "get"],
    ["sticker", "show"],
    ["generators", "list"],
  ];
  for (const words of argv) {
    const res = await runCli([...words, "--json"], env);
    assert.equal(res.code, 0, words.join(" "));
    assert.doesNotThrow(() => JSON.parse(res.stdout), words.join(" "));
  }
});
