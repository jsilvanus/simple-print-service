import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGE_NAME, isPositiveInteger } from "./index.js";

test("package name is exported", () => {
  assert.equal(PACKAGE_NAME, "@simple-print/core");
});

test("isPositiveInteger accepts only positive whole numbers", () => {
  assert.equal(isPositiveInteger(1), true);
  assert.equal(isPositiveInteger(20), true);
  assert.equal(isPositiveInteger(0), false);
  assert.equal(isPositiveInteger(-3), false);
  assert.equal(isPositiveInteger(1.5), false);
  assert.equal(isPositiveInteger("5"), false);
});
