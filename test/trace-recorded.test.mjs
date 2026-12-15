import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const fixture = "examples/actions/grid-logic-release-skip";
const map = join(fixture, "map.json");
const page = join(fixture, "jobs.json");
const input = (...args) => spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
  encoding: "utf8", timeout: 10_000,
});

function output(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), "runnel-grid-release-"));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const write = (name, value) => {
    const path = join(folder, name);
    writeFileSync(path, value);
    return path;
  };
  const manifest = write("manifest.json", output(input("record-actions", "49079369000", "1", map, page)));
  return {write, manifest};
}

test("a real skipped publish remains an observation separate from its blocked gate", t => {
  const {write, manifest} = setup(t);
  const snap = write("snapshot.json", output(input("import-recorded-actions", manifest, map, page)));
  const args = ["publish-release", manifest, map, page];
  const direct = output(input("trace-recorded-actions", ...args));
  assert.equal(direct, output(input("trace", snap, "publish-release")));
  const report = JSON.parse(direct);
  assert.deepEqual(report.job, {
    id: "publish-release",
    observation: "skipped",
    gate: {state: "blocked", by: [{id: "build-assets", conclusion: "failure"}], awaiting: []},
  });
  assert.deepEqual(report.recordedNonSuccess,
    [{id: "build-assets", conclusion: "failure", path: ["publish-release", "build-assets"]}]);
  assert.deepEqual(report.unfinished, []);
  const text = output(input("trace-recorded-actions", "--text", ...args));
  assert.equal(text, output(input("trace", "--text", snap, "publish-release")));
  assert.match(text, /"publish-release": observed skipped; gate blocked/);
});

test("direct trace verifies page bytes before rendering and rejects unknown jobs", t => {
  const {write, manifest} = setup(t);
  const modified = write("modified.json", readFileSync(page, "utf8") + "\n");
  const tampered = input("trace-recorded-actions", "--text", "publish-release", manifest, map, modified);
  assert.equal(tampered.status, 2);
  assert.equal(tampered.stdout, "");
  assert.match(tampered.stderr, /digest mismatch for page 1/);
  const unknown = input("trace-recorded-actions", "not-a-job", manifest, map, page);
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /unknown job/i);
});

test("an omitted publish row cannot be treated as a documented skip", t => {
  const {write, manifest} = setup(t);
  const incomplete = JSON.parse(readFileSync(page, "utf8"));
  incomplete.jobs.pop();
  const short = write("short.json", JSON.stringify(incomplete));
  const capture = input("record-actions", "49079369000", "1", map, short);
  assert.equal(capture.status, 2);
  assert.equal(capture.stdout, "");
  assert.match(capture.stderr, /capture is shorter than its advertised total/);
  const trace = input("trace-recorded-actions", "publish-release", manifest, map, short);
  assert.equal(trace.status, 2);
  assert.equal(trace.stdout, "");
  assert.match(trace.stderr, /digest mismatch for page 1/);
});

test("a missing job-page argument fails before reading any input", () => {
  for (const flags of [[], ["--text"]]) {
    const result = input("trace-recorded-actions", ...flags, "publish-release", "absent.json", map);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage: runnel trace-recorded-actions/);
  }
});
