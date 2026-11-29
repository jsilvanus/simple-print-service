import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";
import { signLeafletLink } from "../src/signing.js";

const SECRET = "test-link-secret";

async function leafletWithPdf(app) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Linkki" } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(90)) });
  return id;
}

test("a valid signed link downloads the PDF without a session", async () => {
  const { app } = await makeTestApp({ linkSecret: SECRET });
  const id = await leafletWithPdf(app);
  const expires = Math.floor(Date.now() / 1000) + 300;
  const sig = signLeafletLink(SECRET, id, expires);
  const res = await app.inject({ method: "GET", url: `/api/v1/signed/leaflets/${id}?exp=${expires}&sig=${sig}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["content-type"], "application/pdf");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.rawPayload.length, 90);
});

test("expired, tampered or missing signatures are refused with 403", async () => {
  const { app } = await makeTestApp({ linkSecret: SECRET });
  const id = await leafletWithPdf(app);
  const past = Math.floor(Date.now() / 1000) - 5;
  const oldSig = signLeafletLink(SECRET, id, past);
  const expired = await app.inject({ method: "GET", url: `/api/v1/signed/leaflets/${id}?exp=${past}&sig=${oldSig}` });
  assert.equal(expired.statusCode, 403);

  const future = Math.floor(Date.now() / 1000) + 300;
  const wrongSecret = signLeafletLink("other", id, future);
  const tampered = await app.inject({ method: "GET", url: `/api/v1/signed/leaflets/${id}?exp=${future}&sig=${wrongSecret}` });
  assert.equal(tampered.statusCode, 403);

  const bare = await app.inject({ method: "GET", url: `/api/v1/signed/leaflets/${id}` });
  assert.equal(bare.statusCode, 403);
});

test("signed links are off when no secret is configured", async () => {
  const { app } = await makeTestApp();
  const id = await leafletWithPdf(app);
  const res = await app.inject({ method: "GET", url: `/api/v1/signed/leaflets/${id}?exp=9999999999&sig=${"0".repeat(64)}` });
  assert.equal(res.statusCode, 404);
});
