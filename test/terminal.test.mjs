import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const example = fileURLToPath(new URL("../examples/interrupted.json", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: "utf8"});
const base = JSON.parse(readFileSync(example, "utf8"));
const show = file => run("explain", "--text", file);

function withSnapshot(snapshot, fn) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-terminal-"));
  try {
    const file = join(dir, "saved run.json");
    writeFileSync(file, JSON.stringify(snapshot));
    return fn(file);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test("terminal report separates observations from inferred gates", () => {
  const result = show(example);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    '"scan": observed running; gate ready',
    '"test": observed failure; gate ready',
    '"publish": observed unknown; gate blocked by "test" (failure); awaiting "scan"',
    '"archive": observed unknown; gate waiting for "publish"',
    "",
  ].join("\n"));
});

test("terminal report does not override recorded outcomes or hide additional blockers", () => {
  const jobs = base.jobs.map(job => job.id === "publish" ? {...job, observation: "success"} :
    job.id === "scan" ? {...job, observation: "cancelled"} : job);
  const result = withSnapshot({version: 1, jobs}, show);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout,
    /^"publish": observed success; gate blocked by "scan" \(cancelled\), "test" \(failure\)$/m);
  assert.match(result.stdout, /^"archive": observed unknown; gate ready$/m);
  assert.doesNotMatch(result.stdout, /; awaiting/);
});

test("terminal output stays byte-identical when input order changes", () => {
  const jobs = [...base.jobs].reverse().map(job => ({...job, needs: [...job.needs].reverse()}));
  const reordered = withSnapshot({version: 1, jobs}, show);
  assert.equal(reordered.status, 0, reordered.stderr);
  assert.equal(reordered.stdout, show(example).stdout);
});

test("unusual job IDs cannot inject new lines or terminal control bytes", () => {
  const id = "café\"\n\x1b\u009b\u202e\u2028";
  const template = {condition: "all-succeeded", observation: "unknown"};
  const result = withSnapshot({version: 1, jobs: [
    {...template, id, needs: []}, {...template, id: "after", needs: [id]},
  ]}, show);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split("\n").length, 3);
  assert.doesNotMatch(result.stdout, /[\x1b\u009b\u202e\u2028]/u);
  assert.match(result.stdout, /café/);
  assert.ok(result.stdout.includes(String.raw`\n\u001b\u{9b}\u{202e}\u{2028}`));
});

test("empty snapshots explain that there are no jobs", () => {
  const result = withSnapshot({version: 1, jobs: []}, show);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "No jobs in snapshot.\n");
});

test("invalid snapshots keep the same diagnostics and no partial text report", () => {
  withSnapshot({...base, version: 2}, file => {
    const text = show(file);
    const json = run("explain", file);
    assert.equal(text.status, 2);
    assert.equal(text.stdout, "");
    assert.equal(text.stderr, json.stderr);
  });
});

test("unknown options are usage errors, not silently ignored", () => {
  const result = run("explain", "--pretty", example);
  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /usage:/);
});

test("text mode without a snapshot is a usage error", () => {
  const result = run("explain", "--text");
  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /usage:/);
});
