import { test } from "node:test";
import assert from "node:assert/strict";
import { adminFromEnv } from "../src/admin-env.js";

const full = {
  SIPSI_TUNNUS_ISSUER: "https://issuer.example",
  SIPSI_TUNNUS_CLIENT_ID: "sipsi",
  SIPSI_TUNNUS_CLIENT_SECRET: "secret",
  SIPSI_PUBLIC_URL: "https://print.example",
  SIPSI_ADMIN_GROUP: "sipsi-admin",
  SIPSI_SESSION_SECRET: "x".repeat(40),
};

test("no settings: admin stays closed and the log names what is missing", () => {
  const lines = [];
  assert.equal(adminFromEnv({}, { log: (m) => lines.push(m) }), null);
  assert.match(lines[0], /missing SIPSI_TUNNUS_ISSUER/);
});

test("one setting missing keeps admin closed", () => {
  const env = { ...full, SIPSI_ADMIN_GROUP: "" };
  assert.equal(adminFromEnv(env, { log: () => {} }), null);
});

test("full settings build a resolver that answers no without a session cookie", () => {
  const admin = adminFromEnv(full, { log: () => {} });
  assert.ok(admin);
  assert.equal(admin.resolveAdmin({ headers: {} }), false);
  assert.equal(admin.resolveAdmin({ headers: { cookie: "sipsi_admin=forged.value" } }), false);
  assert.equal(admin.adminAuth.secure, true);
});

test("a short session secret is refused at startup", () => {
  assert.throws(() => adminFromEnv({ ...full, SIPSI_SESSION_SECRET: "short" }, { log: () => {} }));
});

test("a path prefix on the public URL is kept in the callback and the redirect", () => {
  const admin = adminFromEnv({ ...full, SIPSI_PUBLIC_URL: "https://kehitys.example/sipsi/" }, { log: () => {} });
  assert.equal(admin.adminAuth.basePath, "/sipsi");
});
