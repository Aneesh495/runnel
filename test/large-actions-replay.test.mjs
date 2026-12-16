import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {test} from "node:test";

const runId = 750004;
const width = 400;
const cli = resolve(import.meta.dirname, "../bin/runnel.mjs");
const taskId = (prefix, index) => prefix + "-" + String(index).padStart(3, "0");
const worker = index => taskId("build", index);
const packaged = index => taskId("package", index);

function capture(dir, label, attempt, running, permute, run) {
  const jobs = [];
  const rows = [];
  function add(id, needs, status, conclusion = null, condition = "all-succeeded") {
    const jobId = 840000 + jobs.length;
    jobs.push({job_id: jobId, id, needs: permute ? needs.toReversed() : needs, condition});
    rows.push({id: jobId, run_id: runId, status, conclusion});
  }
  add("validate", [], "completed", "failure");
  add("config", [], "completed", "success");
  for (let index = 0; index < width; index++) {
    add(worker(index), ["validate", "config"], index === running ? "in_progress" : "queued",
      null, index === width - 1 ? "all-settled" : "all-succeeded");
    add(packaged(index), [worker(index)], "queued");
  }
  const write = (name, value) => {
    const path = join(dir, label + "-" + name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const mapping = write("map.json", {version: 1, run_id: runId, jobs: permute ? jobs.toReversed() : jobs});
  const input = permute ? rows.filter((_, i) => i % 2).concat(rows.filter((_, i) => i % 2 === 0)) : rows;
  const pages = [];
  for (let i = 0; i < input.length; i += 100) {
    const page = input.slice(i, i + 100);
    pages.push(write("page-" + i + ".json", {total_count: rows.length, jobs: permute ? page.reverse() : page}));
  }
  if (permute) pages.reverse();
  const manifest = join(dir, label + "-manifest.json");
  writeFileSync(manifest, run("record-actions", String(runId), String(attempt), mapping, ...pages));
  return [manifest, mapping, ...pages];
}

test("recorded 802-job sparse workflow reports direct impact consistently across page and row order", t => {
  const dir = mkdtempSync(join(tmpdir(), "runnel-large-actions-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd: dir, encoding: "utf8", timeout: 15000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  const before = capture(dir, "before", 1, 0, false, run);
  const after = capture(dir, "after", 2, 1, false, run);
  const reorderedBefore = capture(dir, "before-reordered", 1, 0, true, run);
  const reorderedAfter = capture(dir, "after-reordered", 2, 1, true, run);

  const snapshot = run("import-recorded-actions", ...before);
  assert.equal(run("import-recorded-actions", ...reorderedBefore), snapshot);
  assert.equal(JSON.parse(snapshot).jobs.length, 802);
  const bottlenecks = run("bottlenecks-recorded-actions", ...before);
  assert.equal(run("bottlenecks-recorded-actions", ...reorderedBefore), bottlenecks);
  const rootLine = bottlenecks.split("\n").find(line => line.includes('"validate" (failure)'));
  assert.ok(rootLine);
  assert.equal(rootLine.trim(), '"validate" (failure) blocks 398: ' +
    Array.from({length: 398}, (_, i) => JSON.stringify(worker(i + 1))).join(", "));

  const compare = (left, right) => run("compare-recorded-actions", "--impact", ...left, "--", ...right);
  const impact = compare(before, after);
  assert.equal(compare(reorderedBefore, reorderedAfter), impact);
  assert.match(impact, /^Run 750004: declared attempts 1 -> 2 \(not independently verified\)/);
  assert.match(impact, /Recorded non-success:\n  "validate": 398 -> 398; added "build-000"; removed "build-001"/);
  // Queued and running are both unfinished prerequisites for packaging.
  // Their status swaps change direct eligibility under validate, not package impact.
  assert.doesNotMatch(impact, /Unfinished or unknown:|"package-[0-9]+"|"build-399"/);

  const compareJSON = (left, right) =>
    run("compare-recorded-actions", "--impact-json", ...left, "--", ...right);
  const json = compareJSON(before, after);
  assert.equal(compareJSON(reorderedBefore, reorderedAfter), json);
  assert.deepEqual(JSON.parse(json).impact, {
    recordedNonSuccess: [{
      id: "validate", beforeCount: 398, afterCount: 398, added: ["build-000"], removed: ["build-001"],
    }],
    unfinished: [],
  });
});
