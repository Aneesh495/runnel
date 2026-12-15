#!/usr/bin/env node
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import * as actions from "../src/ActionsImport.res.mjs";
import {bottlenecksText, compare, compareText, explain, explainText, trace, traceText} from "../src/Snapshot.res.mjs";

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
  return {value};
}

function readRecordedCapture([manifestFile, ...captureFiles]) {
  const manifest = readManifest(manifestFile);
  if (manifest.error) return manifest;
  return {...readCapture(captureFiles, manifest.value), manifest: manifest.value};
}

function main(args) {
  if (args[0] === "list-actions-jobs") {
    if (args.length < 4) {
      console.error("usage: runnel list-actions-jobs RUN_ID ATTEMPT PAGE...");
      return 64;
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
    const result = actions.inventory(runId, attempt, pages);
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
      console.error("usage: runnel explain-recorded-actions [--text] MANIFEST MAP PAGE...");
      return 64;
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
  if (args[0] === "trace-recorded-actions") {
    const textMode = args[1] === "--text";
    const [jobId, ...files] = args.slice(textMode ? 2 : 1);
    if (!jobId || jobId === "--text" || files.length < 3 || files.includes("--text")) {
      console.error("usage: runnel trace-recorded-actions [--text] JOB_ID MANIFEST MAP PAGE...");
      return 64;
    }
    const capture = readRecordedCapture(files);
    if (capture.error) return fail(capture.error, true);
    const snapshot = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    if (snapshot.TAG === "Error") return fail(snapshot._0, true);
    const render = textMode ? traceText : trace;
    const report = render(snapshot._0, jobId);
    return report.TAG === "Error" ? fail(report._0, true) : print(report, textMode);
  }
  if (args[0] === "bottlenecks-recorded-actions") {
    if (args.length < 4 || args.slice(1).includes("--text")) {
      console.error("usage: runnel bottlenecks-recorded-actions MANIFEST MAP PAGE...");
      return 64;
    }
    const capture = readRecordedCapture(args.slice(1));
    if (capture.error) return fail(capture.error, true);
    const snapshot = actions.run(capture.map, capture.pages, capture.manifest.attempt);
    if (snapshot.TAG === "Error") return fail(snapshot._0, true);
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
    const impact = recorded && args[1] === "--impact";
    const textMode = args[1] === "--text" || impact;
    const files = args.slice(textMode ? 2 : 1);
    const split = files.indexOf("--");
    const minimum = recorded ? 3 : 2;
    if (split < minimum || files.length - split - 1 < minimum ||
        split !== files.lastIndexOf("--") || files.includes("--text") || files.includes("--impact")) {
      const manifest = recorded ? "BEFORE_MANIFEST " : "";
      const afterManifest = recorded ? "AFTER_MANIFEST " : "";
      console.error(`usage: runnel ${args[0]} ${recorded ? "[--text | --impact]" : "[--text]"} ${manifest}BEFORE_MAP BEFORE_PAGE... -- ${afterManifest}AFTER_MAP AFTER_PAGE...`);
      return 64;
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
  if (args[0] === "bottlenecks") {
    if (args.length !== 2 || !args[1] || args[1].startsWith("-")) {
      console.error("usage: runnel bottlenecks SNAPSHOT.json");
      return 64;
    }
    const snapshot = readSnapshot(args[1]);
    if (snapshot.error) return fail(snapshot.error, true);
    return print(bottlenecksText(snapshot.value), true);
  }
  const traceTextMode = args.length === 4 && args[1] === "--text";
  if (args[0] === "trace" && (traceTextMode || (args.length === 3 && args[1] !== "--text"))) {
    const snapshot = readSnapshot(args[traceTextMode ? 2 : 1]);
    if (snapshot.error) return fail(snapshot.error, true);
    const render = traceTextMode ? traceText : trace;
    const report = render(snapshot.value, args[traceTextMode ? 3 : 2]);
    return report.TAG === "Error" ? fail(report._0, true) : print(report, traceTextMode);
  }
  console.error("usage: runnel explain [--text] SNAPSHOT.json | runnel compare [--text] BEFORE.json AFTER.json | runnel bottlenecks SNAPSHOT.json | runnel trace [--text] SNAPSHOT.json JOB_ID | runnel import-actions MAP.json PAGE.json [PAGE.json ...] | runnel compare-actions [--text] BEFORE_MAP BEFORE_PAGE... -- AFTER_MAP AFTER_PAGE... | runnel list-actions-jobs RUN_ID ATTEMPT PAGE... | runnel record-actions RUN_ID ATTEMPT MAP PAGE... | runnel import-recorded-actions MANIFEST MAP PAGE... | runnel explain-recorded-actions [--text] MANIFEST MAP PAGE... | runnel trace-recorded-actions [--text] JOB_ID MANIFEST MAP PAGE... | runnel bottlenecks-recorded-actions MANIFEST MAP PAGE... | runnel compare-recorded-actions [--text | --impact] BEFORE_MANIFEST BEFORE_MAP BEFORE_PAGE... -- AFTER_MANIFEST AFTER_MAP AFTER_PAGE...");
  return 64;
}

process.exitCode = main(process.argv.slice(2));
