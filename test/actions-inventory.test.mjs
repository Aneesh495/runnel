import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const cli = (...args) => spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
  encoding: "utf8", timeout: 10_000,
});
const fixture = "examples/actions/grid-logic-release-skip/jobs.json";
const run = "49079369000";
const load = () => JSON.parse(readFileSync(fixture, "utf8"));
const setup = t => {
  const dir = mkdtempSync(join(tmpdir(), "runnel-inventory-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return (name, rows, total = 2) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify({total_count: total, jobs: rows}));
    return file;
  };
};
const parse = r => {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout);
};
const rejects = (r, error, status = 2) => {
  assert.equal(r.status, status);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, error);
};

test("inventory lists identities and observations without inventing graph edges", () => {
  const result = parse(cli("list-actions-jobs", run, "1", fixture));
  assert.deepEqual(result, {
    version: 1, run_id: Number(run), declared_attempt: 1, observed_attempt: 1,
    jobs: [
      {job_id: 150970654792, status: "completed", conclusion: "failure"},
      {job_id: 150971071655, status: "completed", conclusion: "skipped"},
    ],
  });
});

test("out of order pages, redacted names and repeated display names preserve numeric jobs", t => {
  const write = setup(t);
  const [one, two] = load().jobs;
  one.name = "same label";
  two.name = "same label";
  delete one.run_attempt;
  delete two.run_attempt;
  const a = write("a.json", [one]);
  const b = write("b.json", [two, {...one, name: undefined}]);
  const output = parse(cli("list-actions-jobs", run, "1", b, a));
  assert.deepEqual(output, parse(cli("list-actions-jobs", run, "1", a, b)));
  assert.equal(output.observed_attempt, null);
  assert.deepEqual(output.jobs.map(j => [j.job_id, j.name]),
    [[one.id, "same label"], [two.id, "same label"]]);
});

test("short exports and cross-attempt rows fail before emitting an inventory", t => {
  const write = setup(t);
  const [one, two] = load().jobs;
  const short = write("short.json", [one]);
  const mixed = write("mixed.json", [one, {...two, run_attempt: 2}]);
  const conflicting = write("different.json", [one, two, {...one, conclusion: "success"}]);
  const renamed = write("renamed.json", [{...one, name: "one"}, two, {...one, name: "different"}]);
  rejects(cli("list-actions-jobs", run, "1", short), /shorter than its advertised total/);
  rejects(cli("list-actions-jobs", run, "1", mixed), /does not match declared attempt/);
  rejects(cli("list-actions-jobs", run, "1", conflicting), /conflicting observations/);
  rejects(cli("list-actions-jobs", run, "1", renamed), /conflicting names/);
  rejects(cli("list-actions-jobs", "12", "1", fixture), /run_id does not match declared run/);
});

test("invalid declarations and missing pages are rejected without I/O", () => {
  rejects(cli("list-actions-jobs", run, "1"), /^usage: runnel list-actions-jobs/, 64);
  rejects(cli("list-actions-jobs", "bad", "1", "missing.json"), /run ID must be/);
  rejects(cli("list-actions-jobs", run, "0", "missing.json"), /attempt must be/);
});

test("inventory sorts IDs numerically and does not emit unrelated metadata", t => {
  const write = setup(t);
  const [one, two] = load().jobs;
  const exported = write("jobs.json", [
    {...one, id: 12, steps: [{name: "private log label"}], html_url: "https://example.invalid/"},
    {...two, id: 3},
  ]);
  const result = parse(cli("list-actions-jobs", run, "1", exported));
  assert.deepEqual(result.jobs, [
    {job_id: 3, status: "completed", conclusion: "skipped"},
    {job_id: 12, status: "completed", conclusion: "failure"},
  ]);
});

test("ordinary mapped captures still ignore display names", t => {
  const write = setup(t);
  const [one, two] = load().jobs;
  const repeated = write("renamed.json", [
    {...one, name: "display label"}, {...one, name: "new label"}, two,
  ]);
  const map = "examples/actions/grid-logic-release-skip/map.json";
  const baseline = parse(cli("import-actions", map, fixture));
  assert.deepEqual(parse(cli("import-actions", map, repeated)), baseline);
});
