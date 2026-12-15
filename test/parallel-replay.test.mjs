import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {test} from "node:test";

const cli = resolve(import.meta.dirname, "../bin/runnel.mjs");
const fixture = resolve(import.meta.dirname, "../examples/actions/parallel");
const pages = ["input/map.json", "input/page-1.json", "input/page-2.json"];

function withCapture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-parallel-"));
  try {
    cpSync(fixture, join(dir, "input"), {recursive: true});
    const run = (...args) => spawnSync(process.execPath, [cli, ...args],
      {cwd: dir, encoding: "utf8", timeout: 5000});
    const record = run("record-actions", "750003", "2", ...pages);
    assert.equal(record.status, 0, record.stderr);
    writeFileSync(join(dir, "manifest.json"), record.stdout);
    fn(run, dir);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test("rank a shared failed prerequisite directly from a recorded parallel capture", () => {
  withCapture((run, dir) => {
    const args = ["manifest.json", ...pages];
    const report = run("bottlenecks-recorded-actions", ...args);
    assert.equal(report.status, 0, report.stderr);
    const heading = "Run 750003: declared attempt 2 (not independently verified)";
    assert.ok(report.stdout.startsWith(heading + "\n\n"));
    assert.match(report.stdout, /"validate-lockfile" \(failure\) blocks 2: "build-linux", "build-macos"/);
    assert.match(report.stdout, /"compatibility" \(running\) awaited by 1: "publish"/);
    assert.doesNotMatch(report.stdout, /"diagnostic-summary"|"docs-preview"/);
    const snapshot = run("import-recorded-actions", ...args);
    assert.equal(snapshot.status, 0, snapshot.stderr);
    writeFileSync(join(dir, "snapshot.json"), snapshot.stdout);
    assert.equal(report.stdout, heading + "\n\n" + run("bottlenecks", "snapshot.json").stdout);
    const trace = run("trace", "--text", "snapshot.json", "package");
    assert.equal(trace.status, 0, trace.stderr);
    assert.match(trace.stdout, /"package": observed queued; gate waiting/);
    assert.match(trace.stdout, /"package" -> "build-macos" -> "validate-lockfile"/);
  });
});

test("a changed recorded page yields no bottleneck report", () => {
  withCapture((run, dir) => {
    const file = join(dir, pages[2]);
    writeFileSync(file, readFileSync(file, "utf8") + "\n");
    const report = run("bottlenecks-recorded-actions", "manifest.json", ...pages);
    assert.equal(report.status, 2, report.stderr);
    assert.equal(report.stdout, "");
    assert.match(report.stderr, /digest mismatch for page 2/);
  });
});
