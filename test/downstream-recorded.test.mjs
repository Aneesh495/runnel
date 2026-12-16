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

test("verified saved release capture matches detached downstream traversal", t => {
  const {write, manifest} = setup(t);
  const snapshot = write("snapshot.json", output(input("import-recorded-actions", manifest, map, page)));
  const files = ["build-assets", manifest, map, page];
  for (const flags of [[], ["--text"]]) {
    const direct = output(input("downstream-recorded-actions", ...flags, ...files));
    assert.equal(direct, output(input("downstream", ...flags, snapshot, "build-assets")));
    if (flags.length) {
      assert.match(direct, /"publish-release": observed skipped; gate blocked/);
    } else {
      const report = JSON.parse(direct);
      assert.equal(report.job.observation, "failure");
      assert.deepEqual(report.descendants, [{
        id: "publish-release", observation: "skipped",
        gate: {state: "blocked", by: [{id: "build-assets", conclusion: "failure"}], awaiting: []},
        path: ["build-assets", "publish-release"],
      }]);
    }
  }
});

test("a leaf yields no descendants instead of treating a skipped job as unobserved", t => {
  const {manifest} = setup(t);
  const report = JSON.parse(output(input("downstream-recorded-actions", "publish-release", manifest, map, page)));
  assert.equal(report.job.observation, "skipped");
  assert.deepEqual(report.descendants, []);
});

test("changed page bytes prevent any downstream output", t => {
  const {write, manifest} = setup(t);
  const changed = write("changed.json", readFileSync(page, "utf8") + "\n");
  const result = input("downstream-recorded-actions", "build-assets", manifest, map, changed);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /digest mismatch for page 1/);
});

test("unknown job and missing pages are different failures", t => {
  const {manifest} = setup(t);
  const unknown = input("downstream-recorded-actions", "unmapped", manifest, map, page);
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /unknown job/i);
  const short = input("downstream-recorded-actions", "build-assets", manifest, map);
  assert.equal(short.status, 64);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /^usage: runnel downstream-recorded-actions/);
});
