import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {test} from "node:test";
import {compareArchives} from "./reproducible-pack.mjs";

test("release equality checks bytes, not a common filename or size", () => {
  const expected = gzipSync(Buffer.alloc(1536));
  const different = gzipSync(Buffer.alloc(1536, 1));
  assert.throws(() => compareArchives(expected, different),
    /independent tarballs differ: [a-f0-9]{64} \(\d+ bytes\) vs [a-f0-9]{64} \(\d+ bytes\)/);
  assert.deepEqual(compareArchives(expected, Buffer.from(expected)), {
    sha256: createHash("sha256").update(expected).digest("hex"),
    size: expected.length,
  });
});

test("identical corrupted archives are not reproducibility evidence", () => {
  const valid = gzipSync(Buffer.alloc(1536));
  for (const broken of [Buffer.alloc(0), valid.subarray(0, valid.length - 3),
    gzipSync(Buffer.alloc(0)), gzipSync(Buffer.alloc(1024, 1))]) {
    assert.throws(() => compareArchives(broken, broken), /invalid release tarball/);
  }
  assert.equal(compareArchives(valid, valid).size, valid.length);
});
