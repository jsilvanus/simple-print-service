import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, readConfig } from "../src/client.js";
import { ApiError, ConfigError } from "../src/errors.js";

/** A fetch stand-in that records what was sent and answers with the given response. */
function fakeFetch(respond) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return respond(String(url), init);
  };
  return { fetchImpl, calls };
}

const json = (status, body) =>
  new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

test("readConfig: requires an http(s) SIPSI_URL and trims the base", () => {
  assert.throws(() => readConfig({}), ConfigError);
  assert.throws(() => readConfig({ SIPSI_URL: "not a url" }), /not a valid URL/);
  assert.throws(() => readConfig({ SIPSI_URL: "ftp://host" }), /must start with http/);
  assert.deepEqual(readConfig({ SIPSI_URL: "https://sipsi.example/sipsi//" }), {
    baseUrl: "https://sipsi.example/sipsi",
    token: null,
    cookie: null,
  });
  assert.deepEqual(readConfig({ SIPSI_URL: "http://127.0.0.1:3000", SIPSI_TOKEN: " t ", SIPSI_COOKIE: "" }), {
    baseUrl: "http://127.0.0.1:3000",
    token: "t",
    cookie: null,
  });
});

test("the client sends the bearer and cookie headers only when set", async () => {
  const { fetchImpl, calls } = fakeFetch(() => json(200, { status: "ok" }));
  await createClient({ baseUrl: "http://h", token: "tok", cookie: "sipsi_admin=c", fetchImpl }).get("/api/v1/health");
  assert.equal(calls[0].init.headers.authorization, "Bearer tok");
  assert.equal(calls[0].init.headers.cookie, "sipsi_admin=c");

  await createClient({ baseUrl: "http://h", fetchImpl }).get("/api/v1/health");
  assert.equal(calls[1].init.headers.authorization, undefined);
  assert.equal(calls[1].init.headers.cookie, undefined);
});

test("query values are encoded and empty ones are left out", async () => {
  const { fetchImpl, calls } = fakeFetch(() => json(200, { items: [] }));
  await createClient({ baseUrl: "http://h", fetchImpl }).get("/api/v1/admin/jobs", {
    status: "QUEUED",
    limit: 5,
    before: undefined,
    scope: "",
  });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("status"), "QUEUED");
  assert.equal(url.searchParams.get("limit"), "5");
  assert.equal(url.searchParams.has("before"), false);
  assert.equal(url.searchParams.has("scope"), false);
});

test("a JSON body is sent with its content type; an empty answer gives null", async () => {
  const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const result = await createClient({ baseUrl: "http://h", fetchImpl }).post("/api/v1/leaflets/x/disable", { a: 1 });
  assert.equal(result, null);
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.equal(calls[0].init.body, '{"a":1}');
});

test("an error status becomes an ApiError with the server's message", async () => {
  const client = createClient({ baseUrl: "http://h", fetchImpl: fakeFetch(() => json(404, { error: "leaflet not found" })).fetchImpl });
  await assert.rejects(client.get("/api/v1/leaflets/x"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 404);
    assert.equal(error.message, "leaflet not found");
    return true;
  });

  const plain = createClient({ baseUrl: "http://h", fetchImpl: fakeFetch(() => new Response("<html>", { status: 502 })).fetchImpl });
  await assert.rejects(plain.get("/x"), (error) => error.status === 502 && error.message === "HTTP 502");
});

test("a network failure is an ApiError with status null and no path in the message", async () => {
  const client = createClient({
    baseUrl: "http://sipsi.internal:3000/sipsi",
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(client.get("/api/v1/secret/path"), (error) => {
    assert.equal(error.status, null);
    assert.equal(error.message, "cannot reach SiPSi at http://sipsi.internal:3000 (fetch failed)");
    return true;
  });
});
