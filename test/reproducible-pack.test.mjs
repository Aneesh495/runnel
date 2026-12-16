import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {compareArchives} from "./reproducible-pack.mjs";

test("release equality checks bytes, not a common filename or size", () => {
  const expected = Buffer.from([0x1f, 0x8b, 0x31, 0x00]);
  const different = Buffer.from([0x1f, 0x8b, 0x30, 0x00]);
  assert.throws(() => compareArchives(expected, different),
    /independent tarballs differ: [a-f0-9]{64} \(4 bytes\) vs [a-f0-9]{64} \(4 bytes\)/);
  assert.deepEqual(compareArchives(expected, Buffer.from(expected)), {
    sha256: createHash("sha256").update(expected).digest("hex"),
    size: expected.length,
  });
});
