import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const example = "examples/interrupted.json";
const grid = "examples/actions/grid-logic-release-skip";
const files = [join(grid, "map.json"), join(grid, "jobs.json")];

function cli(...args) {
  const result = spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

function output(...args) {
  const result = cli(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-rank-json-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return (name, text) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
}

test("JSON groups observed blockers separately from unfinished prerequisites", () => {
  assert.deepEqual(JSON.parse(output("bottlenecks", "--json", example)), {
    version: 1,
    recordedNonSuccess: [{id: "test", observation: "failure", affected: ["publish"]}],
    unfinished: [
      {id: "publish", observation: "unknown", affected: ["archive"]},
      {id: "scan", observation: "running", affected: ["publish"]},
    ],
  });
});

test("JSON sorts by direct impact then ID, independent of input order", t => {
  const write = scratch(t);
  const job = (id, observation, needs = [], condition = "all-succeeded") =>
    ({id, observation, needs, condition});
  const jobs = [
    job("compile", "failure"), job("checks", "cancelled"), job("lint", "running"),
    job("z", "unknown", ["compile", "checks", "lint"]),
    job("a", "queued", ["compile", "lint"]),
    job("summary", "queued", ["compile", "lint"], "all-settled"),
    job("completed", "success", ["checks"]),
  ];
  const reverse = jobs.toReversed().map(job => ({...job, needs: job.needs.toReversed()}));
  const a = write("original.json", JSON.stringify({version: 1, jobs}));
  const b = write("reordered.json", JSON.stringify({version: 1, jobs: reverse}));
  const first = output("bottlenecks", "--json", a);
  assert.equal(first, output("bottlenecks", "--json", b));
  assert.deepEqual(JSON.parse(first), {
    version: 1,
    recordedNonSuccess: [
      {id: "compile", observation: "failure", affected: ["a", "z"]},
      {id: "checks", observation: "cancelled", affected: ["z"]},
    ],
    unfinished: [{id: "lint", observation: "running", affected: ["a", "summary", "z"]}],
  });
});

test("an empty graph has a versioned empty report and a broken graph has no stdout", t => {
  const write = scratch(t);
  const empty = write("empty.json", '{"version":1,"jobs":[]}');
  assert.deepEqual(JSON.parse(output("bottlenecks", "--json", empty)),
    {version: 1, recordedNonSuccess: [], unfinished: []});
  const bad = write("bad.json", '{"version":1,"jobs":[{"id":"a","needs":["b"],"observation":"unknown","condition":"all-succeeded"}]}');
  const result = cli("bottlenecks", "--json", bad);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /depends on undefined job/);
});

test("recorded JSON shares the snapshot schema and verifies bytes before reporting", t => {
  const write = scratch(t);
  const manifest = write("manifest.json", output("record-actions", "49079369000", "1", ...files));
  const snapshot = write("snapshot.json", output("import-recorded-actions", manifest, ...files));
  const actual = output("bottlenecks-recorded-actions", "--json", manifest, ...files);
  assert.equal(actual, output("bottlenecks", "--json", snapshot));
  // The publication job is recorded skipped, not waiting, in this real capture.
  assert.deepEqual(JSON.parse(actual), {version: 1, recordedNonSuccess: [], unfinished: []});
  const tampered = write("tampered.json", readFileSync(files[1], "utf8") + "\n");
  const result = cli("bottlenecks-recorded-actions", "--json", manifest, files[0], tampered);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /digest mismatch for page 1/);
});

test("invalid JSON-mode invocation stops before trying to read files", () => {
  for (const args of [["bottlenecks", "--json"], ["bottlenecks", "--json", "--json"],
    ["bottlenecks-recorded-actions", "--json", "missing", "also-missing"],
    ["bottlenecks-recorded-actions", "missing", "also-missing", "--json"]]) {
    const result = cli(...args);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage: runnel bottlenecks/);
  }
});
