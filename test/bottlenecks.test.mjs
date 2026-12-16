import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const example = fileURLToPath(new URL("../examples/interrupted.json", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: "utf8"});
const report = file => run("bottlenecks", file);
const job = (id, observation, needs = [], condition = "all-succeeded") =>
  ({id, observation, needs, condition});
const snapshot = jobs => ({version: 1, jobs});

function withSnapshot(value, fn) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-bottlenecks-"));
  try {
    const file = join(dir, "capture.json");
    writeFileSync(file, JSON.stringify(value));
    return fn(file);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function output(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

test("the sample shows the actual blocker and what is still awaiting evidence", () => {
  assert.equal(output(report(example)), [
    "Direct prerequisites for jobs recorded as queued or unknown:",
    "Recorded non-success:",
    '  "test" (failure) blocks 1: "publish"',
    "Unfinished or unknown:",
    '  "publish" (unknown) awaited by 1: "archive"',
    '  "scan" (running) awaited by 1: "publish"',
    "Counts cover direct edges only, not elapsed time or historical causes.",
    "",
  ].join("\n"));
});

test("rank shared gates by affected jobs; running and terminal dependents do not count", () => {
  const jobs = [
    job("failed", "failure"),
    job("canceled", "cancelled"),
    job("scan", "queued"),
    job("never-reported", "unknown"),
    job("a-build", "unknown", ["failed", "scan", "never-reported"]),
    job("b-build", "queued", ["canceled", "failed"]),
    job("report", "unknown", ["failed", "scan"], "all-settled"),
    job("finished", "success", ["failed", "scan", "never-reported"]),
    job("already-running", "running", ["canceled", "scan", "never-reported"]),
    job("downstream", "unknown", ["b-build"]),
  ];
  const rendered = output(withSnapshot(snapshot(jobs), report));
  assert.match(rendered, /"failed" \(failure\) blocks 2: "a-build", "b-build"\n  "canceled" \(cancelled\) blocks 1: "b-build"/);
  assert.match(rendered, /"scan" \(queued\) awaited by 2: "a-build", "report"/);
  assert.match(rendered, /"never-reported" \(unknown\) awaited by 1: "a-build"/);
  assert.match(rendered, /"b-build" \(queued\) awaited by 1: "downstream"/);
  assert.doesNotMatch(rendered, /"finished"|"already-running"/);
  const reversed = jobs.toReversed().map(row => ({...row, needs: row.needs.toReversed()}));
  assert.equal(output(withSnapshot(snapshot(reversed), report)), rendered);
});

test("all-settled accepts failures and finished snapshots need no gate summary", () => {
  const jobs = [job("build", "failure"), job("archive", "queued", ["build"], "all-settled")];
  assert.equal(output(withSnapshot(snapshot(jobs), report)),
    "No unfinished or non-successful direct prerequisites for jobs recorded as queued or unknown.\n");
  assert.equal(output(withSnapshot(snapshot([]), report)), "No jobs in snapshot.\n");
});

test("IDs are terminal-safe; invalid graphs produce no partial report", () => {
  const id = "special\n\x1b\u202e";
  const jobs = [job(id, "skipped"), job("following", "unknown", [id])];
  const data = output(withSnapshot(snapshot(jobs), report));
  assert.match(data, /skipped\) blocks 1: "following"/);
  assert.ok(data.includes(String.raw`special\n\u001b\u{202e}`));
  assert.doesNotMatch(data, /[\x1b\u202e]/u);
  const invalid = withSnapshot(snapshot([job("a", "unknown", ["b"])]), report);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /depends on undefined job/);
});

test("the bottleneck command requires one snapshot file", () => {
  const invalid = run("bottlenecks");
  assert.equal(invalid.status, 64);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /runnel bottlenecks \[--json\] SNAPSHOT\.json/);
});
