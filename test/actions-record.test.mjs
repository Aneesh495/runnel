import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

const map = "examples/actions/map.json";
const pages = ["examples/actions/page-1.json", "examples/actions/page-2.json"];
const cli = (...args) =>
  spawnSync(process.execPath, ["bin/runnel.mjs", ...args], {encoding: "utf8"});
const accepted = result => {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
};
const rejected = (result, pattern) => {
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, pattern);
};
const record = (...args) => cli("record-actions", ...args);
const importRecorded = (...args) => cli("import-recorded-actions", ...args);

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-actions-record-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return (name, contents) => {
    const file = join(dir, name);
    writeFileSync(file, contents);
    return file;
  };
}

test("records deterministically and imports the same JSON as the ordinary action importer", t => {
  const create = scratch(t);
  const data = accepted(record("750001", "1", map, ...pages));
  const manifest = JSON.parse(data);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.run_id, 750001);
  assert.equal(manifest.attempt, 1);
  assert.match(manifest.mapping_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.page_sha256.length, 2);
  assert.equal(accepted(record("750001", "1", map, ...pages)), data);
  const renamed = create("another-page-name.json", readFileSync(pages[0]));
  const recordFile = create("manifest.json", data);
  assert.equal(
    accepted(importRecorded(recordFile, map, renamed, pages[1])),
    accepted(cli("import-actions", map, ...pages)),
  );
});

test("detects page edits even when the valid JSON still describes the same jobs", t => {
  const create = scratch(t);
  const recordFile = create("manifest.json", accepted(record("750001", "1", map, ...pages)));
  const edited = create("edited.json", readFileSync(pages[0], "utf8") + "\n");
  accepted(cli("import-actions", map, edited, pages[1]));
  rejected(importRecorded(recordFile, map, edited, pages[1]), /digest mismatch for page 1/);
});

test("rejects mismatched mapping, missing pages, and reordered page files", t => {
  const create = scratch(t);
  const recordFile = create("manifest.json", accepted(record("750001", "1", map, ...pages)));
  const edited = create("edited-map.json", readFileSync(map, "utf8") + " ");
  rejected(importRecorded(recordFile, edited, ...pages), /digest mismatch for mapping/);
  rejected(importRecorded(recordFile, map, pages[0]), /manifest lists 2 pages, got 1/);
  rejected(importRecorded(recordFile, map, ...pages.toReversed()), /digest mismatch for page 1/);
});

test("rejects wrong run IDs, invalid attempt numbers, and incomplete captures at recording", () => {
  rejected(record("750002", "1", map, ...pages), /run ID does not match/);
  rejected(record("750001", "0", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "1.0", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "9007199254740992", map, ...pages), /attempt must be a positive safe integer/);
  rejected(record("750001", "1", map, pages[0]), /capture is shorter than its advertised total/);
});

test("rejects unsupported manifest versions, malformed digests, and run disagreement", t => {
  const create = scratch(t);
  const data = JSON.parse(accepted(record("750001", "1", map, ...pages)));
  for (const [changes, pattern] of [
    [{version: 2}, /unsupported capture manifest version/],
    [{mapping_sha256: "abc"}, /invalid capture manifest/],
    [{page_sha256: [null]}, /invalid capture manifest/],
    [{attempt: -1}, /invalid capture manifest/],
    [{run_id: 750002}, /run ID does not match/],
  ]) {
    const recordFile = create("bad-record.json", JSON.stringify({...data, ...changes}));
    rejected(importRecorded(recordFile, map, ...pages), pattern);
  }
});

const retryMap = "examples/actions/retry-map.json";
const retryPage = "examples/actions/retry-page.json";
function pair(t, afterAttempt = "3") {
  const create = scratch(t);
  const beforeFile = create("before.json", accepted(record("750001", "1", map, ...pages)));
  const afterFile = create("after.json", accepted(record("750001", afterAttempt, retryMap, retryPage)));
  return {
    create, beforeFile, afterFile,
    before: [beforeFile, map, ...pages],
    after: [afterFile, retryMap, retryPage],
  };
}

test("recorded comparison labels declared attempts separately from unchanged observations", t => {
  const {before, after} = pair(t);
  const rawArgs = [map, ...pages, "--", retryMap, retryPage];
  const json = JSON.parse(accepted(cli("compare-recorded-actions", ...before, "--", ...after)));
  assert.deepEqual(json.declared_attempts, {run_id: 750001, before: 1, after: 3});
  assert.equal(json.version, 1);
  assert.deepEqual(json.comparison, JSON.parse(accepted(cli("compare-actions", ...rawArgs))));
  const text = accepted(cli("compare-recorded-actions", "--text", ...before, "--", ...after));
  const raw = accepted(cli("compare-actions", "--text", ...rawArgs));
  assert.equal(text, "Run 750001: declared attempts 1 -> 3 (not independently verified)\n\n" + raw);
});

test("recorded comparison rejects reversed or duplicate declarations with no report", t => {
  const {before, after} = pair(t);
  rejected(cli("compare-recorded-actions", ...after, "--", ...before), /before attempt 3 must precede after attempt 1/);
  rejected(cli("compare-recorded-actions", ...before, "--", ...before), /before attempt 1 must precede after attempt 1/);
});

test("recorded comparison verifies each capture and identifies the side that failed", t => {
  const {create, afterFile, before} = pair(t);
  const edited = create("modified.json", readFileSync(retryPage, "utf8") + " ");
  rejected(cli("compare-recorded-actions", "--text", ...before, "--", afterFile, retryMap, edited),
    /after: digest mismatch for page 1/);
  rejected(cli("compare-recorded-actions", ...before, "--", afterFile, map, retryPage),
    /after: digest mismatch for mapping/);
});

test("recorded comparison refuses valid captures for distinct workflow runs", t => {
  const {create, before} = pair(t);
  const updated = value => JSON.stringify(value);
  const nextMap = JSON.parse(readFileSync(retryMap));
  const nextPage = JSON.parse(readFileSync(retryPage));
  nextMap.run_id = 750002;
  nextPage.jobs.forEach(row => {row.run_id = 750002;});
  const mapping = create("another-map.json", updated(nextMap));
  const page = create("another-page.json", updated(nextPage));
  const manifest = create("another-verified.json", accepted(record("750002", "3", mapping, page)));
  rejected(cli("compare-recorded-actions", ...before, "--", manifest, mapping, page),
    /declared run IDs differ/);
});

test("incomplete recorded comparison syntax is a usage error before file access", () => {
  const result = cli("compare-recorded-actions", "missing.json", map, "--", "bogus.json", retryMap, retryPage);
  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^usage: runnel compare-recorded-actions /);
});

test("a recorded matrix export preserves failure and cancellation as independent outcomes", t => {
  const create = scratch(t);
  const root = "examples/actions/matrix";
  const mapping = `${root}/map.json`;
  const parts = [`${root}/page-1.json`, `${root}/page-2.json`];
  const recordFile = create("manifest.json", accepted(record("750002", "1", mapping, ...parts)));
  const imported = accepted(importRecorded(recordFile, mapping, ...parts));
  assert.equal(imported, accepted(cli("import-actions", mapping, ...parts)));
  assert.deepEqual(JSON.parse(imported).jobs.map(({id, observation, needs}) => [id, observation, needs]), [
    ["linux", "cancelled", []],
    ["macos", "failure", []],
  ]);
  rejected(record("750002", "1", mapping, parts[0]), /expected 2 unique observations, found 1/);
  rejected(importRecorded(recordFile, mapping, ...parts.toReversed()), /digest mismatch for page 1/);
});

const impact = (before, after) => cli("compare-recorded-actions", "--impact", ...before, "--", ...after);

test("compares direct impact without claiming that the affected job ran", t => {
  const {before, after} = pair(t);
  const output = accepted(impact(before, after));
  assert.match(output, /^Run 750001: declared attempts 1 -> 3 \(not independently verified\)/);
  assert.match(output, /Recorded non-success:\n  "test": 1 -> 0; removed "publish"/);
  assert.match(output, /Unfinished or unknown:\n  "scan": 1 -> 0; removed "publish"/);
  assert.match(output, /not recorded job transitions or historical causes/);
  assert.doesNotMatch(output, /"publish":/);
});

test("compares changes in affected sets even when a prerequisite count stays the same", t => {
  const create = scratch(t);
  const dir = "examples/actions/parallel";
  const mapping = `${dir}/map.json`;
  const first = JSON.parse(readFileSync(`${dir}/page-1.json`, "utf8"));
  const second = `${dir}/page-2.json`;
  // Previously only Linux was counted, then only macOS. The prerequisite
  // continues to be recorded as failed, and the net affected count stays one.
  const withRunning = (file, index) => {
    const page = structuredClone(first);
    page.jobs[index].status = "in_progress";
    return create(file, JSON.stringify(page));
  };
  const left = [mapping, withRunning("left-page.json", 2), second];
  const right = [mapping, withRunning("right-page.json", 1), second];
  const earlier = create("left.json", accepted(record("750003", "2", ...left)));
  const later = create("right.json", accepted(record("750003", "4", ...right)));
  assert.match(accepted(impact([earlier, ...left], [later, ...right])),
    /"validate-lockfile": 1 -> 1; added "build-macos"; removed "build-linux"/);
});

test("unchanged direct impact is explicit and mismatched captures emit no report", t => {
  const {create, before, after} = pair(t);
  const same = create("same.json", accepted(record("750001", "4", map, ...pages)));
  assert.match(accepted(impact(before, [same, map, ...pages])), /No direct prerequisite impact changes\./);
  const edited = create("tampered.json", readFileSync(retryPage, "utf8") + "\n");
  rejected(impact(before, [after[0], retryMap, edited]), /after: digest mismatch for page 1/);
  const different = JSON.parse(readFileSync(retryMap, "utf8"));
  different.jobs.find(job => job.id === "publish").needs = ["test"];
  const incompatible = create("incompatible.json", JSON.stringify(different));
  const recorded = create("incompatible-manifest.json", accepted(record("750001", "4", incompatible, retryPage)));
  rejected(impact(before, [recorded, incompatible, retryPage]), /incompatible workflow: "publish" dependencies differ/);
});

test("a real Pages rerun changes the deployment observation, not prerequisite impact", t => {
  const create = scratch(t);
  const root = "examples/actions/pages-rerun";
  const runId = "49493913809";
  const capture = attempt => {
    const mapping = `${root}/map-${attempt}.json`;
    const page = `${root}/jobs-${attempt}.json`;
    const manifest = create(`attempt-${attempt}.json`,
      accepted(record(runId, String(attempt), mapping, page)));
    return [manifest, mapping, page];
  };
  const before = capture(1);
  const after = capture(2);
  rejected(record(runId, "2", before[1], before[2]),
    /run_attempt \(1\) does not match declared attempt 2/);
  const args = [...before, "--", ...after];
  assert.deepEqual(JSON.parse(accepted(cli("compare-recorded-actions", ...args))), {
    version: 1,
    declared_attempts: {run_id: 49493913809, before: 1, after: 2},
    comparison: {version: 1, changes: [{
      id: "deploy", observation: {before: "failure", after: "success"},
    }]},
  });
  assert.match(accepted(cli("compare-recorded-actions", "--text", ...args)),
    /"deploy":\n  observed: failure -> success/);
  assert.match(accepted(cli("compare-recorded-actions", "--impact", ...args)),
    /No direct prerequisite impact changes\./);
  rejected(cli("compare-recorded-actions", ...after, "--", ...before), /must precede/);
  rejected(cli("compare-recorded-actions", ...before, "--", after[0], after[1], before[2]),
    /after: digest mismatch for page 1/);
});

function withAttempts(create, file, name, attempts) {
  const page = JSON.parse(readFileSync(file, "utf8"));
  page.jobs.forEach((job, i) => {
    if (attempts[i] !== undefined) job.run_attempt = attempts[i];
  });
  return create(name, JSON.stringify(page));
}

test("rejects mixed run_attempt evidence even with correct total_count, IDs and mapping", t => {
  const create = scratch(t);
  const first = withAttempts(create, pages[0], "attempt-one.json", [1, 1]);
  const second = withAttempts(create, pages[1], "attempt-two.json", [2]);
  rejected(cli("import-actions", map, first, second),
    /run_attempt \(2\) differs from earlier job run_attempt \(1\)/);
  rejected(record("750001", "1", map, first, second),
    /run_attempt \(2\) does not match declared attempt 1/);
  rejected(cli("compare-actions", map, first, second, "--", retryMap, retryPage),
    /before:.*run_attempt \(2\) differs/);
});

test("recording checks supplied attempt numbers but legacy omissions remain valid", t => {
  const create = scratch(t);
  const annotated = withAttempts(create, pages[0], "annotated.json", [1]);
  const data = accepted(record("750001", "1", map, annotated, pages[1]));
  const manifest = create("good-manifest.json", data);
  assert.equal(accepted(importRecorded(manifest, map, annotated, pages[1])),
    accepted(cli("import-actions", map, ...pages)));
  rejected(record("750001", "2", map, annotated, pages[1]),
    /run_attempt \(1\) does not match declared attempt 2/);
});

test("present job run_attempt values must be positive safe integers", t => {
  const create = scratch(t);
  for (const [i, value] of [0, -1, null, "1", true, 1.25, 9007199254740992].entries()) {
    const page = withAttempts(create, pages[0], `invalid-${i}.json`, [value]);
    rejected(cli("import-actions", map, page, pages[1]),
      /pages\[0\]\.jobs\[0\]\.run_attempt: expected a positive safe integer/);
  }
});

test("rechecks declared attempt against job rows despite matching digests", t => {
  const create = scratch(t);
  const annotated = withAttempts(create, pages[0], "annotated.json", [1, 1]);
  const data = JSON.parse(accepted(record("750001", "1", map, annotated, pages[1])));
  const wrong = create("wrong-declaration.json", JSON.stringify({...data, attempt: 2}));
  const before = [wrong, map, annotated, pages[1]];
  rejected(importRecorded(...before), /run_attempt \(1\) does not match declared attempt 2/);
  rejected(cli("bottlenecks-recorded-actions", ...before),
    /run_attempt \(1\) does not match declared attempt 2/);
  const afterRecord = create("after.json", accepted(record("750001", "3", retryMap, retryPage)));
  rejected(cli("compare-recorded-actions", ...before, "--", afterRecord, retryMap, retryPage),
    /before:.*run_attempt \(1\) does not match declared attempt 2/);
});

test("a real failed-job rerun changes only the observed browser check", t => {
  const create = scratch(t);
  const root = "examples/actions/failed-jobs-rerun";
  const runId = "49532475089";
  const capture = (attempt, mapping, page) => [
    create(`job-attempt-${attempt}.json`, accepted(record(runId, String(attempt), mapping, page))),
    mapping,
    page,
  ];
  const before = capture(1, `${root}/map-1.json`, `${root}/jobs-1.json`);
  const after = capture(2, `${root}/map-2.json`, `${root}/jobs-2.json`);
  assert.deepEqual(JSON.parse(accepted(cli("compare-recorded-actions", ...before, "--", ...after))), {
    version: 1,
    declared_attempts: {run_id: 49532475089, before: 1, after: 2},
    comparison: {version: 1, changes: [{
      id: "browser-smoke", observation: {before: "failure", after: "success"},
    }]},
  });
  assert.match(accepted(cli("compare-recorded-actions", "--impact", ...before, "--", ...after)),
    /No direct prerequisite impact changes\./);

  // The real all-attempts endpoint returned both sets of rows for this run.
  const mixed = `${root}/jobs-all.json`;
  rejected(record(runId, "2", after[1], mixed),
    /run_attempt \(1\) does not match declared attempt 2|run_attempt \(2\) differs/);
});

test("an available-only subset of the failed-job rerun cannot stand in for the full graph", t => {
  const create = scratch(t);
  const root = "examples/actions/failed-jobs-rerun";
  const runId = "49532475089";
  const beforeMap = `${root}/map-1.json`;
  const beforePage = `${root}/jobs-1.json`;
  const before = create("full.json", accepted(record(runId, "1", beforeMap, beforePage)));
  const map = JSON.parse(readFileSync(`${root}/map-2.json`, "utf8"));
  const page = JSON.parse(readFileSync(`${root}/jobs-2.json`, "utf8"));
  const retained = map.jobs.find(job => job.id === "browser-smoke");
  const mappedSubset = create("map.json", JSON.stringify({...map, jobs: [retained]}));
  const row = page.jobs.find(job => job.id === retained.job_id);
  const availableSubset = create("page.json", JSON.stringify({...page, total_count: 1, jobs: [row]}));
  const partial = create("partial.json", accepted(record(runId, "2", mappedSubset, availableSubset)));

  // This derived one-job control is not the actual two-job GitHub response.
  rejected(cli("compare-recorded-actions", before, beforeMap, beforePage,
    "--", partial, mappedSubset, availableSubset), /incompatible workflow: jobs differ/);
});

test("recorded text shows metadata coverage for the real failed-job rerun without claiming execution", t => {
  const create = scratch(t);
  const fixture = "examples/actions/failed-jobs-rerun";
  const capture = number => {
    const inputs = [`${fixture}/map-${number}.json`, `${fixture}/jobs-${number}.json`];
    return [create(`coverage-${number}.json`,
      accepted(record("49532475089", String(number), ...inputs))), ...inputs];
  };
  const args = [...capture(1), "--", ...capture(2)];
  for (const mode of ["--text", "--impact"]) {
    const report = accepted(cli("compare-recorded-actions", mode, ...args));
    assert.match(report, /Saved run_attempt coverage: before 2\/2 jobs; after 2\/2 jobs\./);
    assert.match(report, /does not prove execution or authenticity/);
    assert.doesNotMatch(report, /"core"/);
  }
});

test("partial metadata counts each job once, including a job tagged in overlapping saved pages", t => {
  const {create, after} = pair(t);
  const first = withAttempts(create, pages[0], "one-tag.json", [1]);
  const overlap = create("overlap.json", JSON.stringify({
    ...JSON.parse(readFileSync(first, "utf8")),
    jobs: JSON.parse(readFileSync(first, "utf8")).jobs.slice(0, 1),
  }));
  const beforeInputs = [map, first, pages[1], overlap];
  const manifest = create("partial-coverage.json", accepted(record("750001", "1", ...beforeInputs)));
  const report = accepted(cli("compare-recorded-actions", "--text", manifest, ...beforeInputs, "--", ...after));
  assert.match(report, /Saved run_attempt coverage: before 1\/4 jobs; after 0\/4 jobs\./);
});

test("recorded trace comparison shows a recovered gate without inventing a job run", t => {
  const {before, after} = pair(t);
  const result = JSON.parse(accepted(cli(
    "compare-recorded-actions", "--trace", "publish", ...before, "--", ...after,
  )));
  assert.equal(result.version, 1);
  assert.deepEqual(result.declared_attempts, {run_id: 750001, before: 1, after: 3});
  assert.deepEqual(result.traces, {
    before: JSON.parse(accepted(cli("trace-recorded-actions", "publish", ...before))),
    after: JSON.parse(accepted(cli("trace-recorded-actions", "publish", ...after))),
  });
  assert.equal(result.traces.before.job.observation, "queued");
  assert.equal(result.traces.after.job.observation, "queued");
  assert.equal(result.traces.before.job.gate.state, "blocked");
  assert.equal(result.traces.after.job.gate.state, "ready");
  assert.deepEqual(result.traces.before.recordedNonSuccess, [
    {id: "test", conclusion: "failure", path: ["publish", "test"]},
  ]);
  assert.deepEqual(result.traces.after.recordedNonSuccess, []);
});

test("recorded trace comparison still validates every saved row and workflow edge", t => {
  const {create, before, after} = pair(t);
  const changed = JSON.parse(readFileSync(retryMap));
  changed.jobs.find(job => job.id === "scan").needs = [];
  const changedMap = create("rewired-map.json", JSON.stringify(changed));
  const changedManifest = create("rewired-manifest.json",
    accepted(record("750001", "3", changedMap, retryPage)));
  const trace = (...args) => cli("compare-recorded-actions", "--trace", "build", ...args);
  rejected(trace(...before, "--", changedManifest, changedMap, retryPage),
    /incompatible workflow: "scan" dependencies differ/);
  const editedPage = create("edited-page.json", readFileSync(retryPage, "utf8") + " ");
  rejected(trace(...before, "--", after[0], retryMap, editedPage), /after: digest mismatch/);
  rejected(trace(...after, "--", ...before), /before attempt 3 must precede after attempt 1/);
  rejected(cli("compare-recorded-actions", "--trace", "not-a-job", ...before, "--", ...after),
    /unknown job "not-a-job"/);
});

test("recorded trace comparison rejects missing targets and competing options before reading files", () => {
  for (const options of [["--trace"], ["--trace", "--text"],
    ["--trace", "publish", "--impact-json"], ["--impact", "--trace", "publish"]]) {
    const result = cli("compare-recorded-actions", ...options,
      "missing-manifest", "missing-map", "missing-page", "--", "missing", "missing", "missing");
    assert.equal(result.status, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage: runnel compare-recorded-actions /);
  }
});

test("recorded trace preserves provider IDs and labels without inferring execution", t => {
  const create = scratch(t);
  const captured = "examples/actions/failed-jobs-rerun";
  const saved = attempt => {
    const files = [`${captured}/map-${attempt}.json`, `${captured}/jobs-${attempt}.json`];
    return [create(`recorded-${attempt}.json`,
      accepted(record("49532475089", String(attempt), ...files))), ...files];
  };
  const before = saved(1), after = saved(2);
  const paired = id => JSON.parse(accepted(cli(
    "compare-recorded-actions", "--trace", id, ...before, "--", ...after,
  )));
  const core = paired("core");
  assert.deepEqual(core.recorded_rows, {
    before: {job_id: 152500084985, status: "completed", conclusion: "success", saved_run_attempt: 1},
    after: {job_id: 152500881703, status: "completed", conclusion: "success", saved_run_attempt: 2},
  });
  assert.equal(core.traces.before.job.observation, "success");
  assert.deepEqual(core.traces.before, core.traces.after);
  assert.equal(paired("browser-smoke").recorded_rows.before.conclusion, "failure");
});

test("recorded trace distinguishes raw conclusions from normalized unknowns", t => {
  const create = scratch(t);
  const afterPage = JSON.parse(readFileSync(retryPage));
  afterPage.jobs.find(job => job.id === 830104).status = "completed";
  afterPage.jobs.find(job => job.id === 830104).conclusion = "neutral";
  afterPage.jobs.find(job => job.id === 830101).run_attempt = 3;
  const pageFile = create("neutral.json", JSON.stringify(afterPage));
  const before = [create("before.json", accepted(record("750001", "1", map, ...pages))), map, ...pages];
  const after = [create("later.json", accepted(record("750001", "3", retryMap, pageFile))), retryMap, pageFile];
  const result = JSON.parse(accepted(cli("compare-recorded-actions", "--trace", "publish", ...before, "--", ...after)));
  assert.equal(result.traces.after.job.observation, "unknown");
  assert.deepEqual(result.recorded_rows.after,
    {job_id: 830104, status: "completed", conclusion: "neutral", saved_run_attempt: null});
});

test("a whole-run provider diff shows real changed job IDs separately from modeled changes", t => {
  const create = scratch(t);
  const root = "examples/actions/failed-jobs-rerun";
  const before = [root + "/map-1.json", root + "/jobs-1.json"];
  const after = [root + "/map-2.json", root + "/jobs-2.json"];
  const first = create("first.json", accepted(record("49532475089", "1", ...before)));
  const second = create("second.json", accepted(record("49532475089", "2", ...after)));
  const args = [first, ...before, "--", second, ...after];
  const ordinary = JSON.parse(accepted(cli("compare-recorded-actions", ...args)));
  const result = JSON.parse(accepted(cli("compare-recorded-actions", "--rows-json", ...args)));
  assert.equal(result.version, 1);
  assert.deepEqual(result.declared_attempts, ordinary.declared_attempts);
  assert.deepEqual(result.comparison, ordinary.comparison);
  assert.deepEqual(result.comparison.changes.map(row => row.id), ["browser-smoke"]);
  assert.deepEqual(result.recorded_row_changes.map(row => row.id), ["browser-smoke", "core"]);
  assert.deepEqual(result.recorded_row_changes[1], {
    id: "core",
    before: {job_id: 152500084985, status: "completed", conclusion: "success", saved_run_attempt: 1},
    after: {job_id: 152500881703, status: "completed", conclusion: "success", saved_run_attempt: 2}
  });
  assert.deepEqual(Object.keys(result.recorded_row_changes[1]), ["id", "before", "after"]);
});

test("provider-only changes are retained and unchanged rows omitted across captures", t => {
  const create = scratch(t);
  const fixture = "examples/actions/failed-jobs-rerun";
  const mapping = JSON.parse(readFileSync(fixture + "/map-1.json"));
  const batch = JSON.parse(readFileSync(fixture + "/jobs-1.json"));
  const make = (number, conclusion, reverse = false) => {
    const jobs = batch.jobs.map(row => {
      const {run_attempt, ...facts} = row;
      return facts.id === 152500084543 ? {...facts, conclusion} : facts;
    });
    const mapPath = create(`map-${number}.json`, JSON.stringify({
      ...mapping, jobs: reverse ? mapping.jobs.toReversed() : mapping.jobs
    }));
    const pagePath = create(`page-${number}.json`, JSON.stringify({
      ...batch, jobs: reverse ? jobs.toReversed() : jobs
    }));
    return [create(`m-${number}.json`, accepted(record("49532475089", String(number), mapPath, pagePath))),
      mapPath, pagePath];
  };
  const before = make(1, "neutral");
  const after = make(2, "timed_out", true);
  const args = [...before, "--", ...after];
  const result = JSON.parse(accepted(cli("compare-recorded-actions", "--rows-json", ...args)));
  assert.deepEqual(result.comparison.changes, []);
  assert.deepEqual(result.recorded_row_changes, [{
    id: "browser-smoke",
    before: {job_id: 152500084543, status: "completed", conclusion: "neutral", saved_run_attempt: null},
    after: {job_id: 152500084543, status: "completed", conclusion: "timed_out", saved_run_attempt: null}
  }]);
  assert.equal(cli("compare-recorded-actions", "--rows-json", "--impact", ...args).status, 64);
  assert.equal(cli("compare-actions", "--rows-json", ...before.slice(1), "--", ...after.slice(1)).status, 64);
  const altered = create("altered-page.json", readFileSync(after[2], "utf8") + "\n");
  rejected(cli("compare-recorded-actions", "--rows-json", ...before, "--", after[0], after[1], altered),
    /after: digest mismatch for page 1/);
  const changed = create("changed-map.json", JSON.stringify({...mapping, jobs: mapping.jobs.map(job =>
    job.id === "core" ? {...job, needs: ["browser-smoke"]} : job)}));
  const manifest = create("changed-manifest.json", accepted(record("49532475089", "2", changed, after[2])));
  rejected(cli("compare-recorded-actions", "--rows-json", ...before, "--", manifest, changed, after[2]),
    /incompatible workflow: "core" dependencies differ/);
});
