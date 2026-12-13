import { test } from "node:test";
import assert from "node:assert/strict";
import { startServer, runCli } from "./helpers.js";
import { findCommand, parseCommandArgs } from "../src/cli.js";
import { commands } from "../src/commands/index.js";

const NOT_FOUND_ID = "00000000-0000-4000-8000-000000000000";

test("403 from the server: one-line message on stderr, exit 1, nothing on stdout", async () => {
  const server = await startServer({ resolveAdmin: () => false });
  try {
    const env = { SIPSI_URL: server.url, SIPSI_COOKIE: "sipsi_admin=not-valid" };
    const res = await runCli(["limits", "get"], env);
    assert.equal(res.code, 1);
    assert.equal(res.stderr, "sipsi: 403 admin sign-in required\n");
    assert.equal(res.stdout, "");
  } finally {
    await server.close();
  }
});

test("403 with --json: the error object on stdout, still exit 1", async () => {
  const server = await startServer({ resolveAdmin: () => false });
  try {
    const res = await runCli(["devices", "list", "--json"], { SIPSI_URL: server.url });
    assert.equal(res.code, 1);
    assert.deepEqual(JSON.parse(res.stdout), { error: "admin sign-in required", status: 403 });
  } finally {
    await server.close();
  }
});

test("404 from the server: exit 1 with the server's message", async () => {
  const server = await startServer({ resolveAdmin: () => true });
  try {
    const env = { SIPSI_URL: server.url, SIPSI_COOKIE: "sipsi_admin=x" };
    const cancel = await runCli(["jobs", "cancel", NOT_FOUND_ID], env);
    assert.equal(cancel.code, 1);
    assert.equal(cancel.stderr, "sipsi: 404 job not found\n");

    const enable = await runCli(["leaflets", "enable", NOT_FOUND_ID], env);
    assert.equal(enable.code, 1);
    assert.match(enable.stderr, /^sipsi: 404 leaflet not found\n$/);

    const revoke = await runCli(["devices", "revoke", NOT_FOUND_ID], env);
    assert.equal(revoke.code, 1);
    assert.match(revoke.stderr, /^sipsi: 404 /);
  } finally {
    await server.close();
  }
});

test("usage and configuration errors exit 2", async () => {
  const env = { SIPSI_URL: "http://127.0.0.1:9" };
  const unknown = await runCli(["printers", "list"], env);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown command: printers list/);

  const missingArg = await runCli(["devices", "revoke"], env);
  assert.equal(missingArg.code, 2);
  assert.equal(missingArg.stderr, "sipsi: missing argument <id>\n");

  const extraArg = await runCli(["health", "now"], env);
  assert.equal(extraArg.code, 2);
  assert.match(extraArg.stderr, /unexpected argument: now/);

  const badFlag = await runCli(["health", "--verbose"], env);
  assert.equal(badFlag.code, 2);

  const noUrl = await runCli(["health"], {});
  assert.equal(noUrl.code, 2);
  assert.match(noUrl.stderr, /SIPSI_URL is not set/);

  const badUrl = await runCli(["health"], { SIPSI_URL: "ftp://example.invalid" });
  assert.equal(badUrl.code, 2);
  assert.match(badUrl.stderr, /must start with http/);
});

test("an unreachable server exits 1 and names only the origin", async () => {
  const server = await startServer({ resolveAdmin: () => true });
  const url = server.url;
  await server.close();
  const res = await runCli(["health"], { SIPSI_URL: url, SIPSI_TOKEN: "tok-should-not-appear" });
  assert.equal(res.code, 1);
  assert.match(res.stderr, /^sipsi: cannot reach SiPSi at http:\/\/127\.0\.0\.1:\d+ /);
  assert.ok(!res.stderr.includes("tok-should-not-appear"));
});

test("credentials never appear in the output of a failed command", async () => {
  const server = await startServer({ resolveAdmin: () => false });
  try {
    const token = "tunnus-token-value-abc";
    const cookie = "sipsi_admin=cookie-value-xyz";
    const env = { SIPSI_URL: server.url, SIPSI_TOKEN: token, SIPSI_COOKIE: cookie };
    for (const words of [["limits", "get"], ["leaflets", "list", "--all"], ["supplies"]]) {
      const res = await runCli([...words, "--json"], env);
      const output = res.stdout + res.stderr;
      assert.ok(!output.includes(token), `${words.join(" ")} printed the token`);
      assert.ok(!output.includes("cookie-value-xyz"), `${words.join(" ")} printed the cookie`);
    }
  } finally {
    await server.close();
  }
});

test("every command accepts --json and every positional is parsed", () => {
  for (const command of commands) {
    const positionals = (command.args ?? []).filter((arg) => !arg.optional).map((arg) => arg.name);
    const argv = [...command.path, ...positionals.map(() => "value"), "--json"];
    assert.equal(findCommand(argv), command, command.usage);
    const { opts, args } = parseCommandArgs(command, argv);
    assert.equal(opts.json, true, command.usage);
    for (const name of positionals) assert.equal(args[name], "value");
  }
});

test("a command with a path of one word is not mistaken for a longer one", () => {
  assert.equal(findCommand(["vouchers"]), null);
  assert.equal(findCommand(["vouchers", "audit", "abc"]).path.join(" "), "vouchers audit");
  assert.equal(findCommand(["leaflets", "order", "a,b"]).path.join(" "), "leaflets order");
});
