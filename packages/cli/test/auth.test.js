import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpError } from "@simple-print/server/src/errors.js";
import { startServer, runCli } from "./helpers.js";

const COOKIE = "sipsi_admin=session-ok";
const TOKEN = "good-token";

// Admin routes accept only the session cookie; the leaflet routes accept the bearer token
// (here a stand-in verifier, as the server does when SIPSI_TUNNUS_ISSUER is set).
async function startProtected() {
  return startServer({
    resolveAdmin: (request) => request.headers.cookie === COOKIE,
    verifyBearer: async (request) => {
      const header = request.headers.authorization;
      if (!header) throw new HttpError(401, "missing bearer token");
      if (header !== `Bearer ${TOKEN}`) throw new HttpError(401, "invalid or expired token");
    },
  });
}

test("SIPSI_COOKIE opens the admin routes", async () => {
  const server = await startProtected();
  try {
    const withCookie = await runCli(["limits", "get"], { SIPSI_URL: server.url, SIPSI_COOKIE: COOKIE });
    assert.equal(withCookie.code, 0, withCookie.stderr);
    const without = await runCli(["limits", "get"], { SIPSI_URL: server.url });
    assert.equal(without.code, 1);
    assert.equal(without.stderr, "sipsi: 403 admin sign-in required\n");
  } finally {
    await server.close();
  }
});

test("SIPSI_TOKEN is sent as a bearer token to the leaflet routes", async () => {
  const server = await startProtected();
  try {
    const env = { SIPSI_URL: server.url, SIPSI_TOKEN: TOKEN };
    const created = await runCli(["leaflets", "create", "--title", "Bearer", "--json"], env);
    assert.equal(created.code, 0, created.stderr);
    assert.equal(JSON.parse(created.stdout).title, "Bearer");

    const noToken = await runCli(["leaflets", "create", "--title", "Nope"], { SIPSI_URL: server.url });
    assert.equal(noToken.code, 1);
    assert.equal(noToken.stderr, "sipsi: 401 missing bearer token\n");

    const wrongToken = await runCli(["leaflets", "create", "--title", "Nope"], { SIPSI_URL: server.url, SIPSI_TOKEN: "other" });
    assert.equal(wrongToken.stderr, "sipsi: 401 invalid or expired token\n");
  } finally {
    await server.close();
  }
});

test("--all needs the bearer token here: the cookie alone is refused once bearer checks are on", async () => {
  const server = await startProtected();
  try {
    const cookieOnly = await runCli(["leaflets", "list", "--all"], { SIPSI_URL: server.url, SIPSI_COOKIE: COOKIE });
    assert.equal(cookieOnly.code, 1);
    const withToken = await runCli(["leaflets", "list", "--all"], { SIPSI_URL: server.url, SIPSI_TOKEN: TOKEN });
    assert.equal(withToken.code, 0, withToken.stderr);
  } finally {
    await server.close();
  }
});

test("both credentials can be set: each route takes the one it accepts", async () => {
  const server = await startProtected();
  try {
    const env = { SIPSI_URL: server.url, SIPSI_TOKEN: TOKEN, SIPSI_COOKIE: COOKIE };
    assert.equal((await runCli(["leaflets", "create", "--title", "Both"], env)).code, 0);
    assert.equal((await runCli(["sticker", "show"], env)).code, 0);
    assert.equal((await runCli(["health"], { SIPSI_URL: server.url })).code, 0, "health needs no credentials");
  } finally {
    await server.close();
  }
});
