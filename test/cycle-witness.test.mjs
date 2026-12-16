import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const job = (id, needs = []) => ({id, needs, condition: "all-succeeded", observation: "unknown"});

function diagnostic(rows) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-cycle-"));
  try {
    const path = join(dir, "snapshot.json");
    writeFileSync(path, JSON.stringify({version: 1, jobs: rows}));
    const result = spawnSync(process.execPath, ["bin/runnel.mjs", "explain", path],
      {encoding: "utf8", timeout: 10_000});
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    return result.stderr;
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test("a cycle diagnostic identifies actual edges and separates dependent jobs", () => {
  const rows = [job("00-publish", ["b"]), job("a", ["b", "done"]), job("b", ["a"]), job("done")];
  const message = diagnostic(rows);
  assert.match(message, /cycle witness \["b","a","b"\]/);
  assert.match(message, /unresolved jobs \["00-publish","a","b"\]/);
  assert.equal(message, diagnostic(rows.toReversed().map(row => ({...row, needs: row.needs.toReversed()}))));
});

test("self-dependencies are reported as one closed edge", () => {
  assert.match(diagnostic([job("self", ["self"])]), /cycle witness \["self","self"\]/);
});

test("a long dependent tail is not included in the cyclic witness", () => {
  const tails = Array.from({length: 12_000}, (_, i) => {
    const id = String(i).padStart(5, "0");
    return job(id, [i === 11_999 ? "root" : String(i + 1).padStart(5, "0")]);
  });
  const message = diagnostic([...tails, job("root", ["other"]), job("other", ["root"])]);
  assert.match(message, /cycle witness \["root","other","root"\]/);
  assert.match(message, /unresolved jobs \["00000","00001"/);
});
