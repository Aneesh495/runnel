#!/usr/bin/env node
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import * as actions from "../src/ActionsImport.res.mjs";
import {bottlenecks, bottlenecksText, compare, compareText, criticalPath, criticalRoutes, downstream, downstreamText, explain, explainText, trace, traceText, timingSavings, timingBundle, timingBudget, timingFrontier, verifyTimingFrontier, timingImpact, recordedTimeline} from "../src/Snapshot.res.mjs";

// Quotes are added by ReScript. Escape any remaining nonprinting characters
// from job IDs before writing into a terminal. Only report row breaks survive.
const terminalSafe = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  char => char === "\n" ? char : `\\u{${char.codePointAt(0).toString(16)}}`);

function readSnapshot(file, expectedDigest) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    return {error: `cannot read snapshot (${error.code ?? "I/O error"})`};
  }
  if (expectedDigest !== undefined && sha256(bytes) !== expectedDigest) {
    return {error: "digest mismatch", digestMismatch: true};
  }
  let text;
  try {
    text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  } catch {
    return {error: "snapshot is not valid UTF-8"};
  }
  try {
    return {value: JSON.parse(text), bytes};
  } catch {
    return {error: "invalid JSON in snapshot"};
  }
}

function fail(message, textMode = false) {
  console.error(`runnel: ${textMode ? terminalSafe(message) : message}`);
  return 2;
}

function print(report, textMode = false) {
  if (report.TAG === "Error") return fail(report._0, textMode);
  process.stdout.write((textMode ? terminalSafe(report._0) : JSON.stringify(report._0, null, 2)) + "\n");
  return 0;
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const isDigest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const numberFromArgument = text => /^[1-9][0-9]*$/.test(text) ? Number(text) : NaN;

function readCapture([mapFile, ...pageFiles], manifest = null, recordDigests = false) {
  if (manifest && manifest.page_sha256.length !== pageFiles.length) {
    return {error: `manifest lists ${manifest.page_sha256.length} pages, got ${pageFiles.length}`};
  }
  const map = readSnapshot(mapFile, manifest?.mapping_sha256);
  if (map.digestMismatch) return {error: "digest mismatch for mapping"};
  if (map.error) return {error: `mapping: ${map.error}`};
  if (manifest && map.value?.run_id !== manifest.run_id) {
    return {error: "manifest run ID does not match the mapping"};
  }
  const pages = [];
  const pageDigests = [];
  for (const [i, file] of pageFiles.entries()) {
    const page = readSnapshot(file, manifest?.page_sha256[i]);
    if (page.digestMismatch) return {error: `digest mismatch for page ${i + 1}`};
    if (page.error) return {error: `page ${i + 1}: ${page.error}`};
    pages.push(page.value);
    if (recordDigests) pageDigests.push(sha256(page.bytes));
  }
  return {
    map: map.value,
    pages,
    mappingDigest: recordDigests ? sha256(map.bytes) : undefined,
    pageDigests,
  };
}

function readManifest(file) {
  const record = readSnapshot(file);
  if (record.error) return {error: `manifest: ${record.error}`};
  const value = record.value;
  if (value && Number.isInteger(value.version) && value.version !== 1) {
    return {error: "unsupported capture manifest version"};
  }
  if (!value || value.version !== 1 || !positiveInteger(value.run_id) ||
      !positiveInteger(value.attempt) || !isDigest(value.mapping_sha256) ||
      !Array.isArray(value.page_sha256) || !value.page_sha256.length ||
      !value.page_sha256.every(isDigest)) {
    return {error: "invalid capture manifest"};
  }
  return {value, digest: sha256(record.bytes)};
}

function readRecordedCapture([manifestFile, ...captureFiles]) {
  const manifest = readManifest(manifestFile);
  if (manifest.error) return manifest;
  return {...readCapture(captureFiles, manifest.value), manifest: manifest.value, manifestDigest: manifest.digest};
}

const commandGroups = [
  ["Snapshots", [
    ["explain", "[--text] SNAPSHOT.json", "Show each job’s recorded observation and its dependency gate."],
    ["trace", "[--text] SNAPSHOT.json JOB_ID", "Follow one job upstream to recorded failures and unfinished prerequisites."],
    ["downstream", "[--text] SNAPSHOT.json JOB_ID", "Show downstream paths, with recorded outcomes and direct gates kept separate."],
    ["bottlenecks", "[--json] SNAPSHOT.json", "Rank direct prerequisites by the number of jobs they affect."],
    ["timeline", "SNAPSHOT.json TIMESTAMPS.json", "Reconstruct explicitly recorded timing evidence and overlap."],
    ["timing-impact", "SNAPSHOT.json DURATIONS.json LIMIT", "Rank bounded hypothetical zero-duration structural savings."],
    ["timing-budget", "SNAPSHOT.json DURATIONS.json BUDGET.json", "Find the exact bounded acceleration portfolio."],
    ["timing-frontier", "SNAPSHOT.json DURATIONS.json BUDGET.json", "Compute the exact nondominated cost-response curve."],
    ["timing-frontier-verify", "SNAPSHOT.json DURATIONS.json BUDGET.json RECEIPT.json", "Recompute and verify a canonical frontier receipt."],
    ["timing-bundle", "SNAPSHOT.json DURATIONS.json ALTERNATIVES.json", "Model simultaneous duration reductions and interactions."],
    ["timing-savings", "SNAPSHOT.json DURATIONS.json ALTERNATIVES.json", "Compare independent structural duration reductions."],
    ["critical-path", "SNAPSHOT.json DURATIONS.json", "Model structural critical path from explicit durations, not recorded scheduling."],
    ["critical-routes", "SNAPSHOT.json DURATIONS.json", "Count exact longest structural routes and per-job participation; not recorded scheduling."],
    ["compare", "[--text] BEFORE.json AFTER.json", "Show changed observations and gates between snapshots."],
  ]],
  ["Saved GitHub Actions pages", [
    ["list-actions-jobs", "RUN_ID ATTEMPT PAGE...", "List observed jobs before writing an explicit dependency map."],
    ["project-actions", "RUN_ID ATTEMPT PAGE...", "Emit one minimal jobs page without names or unrelated metadata."],
    ["import-actions", "MAP PAGE...", "Convert reviewed mappings and saved job pages into a snapshot."],
    ["compare-actions", "[--text] BEFORE_MAP BEFORE_PAGE... -- AFTER_MAP AFTER_PAGE...", "Compare two mapped captures of the same workflow run."],
    ["record-actions", "RUN_ID ATTEMPT MAP PAGE...", "Validate a capture and print a digest manifest without altering the inputs."],
  ]],
  ["Recorded GitHub Actions captures", [
    ["compare-recorded-timing", "BEFORE_MANIFEST BEFORE_MAP BEFORE_PAGE... -- AFTER_MANIFEST AFTER_MAP AFTER_PAGE...", "Compare digest-verified timing evidence for two attempts."],
    ["record-frontier", "BUDGET.json MANIFEST MAP PAGE...", "Bind an exact recorded structural budget frontier to the explicit capture and budget bytes."],
    ["verify-frontier", "BUDGET.json RECEIPT MANIFEST MAP PAGE...", "Recompute the recorded frontier and verify exact receipt bytes."],
    ["record-performance", "LIMIT MANIFEST MAP PAGE...", "Emit a deterministic receipt for a derived performance report."],
    ["verify-performance", "LIMIT RECEIPT MANIFEST MAP PAGE...", "Recompute the native report from explicit inputs and verify exact receipt bytes."],
    ["critical-routes-recorded-actions", "MANIFEST MAP PAGE...", "Count exact longest structural routes using eligible recorded intervals."],
    ["performance-recorded-actions", "LIMIT MANIFEST MAP PAGE...", "Compare recorded timing with eligible structural duration evidence and bounded hypothetical savings."],
    ["timeline-recorded-actions", "MANIFEST MAP PAGE...", "Replay digest-verified provider timing evidence and structural anomalies."],
    ["import-recorded-actions", "MANIFEST MAP PAGE...", "Verify capture digests and output a snapshot."],
    ["explain-recorded-actions", "[--text] MANIFEST MAP PAGE...", "Verify the capture and show every job’s observation and gate."],
    ["trace-recorded-actions", "[--text] JOB_ID MANIFEST MAP PAGE...", "Verify the capture and follow one job upstream."],
    ["downstream-recorded-actions", "[--text] JOB_ID MANIFEST MAP PAGE...", "Verify the capture and follow structural paths to dependent jobs."],
    ["bottlenecks-recorded-actions", "[--json] MANIFEST MAP PAGE...", "Verify the capture and rank direct prerequisites."],
    ["compare-recorded-actions", "[--text | --impact | --impact-json | --rows-json | --trace JOB_ID] BEFORE_MANIFEST BEFORE_MAP BEFORE_PAGE... -- AFTER_MANIFEST AFTER_MAP AFTER_PAGE...",
      "Compare attempts of one run. --impact shows changed affected-job sets; --impact-json emits them as JSON. --rows-json shows changed saved provider rows. --trace returns both upstream traces and saved rows for one job. An attempt number does not prove a job ran again."],
  ]],
];
const commandHelp = new Map(commandGroups.flatMap(([, commands]) =>
  commands.map(([name, signature, description]) => [name, {signature, description}])));
const topHelp = [
  "Runnel inspects saved workflow runs offline. It never launches jobs or infers missing observations.",
  ...commandGroups.flatMap(([label, commands]) => ["", label + ":",
    ...commands.map(([name, , description]) => `  ${name.padEnd(30)} ${description}`)]),
  "", "Run runnel help COMMAND for arguments and options.",
].join("\n");

function usage(command) {
  const details = commandHelp.get(command);
  if (details) console.error(`usage: runnel ${command} ${details.signature}`);
  else console.error("usage: runnel COMMAND [ARGS] (e.g. runnel explain SNAPSHOT.json); see runnel --help");
  return 64;
}

function main(args) {
  const [command, option] = args;
  const isHelp = argument => argument === "-h" || argument === "--help";
  if (args.length === 1 && (isHelp(command) || command === "help")) {
    console.log(topHelp);
    return 0;
  }
  if (args.length === 2 && (command === "help" || isHelp(option))) {
    const name = command === "help" ? option : command;
    const details = commandHelp.get(name);
    if (!details) return usage();
    console.log(`Usage: runnel ${name} ${details.signature}\n\n${details.description}`);
    return 0;
  }
  if (command === "list-actions-jobs" || command === "project-actions") {
    if (args.length < 4) {
      return usage(command);
    }
    const runId = numberFromArgument(args[1]);
    if (!positiveInteger(runId)) return fail("run ID must be a positive safe integer", true);
    const attempt = numberFromArgument(args[2]);
    if (!positiveInteger(attempt)) return fail("attempt must be a positive safe integer", true);
    const pages = [];
    for (const [i, file] of args.slice(3).entries()) {
      const page = readSnapshot(file);
      if (page.error) return fail(`page ${i + 1}: ${page.error}`, true);
      pages.push(page.value);
    }
    const decode = command === "project-actions" ? actions.project : actions.inventory;
    const result = decode(runId, attempt, pages);
    return result.TAG === "Error" ? fail(result._0, true) : print(result);
  }
  if (args[0] === "record-actions" && args.length >= 5) {
    const runId = numberFromArgument(args[1]);
    if (!positiveInteger(runId)) return fail("run ID must be a positive safe integer", true);
    const attempt = numberFromArgument(args[2]);
    if (!positiveInteger(attempt)) return fail("attempt must be a positive safe integer", true);
    const capture = readCapture(args.slice(3), null, true);
    if (capture.error) return fail(capture.error, true);
    if (capture.map?.run_id !== runId) return fail("run ID does not match the mapping", true);
    const result = actions.run(capture.map, capture.pages, attempt);
    if (result.TAG === "Error") return fail(result._0, true);
    process.stdout.write(JSON.stringify({
      version: 1, run_id: runId, attempt,
      mapping_sha256: capture.mappingDigest, page_sha256: capture.pageDigests,
    }, null, 2) + "\n");
    return 0;
  }
  if (command === "compare-recorded-timing") {
    const separators = args.map((value,index)=>value==="--"?index:-1).filter(index=>index>=0);
    if (separators.length!==1) return usage(command);
    const split=separators[0], beforeFiles=args.slice(1,split), afterFiles=args.slice(split+1);
    if (beforeFiles.length<3 || afterFiles.length<3) return usage(command);
    const before=readRecordedCapture(beforeFiles), after=readRecordedCapture(afterFiles);
    if (before.error) return fail("before: "+before.error,true);
    if (after.error) return fail("after: "+after.error,true);
    const report=actions.compareRecordedTiming(before.map,before.pages,after.map,after.pages,
      before.manifest.attempt,after.manifest.attempt);
    if (report.TAG==="Error") return fail(report._0,true);
    return print({TAG:"Ok",_0:{...report._0,before_manifest:before.manifest,after_manifest:after.manifest}});
  }
  if (command === "record-frontier" || command === "verify-frontier") {
    const verify=command === "verify-frontier";
    if (args.length < (verify ? 6 : 5) || args.slice(1).some(arg=>arg.startsWith("-"))) return usage(command);
    const budget=readSnapshot(args[1]);
    if (budget.error) return fail(budget.error,true);
    const capture=readRecordedCapture(args.slice(verify ? 3 : 2));
    if (capture.error) return fail(capture.error,true);
    const result=actions.recordedBudgetFrontier(capture.map,capture.pages,capture.manifest.attempt,budget.value);
    if (result.TAG==="Error") return fail(result._0,true);
    const receipt=Buffer.from(JSON.stringify({
      version:1,kind:"runnel-recorded-budget-frontier-receipt",
      source_manifest_sha256:capture.manifestDigest,budget_sha256:sha256(budget.bytes),
      report:{...result._0,source_manifest:capture.manifest}
    },null,2)+"\n","utf8");
    if (!verify) { process.stdout.write(receipt); return 0; }
    const supplied=readSnapshot(args[2]);
    if (supplied.error) return fail("frontier receipt: "+supplied.error,true);
    if (!receipt.equals(supplied.bytes)) return fail("recorded frontier receipt does not match explicit inputs and derived report",true);
    return print({TAG:"Ok",_0:{version:1,verified:true,receipt_sha256:sha256(receipt)}});
  }
  if (command === "record-performance" || command === "verify-performance") {
    const verify = command === "verify-performance";
    if (args.length < (verify ? 6 : 5) || args.slice(1).some(arg=>arg.startsWith("-"))) return usage(command);
    const limit=numberFromArgument(args[1]);
    if (!positiveInteger(limit) || limit > 64) return fail("candidate limit must be 1 to 64",true);
    const capture=readRecordedCapture(args.slice(verify ? 3 : 2));
    if (capture.error) return fail(capture.error,true);
    const result=actions.recordedPerformance(capture.map,capture.pages,capture.manifest.attempt,limit);
    if (result.TAG==="Error") return fail(result._0,true);
    // ReScript owns all analytical fields. The host only serializes and binds
    // immutable bytes; receipts never supply file paths for subsequent reads.
    const receipt=Buffer.from(JSON.stringify({
      version:1, kind:"runnel-performance-receipt", candidate_limit:limit,
      source_manifest_sha256:capture.manifestDigest,
      report:{...result._0,source_manifest:capture.manifest}
    },null,2)+"\n","utf8");
    if (!verify) { process.stdout.write(receipt); return 0; }
    const supplied=readSnapshot(args[2]);
    if (supplied.error) return fail("performance receipt: "+supplied.error,true);
    if (!receipt.equals(supplied.bytes)) return fail("performance receipt does not match explicit inputs and derived report",true);
    return print({TAG:"Ok",_0:{version:1,verified:true,receipt_sha256:sha256(receipt)}});
  }
  if (command === "critical-routes-recorded-actions") {
    if (args.length < 4 || args.slice(1).some(arg=>arg.startsWith("-"))) return usage(command);
    const capture=readRecordedCapture(args.slice(1));
    if (capture.error) return fail(capture.error,true);
    const report=actions.recordedCriticalRoutes(capture.map,capture.pages,capture.manifest.attempt);
    if (report.TAG==="Error") return fail(report._0,true);
    return print({TAG:"Ok",_0:{...report._0,source_manifest:capture.manifest}});
  }
  if (command === "performance-recorded-actions") {
    if (args.length < 5 || args.slice(1).some(arg=>arg.startsWith("-"))) return usage(command);
    const limit=numberFromArgument(args[1]);
    if (!positiveInteger(limit) || limit > 64) return fail("candidate limit must be 1 to 64",true);
    const capture=readRecordedCapture(args.slice(2));
    if (capture.error) return fail(capture.error,true);
    const report=actions.recordedPerformance(capture.map,capture.pages,capture.manifest.attempt,limit);
    if (report.TAG==="Error") return fail(report._0,true);
    return print({TAG:"Ok",_0:{...report._0,source_manifest:capture.manifest}});
  }
  if (command === "timeline-recorded-actions") {
    if (args.length < 4 || args.slice(1).some(arg => arg.startsWith("-"))) return usage(command);
    const capture = readRecordedCapture(args.slice(1));
    if (capture.error) return fail(capture.error, true);
    const report = actions.recordedTimeline(capture.map, capture.pages, capture.manifest.attempt);
    if (report.TAG === "Error") return fail(report._0, true);
    return print({TAG:"Ok", _0:{...report._0, source_manifest:capture.manifest}});
  }
  if (args[0] === "import-recorded-actions" && args.length >= 4) {
    const capture = readRecordedCapture(args.slice(1));
    if (capture.error) return fail(capture.error, true);
    const result = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    return result.TAG === "Error" ? fail(result._0, true) : print(result);
  }
  if (args[0] === "explain-recorded-actions") {
    const textMode = args[1] === "--text";
    const files = args.slice(textMode ? 2 : 1);
    if (files.length < 3 || files.includes("--text")) {
      return usage("explain-recorded-actions");
    }
    const capture = readRecordedCapture(files);
    if (capture.error) return fail(capture.error, true);
    const snapshot = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    if (snapshot.TAG === "Error") return fail(snapshot._0, true);
    if (!textMode) return print(explain(snapshot._0));
    const report = explainText(snapshot._0);
    if (report.TAG === "Error") return fail(report._0, true);
    const {run_id: run, attempt} = capture.manifest;
    const heading = `Run ${run}: declared attempt ${attempt} (not independently verified)`;
    return print({TAG: "Ok", _0: heading + "\n\n" + report._0}, true);
  }
  if (command === "trace-recorded-actions" || command === "downstream-recorded-actions") {
    const textMode = args[1] === "--text";
    const [jobId, ...files] = args.slice(textMode ? 2 : 1);
    if (!jobId || jobId === "--text" || files.length < 3 || files.includes("--text")) {
      return usage(command);
    }
    const capture = readRecordedCapture(files);
    if (capture.error) return fail(capture.error, true);
    const snapshot = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    if (snapshot.TAG === "Error") return fail(snapshot._0, true);
    const render = command === "downstream-recorded-actions"
      ? (textMode ? downstreamText : downstream)
      : (textMode ? traceText : trace);
    const report = render(snapshot._0, jobId);
    return report.TAG === "Error" ? fail(report._0, true) : print(report, textMode);
  }
  if (args[0] === "bottlenecks-recorded-actions") {
    const jsonMode = option === "--json";
    const files = args.slice(jsonMode ? 2 : 1);
    if (files.length < 3 || files.includes("--text") || files.includes("--json")) {
      return usage("bottlenecks-recorded-actions");
    }
    const capture = readRecordedCapture(files);
    if (capture.error) return fail(capture.error, true);
    const snapshot = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    if (snapshot.TAG === "Error") return fail(snapshot._0, true);
    if (jsonMode) return print(bottlenecks(snapshot._0));
    const report = bottlenecksText(snapshot._0);
    if (report.TAG === "Error") return fail(report._0, true);
    const {run_id: run, attempt} = capture.manifest;
    const heading = `Run ${run}: declared attempt ${attempt} (not independently verified)`;
    return print({TAG: "Ok", _0: heading + "\n\n" + report._0}, true);
  }
  if (args[0] === "import-actions" && args.length >= 3) {
    const capture = readCapture(args.slice(1));
    if (capture.error) return fail(capture.error, true);
    const result = actions.run(capture.map, capture.pages, undefined);
    return result.TAG === "Error" ? fail(result._0, true) : print(result);
  }
  if (args[0] === "compare-actions" || args[0] === "compare-recorded-actions") {
    const recorded = args[0] === "compare-recorded-actions";
    const impact = recorded && option === "--impact";
    const impactJSON = recorded && option === "--impact-json";
    const traceMode = recorded && option === "--trace";
    const rowsMode = recorded && option === "--rows-json";
    const textMode = option === "--text" || impact;
    const reserved = ["--text", "--impact", "--impact-json", "--rows-json", "--trace"];
    const jobId = traceMode ? args[2] : undefined;
    if (traceMode && (!jobId || jobId === "--" || reserved.includes(jobId))) return usage(command);
    const files = args.slice(traceMode ? 3 : textMode || impactJSON || rowsMode ? 2 : 1);
    const split = files.indexOf("--");
    const minimum = recorded ? 3 : 2;
    if (split < minimum || files.length - split - 1 < minimum ||
        split !== files.lastIndexOf("--") ||
        files.some(file => reserved.includes(file))) {
      return usage(command);
    }
    const read = recorded ? readRecordedCapture : readCapture;
    const before = read(files.slice(0, split));
    if (before.error) return fail(`before: ${before.error}`, true);
    const after = read(files.slice(split + 1));
    if (after.error) return fail(`after: ${after.error}`, true);
    let declaration;
    if (recorded) {
      const earlier = before.manifest;
      const later = after.manifest;
      if (earlier.run_id !== later.run_id) {
        return fail(`declared run IDs differ: ${earlier.run_id} vs ${later.run_id}`, true);
      }
      if (earlier.attempt >= later.attempt) {
        return fail(`declared before attempt ${earlier.attempt} must precede after attempt ${later.attempt}`, true);
      }
      declaration = {run_id: earlier.run_id, before: earlier.attempt, after: later.attempt};
    }
    const inputs = [before.map, before.pages, after.map, after.pages,
      before.manifest?.attempt, after.manifest?.attempt];
    if (traceMode) {
      const pair = actions.compareTraces(...inputs, jobId);
      if (pair.TAG === "Error") return fail(pair._0, true);
      return print({TAG: "Ok", _0: {version: 1, declared_attempts: declaration, ...pair._0}});
    }
    if (rowsMode) {
      const rows = actions.compareRows(...inputs);
      if (rows.TAG === "Error") return fail(rows._0, true);
      return print({TAG: "Ok", _0: {version: 1, declared_attempts: declaration, ...rows._0}});
    }
    if (impactJSON) {
      const delta = actions.compareImpact(...inputs);
      if (delta.TAG === "Error") return fail(delta._0, true);
      return print({TAG: "Ok", _0: {version: 1, declared_attempts: declaration, impact: delta._0}});
    }
    const result = recorded && textMode
      ? actions.compareRecordedText(...inputs, impact)
      : (textMode ? actions.compareText : actions.compare)(...inputs);
    if (result.TAG === "Error") return fail(result._0, true);
    if (!recorded) return print(result, textMode);
    if (textMode) {
      const heading = `Run ${declaration.run_id}: declared attempts ${declaration.before} -> ${declaration.after} (not independently verified)`;
      return print({TAG: "Ok", _0: heading + "\n\n" + result._0}, true);
    }
    return print({TAG: "Ok", _0: {version: 1, declared_attempts: declaration, comparison: result._0}});
  }
  const textMode = args.length === 3 && args[1] === "--text";
  if (args[0] === "explain" && (textMode || (args.length === 2 && args[1] !== "--text"))) {
    const snapshot = readSnapshot(args[textMode ? 2 : 1]);
    if (snapshot.error) return fail(snapshot.error, textMode);
    return print(textMode ? explainText(snapshot.value) : explain(snapshot.value), textMode);
  }
  const comparisonTextMode = args.length === 4 && args[1] === "--text";
  const captures = args.slice(comparisonTextMode ? 2 : 1);
  if (args[0] === "compare" && captures.length === 2 && !captures.includes("--text")) {
    const before = readSnapshot(captures[0]);
    if (before.error) return fail(`before: ${before.error}`, comparisonTextMode);
    const after = readSnapshot(captures[1]);
    if (after.error) return fail(`after: ${after.error}`, comparisonTextMode);
    const render = comparisonTextMode ? compareText : compare;
    return print(render(before.value, after.value), comparisonTextMode);
  }
  if (command === "timing-impact") {
    if (args.length !== 4 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const limit = numberFromArgument(args[3]);
    if (!positiveInteger(limit) || limit > 64) return fail("candidate limit must be 1 to 64", true);
    const [snapshot, durations] = args.slice(1,3).map(file => readSnapshot(file));
    for (const input of [snapshot,durations]) if (input.error) return fail(input.error,true);
    return print(timingImpact(snapshot.value,durations.value,limit));
  }
  if (command === "timing-budget" || command === "timing-frontier") {
    if (args.length !== 4 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const [snapshot, durations, budget] = args.slice(1).map(file => readSnapshot(file));
    for (const input of [snapshot, durations, budget]) if (input.error) return fail(input.error, true);
    return print((command === "timing-frontier" ? timingFrontier : timingBudget)(snapshot.value, durations.value, budget.value));
  }
  if (command === "timing-frontier-verify") {
    if (args.length !== 5 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const [snapshot, durations, budget, receipt] = args.slice(1).map(file => readSnapshot(file));
    for (const input of [snapshot, durations, budget, receipt]) if (input.error) return fail(input.error, true);
    return print(verifyTimingFrontier(snapshot.value, durations.value, budget.value, receipt.value));
  }
  if (command === "timing-savings" || command === "timing-bundle") {
    if (args.length !== 4 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const [snapshot, durations, alternatives] = args.slice(1).map(file => readSnapshot(file));
    for (const input of [snapshot, durations, alternatives]) if (input.error) return fail(input.error, true);
    return print((command === "timing-bundle" ? timingBundle : timingSavings)(snapshot.value, durations.value, alternatives.value));
  }
  if (command === "timeline") {
    if (args.length !== 3 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const snapshot = readSnapshot(args[1]);
    if (snapshot.error) return fail(snapshot.error, true);
    const timestamps = readSnapshot(args[2]);
    if (timestamps.error) return fail(timestamps.error, true);
    return print(recordedTimeline(snapshot.value, timestamps.value));
  }
  if (command === "critical-path" || command === "critical-routes") {
    if (args.length !== 3 || args.slice(1).some(file => file.startsWith("-"))) return usage(command);
    const snapshot = readSnapshot(args[1]);
    if (snapshot.error) return fail(snapshot.error, true);
    const durations = readSnapshot(args[2]);
    if (durations.error) return fail(durations.error, true);
    return print((command === "critical-routes" ? criticalRoutes : criticalPath)(snapshot.value, durations.value));
  }
  if (args[0] === "bottlenecks") {
    const jsonMode = option === "--json";
    const files = args.slice(jsonMode ? 2 : 1);
    if (files.length !== 1 || !files[0] || files[0].startsWith("-")) {
      return usage("bottlenecks");
    }
    const snapshot = readSnapshot(files[0]);
    if (snapshot.error) return fail(snapshot.error, true);
    return jsonMode ? print(bottlenecks(snapshot.value)) : print(bottlenecksText(snapshot.value), true);
  }
  const traceTextMode = args.length === 4 && args[1] === "--text";
  if ((command === "trace" || command === "downstream") &&
      (traceTextMode || (args.length === 3 && args[1] !== "--text"))) {
    const snapshot = readSnapshot(args[traceTextMode ? 2 : 1]);
    if (snapshot.error) return fail(snapshot.error, true);
    const render = command === "downstream"
      ? (traceTextMode ? downstreamText : downstream)
      : (traceTextMode ? traceText : trace);
    const report = render(snapshot.value, args[traceTextMode ? 3 : 2]);
    return report.TAG === "Error" ? fail(report._0, true) : print(report, traceTextMode);
  }
  return usage(command);
}

// A reader that stops early, such as "runnel explain run.json | head", closes
// the pipe while a large report is still being written. That is the reader's
// choice, not a failure of the command, so leave quietly instead of raising an
// unhandled EPIPE error. Any other stdout failure is still reported.
process.stdout.on("error", error => {
  if (error.code === "EPIPE") process.exit(0);
  console.error("runnel: cannot write output (" + (error.code ?? "I/O error") + ")");
  process.exit(2);
});

process.exitCode = main(process.argv.slice(2));
