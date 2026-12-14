import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const example = fileURLToPath(new URL("../examples/interrupted.json", import.meta.url));
const sample = JSON.parse(readFileSync(example, "utf8"));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: "utf8"});

function runInput(text) {
  const directory = mkdtempSync(join(tmpdir(), "runnel-snapshot-"));
  try {
    const file = join(directory, "saved run.json");
    writeFileSync(file, text);
    return run("explain", file);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
}

function assertInvalid(result, message) {
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, message);
}

test("saved snapshot produces a versioned report without inventing outcomes", () => {
  const result = run("explain", example);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    jobs: [
      {id: "scan", observation: "running", gate: {state: "ready"}},
      {id: "test", observation: "failure", gate: {state: "ready"}},
      {id: "publish", observation: "unknown", gate: {
        state: "blocked", by: [{id: "test", conclusion: "failure"}], awaiting: ["scan"],
      }},
      {id: "archive", observation: "unknown", gate: {state: "waiting", awaiting: ["publish"]}},
    ],
  });
});

test("reordering jobs and needs does not change report bytes", () => {
  const original = run("explain", example);
  const reordered = runInput(JSON.stringify({...sample,
    jobs: [...sample.jobs].reverse().map(job => ({...job, needs: [...job.needs].reverse()})),
  }));
  assert.equal(reordered.status, 0, reordered.stderr);
  assert.equal(reordered.stdout, original.stdout);
});

test("all supported observations survive the boundary", () => {
  const states = ["unknown", "queued", "running", "success", "failure", "cancelled", "skipped"];
  const result = runInput(JSON.stringify({version: 1, jobs: states.map((observation, index) => ({
    id: String(index), needs: [], condition: "all-succeeded", observation,
  }))}));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).jobs.map(job => job.observation), states);
});

const one = sample.jobs[0];
const rejects = [
  ["malformed JSON", "{", /invalid JSON/],
  ["invalid UTF-8", Buffer.from([0xff]), /UTF-8/],
  ["array at root", "[]", /snapshot.*object/],
  ["version string", {version: "1", jobs: []}, /snapshot.version/],
  ["future version", {version: 2, jobs: []}, /snapshot.version/],
  ["wrong jobs type", {version: 1, jobs: {}}, /snapshot.jobs/],
  ["unknown root field", {...sample, guessed: true}, /snapshot: unexpected field.*guessed/],
  ["null job", {version: 1, jobs: [null]}, /jobs\[0\].*object/],
  ["bad condition", {version: 1, jobs: [{...one, condition: "always"}]}, /jobs\[0\].condition/],
  ["bad observation", {version: 1, jobs: [{...one, observation: "complete"}]}, /jobs\[0\].observation/],
  ["missing observation", {version: 1, jobs: [{id:"a", needs:[], condition:"all-succeeded"}]}, /jobs\[0\].observation/],
  ["empty id", {version: 1, jobs: [{...one, id: ""}]}, /jobs\[0\].id/],
  ["non-string dependency", {version: 1, jobs: [{...one, needs: [false]}]}, /jobs\[0\].needs\[0\]/],
  ["invalid graph", {version: 1, jobs: [one]}, /archive.*publish/],
];
for (const [name, input, expected] of rejects) {
  test(`rejects ${name} without printing a partial report`, () => {
    assertInvalid(runInput(typeof input === "string" || Buffer.isBuffer(input) ? input : JSON.stringify(input)), expected);
  });
}

test("usage errors do not look like bad snapshots", () => {
  for (const args of [[], ["explain"], ["execute", example], ["explain", example, "extra"]]) {
    const result = run(...args);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage:.*explain/);
  }
});

test("a missing file is reported without printing a partial report", () => {
  assertInvalid(run("explain", example + ".missing"), /cannot read snapshot.*ENOENT/);
});
