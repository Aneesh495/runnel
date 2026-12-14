import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const graph = {
  version: 1,
  jobs: [
    {id: "archive", needs: ["publish"], condition: "all-settled", observation: "unknown"},
    {id: "publish", needs: ["test", "scan"], condition: "all-succeeded", observation: "unknown"},
    {id: "scan", needs: [], condition: "all-succeeded", observation: "running"},
    {id: "test", needs: [], condition: "all-succeeded", observation: "failure"},
  ],
};
const change = (snapshot, edits) => ({
  ...snapshot,
  jobs: snapshot.jobs.map(job => ({...job, ...(edits[job.id] ?? {})})),
});

function compare(before, after, {text = false} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-compare-"));
  try {
    const files = [before, after].map((value, i) => {
      const name = join(dir, `run ${i}.json`);
      writeFileSync(name, typeof value === "string" || Buffer.isBuffer(value)
        ? value : JSON.stringify(value));
      return name;
    });
    return spawnSync(process.execPath, [cli, "compare", ...(text ? ["--text"] : []), ...files], {encoding: "utf8"});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function reject(result, message) {
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, message);
}

test("recorded retry outcomes and gate changes are distinct, not fabricated job transitions", () => {
  const result = ok(compare(graph, change(graph, {
    scan: {observation: "success"}, test: {observation: "success"},
  })));
  assert.deepEqual(result, {version: 1, changes: [
    {id: "scan", observation: {before: "running", after: "success"}},
    {id: "test", observation: {before: "failure", after: "success"}},
    {id: "publish", gate: {
      before: {state: "blocked", by: [{id: "test", conclusion: "failure"}], awaiting: ["scan"]},
      after: {state: "ready"},
    }},
  ]});
});

test("changes to blocker detail are visible even when the state stays blocked", () => {
  const {changes} = ok(compare(graph, change(graph, {scan: {observation: "cancelled"}})));
  assert.deepEqual(changes[1], {id: "publish", gate: {
    before: {state: "blocked", by: [{id: "test", conclusion: "failure"}], awaiting: ["scan"]},
    after: {state: "blocked", by: [
      {id: "scan", conclusion: "cancelled"}, {id: "test", conclusion: "failure"},
    ], awaiting: []},
  }});
});

test("one job can have both a recorded outcome change and a different gate", () => {
  const {changes} = ok(compare(graph, change(graph, {
    scan: {observation: "success"}, test: {observation: "success"},
    publish: {observation: "running"},
  })));
  assert.deepEqual(changes[2].observation, {before: "unknown", after: "running"});
  assert.deepEqual(changes[2].gate.after, {state: "ready"});
});

test("input permutations and identical captures yield a canonical empty comparison", () => {
  const reorder = snapshot => ({
    ...snapshot, jobs: [...snapshot.jobs].reverse().map(job => ({...job, needs: [...job.needs].reverse()})),
  });
  assert.deepEqual(ok(compare(graph, reorder(graph))), {version: 1, changes: []});
  const next = change(graph, {scan: {observation: "success"}});
  assert.equal(compare(graph, next).stdout, compare(reorder(graph), reorder(next)).stdout);
});

test("empty workflows compare without an invented change", () => {
  const empty = {version: 1, jobs: []};
  assert.deepEqual(ok(compare(empty, empty)), {version: 1, changes: []});
});

test("incompatible sets, dependency edges, and conditions cannot be compared", () => {
  reject(compare(graph, {...graph, jobs: graph.jobs.slice(1)}), /incompatible workflow.*jobs/i);
  reject(compare(graph, change(graph, {publish: {needs: ["test"]}})), /publish.*dependencies/i);
  reject(compare(graph, change(graph, {publish: {condition: "all-settled"}})), /publish.*condition/i);
});

test("reports which input was invalid and never streams a partial comparison", () => {
  reject(compare("{", graph), /before.*invalid JSON/i);
  reject(compare(graph, Buffer.from([0xff])), /after.*UTF-8/i);
  reject(compare(graph, change(graph, {publish: {needs: ["missing"]}})), /after.*publish.*missing/i);
});

test("the comparison is directional but does not assert an allowed transition", () => {
  const recovered = change(graph, {test: {observation: "success"}});
  const {changes} = ok(compare(recovered, graph));
  assert.deepEqual(changes[0].observation, {before: "success", after: "failure"});
});

test("equal graph sizes are not sufficient when a job ID differs", () => {
  const renamed = {
    ...graph,
    jobs: graph.jobs.map(job => ({
      ...job,
      id: job.id === "archive" ? "report" : job.id,
    })),
  };
  reject(compare(graph, renamed), /incompatible workflow.*jobs/i);
});

test("the command needs two readable captures", () => {
  const result = spawnSync(process.execPath, [cli, "compare"], {encoding: "utf8"});
  assert.equal(result.status, 64);
  assert.match(result.stderr, /compare (?:\[--text\] )?BEFORE\.json AFTER\.json/);
  const dir = mkdtempSync(join(tmpdir(), "runnel-missing-"));
  try {
    const present = join(dir, "present.json");
    writeFileSync(present, JSON.stringify(graph));
    reject(
      spawnSync(process.execPath, [cli, "compare", present, join(dir, "missing.json")], {encoding: "utf8"}),
      /after.*cannot read snapshot.*ENOENT/i,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test("the documented pair records two successes and one newly ready gate", () => {
  const urls = ["interrupted", "recovered"].map(name =>
    fileURLToPath(new URL(`../examples/${name}.json`, import.meta.url)));
  const result = ok(spawnSync(process.execPath, [cli, "compare", ...urls], {encoding: "utf8"}));
  assert.deepEqual(result.changes.map(({id}) => id), ["scan", "test", "publish"]);
  assert.equal(result.changes[2].observation, undefined);
  assert.deepEqual(result.changes[2].gate.after, {state: "ready"});
});

const compareText = (before, after) => compare(before, after, {text: true});

function textOK(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

test("terminal comparison renders separate observation and gate lines", () => {
  const recovered = change(graph, {
    scan: {observation: "success"}, test: {observation: "success"},
  });
  assert.equal(textOK(compareText(graph, recovered)), [
    '"scan":',
    '  observed: running -> success',
    '"test":',
    '  observed: failure -> success',
    '"publish":',
    '  gate: blocked by "test" (failure); awaiting "scan" -> ready',
    '',
  ].join("\n"));
});

test("a changed blocker renders even when the gate stays blocked", () => {
  const cancelled = change(graph, {scan: {observation: "cancelled"}});
  assert.match(textOK(compareText(graph, cancelled)), /gate: blocked by "test" \(failure\); awaiting "scan" -> blocked by "scan" \(cancelled\), "test" \(failure\)/);
});

test("terminal comparison renders both lines for a job whose observation and gate changed", () => {
  const recovered = change(graph, {
    scan: {observation: "success"}, test: {observation: "success"},
    publish: {observation: "running"},
  });
  assert.match(textOK(compareText(graph, recovered)), /"publish":\n  observed: unknown -> running\n  gate: blocked.* -> ready\n$/);
});

test("terminal comparison states when compatible snapshots are identical", () => {
  const shuffled = {...graph, jobs: [...graph.jobs].reverse()};
  assert.equal(textOK(compareText(graph, shuffled)), "No observation or gate changes.\n");
});

test("terminal comparison preserves input-scoped errors with no partial output", () => {
  reject(compareText(graph, change(graph, {publish: {needs: ["missing"]}})),
    /after.*publish.*missing/i);
  reject(compareText(graph, change(graph, {publish: {condition: "all-settled"}})),
    /publish.*condition differs/i);
});

test("terminal comparison keeps controls in job IDs off the terminal stream", () => {
  const id = "test\nelse\u001b\u202e";
  const before = {version: 1, jobs: [
    {id, needs: [], condition: "all-succeeded", observation: "running"},
  ]};
  const output = textOK(compareText(before, change(before, {[id]: {observation: "success"}})));
  assert.equal(output, '"test\\nelse\\u001b\\u{202e}":\n  observed: running -> success\n');
  assert.doesNotMatch(output, /[\u001b\u202e]/);
});
