import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { parseGrant, allows, serviceIdentity } from "../src/caller.js";
import { TokenRejected } from "../src/bearer-auth.js";
import {
  ADMIN,
  RESOURCE,
  leafletWithPdf,
  phoneCookie,
  serviceApp,
  serviceToken,
  sign,
  submit,
} from "./service-fixtures.js";

test("grant patterns: print:submit means every printer, print:submit:default is the one printer, others parse as no grant", () => {
  assert.deepEqual(parseGrant("print:submit"), { action: "submit", printer: "*" });
  assert.deepEqual(parseGrant("print:submit:*"), { action: "submit", printer: "*" });
  assert.deepEqual(parseGrant("print:read:office"), { action: "read", printer: "office" });
  assert.equal(parseGrant("print:submit:Hall"), null, "printer slugs are lowercase");
  assert.equal(parseGrant("print:submit:" + "a".repeat(33)), null, "printer slugs are at most 32 characters");
  assert.equal(parseGrant("print:nuke"), null, "unknown action");
  assert.equal(parseGrant("stt:use"), null);

  assert.equal(allows(["print:submit"], "submit"), true);
  assert.equal(allows(["print:submit:*"], "submit"), true);
  assert.equal(allows(["print:submit:default"], "submit"), true);
  assert.equal(allows(["print:submit:hall"], "submit"), false, "a grant for another printer does not cover the default one");
  assert.equal(allows(["print:read"], "submit"), false);
  assert.equal(allows(["print:submit:hall", "print:submit:default"], "submit"), true);
});

test("serviceIdentity needs client_id, the SiPSi audience, sub = client_id, a scope string and no user claims", () => {
  const good = { client_id: "sissi", sub: "sissi", aud: RESOURCE, scope: "print:submit", jti: "j1" };
  assert.deepEqual(serviceIdentity(good, RESOURCE), { clientId: "sissi", grants: ["print:submit"], jti: "j1" });
  assert.throws(() => serviceIdentity({ ...good, aud: "https://other.example" }, RESOURCE), TokenRejected);
  assert.doesNotThrow(() => serviceIdentity({ ...good, aud: ["https://other.example", RESOURCE] }, RESOURCE), "an array aud that names the resource is fine");
  assert.throws(() => serviceIdentity({ ...good, sub: "member-7" }, RESOURCE), TokenRejected);
  assert.throws(() => serviceIdentity({ ...good, groups: ["sipsi-admins"] }, RESOURCE), TokenRejected);
  assert.throws(() => serviceIdentity({ ...good, email: "a@example.org" }, RESOURCE), TokenRejected);
  assert.throws(() => serviceIdentity({ ...good, preferred_username: "x" }, RESOURCE), TokenRejected);
  assert.throws(() => serviceIdentity({ ...good, client_id: undefined }, RESOURCE), TokenRejected);
  assert.throws(() => serviceIdentity({ ...good, scope: undefined }, RESOURCE), TokenRejected);
});

test("a valid service token can submit; the job is for service:<client_id> and carries the actor", async () => {
  const { app } = await serviceApp({ serviceResource: RESOURCE });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const res = await submit(app, serviceToken(), { leafletId, copies: 2 });
  assert.equal(res.statusCode, 201);
  const job = res.json();
  assert.equal(job.sheets, 2);
  const admin = (await app.inject({ method: "GET", url: "/api/v1/admin/jobs", headers: ADMIN })).json();
  assert.equal(admin.items[0].scope, "service:sissi");
  assert.equal(admin.items[0].actor, "service:sissi");
});

test("wrong audience, expired, and a token from another issuer or key are refused with 401", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const body = { leafletId, copies: 1 };
  const cases = {
    "wrong audience": serviceToken({ aud: "https://elsewhere.example/api" }),
    expired: serviceToken({ exp: Math.floor(Date.now() / 1000) - 10 }),
    "wrong issuer": serviceToken({ iss: "https://evil.example" }),
    "forged signature": sign(
      { iss: "https://tunnus.example", sub: "sissi", client_id: "sissi", aud: RESOURCE, scope: "print:submit", exp: Math.floor(Date.now() / 1000) + 300 },
      { key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey },
    ),
  };
  for (const [name, token] of Object.entries(cases)) {
    const res = await submit(app, token, body);
    assert.equal(res.statusCode, 401, name);
    assert.equal(res.json().error, "invalid or expired token", name);
  }
});

test("a user token with a client_id is refused: user claims and a sub other than the client id", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const userWithClient = serviceToken({ sub: "member-1", groups: ["sipsi-admins"], email: "m@example.org" });
  const subMismatch = serviceToken({ sub: "member-1" });
  for (const token of [userWithClient, subMismatch]) {
    const res = await submit(app, token, { leafletId });
    assert.equal(res.statusCode, 401);
  }
  // The same user-style token without client_id is also not a service token.
  const plainUser = serviceToken({ client_id: undefined, sub: "member-1" });
  assert.equal((await submit(app, plainUser, { leafletId })).statusCode, 401);
});

test("a service token without the scope grant gets 403 with the body error \"scope\"", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const readOnly = serviceToken({ scope: "print:read" });
  const res = await submit(app, readOnly, { leafletId });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: "scope" });
  const listed = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: `Bearer ${readOnly}` } });
  assert.equal(listed.statusCode, 403);
  assert.deepEqual(listed.json(), { error: "scope" });
});

test("pattern scopes: print:submit:* and print:submit:default allow; print:submit:hall does not", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  assert.equal((await submit(app, serviceToken({ scope: "print:submit:*" }), { leafletId })).statusCode, 201);
  assert.equal((await submit(app, serviceToken({ scope: "print:submit:default" }), { leafletId })).statusCode, 201);
  assert.equal((await submit(app, serviceToken({ scope: "print:submit:hall" }), { leafletId })).statusCode, 403);
  assert.equal((await submit(app, serviceToken({ scope: "print:submit:Default" }), { leafletId })).statusCode, 403, "malformed pattern grants nothing");
});

test("the service leaflet list needs print:read; a service without it is refused", async () => {
  const { app } = await serviceApp();
  await leafletWithPdf(app, { title: "Sallittu", serviceAllowed: true });
  await leafletWithPdf(app, { title: "Ei sallittu" });
  const ok = await app.inject({ method: "GET", url: "/api/v1/service/leaflets", headers: { authorization: `Bearer ${serviceToken()}` } });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json().items.map((item) => item.title), ["Sallittu"]);
  const noRead = await app.inject({
    method: "GET",
    url: "/api/v1/service/leaflets",
    headers: { authorization: `Bearer ${serviceToken({ scope: "print:submit" })}` },
  });
  assert.equal(noRead.statusCode, 403);
  assert.deepEqual(noRead.json(), { error: "scope" });
});

test("service tokens are refused when SIPSI_SERVICE_RESOURCE is not set (401, nothing else changes)", async () => {
  const { app } = await serviceApp({ serviceResource: null });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  assert.equal((await submit(app, serviceToken(), { leafletId })).statusCode, 401);
});

test("a bearer header never falls back to the phone cookie: an invalid bearer is 401 even with a valid session", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: false });
  const cookie = await phoneCookie(app);
  const phoneOk = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 1 } });
  assert.equal(phoneOk.statusCode, 201, "a phone without a bearer still prints");
  const withBadBearer = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { cookie, authorization: "Bearer not-a-token" },
    payload: { leafletId, copies: 1 },
  });
  assert.equal(withBadBearer.statusCode, 401, "the cookie is not used");
  const withAdminJwtShape = await app.inject({
    method: "GET",
    url: "/api/v1/jobs",
    headers: { cookie, authorization: "Bearer aaa.bbb.ccc" },
  });
  assert.equal(withAdminJwtShape.statusCode, 401);
});

test("a service token is refused on phone-only routes (403 scope) and job reads are scoped to the client", async () => {
  const { app } = await serviceApp({ linkSecret: "link-secret-for-tests-0123456789" });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const link = await app.inject({
    method: "GET",
    url: `/api/v1/phone/leaflets/${leafletId}/download-link`,
    headers: { authorization: `Bearer ${serviceToken()}` },
  });
  assert.equal(link.statusCode, 403);
  assert.deepEqual(link.json(), { error: "scope" });

  const created = (await submit(app, serviceToken({ client_id: "sissi", sub: "sissi" }), { leafletId })).json();
  const other = await app.inject({
    method: "GET",
    url: `/api/v1/jobs/${created.id}`,
    headers: { authorization: `Bearer ${serviceToken({ client_id: "pitimer", sub: "pitimer" })}` },
  });
  assert.equal(other.statusCode, 404, "another client cannot read the job");
  const own = await app.inject({ method: "GET", url: `/api/v1/jobs/${created.id}`, headers: { authorization: `Bearer ${serviceToken()}` } });
  assert.equal(own.statusCode, 200);
});

test("the kill switch: SIPSI_SERVICE_PRINTING=off answers 503 to service callers; phones still print", async () => {
  const { app } = await serviceApp({ servicePrinting: "off" });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const refused = await submit(app, token, { leafletId });
  assert.equal(refused.statusCode, 503);
  const reads = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` } });
  assert.equal(reads.statusCode, 503);
  const invalid = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: "Bearer aaa.bbb.ccc" } });
  assert.equal(invalid.statusCode, 401, "an invalid token is still 401, not 503");
  const cookie = await phoneCookie(app);
  const phone = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 1 } });
  assert.equal(phone.statusCode, 201);
});

test("serviceAllowed gates service jobs: refused until the admin flags the leaflet, then allowed", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app);
  const token = serviceToken();
  const refused = await submit(app, token, { leafletId });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, "leaflet not allowed for services");

  const flagged = await app.inject({
    method: "PATCH",
    url: `/api/v1/admin/leaflets/${leafletId}`,
    headers: ADMIN,
    payload: { serviceAllowed: true },
  });
  assert.equal(flagged.statusCode, 200);
  assert.equal(flagged.json().serviceAllowed, true);
  assert.equal((await submit(app, token, { leafletId })).statusCode, 201);

  // Phones are not affected by the flag.
  const other = await leafletWithPdf(app, { title: "Muu" });
  const cookie = await phoneCookie(app);
  const phone = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId: other, copies: 1 } });
  assert.equal(phone.statusCode, 201);
  const badFlag = await app.inject({ method: "PATCH", url: `/api/v1/admin/leaflets/${leafletId}`, headers: ADMIN, payload: { serviceAllowed: "yes" } });
  assert.equal(badFlag.statusCode, 400);
});

test("token.rejected is audited at most one line per client per minute", async () => {
  const { app } = await serviceApp();
  const bad = serviceToken({ aud: "https://elsewhere.example/api" });
  for (let i = 0; i < 3; i += 1) await submit(app, bad, { leafletId: randomUUID() });
  const rows = (await app.inject({ method: "GET", url: "/api/v1/admin/audit?actorType=service", headers: ADMIN })).json().items;
  const rejected = rows.filter((row) => row.action === "token.rejected");
  assert.equal(rejected.length, 1, "one line for three rejections");
  assert.equal(rejected[0].actorId, "sissi");
  assert.equal(rejected[0].reason, "audience");
});

test("the Idempotency-Key is required for service callers and limited to 128 visible characters", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const missing = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId } });
  assert.equal(missing.statusCode, 400);
  const long = await submit(app, token, { leafletId }, { "idempotency-key": "k".repeat(129) });
  assert.equal(long.statusCode, 400);
  const atLimit = await submit(app, token, { leafletId }, { "idempotency-key": "k".repeat(128) });
  assert.equal(atLimit.statusCode, 201);
});
