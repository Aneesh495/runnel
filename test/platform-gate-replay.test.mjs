import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const fixture = "examples/actions/platform-gate-rerun";
const runId = "750007";
const call = (...args) => spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
  encoding: "utf8", timeout: 8000
});
function success(...args) {
  const result = call(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

function attempt(dir, number) {
  const map = join(fixture, `map-${number}.json`);
  const pages = [1, 2].map(page => join(fixture, `attempt-${number}-page-${page}.json`));
  const manifest = join(dir, `attempt-${number}.json`);
  const inventory = JSON.parse(success("list-actions-jobs", runId, String(number), ...pages));
  writeFileSync(manifest, success("record-actions", runId, String(number), map, ...pages));
  return {group: [manifest, map, ...pages], inventory};
}

function captures(t) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-platform-rerun-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return [attempt(dir, 1), attempt(dir, 2)];
}

test("two complete captures keep numeric job IDs distinct from reviewed logical IDs", t => {
  const [before, after] = captures(t);
  for (const [i, info] of [before, after].entries()) {
    assert.equal(info.inventory.observed_attempt, i + 1);
    assert.equal(info.inventory.jobs.length, 4);
  }
  const firstIds = new Set(before.inventory.jobs.map(job => job.job_id));
  assert.ok(after.inventory.jobs.every(job => !firstIds.has(job.job_id)));
});

test("the failed prerequisite changes even though the package stays queued and blocked", t => {
  const [before, after] = captures(t);
  const result = JSON.parse(success("compare-recorded-actions", ...before.group, "--", ...after.group));
  const keyed = Object.fromEntries(result.comparison.changes.map(change => [change.id, change]));
  assert.deepEqual(keyed.package, {
    id: "package",
    gate: {
      before: {
        state: "blocked",
        by: [{id: "verify-linux", conclusion: "failure"}],
        awaiting: ["verify-macos"]
      },
      after: {
        state: "blocked",
        by: [{id: "verify-macos", conclusion: "failure"}],
        awaiting: []
      }
    }
  });
  assert.deepEqual(keyed["build-summary"], {
    id: "build-summary",
    gate: {
      before: {state: "waiting", awaiting: ["verify-macos"]},
      after: {state: "ready"}
    }
  });
  const trace = JSON.parse(success("trace-recorded-actions", "package", ...after.group));
  assert.equal(trace.job.observation, "queued");
  assert.deepEqual(trace.job.gate, keyed.package.gate.after);
  assert.deepEqual(trace.recordedNonSuccess, [
    {id: "verify-macos", conclusion: "failure", path: ["package", "verify-macos"]}
  ]);
});

test("impact compares affected jobs separately for failed and unfinished checks", t => {
  const [before, after] = captures(t);
  const impact = success("compare-recorded-actions", "--impact", ...before.group, "--", ...after.group);
  assert.match(impact, /Recorded non-success:\n  "verify-linux": 1 -> 0; removed "package"\n  "verify-macos": 0 -> 1; added "package"/);
  assert.match(impact, /Unfinished or unknown:\n  "verify-macos": 2 -> 0; removed "build-summary", "package"/);
});

test("a missing second page cannot be mistaken for an unchanged or skipped package", t => {
  const [, after] = captures(t);
  const [, map, page] = after.group;
  const result = call("record-actions", runId, "2", map, page);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /expected 4 unique observations, found 2/);
});

test("impact JSON returns versioned additions and removals without claiming job execution", t => {
  const [before, after] = captures(t);
  const result = JSON.parse(success("compare-recorded-actions", "--impact-json",
    ...before.group, "--", ...after.group));
  assert.deepEqual(result, {
    version: 1,
    declared_attempts: {run_id: 750007, before: 1, after: 2},
    impact: {
      recordedNonSuccess: [
        {id: "verify-linux", beforeCount: 1, afterCount: 0, added: [], removed: ["package"]},
        {id: "verify-macos", beforeCount: 0, afterCount: 1, added: ["package"], removed: []},
      ],
      unfinished: [{
        id: "verify-macos", beforeCount: 2, afterCount: 0, added: [],
        removed: ["build-summary", "package"],
      }],
    },
  });
});

test("impact JSON uses the same capture checks and excludes competing format flags", t => {
  const [before, after] = captures(t);
  const reversed = call("compare-recorded-actions", "--impact-json", ...after.group, "--", ...before.group);
  assert.equal(reversed.status, 2);
  assert.equal(reversed.stdout, "");
  assert.match(reversed.stderr, /must precede/);
  const missing = call("compare-recorded-actions", "--impact-json", ...before.group, "--", ...after.group.slice(0, -1));
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /after: manifest lists 2 pages, got 1/);
  const changedPage = after.group[0] + ".changed-page";
  writeFileSync(changedPage, readFileSync(after.group[2], "utf8") + "\n");
  const changed = call("compare-recorded-actions", "--impact-json", ...before.group, "--",
    after.group[0], after.group[1], changedPage, after.group[3]);
  assert.equal(changed.status, 2);
  assert.equal(changed.stdout, "");
  assert.match(changed.stderr, /after: digest mismatch for page 1/);
  const competing = call("compare-recorded-actions", "--impact-json", "--text", ...before.group, "--", ...after.group);
  assert.equal(competing.status, 64);
  assert.equal(competing.stdout, "");
  const raw = call("compare-actions", "--impact-json", ...before.group.slice(1), "--", ...after.group.slice(1));
  assert.equal(raw.status, 64);
  assert.equal(raw.stdout, "");
});
