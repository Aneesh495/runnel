import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const map = "examples/actions/map.json";
const pages = ["examples/actions/page-1.json", "examples/actions/page-2.json"];
const cli = (...args) =>
  spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {encoding: "utf8"});
const accepted = result => {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
};
const rejected = (result, pattern) => {
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, pattern);
};
const record = (...args) => cli("record-actions", ...args);
const importRecorded = (...args) => cli("import-recorded-actions", ...args);

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-actions-record-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return (name, contents) => {
    const file = join(dir, name);
    writeFileSync(file, contents);
    return file;
  };
}

test("records deterministically and imports the same JSON as the ordinary action importer", t => {
  const create = scratch(t);
  const data = accepted(record("750001", "1", map, ...pages));
  const manifest = JSON.parse(data);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.run_id, 750001);
  assert.equal(manifest.attempt, 1);
  assert.match(manifest.mapping_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.page_sha256.length, 2);
  assert.equal(accepted(record("750001", "1", map, ...pages)), data);
  const renamed = create("another-page-name.json", readFileSync(pages[0]));
  const recordFile = create("manifest.json", data);
  assert.equal(
    accepted(importRecorded(recordFile, map, renamed, pages[1])),
    accepted(cli("import-actions", map, ...pages)),
  );
});

test("detects page edits even when the valid JSON still describes the same jobs", t => {
  const create = scratch(t);
  const recordFile = create("manifest.json", accepted(record("750001", "1", map, ...pages)));
  const edited = create("edited.json", readFileSync(pages[0], "utf8") + "\n");
  accepted(cli("import-actions", map, edited, pages[1]));
  rejected(importRecorded(recordFile, map, edited, pages[1]), /digest mismatch for page 1/);
});

test("rejects mismatched mapping, missing pages, and reordered page files", t => {
  const create = scratch(t);
  const recordFile = create("manifest.json", accepted(record("750001", "1", map, ...pages)));
  const edited = create("edited-map.json", readFileSync(map, "utf8") + " ");
  rejected(importRecorded(recordFile, edited, ...pages), /digest mismatch for mapping/);
  rejected(importRecorded(recordFile, map, pages[0]), /manifest lists 2 pages, got 1/);
  rejected(importRecorded(recordFile, map, ...pages.toReversed()), /digest mismatch for page 1/);
});

test("rejects wrong run IDs, invalid attempt numbers, and incomplete captures at recording", () => {
  rejected(record("750002", "1", map, ...pages), /run ID does not match/);
  rejected(record("750001", "0", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "1.0", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "9007199254740992", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "1", map, pages[0]), /capture is shorter than its advertised total/);
});

test("rejects unsupported manifest versions, malformed digests, and run disagreement", t => {
  const create = scratch(t);
  const data = JSON.parse(accepted(record("750001", "1", map, ...pages)));
  for (const [changes, pattern] of [
    [{version: 2}, /unsupported capture manifest version/],
    [{mapping_sha256: "abc"}, /invalid capture manifest/],
    [{page_sha256: [null]}, /invalid capture manifest/],
    [{attempt: -1}, /invalid capture manifest/],
    [{run_id: 750002}, /run ID does not match/],
  ]) {
    const recordFile = create("bad-record.json", JSON.stringify({...data, ...changes}));
    rejected(importRecorded(recordFile, map, ...pages), pattern);
  }
});
