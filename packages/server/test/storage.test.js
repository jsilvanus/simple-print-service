import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStorage } from "../src/storage.js";

test("local storage round-trips and rejects unsafe keys", async () => {
  const storage = new LocalStorage(mkdtempSync(join(tmpdir(), "sipsi-storage-")));
  await storage.put("leaflets/a/b.pdf", Buffer.from("%PDF-1.4"));
  assert.equal((await storage.get("leaflets/a/b.pdf")).toString(), "%PDF-1.4");
  await storage.remove("leaflets/a/b.pdf");
  await storage.remove("leaflets/a/b.pdf"); // removing twice is fine

  for (const key of ["../etc/passwd", "/abs/path", "a/../../b", "", "x y"]) {
    await assert.rejects(() => storage.put(key, Buffer.from("x")), /invalid storage key/, key);
  }
});
