import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const job = (id, observation, needs = [], condition = "all-succeeded") =>
  ({id, observation, needs, condition});
const base = {version: 1, jobs: [
  job("release", "unknown", ["zeta", "alpha"]),
  job("alpha", "unknown", ["compiler", "bridge"]),
  job("zeta", "success", ["lint", "compiler", "scan"]),
  job("bridge", "success", ["lint"]),
  job("compiler", "failure"),
  job("lint", "cancelled"),
  job("scan", "running"),
  job("unrelated", "failure"),
]};

function run(snapshot, id = "release", {text = false} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-trace-"));
  try {
    const file = join(dir, "saved CI.json");
    writeFileSync(file, JSON.stringify(snapshot));
    return spawnSync(process.execPath, [cli, "trace", ...(text ? ["--text"] : []), file, id], {encoding: "utf8"});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function trace(snapshot, id) {
  const result = run(snapshot, id);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("trace reports actual upstream results without inventing a downstream failure", () => {
  assert.deepEqual(trace(base), {
    version: 1,
    job: {id: "release", observation: "unknown", gate: {state: "waiting", awaiting: ["alpha"]}},
    recordedNonSuccess: [
      {id: "compiler", conclusion: "failure", path: ["release", "alpha", "compiler"]},
      {id: "lint", conclusion: "cancelled", path: ["release", "zeta", "lint"]},
    ],
    unfinished: [
      {id: "alpha", observation: "unknown", path: ["release", "alpha"]},
      {id: "scan", observation: "running", path: ["release", "zeta", "scan"]},
    ],
  });
});

test("trace picks the canonical shortest witness and ignores row and dependency order", () => {
  const reordered = {version: 1, jobs: [...base.jobs].reverse().map(
    row => ({...row, needs: [...row.needs].reverse()}))};
  const a = run(base);
  const b = run(reordered);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(a.stdout, b.stdout);
});

test("a recorded skip is complete and need not block an all-settled gate", () => {
  const snapshot = {version: 1, jobs: [
    job("report", "success", ["build"], "all-settled"),
    job("build", "skipped", ["prepare"]),
    job("prepare", "queued"),
  ]};
  const result = trace(snapshot, "report");
  assert.deepEqual(result.job.gate, {state: "ready"});
  assert.equal(result.job.observation, "success");
  assert.deepEqual(result.recordedNonSuccess, [
    {id: "build", conclusion: "skipped", path: ["report", "build"]},
  ]);
  assert.deepEqual(result.unfinished, [
    {id: "prepare", observation: "queued", path: ["report", "build", "prepare"]},
  ]);
});

test("direct blocks still retain unresolved prerequisites alongside them", () => {
  const snapshot = {version: 1, jobs: base.jobs.map(row => row.id === "alpha" ?
    {...row, needs: [...row.needs, "scan"]} : row)};
  const result = trace(snapshot, "alpha");
  assert.deepEqual(result.job.gate, {state: "blocked", by: [
    {id: "compiler", conclusion: "failure"},
  ], awaiting: ["scan"]});
  assert.deepEqual(result.unfinished, [
    {id: "scan", observation: "running", path: ["alpha", "scan"]},
  ]);
  assert.equal(result.recordedNonSuccess.length, 2);
});

test("a leaf shows no upstream evidence even when it failed", () => {
  const result = trace(base, "compiler");
  assert.deepEqual(result.job, {id: "compiler", observation: "failure", gate: {state: "ready"}});
  assert.deepEqual(result.recordedNonSuccess, []);
  assert.deepEqual(result.unfinished, []);
});

test("unknown target is a data error with no partial output", () => {
  const result = run(base, 'not\nfound');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, 'runnel: unknown job "not\\nfound"\n');
});

test("trace validates the entire graph before reporting a target", () => {
  const result = run({version: 1, jobs: [...base.jobs, job("invalid", "unknown", ["never-defined"])]});
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /depends on undefined job "never-defined"/);
});

const textTrace = (snapshot, id) => run(snapshot, id, {text: true});

test("terminal trace displays direct gate separately from shortest upstream paths", () => {
  const result = textTrace(base);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    '"release": observed unknown; gate waiting for "alpha"',
    'Recorded non-success:',
    '  failure: "release" -> "alpha" -> "compiler"',
    '  cancelled: "release" -> "zeta" -> "lint"',
    'Unfinished or unknown:',
    '  unknown: "release" -> "alpha"',
    '  running: "release" -> "zeta" -> "scan"',
    "",
  ].join("\n"));
});

test("terminal trace preserves the same direct blocker and pending prerequisites", () => {
  const snapshot = {version: 1, jobs: [
    job("archive", "unknown", ["publish", "upload"]),
    job("publish", "failure"), job("upload", "queued"),
  ]};
  const result = textTrace(snapshot, "archive");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout,
    /^"archive": observed unknown; gate blocked by "publish" \(failure\); awaiting "upload"$/m);
  assert.match(result.stdout, /^  queued: "archive" -> "upload"$/m);
});

test("terminal trace distinguishes no upstream evidence from job success", () => {
  const result = textTrace(base, "compiler");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '"compiler": observed failure; gate ready\nNo upstream non-success or unfinished observations.\n');
});

test("terminal trace paths are stable across equivalent input orderings", () => {
  const reordered = {version: 1, jobs: [...base.jobs].reverse().map(
    row => ({...row, needs: [...row.needs].reverse()}))};
  const result = textTrace(reordered);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, textTrace(base).stdout);
});

test("terminal trace quotes arrows in IDs and does not emit injected lines or controls", () => {
  const weird = 'a -> b\n\x1b\u009b\u202e\u2028';
  const snapshot = {version: 1, jobs: [job("link", "unknown", [weird]), job(weird, "failure")]};
  const result = textTrace(snapshot, "link");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split("\n").length, 4);
  assert.doesNotMatch(result.stdout, /[\x1b\u009b\u202e\u2028]/u);
  assert.ok(result.stdout.includes(String.raw`failure: "link" -> "a -> b\n\u001b\u{9b}\u{202e}\u{2028}"`));
});

test("terminal trace rejects invalid input before emitting any partial paths", () => {
  const invalid = {version: 2, jobs: base.jobs};
  for (const [snapshot, id, diagnostic] of [
    [invalid, "release", /snapshot.version/],
    [base, "not-found", /unknown job "not-found"/],
  ]) {
    const text = textTrace(snapshot, id);
    const json = run(snapshot, id);
    assert.equal(text.status, 2);
    assert.equal(text.stdout, "");
    assert.match(text.stderr, diagnostic);
    assert.equal(text.stderr, json.stderr);
  }
});

test("an incomplete --text invocation is a usage error, not a file read", () => {
  const result = spawnSync(process.execPath, [cli, "trace", "--text", "snapshot.json"],
    {encoding: "utf8"});
  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^usage:.*trace \[--text\]/);
});
