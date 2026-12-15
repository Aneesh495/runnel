import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const fixture = "examples/actions/pulse-flight-preview";
const map = join(fixture, "map.json");
const page = join(fixture, "jobs.json");
const mapping = JSON.parse(readFileSync(map, "utf8"));

function run(...args) {
  const result = spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {encoding: "utf8"});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function replay(t, transform) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-release-gate-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  let jobsPath = page;
  if (transform) {
    jobsPath = join(dir, "hypothetical-jobs.json");
    const source = JSON.parse(readFileSync(page, "utf8"));
    transform(source.jobs);
    writeFileSync(jobsPath, JSON.stringify(source) + "\n");
  }
  const manifest = join(dir, "manifest.json");
  const snapshot = join(dir, "snapshot.json");
  writeFileSync(manifest, run("record-actions", String(mapping.run_id), "1", map, jobsPath));
  writeFileSync(snapshot, run("import-recorded-actions", manifest, map, jobsPath));
  return JSON.parse(run("trace", snapshot, "publish"));
}

test("real Pulse Flight preview recorded a successful publish with all three prerequisites green", t => {
  const trace = replay(t);
  assert.deepEqual(trace.job, {id: "publish", observation: "success", gate: {state: "ready"}});
  assert.deepEqual(trace.recordedNonSuccess, []);
  assert.deepEqual(trace.unfinished, []);
});

for (const id of ["native-macos", "native-linux", "evidence"]) {
  test(`hypothetical failure of ${id} independently blocks the modeled publish gate`, t => {
    const failedId = mapping.jobs.find(job => job.id === id).job_id;
    const publishId = mapping.jobs.find(job => job.id === "publish").job_id;
    const trace = replay(t, jobs => {
      jobs.find(job => job.id === failedId).conclusion = "failure";
      Object.assign(jobs.find(job => job.id === publishId), {status: "queued", conclusion: null});
    });
    assert.deepEqual(trace.job, {
      id: "publish",
      observation: "queued",
      gate: {state: "blocked", by: [{id, conclusion: "failure"}], awaiting: []}
    });
    assert.deepEqual(trace.recordedNonSuccess, [
      {id, conclusion: "failure", path: ["publish", id]}
    ]);
  });
}
