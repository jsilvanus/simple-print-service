import { test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../src/rate-limit.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

test("the limiter allows `limit` hits per window per key, then refuses with a retry time", () => {
  let t = 1_000_000;
  const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => t });
  assert.deepEqual(limiter.hit("a"), { ok: true });
  assert.deepEqual(limiter.hit("a"), { ok: true });
  assert.deepEqual(limiter.hit("a"), { ok: true });
  const refused = limiter.hit("a");
  assert.equal(refused.ok, false);
  assert.equal(refused.retryAfterSeconds, 60);
  assert.deepEqual(limiter.hit("b"), { ok: true }, "another key has its own count");
  t += 30_000;
  assert.equal(limiter.hit("a").retryAfterSeconds, 30);
  t += 30_000;
  assert.deepEqual(limiter.hit("a"), { ok: true }, "a new window starts after a minute");
});

test("the sticker page answers 429 past the per-minute limit", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => true, sessionSecret: "session-secret-for-tests-0123456789", rateLimitPerMinute: 2 });
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  assert.equal((await app.inject({ method: "GET", url: `/p/${token}` })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `/p/${token}` })).statusCode, 200);
  const limited = await app.inject({ method: "GET", url: `/p/${token}` });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers["retry-after"]) >= 1);
  // Other routes are not limited.
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/health" })).statusCode, 200);
});

test("job creation answer 429 past the per-minute limit; job reads are not limited", async () => {
  const { app } = await makeTestApp({
    rateLimitPerMinute: 2,
    resolveScope: async (request) => request.headers["x-test-scope"] ?? null,
  });
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Raja" } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(40)) });
  const h = { "x-test-scope": "device:kiosk" };
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId: id } })).statusCode, 201);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId: id } })).statusCode, 201);
  const limited = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId: id } });
  assert.equal(limited.statusCode, 429);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/jobs", headers: h })).statusCode, 200);
});
