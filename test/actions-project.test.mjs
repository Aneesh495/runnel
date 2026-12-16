import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const cli = (...args) => spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {
  encoding: "utf8", timeout: 10_000,
});
const root = "examples/actions/grid-logic-release-skip";
const original = `${root}/jobs.json`;
const map = `${root}/map.json`;
const run = "49079369000";
const parsed = result => {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
};
const setup = t => {
  const dir = mkdtempSync(join(tmpdir(), "runnel-project-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(data));
    return file;
  };
};
const observations = () => JSON.parse(readFileSync(original, "utf8")).jobs;

test("project emits a minimal reusable jobs page with actual attempt tags only", t => {
  const write = setup(t);
  const [build, publish] = observations();
  const noTag = {...build};
  delete noTag.run_attempt;
  const decorated = {...publish, name: "not retained", runner_name: "internal runner",
    html_url: "https://example.invalid/jobs", steps: [{name: "not retained"}]};
  const first = write("first.json", {total_count: 2, secret: "top level", jobs: [decorated]});
  const second = write("second.json", {total_count: 2, jobs: [noTag, decorated]});
  const outcome = parsed(cli("project-actions", run, "1", first, second));
  assert.deepEqual(outcome, {
    total_count: 2,
    jobs: [
      {id: build.id, run_id: build.run_id, status: build.status, conclusion: build.conclusion},
      {id: publish.id, run_id: publish.run_id, status: publish.status,
        conclusion: publish.conclusion, run_attempt: publish.run_attempt},
    ],
  });
  assert.deepEqual(outcome, parsed(cli("project-actions", run, "1", second, first)));
  const projection = write("projection.json", outcome);
  assert.deepEqual(parsed(cli("import-actions", map, projection)), parsed(cli("import-actions", map, original)));
  const projectionManifest = parsed(cli("record-actions", run, "1", map, projection));
  const sourceManifest = parsed(cli("record-actions", run, "1", map, first, second));
  assert.notDeepEqual(projectionManifest.page_sha256, sourceManifest.page_sha256);
  const file = write("manifest.json", projectionManifest);
  assert.deepEqual(parsed(cli("import-recorded-actions", file, map, projection)),
    parsed(cli("import-actions", map, original)));
});

test("project rejects incomplete, cross-attempt and contradictory exports before writing output", t => {
  const write = setup(t);
  const [build, publish] = observations();
  const short = write("short.json", {total_count: 2, jobs: [build]});
  const mixed = write("mixed.json", {total_count: 2, jobs: [build, {...publish, run_attempt: 2}]});
  const conflict = write("conflict.json", {total_count: 2, jobs: [
    build, publish, {...build, conclusion: "success"},
  ]});
  for (const [file, reason] of [
    [short, /shorter than its advertised total/],
    [mixed, /does not match declared attempt/],
    [conflict, /conflicting observations/],
  ]) {
    const result = cli("project-actions", run, "1", file);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  }
});

test("projection keeps unknown raw states and cannot be substituted into a source manifest", t => {
  const write = setup(t);
  const [build, publish] = observations();
  const source = write("source.json", {total_count: 2, jobs: [
    {...publish, conclusion: "timed_out", name: "discard this"}, build,
  ]});
  const manifest = write("source-manifest.json", parsed(cli("record-actions", run, "1", map, source)));
  const page = parsed(cli("project-actions", run, "1", source));
  assert.equal(page.jobs[1].conclusion, "timed_out");
  const projection = write("projection.json", page);
  const mismatch = cli("import-recorded-actions", manifest, map, projection);
  assert.equal(mismatch.status, 2, mismatch.stderr);
  assert.equal(mismatch.stdout, "");
  assert.match(mismatch.stderr, /digest mismatch for page 1/);
  assert.deepEqual(parsed(cli("import-actions", map, projection)),
    parsed(cli("import-actions", map, source)));
});
