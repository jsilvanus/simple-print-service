import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";
import { LocalStorage } from "../src/storage.js";
import { makeDb, makeTestApp } from "./helpers.js";

const ADMIN = { resolveAdmin: () => true };

test("the sticker token is created on first start and kept on the next start", async () => {
  const db = await makeDb();
  const dir = mkdtempSync(join(tmpdir(), "sipsi-sticker-"));
  const first = await buildApp({ db, storage: new LocalStorage(dir), resolveAdmin: () => true });
  const token = (await first.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json().token;
  assert.ok(token.length >= 32, "the token is long enough to be unguessable");

  const second = await buildApp({ db, storage: new LocalStorage(dir), resolveAdmin: () => true });
  const again = (await second.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json().token;
  assert.equal(again, token, "a restart does not change the sticker URL");
});

test("the admin sticker endpoints return the token and the full URL, admin only", async () => {
  const { app } = await makeTestApp({ publicUrl: "https://print.example.org/" });
  const denied = await app.inject({ method: "GET", url: "/api/v1/admin/sticker" });
  assert.equal(denied.statusCode, 403);
  const deniedRotate = await app.inject({ method: "POST", url: "/api/v1/admin/sticker/rotate" });
  assert.equal(deniedRotate.statusCode, 403);

  const { app: admin } = await makeTestApp({ ...ADMIN, publicUrl: "https://print.example.org/" });
  const body = (await admin.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  assert.match(body.token, /^[A-Za-z0-9_-]+$/);
  assert.equal(body.url, `https://print.example.org/p/${body.token}`);
});

test("without a public URL the sticker URL is the path alone", async () => {
  const { app } = await makeTestApp(ADMIN);
  const body = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  assert.equal(body.url, `/p/${body.token}`);
});

test("the sticker page is served at /p/<token>; a wrong token is 404", async () => {
  const { app } = await makeTestApp(ADMIN);
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  const ok = await app.inject({ method: "GET", url: `/p/${token}` });
  assert.equal(ok.statusCode, 200);
  assert.match(ok.headers["content-type"], /text\/html/);
  const wrong = await app.inject({ method: "GET", url: "/p/not-the-token" });
  assert.equal(wrong.statusCode, 404);
  const none = await app.inject({ method: "GET", url: "/p/" });
  assert.equal(none.statusCode, 404);
});

test("rotating the sticker makes the old URL 404 and the new one work", async () => {
  const { app } = await makeTestApp(ADMIN);
  const old = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json().token;
  const rotated = await app.inject({ method: "POST", url: "/api/v1/admin/sticker/rotate" });
  assert.equal(rotated.statusCode, 200);
  const fresh = rotated.json();
  assert.notEqual(fresh.token, old);
  assert.equal((await app.inject({ method: "GET", url: `/p/${old}` })).statusCode, 404, "the old URL stops working");
  assert.equal((await app.inject({ method: "GET", url: `/p/${fresh.token}` })).statusCode, 200);
});
