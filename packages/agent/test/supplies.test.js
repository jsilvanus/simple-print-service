import { test } from "node:test";
import assert from "node:assert/strict";
import { suppliesMessage } from "../src/supplies.js";

test("clamps levels to 0..100 and keeps unknown levels as null", () => {
  const message = suppliesMessage({
    state: "idle",
    acceptingJobs: true,
    stateReasons: ["none"],
    markers: [
      { name: "Black", level: 140, color: "#000", type: "toner" },
      { name: "Cyan", level: null, color: null, type: null },
    ],
  });
  assert.equal(message.type, "supplies");
  assert.equal(message.markers[0].level, 100);
  assert.equal(message.markers[1].level, null);
});
