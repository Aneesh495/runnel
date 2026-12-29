import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, relative, resolve, sep} from "node:path";
import {verifyPackReceipt} from "./reproducible-pack.mjs";

const root = resolve(import.meta.dirname, "..");
const npm = process.env.npm_execpath;
assert.ok(npm, "launch this smoke test with npm run test:package");
const stage = mkdtempSync(join(tmpdir(), "runnel-installed-"));

function run(exe, args, cwd, expected = 0) {
  const result = spawnSync(exe, args, {cwd, encoding: "utf8", timeout: 30_000});
  assert.ifError(result.error);
  assert.equal(result.status, expected, [exe, ...args, result.stderr].join(" "));
  return result;
}

const npmRun = (args, cwd) =>
  run(process.execPath, [npm, "--cache", join(stage, "cache"), ...args], cwd).stdout;
function packRelease() {
  // Run the same lifecycle as a release; compiler output is not npm JSON.
  npmRun(["pack", "--offline", "--ignore-scripts=false", "--pack-destination", stage], root);
  const archives = readdirSync(stage, {withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith(".tgz"));
  assert.equal(archives.length, 1, "expected exactly one release tarball");
  return archives[0].name;
}

function installedFiles(root) {
  return readdirSync(root, {recursive: true, withFileTypes: true})
    .filter(entry => !entry.isDirectory())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
}

try {
  const args = process.argv.slice(2);
  let archive;
  if (args.length) {
    assert.equal(args.length, 2, "expected --archive DIRECTORY");
    assert.equal(args[0], "--archive", "expected --archive DIRECTORY");
    const artifact = resolve(args[1]);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    archive = manifest.name + "-" + manifest.version + ".tgz";
    const commit = run("git", ["rev-parse", "HEAD"], root).stdout.trim();
    const receipt = verifyPackReceipt(artifact, commit, archive);
    cpSync(join(artifact, archive), join(stage, archive), {errorOnExist: true, force: false});
    assert.deepEqual(readFileSync(join(stage, archive)), readFileSync(join(artifact, archive)));
    console.log("Installing exact independently built package:", receipt.commit, receipt.sha256, receipt.size);
  } else {
    archive = packRelease();
  }
  const runtime = JSON.parse(npmRun(["pack", "--offline", "--ignore-scripts", "--json",
    "--pack-destination", stage], join(root, "node_modules/@rescript/runtime")))[0];
  npmRun(["install", "--offline", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
    "--no-package-lock", "--no-save", "./" + runtime.filename, "./" + archive], stage);

  const installedRoot = join(stage, "node_modules", "runnel");
  const files = installedFiles(installedRoot);
  const manuals = ["README.md", "docs/actions-import.md", "docs/design.md", "docs/graph.md", "docs/snapshot.md"];
  for (const path of manuals) {
    assert.ok(files.includes(path), `missing installed manual: ${path}`);
    const markdown = readFileSync(join(installedRoot, path), "utf8");
    for (const [, target] of markdown.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(?:#|[a-z]+:)/i.test(target)) continue;
      assert.ok(existsSync(resolve(installedRoot, dirname(path), target.split("#")[0])),
        `broken installed link: ${path} -> ${target}`);
    }
  }
  assert.deepEqual(files.toSorted(), [
    ...manuals, "bin/runnel.mjs", "package.json", "src/ActionsImport.res.mjs",
    "examples/interrupted.json", "examples/recovered.json",
    "examples/actions/failed-jobs-rerun/jobs-1.json",
    "examples/actions/failed-jobs-rerun/jobs-2.json",
    "examples/actions/failed-jobs-rerun/jobs-all.json",
    "examples/actions/failed-jobs-rerun/timed-jobs-1.json",
    "examples/actions/failed-jobs-rerun/timed-jobs-2.json",
    "examples/actions/failed-jobs-rerun/map-1.json",
    "examples/actions/failed-jobs-rerun/map-2.json",
    "examples/actions/grid-logic-release-skip/jobs.json",
    "examples/actions/grid-logic-release-skip/map.json",
    "examples/actions/loadline-release/map.json",
    "examples/actions/loadline-release/jobs.json",
    "examples/actions/map.json",
    "examples/actions/matrix/map.json",
    "examples/actions/matrix/page-1.json",
    "examples/actions/matrix/page-2.json",
    "examples/actions/page-1.json",
    "examples/actions/page-2.json",
    "examples/actions/pages-rerun/jobs-1.json",
    "examples/actions/pages-rerun/jobs-2.json",
    "examples/actions/pages-rerun/map-1.json",
    "examples/actions/pages-rerun/map-2.json",
    "examples/actions/parallel/map.json",
    "examples/actions/parallel/page-1.json",
    "examples/actions/parallel/page-2.json",
    "examples/actions/platform-gate-rerun/attempt-1-page-1.json",
    "examples/actions/platform-gate-rerun/attempt-1-page-2.json",
    "examples/actions/platform-gate-rerun/attempt-2-page-1.json",
    "examples/actions/platform-gate-rerun/attempt-2-page-2.json",
    "examples/actions/platform-gate-rerun/map-1.json",
    "examples/actions/platform-gate-rerun/map-2.json",
    "examples/actions/pulse-flight-preview/jobs.json",
    "examples/actions/pulse-flight-preview/map.json",
    "examples/actions/retry-map.json",
    "examples/actions/retry-page.json",
    "src/Analysis.res.mjs", "src/Gate.res.mjs", "src/Graph.res.mjs",
    "src/Snapshot.res.mjs", "src/Trace.res.mjs", "src/Timing.res.mjs", "src/Timeline.res.mjs",
  ].toSorted());
  const manifest = JSON.parse(readFileSync(join(stage, "node_modules/runnel/package.json"), "utf8"));
  const installedRuntime = JSON.parse(readFileSync(
    join(stage, "node_modules/@rescript/runtime/package.json"), "utf8"));
  assert.deepEqual(manifest.dependencies, {"@rescript/runtime": installedRuntime.version},
    "the packed CLI must declare the exact runtime it needs");
  assert.ok(!existsSync(join(stage, "node_modules/rescript")), "the compiler is not a runtime dependency");
  const installed = join(stage, "node_modules/.bin/runnel");
  const exe = process.platform === "win32" ? process.execPath : installed;
  const prefix = process.platform === "win32" ? [join(stage, "node_modules/runnel/bin/runnel.mjs")] : [];
  const cli = (...args) => run(exe, [...prefix, ...args], stage).stdout;

  assert.match(cli("--help"), /Recorded GitHub Actions captures:/);
  assert.match(cli("help", "compare-recorded-actions"), /--impact shows changed affected-job sets/);

  cpSync(join(installedRoot, "examples/actions/matrix"), join(stage, "input"), {recursive: true});
  const inputs = ["input/map.json", "input/page-1.json", "input/page-2.json"];
  writeFileSync(join(stage, "manifest.json"), cli("record-actions", "750002", "1", ...inputs));
  const snapshot = cli("import-recorded-actions", "manifest.json", ...inputs);
  assert.equal(snapshot, cli("import-actions", ...inputs));
  const projected = cli("project-actions", "750002", "1", ...inputs.slice(1));
  writeFileSync(join(stage, "minimal-jobs.json"), projected);
  assert.equal(snapshot, cli("import-actions", inputs[0], "minimal-jobs.json"));
  assert.ok(JSON.parse(projected).jobs.every(row => !("name" in row) && !("steps" in row)));
  assert.equal(run(exe, [...prefix, "project-actions", "750002", "1", inputs[1]], stage, 2).stdout, "");

  assert.deepEqual(JSON.parse(snapshot).jobs.map(job => [job.id, job.observation]),
    [["linux", "cancelled"], ["macos", "failure"]]);
  writeFileSync(join(stage, "snapshot.json"), snapshot);
  writeFileSync(join(stage,"durations.json"), JSON.stringify({version:1,
    jobs:[{id:"linux",durationMs:5},{id:"macos",durationMs:8}]}));
  const timing = JSON.parse(cli("critical-path", "snapshot.json", "durations.json"));
  assert.equal(timing.makespanMs, 8);
  assert.deepEqual(timing.criticalPath, ["macos"]);
  const routes = JSON.parse(cli("critical-routes", "snapshot.json", "durations.json"));
  assert.equal(routes.criticalRouteCount, "1");
  assert.deepEqual(routes.jobs.map(x=>[x.id,x.criticalRoutesThrough,x.mandatory]),
    [["linux","0",false],["macos","1",true]]);
  writeFileSync(join(stage,"alternative.json"), JSON.stringify({version:1,
    jobs:[{id:"macos",durationMs:2}]}));
  const savings = JSON.parse(cli("timing-savings", "snapshot.json", "durations.json", "alternative.json"));
  assert.equal(savings.alternatives[0].savingsMs,3);
  const bundle=JSON.parse(cli("timing-bundle","snapshot.json","durations.json","alternative.json"));
  assert.equal(bundle.combinedSavingsMs,3);assert.equal(bundle.interactionMs,0);
  writeFileSync(join(stage,"budget.json"), JSON.stringify({version:1,budget:2,
    offers:[{id:"linux",durationMs:1,cost:1},{id:"macos",durationMs:2,cost:2}]}));
  const budget=JSON.parse(cli("timing-budget","snapshot.json","durations.json","budget.json"));
  assert.equal(budget.optimalMakespanMs,5);
  assert.equal(budget.cost,2);assert.deepEqual(budget.selected,["macos"]);
  assert.equal(budget.feasiblePortfolios,3);
  assert.equal(budget.searchWork.evaluatedPortfolios+budget.searchWork.prunedPortfolios,3);
  assert.equal(budget.searchWork.leafModelEvaluations+budget.searchWork.leafMemoHits,
    budget.searchWork.evaluatedPortfolios);
  assert.equal(budget.searchWork.modelEvaluations,
    1+budget.searchWork.boundModelEvaluations+budget.searchWork.leafModelEvaluations);
  const frontierReport=JSON.parse(cli("timing-frontier","snapshot.json","durations.json","budget.json"));
  assert.equal(frontierReport.points.at(-1).makespanMs,budget.optimalMakespanMs);
  assert.deepEqual(frontierReport.points.at(-1).selected,budget.selected);
  writeFileSync(join(stage,"frontier.json"), JSON.stringify(frontierReport));
  const receiptCheck=JSON.parse(cli("timing-frontier-verify","snapshot.json","durations.json","budget.json","frontier.json"));
  assert.equal(receiptCheck.verified,true);
  const timingImpactReport=JSON.parse(cli("timing-impact","snapshot.json","durations.json","64"));
  assert.deepEqual(timingImpactReport.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),[["macos",3]]);
  writeFileSync(join(stage,"timestamps.json"), JSON.stringify({version:1,
    jobs:[{id:"linux",startedMs:0,completedMs:5},{id:"macos",startedMs:2,completedMs:10}]}));
  const timeline=JSON.parse(cli("timeline","snapshot.json","timestamps.json"));
  assert.equal(timeline.peakConcurrentObserved,2);
  assert.equal(timeline.observedSpanMs,10);
  const savedTimeline=JSON.parse(cli("timeline-recorded-actions","manifest.json",...inputs));
  assert.equal(savedTimeline.timeline.pairedIntervals,0);
  assert.equal(savedTimeline.source_manifest.run_id,750002);
  const releaseCapture=["node_modules/runnel/examples/actions/loadline-release/map.json","node_modules/runnel/examples/actions/loadline-release/jobs.json"];
  writeFileSync(join(stage,"release-manifest.json"),cli("record-actions","51784095352","1",...releaseCapture));
  const perf=JSON.parse(cli("performance-recorded-actions","64","release-manifest.json",...releaseCapture));
  assert.equal(perf.structural.makespanMs,86000);assert.equal(perf.evidence.timeline.observedSpanMs,89000);
  assert.equal(perf.observedSpanMinusModelMs,3000);
  const savedRoutes=JSON.parse(cli("critical-routes-recorded-actions","release-manifest.json",...releaseCapture));
  assert.equal(savedRoutes.routes.criticalRouteCount,"1");
  assert.equal(savedRoutes.routes.makespanMs,86000);
  assert.ok(savedRoutes.routes.jobs.every(x=>x.mandatory));
  // The reviewed public Loadline release capture has two serial, eligible
  // job intervals of 74s and 12s. Offers are explicitly hypothetical.
  const releaseBudget={version:1,budget:4,offers:[
    {id:"verify-linux",durationMs:50000,cost:3},{id:"publish",durationMs:6000,cost:1}]};
  writeFileSync(join(stage,"release-budget.json"),JSON.stringify(releaseBudget));
  const frontierBytes=cli("record-frontier","release-budget.json","release-manifest.json",...releaseCapture);
  const captured=JSON.parse(frontierBytes);
  assert.equal(captured.report.frontier.baselineMakespanMs,86000);
  assert.equal(captured.report.evidence.timeline.observedSpanMs,89000);
  assert.equal(captured.report.source_manifest.run_id,51784095352);
  assert.deepEqual(captured.report.frontier.points.map(p=>[p.cost,p.makespanMs,p.selected]),[
    [0,86000,[]],[1,80000,["publish"]],[3,62000,["verify-linux"]],[4,56000,["publish","verify-linux"]]
  ]);
  assert.equal(captured.report.frontier.feasiblePortfolios,4);
  assert.equal(cli("record-frontier","release-budget.json","release-manifest.json",...releaseCapture),frontierBytes);
  writeFileSync(join(stage,"captured-frontier.json"),frontierBytes);
  assert.equal(JSON.parse(cli("verify-frontier","release-budget.json","captured-frontier.json","release-manifest.json",...releaseCapture)).verified,true);
  writeFileSync(join(stage,"captured-frontier.json"),frontierBytes+" ");
  assert.equal(run(exe,[...prefix,"verify-frontier","release-budget.json","captured-frontier.json","release-manifest.json",...releaseCapture],stage,2).stdout,"");
  writeFileSync(join(stage,"captured-frontier.json"),frontierBytes);
  writeFileSync(join(stage,"release-budget.json"),JSON.stringify(releaseBudget)+" ");
  assert.equal(run(exe,[...prefix,"verify-frontier","release-budget.json","captured-frontier.json","release-manifest.json",...releaseCapture],stage,2).stdout,"");
  writeFileSync(join(stage,"release-budget.json"),JSON.stringify(releaseBudget));
  console.log("Installed captured frontier: recorded 86s structural / 89s observed; four exact hypothetical budget points, two changed receipts rejected.");
  const performanceReceipt=cli("record-performance","64","release-manifest.json",...releaseCapture);
  writeFileSync(join(stage,"derived-receipt.json"),performanceReceipt);
  const checked=JSON.parse(cli("verify-performance","64","derived-receipt.json","release-manifest.json",...releaseCapture));
  assert.equal(checked.verified,true);
  writeFileSync(join(stage,"derived-receipt.json"),performanceReceipt+" ");
  assert.equal(run(exe,[...prefix,"verify-performance","64","derived-receipt.json","release-manifest.json",...releaseCapture],stage,2).stdout,"");
  assert.match(cli("trace", "--text", "snapshot.json", "macos"), /"macos": observed failure/);
  const samples = join("node_modules", "runnel", "examples");
  const interrupted = join(samples, "interrupted.json");
  const recovered = join(samples, "recovered.json");
  const bottlenecks = cli("bottlenecks", interrupted);
  assert.match(bottlenecks, /"test" \(failure\) blocks 1: "publish"/);
  assert.match(bottlenecks, /"publish" \(unknown\) awaited by 1: "archive"/);
  const firstTrace = cli("trace", "--text", interrupted, "archive");
  assert.match(firstTrace, /"archive": observed unknown; gate waiting for "publish"/);
  assert.match(cli("downstream", "--text", interrupted, "test"),
    /"archive": observed unknown; gate waiting for "publish"\n    "test" -> "publish" -> "archive"/);
  const loop = (id, need) => ({id, needs: [need], condition: "all-succeeded", observation: "unknown"});
  writeFileSync(join(stage, "cycle.json"), JSON.stringify({
    version: 1, jobs: [loop("archive", "publish"), loop("publish", "sign"), loop("sign", "publish")],
  }));
  const cycle = run(exe, [...prefix, "explain", "cycle.json"], stage, 2);
  assert.equal(cycle.stdout, "");
  assert.match(cycle.stderr, /cycle witness \["publish","sign","publish"\]/);
  assert.match(cycle.stderr, /unresolved jobs \["archive","publish","sign"\]/);
  const recovery = cli("compare", "--text", interrupted, recovered);
  assert.match(recovery, /"test":\n  observed: failure -> success/);

  cpSync(join(installedRoot, "examples/actions/parallel"), join(stage, "parallel"), {recursive: true});
  const parallel = ["parallel/map.json", "parallel/page-1.json", "parallel/page-2.json"];
  writeFileSync(join(stage, "parallel-manifest.json"), cli("record-actions", "750003", "2", ...parallel));
  const ranked = cli("bottlenecks-recorded-actions", "parallel-manifest.json", ...parallel);
  const rankedJSON = JSON.parse(cli("bottlenecks-recorded-actions", "--json", "parallel-manifest.json", ...parallel));
  assert.equal(rankedJSON.version, 1);
  assert.deepEqual(rankedJSON.recordedNonSuccess[0], {
    id: "validate-lockfile", observation: "failure", affected: ["build-linux", "build-macos"],
  });
  assert.match(ranked, /"validate-lockfile" \(failure\) blocks 2: "build-linux", "build-macos"/);

  cpSync(join(installedRoot, "examples/actions"), join(stage, "attempts"), {recursive: true});
  const earlier = ["attempts/map.json", "attempts/page-1.json", "attempts/page-2.json"];
  const later = ["attempts/retry-map.json", "attempts/retry-page.json"];
  writeFileSync(join(stage, "before.json"), cli("record-actions", "750001", "1", ...earlier));
  writeFileSync(join(stage, "after.json"), cli("record-actions", "750001", "3", ...later));
  const impact = cli("compare-recorded-actions", "--impact", "before.json", ...earlier,
    "--", "after.json", ...later);
  assert.match(impact, /"test": 1 -> 0; removed "publish"/);

  cpSync(join(installedRoot, "examples/actions/pages-rerun"), join(stage, "pages-rerun"), {recursive: true});
  const capture = attempt => {
    const inputs = [`pages-rerun/map-${attempt}.json`, `pages-rerun/jobs-${attempt}.json`];
    const manifest = `pages-attempt-${attempt}.json`;
    writeFileSync(join(stage, manifest), cli("record-actions", "49493913809", String(attempt), ...inputs));
    return [manifest, ...inputs];
  };
  const pagesRetry = cli("compare-recorded-actions", "--text", ...capture(1), "--", ...capture(2));
  assert.match(pagesRetry, /"deploy":\n  observed: failure -> success/);

  const rerun = "failed-jobs-rerun";
  cpSync(join(installedRoot, "examples/actions", rerun), join(stage, rerun), {recursive: true});
  const recordRerun = attempt => {
    const inputs = [join(rerun, `map-${attempt}.json`), join(rerun, `jobs-${attempt}.json`)];
    const manifest = `failed-jobs-attempt-${attempt}.json`;
    writeFileSync(join(stage, manifest), cli("record-actions", "49532475089", String(attempt), ...inputs));
    return [manifest, ...inputs];
  };
  const rerunReport = cli("compare-recorded-actions", "--text", ...recordRerun(1), "--", ...recordRerun(2));
  assert.match(rerunReport, /Saved run_attempt coverage: before 2\/2 jobs; after 2\/2 jobs\./);
  assert.match(rerunReport, /"browser-smoke":\n  observed: failure -> success/);
  assert.doesNotMatch(rerunReport, /"core"/);
  const timingPair=JSON.parse(cli("compare-recorded-timing",...recordRerun(1),"--",...recordRerun(2)));
  assert.equal(timingPair.run_id,49532475089);
  assert.ok(timingPair.jobs.every(row=>row.durationDeltaMs===null));
  assert.equal(timingPair.jobs.find(row=>row.id==="core").same_provider_job_id,false);
  const timedInputs=attempt=>["node_modules/runnel/examples/actions/failed-jobs-rerun/map-"+attempt+".json",
    "node_modules/runnel/examples/actions/failed-jobs-rerun/timed-jobs-"+attempt+".json"];
  for(const attempt of [1,2])writeFileSync(join(stage,"timed-manifest-"+attempt+".json"),
    cli("record-actions","49532475089",String(attempt),...timedInputs(attempt)));
  const timedPair=JSON.parse(cli("compare-recorded-timing","timed-manifest-1.json",...timedInputs(1),"--","timed-manifest-2.json",...timedInputs(2)));
  assert.equal(timedPair.jobs.find(row=>row.id==="core").intervalEvidence,"same-recorded-interval");
  assert.equal(timedPair.jobs.find(row=>row.id==="browser-smoke").durationDeltaMs,-6000);

  const realCore = JSON.parse(cli("compare-recorded-actions", "--trace", "core",
    ...recordRerun(1), "--", ...recordRerun(2)));
  assert.deepEqual(realCore.recorded_rows, {
    before: {job_id: 152500084985, status: "completed", conclusion: "success", saved_run_attempt: 1},
    after: {job_id: 152500881703, status: "completed", conclusion: "success", saved_run_attempt: 2},
  });
  assert.deepEqual(realCore.traces.before, realCore.traces.after);

  const savedRows = JSON.parse(cli("compare-recorded-actions", "--rows-json",
    ...recordRerun(1), "--", ...recordRerun(2)));
  assert.deepEqual(savedRows.comparison.changes.map(row => row.id), ["browser-smoke"]);
  assert.deepEqual(savedRows.recorded_row_changes.map(row => row.id), ["browser-smoke", "core"]);
  assert.deepEqual(savedRows.recorded_row_changes[1], {id: "core", ...realCore.recorded_rows});

  const platformFixture = "platform gate rerun";
  cpSync(join(installedRoot, "examples/actions/platform-gate-rerun"), join(stage, platformFixture), {recursive: true});
  const recordPlatform = attempt => {
    const map = join(platformFixture, `map-${attempt}.json`);
    const pages = [1, 2].map(page => join(platformFixture, `attempt-${attempt}-page-${page}.json`));
    const manifest = `platform-attempt-${attempt}.json`;
    writeFileSync(join(stage, manifest), cli("record-actions", "750007", String(attempt), map, ...pages));
    return [manifest, map, ...pages];
  };
  const beforePlatform = recordPlatform(1);
  const afterPlatform = recordPlatform(2);
  const platformImpact = cli("compare-recorded-actions", "--impact", ...beforePlatform, "--", ...afterPlatform);
  assert.match(platformImpact, /"verify-linux": 1 -> 0; removed "package"\n  "verify-macos": 0 -> 1; added "package"/);
  const platformImpactJSON = JSON.parse(
    cli("compare-recorded-actions", "--impact-json", ...beforePlatform, "--", ...afterPlatform)
  );
  assert.deepEqual(platformImpactJSON.impact.recordedNonSuccess.map(row => [row.id, row.added, row.removed]),
    [["verify-linux", [], ["package"]], ["verify-macos", ["package"], []]]);
  const packagePair = JSON.parse(cli("compare-recorded-actions", "--trace", "package",
    ...beforePlatform, "--", ...afterPlatform));
  assert.deepEqual(packagePair.declared_attempts, {run_id: 750007, before: 1, after: 2});
  assert.equal(packagePair.traces.before.job.observation, "queued");
  assert.equal(packagePair.traces.after.job.observation, "queued");
  assert.deepEqual(packagePair.traces.before.recordedNonSuccess, [
    {id: "verify-linux", conclusion: "failure", path: ["package", "verify-linux"]},
  ]);
  assert.deepEqual(packagePair.traces.after.recordedNonSuccess, [
    {id: "verify-macos", conclusion: "failure", path: ["package", "verify-macos"]},
  ]);
  const packageTrace = JSON.parse(cli("trace-recorded-actions", "package", ...afterPlatform));
  assert.equal(packageTrace.job.observation, "queued");
  assert.deepEqual(packageTrace.job.gate, {
    state: "blocked", by: [{id: "verify-macos", conclusion: "failure"}], awaiting: []
  });
  const summaryTrace = JSON.parse(cli("trace-recorded-actions", "build-summary", ...afterPlatform));
  assert.deepEqual(summaryTrace.job.gate, {state: "ready"});

  cpSync(join(installedRoot, "examples/actions/grid-logic-release-skip"), join(stage, "grid-release"), {recursive: true});
  const grid = ["grid-release/map.json", "grid-release/jobs.json"];
  const inventory = JSON.parse(cli("list-actions-jobs", "49079369000", "1", grid[1]));
  assert.deepEqual(inventory.jobs.map(j => [j.job_id, j.conclusion]),
    [[150970654792, "failure"], [150971071655, "skipped"]]);
  assert.equal(inventory.declared_attempt, inventory.observed_attempt);
  writeFileSync(join(stage, "grid-manifest.json"), cli("record-actions", "49079369000", "1", ...grid));
  writeFileSync(join(stage,"grid-budget.json"),JSON.stringify({version:1,budget:0,offers:[]}));
  const excludedFrontier=run(exe,[...prefix,"record-frontier","grid-budget.json","grid-manifest.json",...grid],stage,2);
  assert.equal(excludedFrontier.stdout,"");assert.match(excludedFrontier.stderr,/complete eligible duration evidence/);
  const gridSnapshot = cli("import-recorded-actions", "grid-manifest.json", ...grid);
  writeFileSync(join(stage, "grid-snapshot.json"), gridSnapshot);
  assert.equal(cli("explain-recorded-actions", "grid-manifest.json", ...grid),
    cli("explain", "grid-snapshot.json"));
  assert.match(cli("explain-recorded-actions", "--text", "grid-manifest.json", ...grid),
    /"publish-release": observed skipped; gate blocked by "build-assets"/);
  const skipped = cli("trace-recorded-actions", "--text", "publish-release", "grid-manifest.json", ...grid);
  assert.match(skipped, /"publish-release": observed skipped; gate blocked by "build-assets"/);
  const gridDownstream = JSON.parse(cli("downstream", "grid-snapshot.json", "build-assets"));
  assert.equal(gridDownstream.job.observation, "failure");
  assert.deepEqual(gridDownstream.descendants, [{
    id: "publish-release", observation: "skipped",
    gate: {state: "blocked", by: [{id: "build-assets", conclusion: "failure"}], awaiting: []},
    path: ["build-assets", "publish-release"],
  }]);
  assert.equal(cli("downstream-recorded-actions", "build-assets", "grid-manifest.json", ...grid),
    cli("downstream", "grid-snapshot.json", "build-assets"));
  const gridPage = join(stage, grid[1]);
  writeFileSync(gridPage, readFileSync(gridPage, "utf8") + "\n");
  const refusedExplain = run(exe, [...prefix, "explain-recorded-actions",
    "grid-manifest.json", ...grid], stage, 2);
  assert.equal(refusedExplain.stdout, "");
  assert.match(refusedExplain.stderr, /digest mismatch for page 1/);
  const refusedTrace = run(exe, [...prefix, "trace-recorded-actions", "publish-release",
    "grid-manifest.json", ...grid], stage, 2);
  assert.equal(refusedTrace.stdout, "");
  assert.match(refusedTrace.stderr, /digest mismatch for page 1/);
  const refusedDownstream = run(exe, [...prefix, "downstream-recorded-actions", "build-assets",
    "grid-manifest.json", ...grid], stage, 2);
  assert.equal(refusedDownstream.stdout, "");
  assert.match(refusedDownstream.stderr, /digest mismatch for page 1/);

  const parallelPage = join(stage, parallel[2]);
  writeFileSync(parallelPage, readFileSync(parallelPage, "utf8") + "\n");
  const refusedRank = run(exe, [...prefix, "bottlenecks-recorded-actions",
    "parallel-manifest.json", ...parallel], stage, 2);
  assert.equal(refusedRank.stdout, "");
  assert.match(refusedRank.stderr, /digest mismatch for page 2/);

  const page = join(stage, inputs[1]);
  writeFileSync(page, readFileSync(page, "utf8") + "\n");
  const rejected = run(exe, [...prefix, "import-recorded-actions", "manifest.json", ...inputs], stage, 2);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /digest mismatch for page 1/);
  console.log(`Installed ${archive}: offline inventory, record, import, upstream and downstream paths, capture trace, bottlenecks, trace and impact comparison, real and synthetic rerun replay, and changed-page rejection passed.`);
} finally {
  rmSync(stage, {recursive: true, force: true});
}
