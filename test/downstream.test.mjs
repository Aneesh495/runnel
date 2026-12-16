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
const jobs = [
  job("package", "unknown", ["z-build", "a-build"]),
  job("z-build", "success", ["lint"], "all-settled"),
  job("a-build", "unknown", ["lint"]),
  job("lint", "failure"),
  job("upload", "unknown", ["package"]),
  job("unrelated", "queued"),
];

function run(rows = jobs, id = "lint", text = false) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-downstream-"));
  try {
    const file = join(dir, "saved run.json");
    writeFileSync(file, JSON.stringify({version: 1, jobs: rows}));
    return spawnSync(process.execPath, [cli, "downstream", ...(text ? ["--text"] : []), file, id],
      {encoding: "utf8", timeout: 10_000});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test("downstream keeps structural paths, recorded outcomes and direct gates distinct", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    job: {id: "lint", observation: "failure", gate: {state: "ready"}},
    descendants: [
      {id: "a-build", observation: "unknown", gate: {
        state: "blocked", by: [{id: "lint", conclusion: "failure"}], awaiting: [],
      }, path: ["lint", "a-build"]},
      {id: "z-build", observation: "success", gate: {state: "ready"}, path: ["lint", "z-build"]},
      {id: "package", observation: "unknown", gate: {state: "waiting", awaiting: ["a-build"]},
        path: ["lint", "a-build", "package"]},
      {id: "upload", observation: "unknown", gate: {state: "waiting", awaiting: ["package"]},
        path: ["lint", "a-build", "package", "upload"]},
    ],
  });
});

test("downstream chooses one canonical shortest path despite reordered edges or longer alternatives", () => {
  const options = [...jobs, job("z-fast", "unknown", ["lint"])];
  options[0] = {...options[0], needs: [...options[0].needs, "z-fast"]};
  options[4] = {...options[4], needs: ["package", "z-fast"]};
  const a = run(options);
  const b = run(options.toReversed().map(row => ({...row, needs: row.needs.toReversed()})));
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(a.stdout, b.stdout);
  assert.deepEqual(JSON.parse(a.stdout).descendants.find(row => row.id === "upload").path,
    ["lint", "z-fast", "upload"]);
});

test("downstream names reachability, not execution, and reports an empty leaf without guessing", () => {
  const result = run(jobs, "lint", true);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /structural paths, not execution evidence/);
  assert.match(result.stdout, /"z-build": observed success; gate ready/);
  assert.match(result.stdout, /"lint" -> "a-build" -> "package"/);
  const leaf = run(jobs, "upload");
  assert.equal(leaf.status, 0, leaf.stderr);
  assert.deepEqual(JSON.parse(leaf.stdout).descendants, []);
});

test("downstream validates all topology and fails without printing partial data", () => {
  for (const [rows, id, diagnostic] of [
    [jobs, "never-defined", /unknown job "never-defined"/],
    [[...jobs, job("broken", "unknown", ["missing"])], "lint", /depends on undefined job "missing"/],
  ]) {
    const result = run(rows, id);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, diagnostic);
  }
});
