import { test } from "node:test";
import assert from "node:assert/strict";
import { GROUP, OP, attr, attributeValues, decodeResponse, encodeRequest } from "../src/ipp/codec.js";

test("request encodes header, groups and document; decodes back", () => {
  const pdf = Buffer.from("%PDF-1.7 test");
  const body = encodeRequest({
    operation: OP.PRINT_JOB,
    requestId: 7,
    groups: [
      { tag: GROUP.OPERATION, attributes: [attr.charset("attributes-charset", "utf-8"), attr.text("job-name", "Äiti")] },
      { tag: GROUP.JOB, attributes: [attr.integer("copies", 3), attr.keyword("sides", "one-sided")] },
    ],
    document: pdf,
  });
  assert.equal(body.readUInt16BE(2), OP.PRINT_JOB);
  assert.equal(body.readInt32BE(4), 7);
  assert.ok(body.subarray(body.length - pdf.length).equals(pdf));

  const parsed = decodeResponse(body);
  assert.equal(parsed.groups.length, 2);
  assert.deepEqual(attributeValues(parsed, GROUP.OPERATION, "job-name"), ["Äiti"]);
  assert.deepEqual(attributeValues(parsed, GROUP.JOB, "copies"), [3]);
  assert.deepEqual(attributeValues(parsed, GROUP.JOB, "sides"), ["one-sided"]);
});

test("additional values with an empty name join the previous attribute", () => {
  const body = encodeRequest({
    operation: 0,
    groups: [{ tag: GROUP.PRINTER, attributes: [{ name: "marker-levels", tag: 0x21, values: [10, 20, -2] }] }],
  });
  assert.deepEqual(attributeValues(decodeResponse(body), GROUP.PRINTER, "marker-levels"), [10, 20, -2]);
});

test("decodeResponse rejects a truncated body", () => {
  assert.throws(() => decodeResponse(Buffer.from([1, 1, 0])), /too short/);
});
