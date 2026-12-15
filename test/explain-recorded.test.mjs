import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const fixture = "examples/actions/grid-logic-release-skip";
const map = join(fixture, "map.json");
const page = join(fixture, "jobs.json");

function cli(...args) {
  const result = spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

function output(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function capture(t) {
  const folder = mkdtempSync(join(tmpdir(), "runnel-explain-capture-"));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const write = (name, data) => {
    const file = join(folder, name);
    writeFileSync(file, data);
    return file;
  };
  const manifest = write("manifest.json", output(cli("record-actions", "49079369000", "1", map, page)));
  return {write, manifest};
}

test("explaining a recorded capture matches explaining its imported snapshot", t => {
  const {write, manifest} = capture(t);
  const snapshot = write("snapshot.json", output(cli("import-recorded-actions", manifest, map, page)));
  const actual = output(cli("explain-recorded-actions", manifest, map, page));
  assert.equal(actual, output(cli("explain", snapshot)));
  const {jobs} = JSON.parse(actual);
  assert.deepEqual(jobs.map(({id, observation, gate}) => [id, observation, gate.state]),
    [["build-assets", "failure", "ready"], ["publish-release", "skipped", "blocked"]]);
});

test("the direct text report labels the attempt declaration without claiming authenticity", t => {
  const {write, manifest} = capture(t);
  const snapshot = write("snapshot.json", output(cli("import-recorded-actions", manifest, map, page)));
  const text = output(cli("explain-recorded-actions", "--text", manifest, map, page));
  assert.equal(text, "Run 49079369000: declared attempt 1 (not independently verified)\n\n" +
    output(cli("explain", "--text", snapshot)));
});

test("digest failures emit no partial report in either mode", t => {
  const {write, manifest} = capture(t);
  const changedPage = write("changed.json", readFileSync(page, "utf8") + "\n");
  const changedMap = write("changed-map.json", readFileSync(map, "utf8") + "\n");
  for (const mode of [[], ["--text"]]) {
    for (const [mapping, jobPage, reason] of [
      [map, changedPage, /digest mismatch for page 1/],
      [changedMap, page, /digest mismatch for mapping/],
    ]) {
      const result = cli("explain-recorded-actions", ...mode, manifest, mapping, jobPage);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, reason);
    }
  }
});

test("invalid explain arguments fail as usage before opening any file", () => {
  for (const args of [["missing-manifest.json", map], ["--text", "missing-manifest.json", map],
    ["missing-manifest.json", map, page, "--text"]]) {
    const result = cli("explain-recorded-actions", ...args);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage: runnel explain-recorded-actions/);
  }
});
