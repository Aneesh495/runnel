import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {test} from "node:test";

function cli(...args) {
  const result = spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

test("top-level help is a successful offline introduction grouped by task", () => {
  const help = cli("--help");
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /Snapshots:/);
  assert.match(help.stdout, /Saved GitHub Actions pages:/);
  assert.match(help.stdout, /Recorded GitHub Actions captures:/);
  assert.match(help.stdout, /runnel help COMMAND/);
  assert.equal(cli("-h").stdout, help.stdout);
  assert.equal(cli("help").stdout, help.stdout);
});

test("command help exposes signatures and cautions without opening a capture", () => {
  for (const command of ["explain", "compare", "trace", "downstream", "bottlenecks", "list-actions-jobs", "project-actions",
    "record-actions", "import-actions", "compare-actions", "import-recorded-actions",
    "explain-recorded-actions", "trace-recorded-actions", "bottlenecks-recorded-actions",
    "compare-recorded-actions", "timing-budget"]) {
    const result = cli("help", command);
    assert.equal(result.status, 0, command);
    assert.equal(result.stderr, "", command);
    assert.match(result.stdout, new RegExp(`^Usage: runnel ${command} `));
    assert.equal(cli(command, "--help").stdout, result.stdout);
  }
  const compare = cli("compare-recorded-actions", "--help").stdout;
  assert.match(compare, /--impact/);
  assert.match(compare, /--trace JOB_ID/);
  assert.match(compare, /--rows-json shows changed saved provider rows/);
  assert.match(compare, /not prove/);
  assert.match(compare, /BEFORE_PAGE\.\.\. -- AFTER_MANIFEST/);
});

test("unknown commands report a concise usage failure, not a successful help response", () => {
  for (const args of [["nonexistent"], ["help", "nonexistent"]]) {
    const result = cli(...args);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /runnel --help/);
    assert.ok(result.stderr.length < 180);
  }
});
