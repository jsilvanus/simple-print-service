import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapIndex, pagesOf, nextPage, rotationWanted, dotLabel, pageLabel, countLabel, ROTATE_MS, TURN_MS } from "../src/phone-carousel.js";

const RUNNING = { on: true, reduced: false, pages: 3, hovered: false, focused: false, modal: false, visible: true, hidden: false };

test("the rotation and turn timings: a page every 4 s, a 500 ms turn", () => {
  assert.equal(ROTATE_MS, 4000);
  assert.equal(TURN_MS, 500);
});

test("wrapIndex wraps both ways in a ring and is 0 for an empty ring", () => {
  assert.equal(wrapIndex(0, 3), 0);
  assert.equal(wrapIndex(2, 3), 2);
  assert.equal(wrapIndex(3, 3), 0, "past the end goes to the start");
  assert.equal(wrapIndex(-1, 3), 2, "before the start goes to the end");
  assert.equal(wrapIndex(-4, 3), 2);
  assert.equal(wrapIndex(5, 1), 0);
  assert.equal(wrapIndex(7, 0), 0, "empty ring");
  assert.equal(wrapIndex(1, -2), 0, "negative count");
});

test("pagesOf counts only leaflets with more than one page", () => {
  assert.equal(pagesOf(null), 1);
  assert.equal(pagesOf(undefined), 1);
  assert.equal(pagesOf({}), 1, "unknown page count shows the cover");
  assert.equal(pagesOf({ pageCount: null }), 1);
  assert.equal(pagesOf({ pageCount: 0 }), 1);
  assert.equal(pagesOf({ pageCount: 1 }), 1, "single page");
  assert.equal(pagesOf({ pageCount: 4 }), 4);
  assert.equal(pagesOf({ pageCount: "3" }), 3);
  assert.equal(pagesOf({ pageCount: 2.7 }), 2);
});

test("nextPage moves through pages 1..n and wraps after the last page", () => {
  assert.equal(nextPage(1, 1), 1, "single page stays on the cover");
  assert.equal(nextPage(1, 0), 1);
  assert.equal(nextPage(1, 3), 2);
  assert.equal(nextPage(2, 3), 3);
  assert.equal(nextPage(3, 3), 1, "wraps to page 1");
  let page = 1;
  const seen = [];
  for (let i = 0; i < 7; i++) {
    page = nextPage(page, 3);
    seen.push(page);
  }
  assert.deepEqual(seen, [2, 3, 1, 2, 3, 1, 2]);
});

test("rotation runs only for a multi-page leaflet with the toggle on, no motion reduction and nothing pausing it", () => {
  assert.equal(rotationWanted(RUNNING), true);
  assert.equal(rotationWanted({ ...RUNNING, on: false }), false, "toggle off");
  assert.equal(rotationWanted({ ...RUNNING, reduced: true }), false, "reduce motion on");
  assert.equal(rotationWanted({ ...RUNNING, pages: 1 }), false, "single page");
  assert.equal(rotationWanted({ ...RUNNING, hovered: true }), false, "hover pauses");
  assert.equal(rotationWanted({ ...RUNNING, focused: true }), false, "focus in the carousel pauses");
  assert.equal(rotationWanted({ ...RUNNING, modal: true }), false, "print dialog open pauses");
  assert.equal(rotationWanted({ ...RUNNING, visible: false }), false, "gallery view is showing");
  assert.equal(rotationWanted({ ...RUNNING, hidden: true }), false, "document hidden");
});

test("the screen reader labels: dots, page position and the heading count", () => {
  assert.equal(dotLabel(2, "Kesän esite"), "Esite 2: Kesän esite");
  assert.equal(pageLabel(2, 4), "Sivu 2 / 4");
  assert.equal(countLabel(0, 3), " – esite 1/3", "the heading reads Esitteet – esite 1/3");
  assert.equal(countLabel(2, 3), " – esite 3/3");
});
