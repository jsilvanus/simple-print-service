import { test } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createBearerAuth } from "../src/bearer-auth.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

function makeMockRenderer(pageCount = 3) {
  return {
    async getPageCount() {
      return pageCount;
    },
    async renderPagePng(_buf, page) {
      if (page < 1 || page > pageCount) return null;
      return Buffer.from(`PNG-PAGE-${page}`);
    },
  };
}

function makeJwtHelper() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
  const issuer = "https://tunnus.example.test";

  function signToken(claims) {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const sig = signer.sign(privateKey).toString("base64url");
    return `${header}.${payload}.${sig}`;
  }

  async function fetchImpl(url) {
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify({ jwks_uri: `${issuer}/jwks.json` }), { status: 200 });
    }
    if (url === `${issuer}/jwks.json`) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }

  return { issuer, signToken, fetchImpl };
}

test("designId validation, ?q search, pageCount, thumbnail, and page images", async () => {
  const { app } = await makeTestApp({ pdfRenderer: makeMockRenderer(3) });

  const bad = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Bad", designId: "x" },
  });
  assert.equal(bad.statusCode, 400);

  const created = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Joulujuhla", description: "Kutsu kirkkoon", designId: "DAGabc123" },
  });
  assert.equal(created.statusCode, 201);
  const leaflet = created.json();
  assert.equal(leaflet.designId, "DAGabc123");
  assert.equal(leaflet.pageCount, null);
  assert.equal(leaflet.thumbnailUrl, null);
  assert.equal(leaflet.pdfUrl, null);

  await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Kevätretki", description: "Retki", designId: "DAGxyz999" },
  });

  const searchByDesign = await app.inject({ method: "GET", url: "/api/v1/leaflets?q=dagabc" });
  assert.equal(searchByDesign.json().items.length, 1);
  assert.equal(searchByDesign.json().items[0].id, leaflet.id);

  const searchByTitle = await app.inject({ method: "GET", url: "/api/v1/leaflets?q=retki" });
  assert.equal(searchByTitle.json().items.length, 1);

  const up = await app.inject({
    method: "PUT",
    url: `/api/v1/leaflets/${leaflet.id}/pdf`,
    ...multipartFile("file", fakePdf(250)),
  });
  assert.equal(up.statusCode, 200);
  const updated = up.json();
  assert.equal(updated.pageCount, 3);
  assert.equal(updated.thumbnailUrl, `/api/v1/leaflets/${leaflet.id}/thumbnail`);
  assert.equal(updated.pdfUrl, `/api/v1/leaflets/${leaflet.id}/pdf`);

  const thumb = await app.inject({ method: "GET", url: updated.thumbnailUrl });
  assert.equal(thumb.statusCode, 200);
  assert.equal(thumb.headers["content-type"], "image/png");
  assert.equal(thumb.rawPayload.toString(), "PNG-PAGE-1");

  const page2 = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}/pages/2/image` });
  assert.equal(page2.statusCode, 200);
  assert.equal(page2.headers["content-type"], "image/png");
  assert.equal(page2.rawPayload.toString(), "PNG-PAGE-2");

  const pageOut = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}/pages/4/image` });
  assert.equal(pageOut.statusCode, 404);
});

test("Bearer JWT auth protects mutations and includeInactive=true while allowing active-only GET", async () => {
  const { issuer, signToken, fetchImpl } = makeJwtHelper();
  const bearer = createBearerAuth({ issuer, adminGroup: "sipsi-admins", fetchImpl });
  const { app } = await makeTestApp({ verifyBearer: bearer.verifyRequest });

  const nowSec = Math.floor(Date.now() / 1000);
  const adminToken = signToken({ iss: issuer, sub: "u1", groups: ["sipsi-admins"], exp: nowSec + 300 });
  const userToken = signToken({ iss: issuer, sub: "u2", groups: ["other"], exp: nowSec + 300 });
  const expiredToken = signToken({ iss: issuer, sub: "u1", groups: ["sipsi-admins"], exp: nowSec - 10 });

  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "X" } })).statusCode, 401);

  assert.equal(
    (await app.inject({
      method: "POST",
      url: "/api/v1/leaflets",
      headers: { authorization: `Bearer ${expiredToken}` },
      payload: { title: "X" },
    })).statusCode,
    401,
  );

  assert.equal(
    (await app.inject({
      method: "POST",
      url: "/api/v1/leaflets",
      headers: { authorization: `Bearer ${userToken}` },
      payload: { title: "X" },
    })).statusCode,
    403,
  );

  const ok = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { title: "Allowed" },
  });
  assert.equal(ok.statusCode, 201);

  const inc = await app.inject({
    method: "GET",
    url: "/api/v1/leaflets?includeInactive=true",
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(inc.statusCode, 200);
  assert.equal(inc.json().items.length, 1);
});

test("publish groups (SIPSI_PUBLISH_GROUPS) may manage leaflets with a bearer token; other groups may not", async () => {
  const { issuer, signToken, fetchImpl } = makeJwtHelper();
  const bearer = createBearerAuth({
    issuer,
    adminGroup: "sipsi-admins",
    publishGroups: ["parish/riihimaki/canva-write"],
    fetchImpl,
  });
  const { app } = await makeTestApp({ verifyBearer: bearer.verifyRequest });
  const exp = Math.floor(Date.now() / 1000) + 300;
  const post = (token) =>
    app.inject({
      method: "POST",
      url: "/api/v1/leaflets",
      headers: { authorization: `Bearer ${token}` },
      payload: { title: "X" },
    });
  assert.equal((await post(signToken({ iss: issuer, sub: "a", groups: ["sipsi-admins"], exp }))).statusCode, 201);
  assert.equal((await post(signToken({ iss: issuer, sub: "b", groups: ["parish/riihimaki/canva-write"], exp }))).statusCode, 201);
  assert.equal((await post(signToken({ iss: issuer, sub: "c", groups: ["other"], exp }))).statusCode, 403);
});
