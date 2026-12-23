import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {test} from "node:test";
import {compareArchives} from "./reproducible-pack.mjs";

function memberTar() {
  const header = Buffer.alloc(512);
  header.write("package/package.json");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write("00000000002\0", 124);
  header.write("00000000000\0", 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\0", 257);
  header.write("00", 263);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const contents = Buffer.alloc(512);
  contents.write("{}");
  return Buffer.concat([header, contents, Buffer.alloc(1024)]);
}

test("release equality checks bytes, not a common filename or size", () => {
  const expected = gzipSync(memberTar());
  const different = gzipSync(Buffer.alloc(2048, 1));
  assert.throws(() => compareArchives(expected, different),
    /independent tarballs differ: [a-f0-9]{64} \(\d+ bytes\) vs [a-f0-9]{64} \(\d+ bytes\)/);
  assert.deepEqual(compareArchives(expected, Buffer.from(expected)), {
    sha256: createHash("sha256").update(expected).digest("hex"),
    size: expected.length,
  });
});

test("identical corrupted archives are not reproducibility evidence", () => {
  const valid = gzipSync(memberTar());
  for (const broken of [Buffer.alloc(0), valid.subarray(0, valid.length - 3),
    gzipSync(Buffer.alloc(0)), gzipSync(Buffer.alloc(1024, 1)),
    gzipSync(Buffer.alloc(1536)), gzipSync(Buffer.concat([Buffer.alloc(512, 1), Buffer.alloc(1024)]))]) {
    assert.throws(() => compareArchives(broken, broken), /invalid release tarball/);
  }
  const corrupted = memberTar();
  corrupted[0] ^= 1; // A header mutation preserves length and end blocks.
  const bad = gzipSync(corrupted);
  assert.throws(() => compareArchives(bad, bad), /invalid release tarball/);
  // A validly checksummed header can still claim data beyond the archive.
  const truncated = memberTar();
  truncated.write("00000077777\0", 124);
  truncated.fill(32, 148, 156);
  const sum = truncated.subarray(0, 512).reduce((total, byte) => total + byte, 0);
  truncated.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const missing = gzipSync(truncated);
  assert.throws(() => compareArchives(missing, missing), /truncated tar member/);
  assert.equal(compareArchives(valid, valid).size, valid.length);
});
