import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const load = name => JSON.parse(readFileSync(new URL(`../examples/actions/${name}.json`, import.meta.url)));
const exec = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], {cwd, encoding: "utf8", timeout: 8000});

function capture(fn) {
  const cwd = mkdtempSync(join(tmpdir(), "runnel-actions-"));
  const write = (name, value) => writeFileSync(join(cwd, name), JSON.stringify(value));
  const map = load("map"), a = load("page-1"), b = load("page-2");
  try {
    return fn({cwd, map, a, b, write, run: (inputs = [a, b]) => {
      write("map.json", map);
      const files = inputs.map((page, i) => {
        const name = `p${i}.json`;
        write(name, page);
        return name;
      });
      return exec(cwd, "import-actions", "map.json", ...files);
    }});
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
}

const cases = [
  ["missing page", () => {}, /expected 4 unique observations, found 3/, true],
  ["conflicting duplicate", ({b}) => { b.jobs[0].status = "queued"; }, /conflicting observations/],
  ["mixed runs", ({b}) => { b.jobs[0].run_id++; }, /does not match map.run_id/],
  ["inconsistent totals", ({b}) => { b.total_count--; }, /inconsistent total_count/],
  ["unmapped observation", ({map}) => { map.jobs.pop(); }, /no mapping/],
  ["mapping without observation", ({map}) => { map.jobs.push({...map.jobs[0], id:"other", job_id: 830005}); }, /missing observation/],
  ["unsafe numeric ID", ({b}) => { b.jobs[0].id = Number.MAX_SAFE_INTEGER + 1; }, /safe integer/],
  ["wrong status and conclusion pair", ({b}) => { b.jobs[0].conclusion = "success"; }, /conclusion must be null/],
  ["invalid topology", ({map}) => { map.jobs[0].needs = ["publish"]; }, /dependency cycle/],
  ["no inferred dependency from a page", ({map}) => { delete map.jobs[1].needs; }, /needs/],
  ["duplicate mapping", ({map}) => { map.jobs.push({...map.jobs[0], id:"other"}); }, /duplicate mapped job_id/],
];
for (const [name, mutate, diagnostic, onlyFirst] of cases) {
  test(`import rejects ${name} without emitting partial JSON`, () => capture(ctx => {
    mutate(ctx);
    const out = onlyFirst ? ctx.run([ctx.a]) : ctx.run();
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, diagnostic);
  }));
}

test("Actions import is canonical and trace respects explicit dependencies", () => capture(({cwd, map, a, b, run, write}) => {
  const initial = run();
  assert.equal(initial.status, 0, initial.stderr);
  assert.deepEqual(JSON.parse(initial.stdout).jobs.map(({id, observation}) => [id, observation]),
    [["build","success"],["publish","queued"],["scan","running"],["test","failure"]]);
  map.jobs.reverse();
  a.jobs.reverse();
  assert.equal(run([b, a, b]).stdout, initial.stdout);
  write("capture.json", JSON.parse(initial.stdout));
  const trace = exec(cwd, "trace", "--text", "capture.json", "publish");
  assert.equal(trace.status, 0, trace.stderr);
  assert.match(trace.stdout, /blocked by "test" \(failure\); awaiting "scan"/);
}));

test("unmodeled conclusion stays unknown rather than becoming success", () => capture(({a, run}) => {
  a.jobs[0].conclusion = "neutral";
  const out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).jobs.find(job => job.id === "build").observation, "unknown");
}));

test("independent failed and cancelled matrix rows remain separate recorded facts", () => capture(({map, a, b, run, cwd, write}) => {
  map.jobs.splice(0, map.jobs.length,
    {job_id: 830001, id:"test-linux", needs:[], condition:"all-succeeded"},
    {job_id: 830002, id:"test-macos", needs:[], condition:"all-succeeded"});
  a.total_count = 2;
  a.jobs = a.jobs.slice(0, 2);
  a.jobs[0].name = a.jobs[1].name = "test";
  a.jobs[0].conclusion = "failure";
  a.jobs[1].conclusion = "cancelled";
  const imported = run([a]);
  assert.equal(imported.status, 0, imported.stderr);
  const snapshot = JSON.parse(imported.stdout);
  assert.deepEqual(snapshot.jobs.map(({observation}) => observation), ["failure","cancelled"]);
  write("capture.json", snapshot);
  const trace = exec(cwd, "trace", "capture.json", "test-macos");
  assert.equal(trace.status, 0, trace.stderr);
  assert.deepEqual(JSON.parse(trace.stdout).recordedNonSuccess, []);
  b.total_count = 2;
  b.jobs = a.jobs.slice(0, 1);
  const incomplete = run([b]);
  assert.equal(incomplete.status, 2);
  assert.equal(incomplete.stdout, "");
  assert.match(incomplete.stderr, /expected 2 unique observations, found 1/);
}));
